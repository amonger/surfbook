#!/usr/bin/env node
// Stage 05 — compose.
//
// Decides what the book actually contains: how prominently each spot is
// treated, what order the chapters run in, which photograph opens each one, and
// the resulting page plan.
//
// Prominence is scored, not chosen. A spot earns a spread by having something
// to show and something to say — a world-class rating with three words of
// description cannot carry two pages, and nor can nine hundred words with no
// photograph. The weights are visible and tunable; the region config can
// override any individual decision.

import path from 'node:path';
import {
  loadRegion, readJson, writeJson, stagePath, regionArg, log, step,
} from './lib/io.mjs';
import { bboxOf, haversineKm } from './lib/geo.mjs';

// --- Scoring -----------------------------------------------------------------

/** Points for how good the wave is said to be. */
function qualityPoints(spot) {
  const rank = spot.ranks.quality;
  return rank == null ? 0 : rank * 7;          // 0–35
}

/** Points for having enough prose to fill a page without padding. */
function prosePoints(spot) {
  const w = spot.proseWords;
  if (w >= 250) return 25;
  if (w >= 150) return 20;
  if (w >= 90) return 14;
  if (w >= 50) return 8;
  if (w >= 20) return 4;
  return 0;
}

/** Points for photography: how good the best plate is, and how many there are. */
function imagePoints(spot) {
  if (!spot.images.length) return 0;
  const best = spot.images[0].score;
  const quality = best >= 90 ? 18 : best >= 75 ? 14 : best >= 60 ? 10 : best >= 40 ? 6 : 2;
  const spreadable = spot.images.filter((i) => i.printQuality === 'spread').length;
  return quality + Math.min(8, spreadable * 3);  // 0–26
}

/** Points for a complete record — a full data panel is worth printing large. */
const PANEL_FIELDS = [
  'waveType', 'waveDirection', 'quality', 'experience', 'bottom', 'frequency',
  'tide', 'movement', 'startsWorkingAt', 'holdsUpTo', 'lengthBest',
  'weekCrowd', 'weekendCrowd', 'accessTime',
];

function completeness(spot) {
  const present = PANEL_FIELDS.filter((f) => spot.facts[f] != null).length;
  const extras = [spot.swell.length > 0, spot.wind.length > 0, spot.dangers.length > 0,
    spot.facts.power.length > 0].filter(Boolean).length;
  return {
    ratio: present / PANEL_FIELDS.length,
    points: (present / PANEL_FIELDS.length) * 10 + extras * 1.5,  // 0–16
  };
}

/** Points for the signals that a spot is well known rather than merely listed. */
function renownPoints(spot) {
  let p = 0;
  if (spot.facts.webcam) p += 4;
  if (spot.ranks.weekendCrowd != null) p += spot.ranks.weekendCrowd * 2;  // 0–6
  if (spot.area?.feature) p += 4;        // has its own Wikipedia article
  if ((spot.area?.settlement?.population ?? 0) > 1500) p += 2;
  return p;                               // 0–16
}

