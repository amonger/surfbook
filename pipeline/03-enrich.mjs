#!/usr/bin/env node
// Stage 03 — enrich.
//
// Adds the context the source dataset lacks, all of it computed or fetched by
// rule:
//
//   * the OpenStreetMap coastline for the region (one cached query), from which
//     each spot's seaward aspect is measured — the single most useful derived
//     fact about a surf break, and absent from the source;
//   * nearby settlements, with population, and the landmarks and amenities that
//     give a place its character (pubs, campsites, car parks, lifeboat
//     stations), from two bulk Overpass queries for the whole region;
//   * an area note for the nearest settlement, and for the beach itself where
//     one exists, from Wikipedia.
//
// Networked work is cached in .cache/, so a second run is offline.

import path from 'node:path';
import {
  loadRegion, readJson, writeJson, stagePath, regionArg, log, step,
} from './lib/io.mjs';
import { mediawikiJson, overpass } from './lib/http.mjs';
import { cleanProse, excerpt, titleCaseName } from './lib/text.mjs';
import {
  haversineKm, bearingDeg, degToCompass, directionToDeg, padBbox,
} from './lib/geo.mjs';

// --- Coastline ---------------------------------------------------------------

/** A closed way is an island or an offshore rock, not the shoreline. */
function isClosed(line) {
  const a = line[0];
  const b = line[line.length - 1];
  return Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
}

/** End-to-end length of a polyline, in km. */
function lineLengthKm(line) {
  let km = 0;
  for (let i = 1; i < line.length; i++) km += haversineKm(line[i - 1], line[i]);
  return km;
}

/**
 * Fetch and cache the region's coastline.
 *
 * Mainland shoreline and islands are separated here rather than at the point of
 * use: an island's seaward normal points away from the island, which near the
 * shore means it points back at the mainland. Including rocks in the aspect
 * calculation is what makes a south-facing beach come out facing north-east.
 * Islands are still returned, because the maps should draw them.
 */
async function fetchCoastline(region) {
  const b = region.maps.coastlineBounds;
  const query = `[out:json][timeout:180];
way["natural"="coastline"](${b.south},${b.west},${b.north},${b.east});
out geom;`;
  const { elements, fromCache } = await overpass(query, `${region.id} coastline`);
  const lines = elements
    .filter((e) => e.type === 'way' && Array.isArray(e.geometry))
    .map((e) => e.geometry.filter(Boolean).map((p) => ({ lat: p.lat, lon: p.lon })))
    .filter((l) => l.length > 1);

  const shoreline = [];
  const islands = [];
  for (const line of lines) {
    const lengthKm = lineLengthKm(line);
    // Closed, or too short to be a useful piece of mainland shore.
    if (isClosed(line) || lengthKm < 0.8) islands.push(line);
    else shoreline.push(line);
  }
  log(`   coastline: ${shoreline.length} shoreline ways + ${islands.length} islands/rocks,`
    + ` ${lines.reduce((n, l) => n + l.length, 0)} vertices${fromCache ? ' (cached)' : ''}`);
  return { shoreline, islands, all: lines };
}

const rad = (d) => (d * Math.PI) / 180;

/** Point on a polyline `km` along from vertex `i`, walking in `dir` (±1). */
function walk(line, i, km, dir) {
  let travelled = 0;
  let j = i;
  while (true) {
    const next = j + dir;
    if (next < 0 || next >= line.length) return { point: line[j], reached: travelled };
    const step = haversineKm(line[j], line[next]);
    if (travelled + step >= km) return { point: line[next], reached: travelled + step };
    travelled += step;
    j = next;
  }
}

/**
 * Measure which way a spot faces.
 *
 * OSM draws coastline with land on the left and water on the right, so the
 * seaward normal is the shore's local tangent rotated +90°. The tangent is
 * taken as the secant between the points ±`windowKm` along the way from the
 * nearest vertex: a single long chord is far steadier than the mean of dozens
 * of 10 m tangents, which cancel each other out around a rock and wander into
 * the river wherever the shoreline passes an estuary.
 */
