#!/usr/bin/env node
// Stage 04 — imagery.
//
// Finds, scores, downloads and prepares photographs for each spot from
// Wikimedia Commons, which is the only large source of coastal photography that
// is both geo-indexed and licensed for reuse in a printed book.
//
// Selection is entirely by rule. Commons' geosearch returns whatever happens to
// be within a radius of the coordinates — a beach, but also the car park sign,
// a war memorial, a map of the parish and somebody's dog — so candidates are
// scored on resolution, subject keywords, licence, orientation and distance,
// and anything below a floor is rejected. Every kept image carries the
// attribution the licence requires through to the printed plate.

import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  loadRegion, readJson, writeJson, stagePath, buildPath, regionArg, log, step, ensureDir, exists,
} from './lib/io.mjs';
import { fetchCached, mediawikiJson } from './lib/http.mjs';
import { stripWikiHtml, slugify } from './lib/text.mjs';
import { haversineKm } from './lib/geo.mjs';

const COMMONS = 'https://commons.wikimedia.org/w/api.php';

// --- Licensing ---------------------------------------------------------------
// Only licences that permit commercial print reuse with attribution. Anything
// unrecognised is rejected rather than assumed — a book cannot carry an image
// whose terms are unclear.

const ALLOWED_LICENCES = [
  /^cc0$/i, /^cc[ -]by(?:[ -]sa)?[ -]\d/i, /^cc[ -]by(?:[ -]sa)?$/i,
  /^public domain$/i, /^pd/i, /^no restrictions$/i, /^attribution$/i,
];

function licenceOk(shortName) {
  if (!shortName) return false;
  const s = stripWikiHtml(shortName);
  if (/\bnc\b|non[- ]commercial|\bnd\b|no[- ]deriv|fair use/i.test(s)) return false;
  return ALLOWED_LICENCES.some((re) => re.test(s.trim()));
}

// --- Subject scoring ---------------------------------------------------------
// Commons filenames and descriptions are unusually literal, which makes keyword
// scoring work far better here than it would on a stock library.

const SUBJECT_BOOST = [
  [/\b(surf|surfer|surfers|surfing|bodyboard|breaker|breakers)\b/i, 26],
  [/\b(wave|waves|swell|whitewater|spray|barrel)\b/i, 16],
  [/\b(beach|sands|sand|strand|shore|shoreline|foreshore)\b/i, 14],
  [/\b(bay|cove|estuary|rivermouth|burrows)\b/i, 11],
  [/\b(cliff|cliffs|headland|point|promontory|tor|stack)\b/i, 10],
  [/\b(sea|ocean|atlantic|coast|coastal|coastline|seascape)\b/i, 9],
  [/\b(dune|dunes|pebble|shingle|rockpool|reef|ledge)\b/i, 8],
  [/\b(sunset|sunrise|storm|dusk|dawn|low tide|high tide)\b/i, 7],
  [/\b(aerial|from the air|panorama|view from|looking (?:north|south|east|west))\b/i, 6],
];

/** Subjects that are near a beach but are not a picture of one. */
const SUBJECT_PENALTY = [
  [/\b(sign|signpost|fingerpost|notice|plaque|memorial|milestone|milepost|postbox|bench|waymark)\b/i, -60],
  [/\b(map|diagram|chart|graph|logo|coat of arms|crest|poster|leaflet)\b/i, -70],
  [/\b(church|chapel|graveyard|cemetery|gravestone|war grave|tomb)\b/i, -45],
  [/\b(pub|inn|hotel|cottage|house|bungalow|farm|barn|shop front|cafe interior)\b/i, -30],
  [/\b(bus|coach|car park|roundabout|road sign|level crossing|railway|station|tram)\b/i, -40],
  [/\b(portrait|selfie|wedding|statue|sculpture|mural|museum|exhibit)\b/i, -35],
  [/\b(flower|flowers|butterfly|moth|beetle|fungus|lichen|orchid|bird on)\b/i, -30],
  [/\b(dog|cat|sheep|cow|cattle|horse|pony)\b/i, -20],
  [/\b(geograph .*? \d{5,}|square \w{2}\d{4})\b/i, 0], // Geograph's filenames: neutral
];

function subjectScore(text) {
  let score = 0;
  const hits = [];
  for (const [re, weight] of [...SUBJECT_BOOST, ...SUBJECT_PENALTY]) {
    if (weight !== 0 && re.test(text)) {
      score += weight;
      hits.push(`${weight > 0 ? '+' : ''}${weight} ${re.source.slice(0, 28)}`);
    }
  }
  return { score, hits };
}

/**
 * Score a candidate. The weights are tuned so that resolution can never rescue
 * an image of a car park sign, and a perfect subject can never rescue a 400 px
 * thumbnail — a coffee-table page needs both.
 */