function scoreSpot(spot) {
  const comp = completeness(spot);
  const parts = {
    quality: qualityPoints(spot),
    prose: prosePoints(spot),
    images: imagePoints(spot),
    completeness: Math.round(comp.points * 10) / 10,
    renown: renownPoints(spot),
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { total: Math.round(total * 10) / 10, parts, completeness: comp.ratio };
}

// --- Tiering -----------------------------------------------------------------

/**
 * A spread must be fillable. These are the floors below which a two-page or
 * one-page treatment would be mostly white space, regardless of score.
 */
const TIER_REQUIREMENTS = {
  feature: (s) => s.images.some((i) => i.printQuality === 'spread') && s.proseWords >= 80,
  standard: (s) => s.images.length > 0 && s.proseWords >= 25,
};

function assignTiers(spots, region) {
  const forcedFeature = new Set((region.tiers.featureIds ?? []).map(String));
  const forcedGazetteer = new Set((region.tiers.gazetteerIds ?? []).map(String));

  const ranked = [...spots].sort((a, b) => b.score.total - a.score.total);
  const tiers = new Map();
  const notes = [];

  for (const id of forcedFeature) tiers.set(id, 'feature');
  for (const id of forcedGazetteer) tiers.set(id, 'gazetteer');

  // Tier counts scale with the book unless the region pins them. A quarter of
  // the spots as spreads holds roughly the same rhythm whether a volume covers
  // twenty breaks or two hundred; below two there is no rhythm to hold.
  const scaledFeature = Math.min(14, Math.max(2, Math.round(spots.length * 0.25)));
  let featureSlots = (region.tiers.feature ?? scaledFeature) - forcedFeature.size;

  // A book may decline a gazetteer, in which case every spot gets a page of its
  // own however thin its record — the page templates degrade to what is there.
  const gazetteerAllowed = region.tiers.gazetteer !== false;
  const standardSetting = region.tiers.standard ?? 'rest';
  let standardSlots = standardSetting === 'rest'
    ? Number.POSITIVE_INFINITY
    : standardSetting;

  if (!gazetteerAllowed && forcedGazetteer.size) {
    notes.push(`gazetteerIds listed but this book has no gazetteer — ${forcedGazetteer.size} ignored`);
    for (const id of forcedGazetteer) tiers.delete(id);
  }

  // Two spreads on breaks a few hundred metres apart read as one subject
  // treated twice — the same headland, often the same photograph. The higher
  // score takes the spread and its neighbour drops to a page.
  const featureSpacingKm = region.tiers.featureSpacingKm ?? 1.5;
  const claimed = [];

  for (const spot of ranked) {
    if (tiers.has(spot.id)) continue;
    if (featureSlots <= 0) break;

    if (!TIER_REQUIREMENTS.feature(spot)) {
      notes.push(
        `${spot.name} scores ${spot.score.total} but cannot hold a spread `
        + `(${spot.images.some((i) => i.printQuality === 'spread') ? '' : 'no full-bleed photograph; '}`
        + `${spot.proseWords} words) — demoted`,
      );
      continue;
    }

    const crowding = claimed.find((c) => haversineKm(c, spot) < featureSpacingKm);
    if (crowding) {
      notes.push(
        `${spot.name} scores ${spot.score.total} but sits ${Math.round(haversineKm(crowding, spot) * 1000)} m `
        + `from ${crowding.name}, which already has a spread — demoted`,
      );
      continue;
    }

    tiers.set(spot.id, 'feature');
    claimed.push(spot);
    featureSlots--;
  }
  for (const spot of ranked) {
    if (tiers.has(spot.id)) continue;
    const earnsPage = standardSlots > 0 && TIER_REQUIREMENTS.standard(spot);
    if (earnsPage || !gazetteerAllowed) {
      if (!earnsPage) {
        notes.push(
          `${spot.name} takes a page on a thin record (${spot.proseWords} words, `
          + `${spot.images.length} photographs) — this book has no gazetteer`,
        );
      }
      tiers.set(spot.id, 'standard');
      standardSlots--;
    } else {
      tiers.set(spot.id, 'gazetteer');
    }
  }
  return { tiers, notes };
}

// --- Ordering ----------------------------------------------------------------

const ORDERINGS = {
  'east-to-west': (a, b) => b.lon - a.lon,
  'west-to-east': (a, b) => a.lon - b.lon,
  'north-to-south': (a, b) => b.lat - a.lat,
  'south-to-north': (a, b) => a.lat - b.lat,
  alphabetical: (a, b) => a.name.localeCompare(b.name),
  score: (a, b) => b.score.total - a.score.total,
};

// --- Opening photographs -----------------------------------------------------

/**
 * Pick the cover and chapter openers. These need the widest, highest-scoring
 * frames available, and no image may be used twice in the book, so they are
 * claimed before the spot pages are laid out.
 */
function claimOpeners(chapters, allSpots) {
  const used = new Set();

  const bestFrom = (spots, { minRatio = 1.2 } = {}) => {
    const pool = spots.flatMap((s) =>
      s.images
        .filter((i) => !used.has(i.files.hero.src))
        .filter((i) => i.printQuality === 'spread')
        .filter((i) => i.files.hero.width / i.files.hero.height >= minRatio)
        .map((i) => ({ image: i, spot: s })));
    pool.sort((a, b) => b.image.score - a.image.score);
    const choice = pool[0] ?? null;
    if (choice) used.add(choice.image.files.hero.src);
    return choice;
  };

  const cover = bestFrom(allSpots, { minRatio: 1.25 });
  const openers = new Map();
  for (const ch of chapters) openers.set(ch.id, bestFrom(ch.spots));
  return { cover, openers, used };
}

// --- Page plan ---------------------------------------------------------------

/**
 * Lay the book out as an explicit list of pages. Making the plan a data
 * structure rather than a side effect of templating means pagination can be
 * checked — spreads landing on the correct side of the fold, and the final
 * count being a multiple of four, as print binding requires.
 */
/**
 * Split a chapter's gazetteer into pages of at most `max`, balanced rather than
 * greedy: six entries become two rows of three, not a full page followed by a
 * stranded one. Every gazetteer page is laid out as a single row, so `max` must
 * not exceed the widest grid the stylesheet will set.
 */
/**
 * Secret-spot pages are filled by content, not by count: a bare name costs far
 * less of the page than one carrying a description and a record. A page holds
 * roughly twelve slots, so twelve names fit, or four described entries.
 */
const SECRET_PAGE_SLOTS = 12;

function secretCost(spot) {
  const words = spot.proseWords ?? 0;
  const facts = Object.values(spot.facts ?? {}).filter((v) => v && !Array.isArray(v)).length;
  if (!words && !facts) return 1;
  return 2 + Math.min(3, Math.ceil(words / 60));
}

function chunkByCost(items, cost, budget) {
  const pages = [];
  let current = [];
  let acc = 0;
  for (const item of items) {
    const c = cost(item);
    if (current.length && acc + c > budget) {
      pages.push(current);
      current = [];
      acc = 0;
    }
    current.push(item);
    acc += c;
  }
  if (current.length) pages.push(current);
  return pages;
}

function chunkBalanced(items, max) {
  if (items.length === 0) return [];
  const pages = Math.ceil(items.length / max);
  const per = Math.ceil(items.length / pages);
  const out = [];
  for (let i = 0; i < items.length; i += per) out.push(items.slice(i, i + per));
  return out;
}

/**
 * The conditions lookup is a spread, pick grid on the left and the table on the
 * right, so it adds two pages and leaves every later spread on the side of the
 * fold it was already on. A region with no directions recorded at all gets
 * neither page.
 */
function addConditions(add, chapters) {
  const any = chapters.some((ch) => ch.spots.some((s) => s.swell.length || s.wind.length));
  if (!any) return;
  add('conditions-grid');
  add('conditions-table');
}

function buildPlan(region, chapters, gazetteerPerPage = 4) {
  const pages = [];
  const add = (type, data = {}) => pages.push({ index: pages.length + 1, type, ...data });

  add('cover');
  add('half-title');
  add('title');
  add('contents');
  add('region-intro');
  addConditions(add, chapters);

  for (const ch of chapters) {
    add('chapter-opener', { chapter: ch.id });
    add('chapter-map', { chapter: ch.id });
    for (const spot of ch.spots) {
      if (spot.tier === 'feature') {
        add('feature-plate', { chapter: ch.id, spot: spot.id });
        add('feature-detail', { chapter: ch.id, spot: spot.id });
      } else if (spot.tier === 'standard') {
        add('standard', { chapter: ch.id, spot: spot.id });
      }
    }
    const gaz = ch.spots.filter((s) => s.tier === 'gazetteer');
    const gazPages = chunkBalanced(gaz, gazetteerPerPage);
    gazPages.forEach((group, i) => {
      add('gazetteer', {
        chapter: ch.id,
        spots: group.map((s) => s.id),
        part: i + 1,
        parts: gazPages.length,
      });
    });

    // Breaks this chapter is known to hold but for which no position exists.
    // They belong with their own coast, not in a pile at the back of the book.
    const secret = ch.unlocated ?? [];
    const secretPages = chunkByCost(secret, secretCost, SECRET_PAGE_SLOTS);
    secretPages.forEach((group, i) => {
      add('secret-spots', {
        chapter: ch.id,
        spots: group.map((sp) => sp.id),
        part: i + 1,
        parts: secretPages.length,
      });
    });
  }

  add('data-notes');
  add('credits');
  add('colophon');

  // A feature spread must open on a left-hand (even) page so the plate and its
  // detail page face each other across the fold.
  const spreadFaults = [];
  for (const p of pages) {
    if (p.type === 'feature-plate' && p.index % 2 !== 0) {
      spreadFaults.push(p);
    }
  }
  return { pages, spreadFaults };
}

/** Insert a blank page before each misaligned spread until the folds line up. */
function alignSpreads(region, chapters) {
  let plan = buildPlan(region, chapters);
  const shims = [];
  // Each shim shifts everything after it by one, so re-plan and re-check.
  for (let pass = 0; pass < 12 && plan.spreadFaults.length; pass++) {
    const fault = plan.spreadFaults[0];
    const spot = chapters.flatMap((c) => c.spots).find((s) => s.id === fault.spot);
    spot.shimBefore = true;
    shims.push(spot.name);
    plan = buildPlanWithShims(region, chapters);
  }
  return { plan, shims };
}

function buildPlanWithShims(region, chapters, gazetteerPerPage = 4) {
  const pages = [];
  const add = (type, data = {}) => pages.push({ index: pages.length + 1, type, ...data });

  add('cover');
  add('half-title');
  add('title');
  add('contents');
  add('region-intro');
  addConditions(add, chapters);

  for (const ch of chapters) {
    add('chapter-opener', { chapter: ch.id });
    add('chapter-map', { chapter: ch.id });
    for (const spot of ch.spots) {
      if (spot.tier === 'feature') {
        if (spot.shimBefore) add('blank', { chapter: ch.id, reason: `align ${spot.name} spread` });
        add('feature-plate', { chapter: ch.id, spot: spot.id });
        add('feature-detail', { chapter: ch.id, spot: spot.id });
      } else if (spot.tier === 'standard') {
        add('standard', { chapter: ch.id, spot: spot.id });
      }
    }
    const gaz = ch.spots.filter((s) => s.tier === 'gazetteer');
    const gazPages = chunkBalanced(gaz, gazetteerPerPage);
    gazPages.forEach((group, i) => {
      add('gazetteer', {
        chapter: ch.id,
        spots: group.map((s) => s.id),
        part: i + 1,
        parts: gazPages.length,
      });
    });

    // Breaks this chapter is known to hold but for which no position exists.
    // They belong with their own coast, not in a pile at the back of the book.
    const secret = ch.unlocated ?? [];
    const secretPages = chunkByCost(secret, secretCost, SECRET_PAGE_SLOTS);
    secretPages.forEach((group, i) => {
      add('secret-spots', {
        chapter: ch.id,
        spots: group.map((sp) => sp.id),
        part: i + 1,
        parts: secretPages.length,
      });
    });
  }

  add('data-notes');
  add('credits');
  add('colophon');

  const spreadFaults = pages.filter((p) => p.type === 'feature-plate' && p.index % 2 !== 0);
  return { pages, spreadFaults };
}

// --- Conditions lookup -------------------------------------------------------

/**
 * The two pages at the front that answer "where should I go today?" from a
 * forecast. Everything on them is decided here, by rule, so the templates only
 * lay it out:
 *
 * - Directions are snapped to eight points by bearing, so a region recorded on
 *   sixteen points still files every spot under a heading a forecast uses.
 * - A swell window the aspect check marked suspect is not believed here either,
 *   exactly as the compass rose on the spot's own page declines to draw it. Its
 *   wind is still shown, again as on the rose.
 * - The pick grid needs both halves of the question answered, so a spot enters
 *   it only with a believed swell window *and* a recorded wind. Everything else
 *   is still in the table, with whatever it does have.
 * - Within a cell spots run in book order, which is page order.
 */
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const pointOf = (deg) => POINTS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

function conditionsIndex(chapters) {
  const rows = [];
  for (const ch of chapters) {
    for (const s of ch.spots) {
      if (s.tier !== 'feature' && s.tier !== 'standard' && s.tier !== 'gazetteer') continue;
      const trusted = s.exposure?.trustSwell ?? true;
      const uniq = (list) => POINTS.filter((p) => list.some((x) => pointOf(x.deg) === p));
      rows.push({
        id: s.id,
        chapter: ch.id,
        swell: trusted ? uniq(s.swell) : [],
        swellDoubted: !trusted && s.swell.length > 0,
        wind: uniq(s.wind),
        facing: s.aspect?.facing ?? null,
        tide: s.facts.tide ?? null,
      });
    }
  }

  const grid = Object.fromEntries(POINTS.map((sw) => [sw, Object.fromEntries(POINTS.map((w) => [w, []]))]));
  const inGrid = rows.filter((r) => r.swell.length && r.wind.length);
  for (const r of inGrid) {
    for (const sw of r.swell) for (const w of r.wind) grid[sw][w].push(r.id);
  }

  return {
    points: POINTS,
    rows,
    grid,
    counts: {
      inGrid: inGrid.length,
      noRecord: rows.filter((r) => !r.swell.length && !r.wind.length && !r.swellDoubted).length,
      partial: rows.filter((r) => !inGrid.includes(r) && (r.swell.length || r.wind.length || r.swellDoubted)).length,
      doubted: rows.filter((r) => r.swellDoubted).length,
      fullestCell: Math.max(...POINTS.flatMap((sw) => POINTS.map((w) => grid[sw][w].length))),
    },
  };
}

// --- Region statistics -------------------------------------------------------

function regionStats(spots, chapters) {
  const tally = (fn) => {
    const m = new Map();
    for (const s of spots) {
      const v = fn(s);
      for (const x of Array.isArray(v) ? v : [v]) {
        if (x != null) m.set(x, (m.get(x) ?? 0) + 1);
      }
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
  };

  const facing = tally((s) => s.aspect?.facing);
  const coastKm = chapters.map((ch) => {
    const pts = ch.spots;
    if (pts.length < 2) return 0;
    const sorted = [...pts].sort((a, b) => a.lon - b.lon);
    let km = 0;
    for (let i = 1; i < sorted.length; i++) km += haversineKm(sorted[i - 1], sorted[i]);
    return Math.round(km);
  });

  return {
    spots: spots.length,
    chapters: chapters.length,
    photographs: spots.reduce((n, s) => n + s.images.length, 0),
    words: spots.reduce((n, s) => n + s.proseWords, 0),
    waveTypes: tally((s) => s.facts.waveType),
    quality: tally((s) => s.facts.quality),
    bottoms: tally((s) => s.facts.bottom),
    facing,
    dangers: tally((s) => s.dangers),
    power: tally((s) => s.facts.power),
    experience: tally((s) => s.facts.experience),
    bestTide: tally((s) => s.facts.tide),
    coastKmByChapter: coastKm,
    bbox: bboxOf(spots, 3),
  };
}

// --- Main --------------------------------------------------------------------

export async function compose(regionId) {
  const done = step(`05 compose — ${regionId}`);
  const region = await loadRegion(regionId);
  const data = await readJson(stagePath(regionId, '04-imagery'));

  // Spots the dataset holds a name for but no position, plus any the region
  // config names directly. Both end up in the same list at the back.
  const unlocated = data.unlocated ?? [];
  if (unlocated.length) log(`   ${unlocated.length} spots with no position — listed, not mapped`);

  const spots = data.spots.map((s) => ({ ...s, score: scoreSpot(s) }));
  const { tiers, notes } = assignTiers(spots, region);
  for (const s of spots) s.tier = tiers.get(s.id);

  const chapters = region.chapters.map((ch) => {
    const members = spots.filter((s) => ch.match.includes(s.subregion));
    const order = ORDERINGS[ch.order] ?? ORDERINGS.alphabetical;
    members.sort(order);
    // Unlocated spots cannot be ordered along a coast — there is no coast to
    // order them along — so they go alphabetically.
    const unmapped = unlocated
      .filter((s) => ch.match.includes(s.subregion))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { ...ch, spots: members, unlocated: unmapped };
  });

  const orphans = spots.filter((s) => !chapters.some((c) => c.spots.includes(s)));
  if (orphans.length) {
    log(`   ! not matched to any chapter: ${orphans.map((s) => s.name).join(', ')}`);
  }

  const { cover, openers } = claimOpeners(chapters, spots);
  for (const ch of chapters) {
    const opener = openers.get(ch.id);
    ch.opener = opener ? { image: opener.image, spotName: opener.spot.name } : null;
    ch.bbox = bboxOf(ch.spots, region.maps.chapterPadKm ?? 10);
  }

  const { plan, shims } = alignSpreads(region, chapters);

  const out = {
    regionId,
    composedAt: new Date().toISOString(),
    region,
    cover: cover ? { image: cover.image, spotName: cover.spot.name } : null,
    chapters: chapters.map((ch) => ({
      ...ch,
      spots: ch.spots.map((s) => s.id),
      unlocated: (ch.unlocated ?? []).map((s) => s.id),
    })),
    spots,
    unlocated,
    plan: plan.pages,
    stats: regionStats(spots, chapters),
    conditions: conditionsIndex(chapters),
    coastline: data.coastline,
    islands: data.islands,
    places: data.places,
    warnings: [...(data.warnings ?? []), ...notes],
  };
  const file = await writeJson(stagePath(regionId, '05-compose'), out);

  for (const ch of chapters) {
    log(`\n   ${ch.title} — ${ch.spots.length} spots, opens on "${ch.opener?.image.title.slice(0, 50) ?? 'no photograph'}"`);
    for (const s of ch.spots) {
      log(`     ${s.tier.padEnd(9)} ${String(s.score.total).padStart(6)}  ${s.name.padEnd(20)}`
        + ` q${s.score.parts.quality} p${s.score.parts.prose} i${s.score.parts.images}`
        + ` c${s.score.parts.completeness} r${s.score.parts.renown}`);
    }
  }
  for (const n of notes) log(`   ! ${n}`);
  if (shims.length) log(`   blank page inserted to align spread: ${shims.join(', ')}`);
  log(`\n   cover: ${cover ? `"${cover.image.title}" (${cover.spot.name})` : 'none'}`);
  const cond = out.conditions.counts;
  log(`   conditions: ${cond.inGrid} spots in the pick grid, ${cond.partial} partial, `
    + `${cond.noRecord} with no directions, fullest cell ${cond.fullestCell}`);
  log(`   ${plan.pages.length} pages planned`);
  done(`-> ${path.relative('.', file)}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await compose(regionArg());
}