function coastAspect(spot, shoreline, { windowKm = 0.9 } = {}) {
  let best = null;
  for (const line of shoreline) {
    for (let i = 0; i < line.length; i++) {
      const km = haversineKm(spot, line[i]);
      if (!best || km < best.km) best = { km, line, i };
    }
  }
  if (!best || best.km > 5) return null;

  const { line, i } = best;
  const back = walk(line, i, windowKm, -1);
  const fwd = walk(line, i, windowKm, +1);
  const chordKm = haversineKm(back.point, fwd.point);
  if (chordKm < 0.05) return null; // degenerate

  const tangent = bearingDeg(back.point, fwd.point);
  const facing = (tangent + 90) % 360;

  // How enclosed the spot is: the ratio of the chord to the shore walked over
  // it. 1.0 is a straight beach; low values mean a cove or a headland, where a
  // single aspect is a weaker description of the place.
  const walked = back.reached + fwd.reached;
  const straightness = walked > 0 ? Math.min(1, chordKm / walked) : null;

  return {
    facingDeg: Math.round(facing),
    facing: degToCompass(facing),
    distanceToShoreM: Math.round(best.km * 1000),
    windowKm,
    chordKm: Math.round(chordKm * 100) / 100,
    straightness: straightness == null ? null : Math.round(straightness * 100) / 100,
    // Below this the shoreline doubles back inside the window and the aspect
    // should be treated as indicative only.
    confident: straightness != null && straightness >= 0.55,
  };
}

/**
 * Compare the way a spot faces with the swell directions the community lists
 * as good, and say what the disagreement means.
 *
 * A break that faces one way but wants swell from another is not necessarily
 * wrong: wrap-around spots are real, and they are the most interesting entries
 * in any regional guide — Lynmouth faces north-north-east up the Bristol
 * Channel yet needs a big south-westerly in the open Atlantic to refract in.
 * But that only happens in enclosed water. An open, straight beach is exposed
 * to whatever arrives from in front of it and to nothing else, so there the
 * same disagreement means the record is wrong, and the book should not draw it.
 *
 * `class` is one of: direct | oblique | refraction | suspect.
 */
function swellExposure(spot, aspect) {
  if (!aspect || !spot.swell.length) return null;

  // 180 = swell marching straight in; 0 = arriving from behind the land.
  const alignments = spot.swell.map((s) => 180 - Math.abs(((s.deg - aspect.facingDeg + 540) % 360) - 180));
  const best = Math.round(Math.max(...alignments));

  const enclosed = (aspect.straightness ?? 1) < 0.7;
  const shelteredType = ['Point break', 'Reef break', 'Rivermouth'].includes(spot.facts.waveType);

  let cls;
  let note = null;
  if (best >= 110) {
    cls = 'direct';
  } else if (best >= 70) {
    cls = 'oblique';
    note = 'Swell arrives across the beach, not straight into it.';
  } else if (enclosed || shelteredType) {
    cls = 'refraction';
    note = 'Faces away from its swell window — the wave has to bend in, '
      + 'so it needs a big, long-period swell.';
  } else {
    cls = 'suspect';
    note = 'Recorded swell window contradicts the aspect; treated as unreliable.';
  }

  return {
    bestAlignmentDeg: best,
    class: cls,
    note,
    // The swell rose is drawn only when the data can be believed.
    trustSwell: cls !== 'suspect',
  };
}

// --- Places and amenities ----------------------------------------------------