function scoreCandidate(c, spot) {
  const text = `${c.title} ${c.description ?? ''} ${c.objectName ?? ''}`;
  const subject = subjectScore(text);

  const megapixels = (c.width * c.height) / 1e6;
  // Below ~1600 px wide an image cannot fill a page of an 11-inch book.
  const resolution = c.width >= 3000 ? 30
    : c.width >= 2200 ? 24
      : c.width >= 1600 ? 16
        : c.width >= 1100 ? 6
          : -25;

  const ratio = c.width / c.height;
  const orientation = ratio >= 1.9 ? 10   // panoramic: ideal for a spread
    : ratio >= 1.35 ? 14                  // landscape: ideal for a plate
      : ratio >= 0.95 ? 4                 // square-ish
        : 2;                              // portrait: usable, less flexible

  const proximity = c.km == null ? 0
    : c.km <= 0.4 ? 14
      : c.km <= 1 ? 10
        : c.km <= 2 ? 5
          : c.km <= 4 ? 0
            : -8;

  const licence = /^cc0$|^public domain$|^pd/i.test(stripWikiHtml(c.licence ?? '')) ? 4 : 0;

  const total = subject.score + resolution + orientation + proximity + licence
    + Math.min(8, megapixels);

  return {
    total: Math.round(total),
    parts: { subject: subject.score, resolution, orientation, proximity, licence },
    hits: subject.hits,
  };
}

// --- Commons search ----------------------------------------------------------