/** Amenity classes worth a mention, mapped to the label the book prints. */
const AMENITY_QUERIES = [
  { tag: 'amenity=pub', label: 'Pub' },
  { tag: 'amenity=cafe', label: 'Café' },
  { tag: 'tourism=camp_site', label: 'Campsite' },
  { tag: 'tourism=caravan_site', label: 'Caravan site' },
  { tag: 'shop=surf', label: 'Surf shop' },
  { tag: 'shop=sports', label: 'Sports shop' },
  { tag: 'amenity=parking', label: 'Car park' },
  { tag: 'amenity=lifeboat_station', label: 'Lifeboat station' },
  { tag: 'emergency=lifeguard', label: 'Lifeguard' },
  { tag: 'amenity=toilets', label: 'Toilets' },
  { tag: 'historic=castle', label: 'Castle' },
  { tag: 'man_made=lighthouse', label: 'Lighthouse' },
  { tag: 'natural=cliff', label: 'Cliff' },
];

async function fetchPlaces(region) {
  const b = padBbox(region.bounds, 15);
  const bbox = `${b.south},${b.west},${b.north},${b.east}`;
  const query = `[out:json][timeout:180];
(
  node["place"~"^(city|town|village|hamlet|suburb)$"](${bbox});
  node["natural"="peak"]["name"](${bbox});
  node["man_made"="lighthouse"]["name"](${bbox});
);
out body;`;
  const { elements, fromCache } = await overpass(query, `${region.id} places`);
  const places = elements
    .filter((e) => e.tags?.name && Number.isFinite(e.lat))
    .map((e) => ({
      name: e.tags.name,
      kind: e.tags.place ?? (e.tags.natural === 'peak' ? 'peak' : 'lighthouse'),
      population: e.tags.population ? Number.parseInt(e.tags.population, 10) : null,
      lat: e.lat,
      lon: e.lon,
    }));
  log(`   places: ${places.length}${fromCache ? ' (cached)' : ''}`);
  return places;
}

async function fetchAmenities(region) {
  const b = padBbox(region.bounds, 2);
  const bbox = `${b.south},${b.west},${b.north},${b.east}`;
  const clauses = AMENITY_QUERIES
    .filter((a) => !a.tag.startsWith('natural='))
    .map((a) => {
      const [k, v] = a.tag.split('=');
      return `  nwr["${k}"="${v}"](${bbox});`;
    })
    .join('\n');
  const query = `[out:json][timeout:180];\n(\n${clauses}\n);\nout center tags;`;
  const { elements, fromCache } = await overpass(query, `${region.id} amenities`);

  const labelFor = (tags) => {
    for (const { tag, label } of AMENITY_QUERIES) {
      const [k, v] = tag.split('=');
      if (tags[k] === v) return label;
    }
    return null;
  };

  const amenities = elements
    .map((e) => {
      const lat = e.lat ?? e.center?.lat;
      const lon = e.lon ?? e.center?.lon;
      if (!Number.isFinite(lat) || !e.tags) return null;
      const label = labelFor(e.tags);
      if (!label) return null;
      return { name: e.tags.name ?? null, label, lat, lon };
    })
    .filter(Boolean);
  log(`   amenities: ${amenities.length}${fromCache ? ' (cached)' : ''}`);
  return amenities;
}

// --- Wikipedia ---------------------------------------------------------------

const WP = 'https://en.wikipedia.org';

/** Titles that are never an interesting area note. */
const WP_TITLE_REJECT = /\b(hotel|b&b|guest house|caravan|holiday park|railway station|roundabout|list of|lifeboat station|golf club)\b/i;

async function wikipediaNearby(spot, radiusM = 4000, limit = 12) {
  const url = `${WP}/w/api.php?action=query&format=json&list=geosearch`
    + `&gsradius=${radiusM}&gscoord=${spot.lat}%7C${spot.lon}&gslimit=${limit}`;
  try {
    const { data } = await mediawikiJson({ url, ns: 'wikipedia', label: `wp geosearch ${spot.name}` });
    return (data.query?.geosearch ?? [])
      .filter((r) => !WP_TITLE_REJECT.test(r.title))
      .map((r) => ({ title: r.title, distanceM: Math.round(r.dist) }));
  } catch (err) {
    log(`   ! wikipedia geosearch failed for ${spot.name}: ${err.message}`);
    return [];
  }
}

/** "X is a village and civil parish in…" — how a settlement article opens. */
const SETTLEMENT_RE = /\bis an?\b[^.]{0,90}?\b(village|hamlet|town|city|parish|settlement|suburb|resort|port|seaside)\b/i;

/**
 * Fetch an article summary by title.
 *
 * `near` guards against the thing this lookup gets wrong: a title that matches
 * a place name is not necessarily an article about that place. Mead is a hamlet
 * above Welcombe Mouth, and also a drink made from fermented honey — and it was
 * the drink that went into the book.
 *
 * Coordinates settle it when the article has them. Many perfectly good village
 * articles do not — Abbotsham's has none — so a missing coordinate cannot
 * disqualify an article by itself. Failing that, the opening sentence is read:
 * it has to call its subject a settlement and place it in this part of the
 * world. The honey-wine article does neither.
 */
async function wikipediaSummary(title, { near = null, maxKm = 6, context = [] } = {}) {
  const url = `${WP}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`;
  try {
    const { data } = await mediawikiJson({ url, ns: 'wikipedia', label: `wp summary ${title}` });
    if (data.type === 'disambiguation' || !data.extract) return null;
    if (near) {
      const lat = data.coordinates?.lat;
      const lon = data.coordinates?.lon;
      if (lat != null && lon != null) {
        if (haversineKm({ lat, lon }, near) > maxKm) return null;
      } else {
        const text = String(data.extract ?? '');
        const looksLikePlace = SETTLEMENT_RE.test(text);
        const inContext = context.length === 0
          || context.some((c) => new RegExp(`\\b${c}\\b`, 'i').test(text));
        if (!looksLikePlace || !inContext) return null;
      }
    }
    return {
      title: data.titles?.normalized ?? data.title ?? title,
      extract: cleanProse(data.extract),
      note: excerpt(data.extract, { maxChars: 420, maxSentences: 3 }),
      url: data.content_urls?.desktop?.page ?? null,
      lat: data.coordinates?.lat ?? null,
      lon: data.coordinates?.lon ?? null,
    };
  } catch {
    return null;
  }
}

// --- Assembly ----------------------------------------------------------------

function nearbyPlaces(spot, places) {
  const ranked = places
    .map((p) => ({
      ...p,
      km: Math.round(haversineKm(spot, p) * 10) / 10,
      // Read as "<spot> is 1.5 km WSW of <place>", so this is the bearing from
      // the place out to the spot, not from the spot to the place. The two are
      // opposite, and getting it the wrong way round put every beach in the
      // book on the landward side of its own village.
      bearing: degToCompass(bearingDeg(p, spot)),
    }))
    .sort((a, b) => a.km - b.km);

  const settlementKinds = new Set(['city', 'town', 'village', 'hamlet', 'suburb']);
  const settlements = ranked.filter((p) => settlementKinds.has(p.kind));
  return {
    nearest: settlements[0] ?? null,
    // The nearest place anyone would recognise on a map.
    nearestTown: settlements.find((p) => p.kind === 'town' || p.kind === 'city') ?? null,
    settlements: settlements.slice(0, 5),
    landmarks: ranked.filter((p) => !settlementKinds.has(p.kind)).slice(0, 3),
  };
}

function nearbyAmenities(spot, amenities, radiusKm = 2) {
  const near = amenities
    .map((a) => ({ ...a, km: Math.round(haversineKm(spot, a) * 100) / 100 }))
    .filter((a) => a.km <= radiusKm)
    .sort((a, b) => a.km - b.km);

  const counts = {};
  for (const a of near) counts[a.label] = (counts[a.label] ?? 0) + 1;
  return {
    radiusKm,
    counts,
    // Named ones only; an unnamed car park is a count, not a mention.
    named: near.filter((a) => a.name).slice(0, 8),
    total: near.length,
  };
}