async function searchCommons(spot, radiusM, limit = 30) {
  const url = `${COMMONS}?action=query&format=json&formatversion=2`
    + `&generator=geosearch&ggsnamespace=6&ggslimit=${limit}`
    + `&ggsradius=${radiusM}&ggscoord=${spot.lat}%7C${spot.lon}`
    + '&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiurlwidth=2400';
  const { data } = await mediawikiJson({
    url, ns: 'commons', label: `commons ${spot.name} r=${radiusM}`,
  });
  const pages = data.query?.pages ?? [];
  return pages.map((p) => {
    const ii = p.imageinfo?.[0];
    if (!ii) return null;
    const m = ii.extmetadata ?? {};
    const val = (k) => (m[k]?.value == null ? null : stripWikiHtml(m[k].value));
    const lat = m.GPSLatitude?.value ? Number.parseFloat(m.GPSLatitude.value) : null;
    const lon = m.GPSLongitude?.value ? Number.parseFloat(m.GPSLongitude.value) : null;
    return {
      pageId: p.pageid,
      title: p.title.replace(/^File:/, ''),
      mime: ii.mime,
      width: ii.width,
      height: ii.height,
      // thumburl is a pre-rendered 2400 px JPEG; far smaller to download than a
      // 40 MP original, and plenty for a printed page.
      downloadUrl: ii.thumburl ?? ii.url,
      fullUrl: ii.url,
      descriptionUrl: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(p.title.replace(/^File:/, ''))}`,
      licence: val('LicenseShortName'),
      licenceUrl: m.LicenseUrl?.value ?? null,
      artist: val('Artist'),
      credit: val('Credit'),
      description: val('ImageDescription'),
      objectName: val('ObjectName'),
      date: val('DateTimeOriginal') ?? val('DateTime'),
      km: lat != null && lon != null
        ? Math.round(haversineKm(spot, { lat, lon }) * 100) / 100
        : null,
    };
  }).filter(Boolean);
}

/** Hard gates applied before scoring. */
function rejectReason(c) {
  if (!c.mime?.startsWith('image/')) return `not an image (${c.mime})`;
  if (/svg|gif/.test(c.mime)) return `not a photograph (${c.mime})`;
  if (!c.width || c.width < 1000) return `too small (${c.width}×${c.height})`;
  if (!licenceOk(c.licence)) return `licence not cleared for print (${c.licence ?? 'none stated'})`;
  return null;
}

// --- Derivative generation ---------------------------------------------------
// One download, three print derivatives. Nothing is ever upscaled; a plate that
// cannot reach its nominal width records the width it actually achieved so the
// layout can choose a smaller slot.

const DERIVATIVES = [
  { name: 'hero', width: 3000, quality: 86 },   // full-page / spread bleed
  { name: 'plate', width: 1800, quality: 88 },  // half or two-thirds page
  { name: 'thumb', width: 900, quality: 88 },   // gazetteer grid
];

async function prepareImage(candidate, outDir, baseName) {
  const { buffer } = await fetchCached({
    url: candidate.downloadUrl,
    ns: 'commons-files',
    ext: 'img',
    label: `download ${candidate.title}`,
    validate: (b) => b.length > 5000,
  });

  const files = {};
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch (err) {
    return { error: `unreadable image: ${err.message}` };
  }

  for (const d of DERIVATIVES) {
    const target = Math.min(d.width, meta.width);
    const file = path.join(outDir, `${baseName}-${d.name}.jpg`);
    if (!(await exists(file))) {
      await sharp(buffer)
        .rotate()                       // honour EXIF orientation
        .resize({ width: target, withoutEnlargement: true })
        .toColorspace('srgb')
        .jpeg({ quality: d.quality, chromaSubsampling: '4:4:4', mozjpeg: true })
        .toFile(file);
    }
    const info = await sharp(file).metadata();
    files[d.name] = {
      src: path.relative(buildPath(candidate.regionId ?? ''), file),
      width: info.width,
      height: info.height,
    };
  }

  return {
    files,
    sourceWidth: meta.width,
    sourceHeight: meta.height,
    // True when the image can fill a full bleed page at a decent print density.
    printQuality: meta.width >= 2600 ? 'spread' : meta.width >= 1800 ? 'page' : 'panel',
  };
}

/** The attribution line the licence requires, assembled once. */
function attribution(c) {
  const who = c.artist || c.credit || 'Unknown photographer';
  const licence = stripWikiHtml(c.licence ?? '');
  return {
    photographer: who.replace(/\s+/g, ' ').slice(0, 120),
    licence,
    source: 'Wikimedia Commons',
    url: c.descriptionUrl,
    line: `${who.replace(/\s+/g, ' ').slice(0, 120)} / Wikimedia Commons / ${licence}`,
  };
}

export async function imagery(regionId) {
  const done = step(`04 imagery — ${regionId}`);
  const region = await loadRegion(regionId);
  const enriched = await readJson(stagePath(regionId, '03-enrich'));
  const imgDir = await ensureDir(buildPath(regionId, 'images'));

  const perSpot = region.imagery.perSpot ?? 4;
  const spots = [];
  const rejectedLog = [];

  for (const spot of enriched.spots) {
    let candidates = await searchCommons(spot, region.imagery.searchRadiusM);
    let radiusUsed = region.imagery.searchRadiusM;

    // Widen once if the close-in search found nothing printable.
    const printable = (list) => list.filter((c) => !rejectReason(c)).length;
    if (printable(candidates) < 2 && region.imagery.fallbackRadiusM) {
      const wider = await searchCommons(spot, region.imagery.fallbackRadiusM);
      const seen = new Set(candidates.map((c) => c.pageId));
      candidates = [...candidates, ...wider.filter((c) => !seen.has(c.pageId))];
      radiusUsed = region.imagery.fallbackRadiusM;
    }

    const scored = [];
    for (const c of candidates) {
      const reason = rejectReason(c);
      if (reason) {
        rejectedLog.push({ spot: spot.name, title: c.title, reason });
        continue;
      }
      const score = scoreCandidate(c, spot);
      scored.push({ ...c, score: score.total, scoreParts: score.parts, scoreHits: score.hits });
    }
    scored.sort((a, b) => b.score - a.score);

    // A subject score at or below zero means the keywords actively said this is
    // not a picture of the coast. Those never reach the page.
    const viable = scored.filter((c) => c.scoreParts.subject > 0 && c.score >= 25);

    const images = [];
    for (const c of viable.slice(0, perSpot)) {
      const baseName = `${spot.slug}-${slugify(c.title.replace(/\.[a-z]+$/i, '')).slice(0, 48)}`;
      let prepared;
      try {
        prepared = await prepareImage({ ...c, regionId }, imgDir, baseName);
      } catch (err) {
        rejectedLog.push({ spot: spot.name, title: c.title, reason: `download failed: ${err.message}` });
        continue;
      }
      if (prepared.error) {
        rejectedLog.push({ spot: spot.name, title: c.title, reason: prepared.error });
        continue;
      }
      images.push({
        title: c.title,
        caption: c.description || c.objectName || null,
        date: c.date,
        km: c.km,
        score: c.score,
        scoreParts: c.scoreParts,
        attribution: attribution(c),
        ...prepared,
      });
    }

    spots.push({
      ...spot,
      images,
      imagery: {
        radiusUsed,
        candidates: candidates.length,
        viable: viable.length,
        kept: images.length,
        best: images[0]?.score ?? null,
      },
    });

    log(`   ${spot.name.padEnd(20)} ${String(candidates.length).padStart(3)} found`
      + ` → ${String(viable.length).padStart(2)} viable → ${images.length} kept`
      + `${images[0] ? `  best "${images[0].title.slice(0, 44)}" (${images[0].score}, ${images[0].printQuality})` : '  — NO IMAGE'}`);
  }

  const withNone = spots.filter((s) => !s.images.length);
  const out = {
    regionId,
    imageryAt: new Date().toISOString(),
    coastline: enriched.coastline,
    islands: enriched.islands,
    places: enriched.places,
    warnings: enriched.warnings,
    rejected: rejectedLog,
    spots,
    // Carried through untouched: these have no coordinates, so there is
    // nothing here to enrich them with.
    unlocated: enriched.unlocated ?? [],
  };
  const file = await writeJson(stagePath(regionId, '04-imagery'), out);

  const total = spots.reduce((n, s) => n + s.images.length, 0);
  log(`   ${total} images prepared across ${spots.length} spots; ${rejectedLog.length} candidates rejected`);
  if (withNone.length) log(`   ! no usable photograph for: ${withNone.map((s) => s.name).join(', ')}`);
  done(`-> ${path.relative('.', file)}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await imagery(regionArg());
}