export async function enrich(regionId) {
  const done = step(`03 enrich — ${regionId}`);
  const region = await loadRegion(regionId);
  const clean = await readJson(stagePath(regionId, '02-clean'));

  const coast = await fetchCoastline(region);
  const places = await fetchPlaces(region);
  const amenities = await fetchAmenities(region);

  const warnings = [];
  const spots = [];

  for (const spot of clean.spots) {
    const aspect = coastAspect(spot, coast.shoreline);
    if (!aspect) warnings.push(`${spot.name}: no coastline within 5 km, aspect unknown`);

    const exposure = swellExposure(spot, aspect);
    if (exposure && exposure.class === 'suspect') {
      warnings.push(
        `${spot.name}: faces ${aspect.facing} but the recorded swell window is `
        + `${spot.swell.map((s) => s.abbr).join('/')} (${exposure.bestAlignmentDeg}° alignment) `
        + '— treated as unreliable, swell rose suppressed',
      );
    } else if (exposure && exposure.class === 'refraction') {
      warnings.push(
        `${spot.name}: classified as a wrap-around break — faces ${aspect.facing}, `
        + `wants ${spot.swell.map((s) => s.abbr).join('/')}`,
      );
    }

    const near = nearbyPlaces(spot, places);
    const amen = nearbyAmenities(spot, amenities);

    // Area notes: the nearest settlement, plus the closest Wikipedia article
    // that is about the coast itself rather than a building.
    const wpNearby = await wikipediaNearby(spot);
    // Words that an article about a place round here would use. Without this a
    // village sharing its name with anything else at all gets the wrong entry.
    const context = region.placeContext ?? [];

    // Walk out from the closest settlement until one has an article. The very
    // nearest is often a three-house hamlet (Slattenslade, Mead) that nothing
    // has ever been written about, while the village beyond it is the place
    // anyone would actually name.
    let settlementNote = null;
    let settlementPlace = null;
    for (const candidate of near.settlements) {
      const summary = await wikipediaSummary(candidate.name, { near: candidate, context });
      if (summary) {
        settlementNote = summary;
        settlementPlace = candidate;
        break;
      }
    }
    const featureCandidate = wpNearby.find((r) =>
      r.distanceM < 1500 && r.title !== settlementNote?.title
      && /beach|bay|sand|cove|point|head|cliff|burrows|mouth|rock|island|down/i.test(r.title));
    const featureNote = featureCandidate
      ? await wikipediaSummary(featureCandidate.title, { near: spot, context })
      : null;

    spots.push({
      ...spot,
      aspect,
      exposure,
      near,
      amenities: amen,
      area: {
        settlement: settlementNote
          ? {
            ...settlementNote,
            km: settlementPlace.km,
            bearing: settlementPlace.bearing,
            kind: settlementPlace.kind,
            population: settlementPlace.population,
          }
          : null,
        feature: featureNote ? { ...featureNote, distanceM: featureCandidate.distanceM } : null,
        wikipediaNearby: wpNearby.slice(0, 8),
      },
    });
    process.stdout.write(
      `   ${spot.name.padEnd(20)} faces ${String(aspect?.facing ?? '?').padEnd(3)}`
      + ` · ${near.nearest ? `${near.nearest.name} ${near.nearest.km} km` : 'no settlement'}`
      + ` · ${amen.total} amenities`
      + ` · ${settlementNote ? `note on ${settlementNote.title}` : 'no area note'}\n`,
    );
  }

  const out = {
    regionId,
    enrichedAt: new Date().toISOString(),
    coastline: coast.shoreline,
    islands: coast.islands,
    places,
    warnings,
    spots,
    // Carried through untouched: these have no coordinates, so there is
    // nothing here to enrich them with.
    unlocated: clean.unlocated ?? [],
  };
  const file = await writeJson(stagePath(regionId, '03-enrich'), out);
  for (const w of warnings) log(`   ! ${w}`);
  done(`-> ${path.relative('.', file)}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await enrich(regionArg());
}
