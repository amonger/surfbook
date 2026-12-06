#!/usr/bin/env node
// Stage 02 — clean.
// Turn raw records into a typesettable spot model: decoded prose, normalised
// vocabulary, validated coordinates, merged duplicates, and a per-spot audit
// trail of everything that was changed or dropped.
//
// Every decision here is a rule, not a judgement call. Anything needing a human
// opinion (which spots are really in Devon, which names are misspelled) lives in
// the region config, so it is reviewable in one place.

import path from 'node:path';
import {
  loadRegion, readJson, writeJson, stagePath, regionArg, log, step,
} from './lib/io.mjs';
import {
  cleanProse, proseBlocks, excerpt, slugify, titleCaseName, wordCount,
} from './lib/text.mjs';
import { haversineKm, bboxContains, directionToAbbr, directionToDeg } from './lib/geo.mjs';
import * as V from './lib/vocab.mjs';

/** Prose fields worth printing, in the order they read best. */
const PROSE_FIELDS = [
  ['overview', 'overview_description', 'The spot'],
  ['general', 'general_description', 'In the water'],
  ['tips', 'tips_description', 'Local knowledge'],
  ['access', 'access_description', 'Getting there'],
];

/** Boilerplate that community forms produce and which carries no information. */
const JUNK_PROSE = [
  /^(n\/?a|none|nothing|no|yes|\.|-|\?+|test|tbc|xxx+)$/i,
  /^(don'?t know|dunno|no idea|not sure)\.?$/i,
  /^(see above|as above|same)\.?$/i,
];

function isJunkProse(s) {
  const t = s.trim();
  if (t.length < 4) return true;
  return JUNK_PROSE.some((re) => re.test(t));
}

function parseCoord(value, { min, max }) {
  const n = Number.parseFloat(value);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Normalise one scalar enum field, recording unmapped values in the audit.
 * The vocabulary is exhaustive for this dataset, so a miss means the source
 * changed and wants a look — not something to print.
 */
function enumField(raw, field, fn, audit) {
  const { value, unknown } = fn(raw[field]);
  if (unknown) {
    audit.push({ field, action: 'value not in vocabulary, dropped', from: raw[field] });
  }
  return value;
}

/**
 * The edited descriptions, if this region has them.
 *
 * The source records were written piecemeal over years by many hands, and read
 * like it: third person in one entry and first in the next, local slang, asides
 * about who is and is not welcome, a web address, a name. The book wants one
 * voice. So the prose is rewritten once, by hand, and kept in `copy/<id>.json`
 * — a stored artefact that is read like any other input, not something
 * regenerated per build. The facts still come from the source record; only the
 * telling is edited, and every substitution is recorded in the audit.
 */
async function loadCopy(regionId) {
  try {
    const file = await readJson(path.resolve('copy', `${regionId}.json`));
    return file.spots ?? {};
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function cleanSpot(record, region, notes, copy = {}) {
  const audit = [];
  const id = String(record.id);

  // --- identity -------------------------------------------------------------
  const sourceName = String(record.name ?? '').trim();
  const renamed = region.renames?.[id];
  const name = renamed ?? titleCaseName(sourceName);
  if (name !== sourceName) {
    audit.push({
      field: 'name',
      action: renamed ? 'renamed by region config' : 'capitalisation normalised',
      from: sourceName,
      to: name,
    });
  }

  // --- position -------------------------------------------------------------
  const lat = parseCoord(record.lat, { min: -90, max: 90 });
  const lon = parseCoord(record.long, { min: -180, max: 180 });
  // A record with no usable position is not thrown away: everything else it
  // holds — the wave, the bottom, the tide, the description — is still worth
  // reading to anyone who means to surf there. It is cleaned like any other
  // record and listed at the back as a secret spot, simply never mapped.
  //
  // 0,0 is open ocean south of Ghana, and is what an unfilled location form
  // leaves behind. Only the coordinate pair is treated as missing: a single
  // zero is legitimate, and the Greenwich meridian runs through this country.
  const unlocated = record._secret === true
    || lat == null || lon == null
    || (lat === 0 && lon === 0);
  const inBounds = unlocated || !region.bounds ? true : bboxContains(region.bounds, { lat, lon });
  if (!inBounds) {
    notes.outOfBounds.push({ id, name, lat, lon });
    audit.push({ field: 'coords', action: 'outside the region envelope', to: `${lat}, ${lon}` });
  }

  // --- prose ----------------------------------------------------------------
  const prose = {};
  const edited = copy[String(id)] ?? {};
  for (const [key, field, heading] of PROSE_FIELDS) {
    const source = cleanProse(record[field]);
    // An edited passage replaces the source one; an edited passage with no
    // source behind it is still allowed, because a spot can be worth a sentence
    // even where the database holds none.
    // An empty string in the copy file means "drop this passage": some records
    // say the same thing twice under two headings.
    const suppressed = edited[key] === '';
    const text = suppressed ? '' : (edited[key] ? cleanProse(edited[key]) : source);
    if (suppressed && source) {
      audit.push({ field, action: 'description dropped as a duplicate of another passage' });
    } else if (edited[key]) {
      audit.push({
        field,
        action: source ? 'description rewritten for this edition' : 'description written for this edition',
        from: source || undefined,
      });
    }
    if (!text) continue;
    if (isJunkProse(text)) {
      audit.push({ field, action: 'dropped as boilerplate', from: text });
      continue;
    }
    prose[key] = { heading, text, blocks: proseBlocks(text), words: wordCount(text) };
  }
  // Several records paste identical text into more than one field.
  const seen = new Map();
  for (const [key] of PROSE_FIELDS) {
    if (!prose[key]) continue;
    const prior = seen.get(prose[key].text);
    if (prior) {
      audit.push({ field: key, action: `dropped as duplicate of ${prior}` });
      delete prose[key];
    } else {
      seen.set(prose[key].text, key);
    }
  }

  // --- enumerated facts -----------------------------------------------------
  const { values: powerTags, unknown: powerMisses } = V.normaliseList(record.power, V.power);
  if (powerMisses.length) {
    audit.push({ field: 'power', action: 'value not in vocabulary, dropped', from: powerMisses.join(', ') });
  }

  const facts = {
    waveType: enumField(record, 'wave_type', V.waveType, audit),
    waveDirection: enumField(record, 'wave_direction', V.waveDirection, audit),
    quality: enumField(record, 'wave_quality', V.quality, audit),
    experience: enumField(record, 'experience', V.experience, audit),
    bottom: enumField(record, 'spot_bottom', V.bottom, audit),
    frequency: enumField(record, 'frequency', V.frequency, audit),
    tide: enumField(record, 'best_tide', V.tide, audit),
    movement: enumField(record, 'movement', V.movement, audit),
    startsWorkingAt: enumField(record, 'starts_working_at', V.startsWorkingAt, audit),
    holdsUpTo: enumField(record, 'holds_up_to', V.holdsUpTo, audit),
    lengthNormal: enumField(record, 'wave_length_normal', V.waveLength, audit),
    lengthBest: enumField(record, 'wave_length_best', V.waveLength, audit),
    weekCrowd: enumField(record, 'week_crowd', V.crowd, audit),
    weekendCrowd: enumField(record, 'weekend_crowd', V.crowd, audit),
    accessTime: enumField(record, 'spot_access_time', V.accessTime, audit),
    easyToFind: enumField(record, 'easy_to_find', V.easyToFind, audit),
    publicAccess: enumField(record, 'public_access', V.publicAccess, audit),
    specialAccess: enumField(record, 'special_access', V.specialAccess, audit),
    distance: enumField(record, 'distance', V.distance, audit),
    power: powerTags,
    webcam: V.isNullish(record.webcam_url) ? null : String(record.webcam_url).trim(),
  };

  // Ranks and display strings, resolved once so templates stay declarative.
  const ranks = {
    quality: V.quality.rank(record.wave_quality),
    experience: V.experience.rank(record.experience),
    frequency: V.frequency.rank(record.frequency),
    weekCrowd: V.crowd.rank(record.week_crowd),
    weekendCrowd: V.crowd.rank(record.weekend_crowd),
    lengthBest: V.waveLength.rank(record.wave_length_best),
    startsWorkingAt: V.startsWorkingAt.rank(record.starts_working_at),
    holdsUpTo: V.holdsUpTo.rank(record.holds_up_to),
    accessTime: V.accessTime.rank(record.spot_access_time),
  };
  const display = {
    waveType: V.waveType.short(record.wave_type),
    waveDirection: V.waveDirection.short(record.wave_direction),
    frequency: V.frequency.short(record.frequency),
    lengthNormal: V.waveLength.short(record.wave_length_normal),
    lengthBest: V.waveLength.short(record.wave_length_best),
    startsWorkingAt: V.startsWorkingAt.short(record.starts_working_at),
    holdsUpTo: V.holdsUpTo.short(record.holds_up_to),
    accessTime: V.accessTime.short(record.spot_access_time),
  };

  // --- directions -----------------------------------------------------------
  const asDirections = (list, field) => {
    const out = [];
    const bad = [];
    for (const d of list ?? []) {
      if (V.isNullish(d)) continue;
      const deg = directionToDeg(d);
      if (deg == null) { bad.push(d); continue; }
      if (!out.some((x) => x.deg === deg)) out.push({ deg, abbr: directionToAbbr(d) });
    }
    if (bad.length) {
      audit.push({ field, action: 'unparseable direction dropped', from: bad.join(', ') });
    }
    return out.sort((a, b) => a.deg - b.deg);
  };
  const swell = asDirections(record.good_swell_direction, 'good_swell_direction');
  const wind = asDirections(record.good_wind_direction, 'good_wind_direction');

  // --- dangers --------------------------------------------------------------
  const { dangers, dropped: droppedDangers, unknown: unknownDangers } =
    V.filterDangers(record.dangers, { country: region.country ?? 'GB' });
  for (const d of droppedDangers) {
    audit.push({ field: 'dangers', action: `dropped — ${d.reason}`, from: d.value });
  }
  if (unknownDangers.length) {
    audit.push({ field: 'dangers', action: 'value not in vocabulary, dropped', from: unknownDangers.join(', ') });
  }

  // A record the region config supplied rather than the dataset keeps its
  // provenance, so the book can say where it came from.
  if (record._added) {
    // The reference itself stays in the region config, which is where a reader
    // who wants to check the record should look; the book says only that the
    // record came from elsewhere.
    audit.push({
      field: 'record',
      action: 'not in the dataset; transcribed from a separate source',
    });
  }

  const spot = {
    id,
    name,
    sourceName,
    unlocated,
    addedFrom: record._added ?? null,
    slug: slugify(name),
    // Null rather than 0,0 — nothing downstream should be able to plot these.
    lat: unlocated ? null : lat,
    lon: unlocated ? null : lon,
    inBounds,
    subregion: record.geopath?.split('/')[4] ?? null,
    geopath: record.geopath ?? null,
    prose,
    proseWords: Object.values(prose).reduce((n, p) => n + p.words, 0),
    facts,
    ranks,
    display,
    swell,
    wind,
    dangers,
    audit,
    mergedFrom: [],
  };
  spot.standfirst = excerpt(prose.overview?.text || prose.general?.text || '', { maxChars: 210 });
  return { spot };
}

/** Fold absorbed duplicates into the kept record, filling only its gaps. */
function applyMerges(spots, region, notes) {
  const byId = new Map(spots.map((s) => [s.id, s]));
  const removed = new Set();

  for (const group of region.mergeGroups ?? []) {
    const keeper = byId.get(String(group.keep));
    if (!keeper) {
      notes.warnings.push(`mergeGroups: keep id ${group.keep} is not in this region`);
      continue;
    }
    for (const otherId of group.absorb.map(String)) {
      const other = byId.get(otherId);
      if (!other) {
        notes.warnings.push(`mergeGroups: absorb id ${otherId} is not in this region`);
        continue;
      }
      const gapM = Math.round(haversineKm(keeper, other) * 1000);

      for (const [key] of PROSE_FIELDS) {
        if (!keeper.prose[key] && other.prose[key]) {
          keeper.prose[key] = other.prose[key];
          keeper.audit.push({ field: key, action: `prose taken from merged record ${otherId}` });
        }
      }
      for (const group2 of ['facts', 'ranks', 'display']) {
        for (const [k, v] of Object.entries(other[group2])) {
          const existing = keeper[group2][k];
          const empty = existing == null || (Array.isArray(existing) && existing.length === 0);
          if (empty && v != null) keeper[group2][k] = v;
        }
      }
      for (const d of other.swell) if (!keeper.swell.some((x) => x.deg === d.deg)) keeper.swell.push(d);
      for (const d of other.wind) if (!keeper.wind.some((x) => x.deg === d.deg)) keeper.wind.push(d);
      for (const d of other.dangers) if (!keeper.dangers.includes(d)) keeper.dangers.push(d);

      keeper.mergedFrom.push({ id: otherId, name: other.name, gapM });
      keeper.audit.push({
        field: 'record',
        action: `merged duplicate record ${otherId} (${other.name}, ${gapM} m away)`,
      });
      removed.add(otherId);
      notes.merged.push({ keep: keeper.id, absorbed: otherId, gapM, reason: group.reason });
    }
    keeper.swell.sort((a, b) => a.deg - b.deg);
    keeper.wind.sort((a, b) => a.deg - b.deg);
    keeper.proseWords = Object.values(keeper.prose).reduce((n, p) => n + p.words, 0);
    keeper.standfirst = keeper.standfirst
      || excerpt(keeper.prose.overview?.text || keeper.prose.general?.text || '', { maxChars: 210 });
  }
  return spots.filter((s) => !removed.has(s.id));
}

/**
 * Report unconfigured near-duplicates, so a new region surfaces its own
 * Thurlestone/Thurlsestone pair on the first run rather than in print.
 */
function findNearDuplicates(allSpots, thresholdM = 400) {
  // Only spots that have a position can be near each other. Without this every
  // unlocated pair reads as nought metres apart and the report is nonsense.
  const spots = allSpots.filter((s) => s.lat != null && s.lon != null);
  const pairs = [];
  for (let i = 0; i < spots.length; i++) {
    for (let j = i + 1; j < spots.length; j++) {
      const gapM = Math.round(haversineKm(spots[i], spots[j]) * 1000);
      if (gapM <= thresholdM) {
        pairs.push({
          a: { id: spots[i].id, name: spots[i].name },
          b: { id: spots[j].id, name: spots[j].name },
          gapM,
        });
      }
    }
  }
  return pairs.sort((x, y) => x.gapM - y.gapM);
}

export async function clean(regionId) {
  const done = step(`02 clean — ${regionId}`);
  const region = await loadRegion(regionId);
  const copy = await loadCopy(regionId);
  const raw = await readJson(stagePath(regionId, '01-raw'));

  const notes = { outOfBounds: [], merged: [], excluded: [], dropped: [], warnings: [] };
  const excludeIds = new Map((region.exclude ?? []).map((e) => [String(e.id), e.reason]));

  let spots = [];
  for (const record of raw.spots) {
    const id = String(record.id);
    if (excludeIds.has(id)) {
      notes.excluded.push({ id, name: titleCaseName(record.name), reason: excludeIds.get(id) });
      continue;
    }
    const { spot, dropped } = cleanSpot(record, region, notes, copy);
    if (dropped) notes.dropped.push(dropped);
    else spots.push(spot);
  }

  spots = applyMerges(spots, region, notes);

  const ruledOn = [
    ...(region.mergeGroups ?? []).map((g) => [String(g.keep), ...g.absorb.map(String)]),
    ...(region.acknowledgedPairs ?? []).map((p) => p.ids.map(String)),
  ];
  const nearDuplicates = findNearDuplicates(spots)
    .filter((p) => !ruledOn.some((ids) => ids.includes(p.a.id) && ids.includes(p.b.id)));

  // Nearest neighbours within the region, for the "what else is close" panels.
  for (const s of spots) {
    s.neighbours = spots
      .filter((o) => o.id !== s.id)
      .map((o) => ({
        id: o.id, name: o.name, slug: o.slug,
        km: Math.round(haversineKm(s, o) * 10) / 10,
      }))
      .sort((a, b) => a.km - b.km)
      .slice(0, 4);
  }

  // Split the mappable from the unmappable. Everything after this stage works
  // on coordinates — coastline, aspect, photographs, page maps — so a record
  // with no position cannot travel that road. It takes the other one.
  const located = spots.filter((sp) => !sp.unlocated);
  const unlocated = spots.filter((sp) => sp.unlocated);

  const out = {
    regionId,
    cleanedAt: new Date().toISOString(),
    notes: { ...notes, nearDuplicates },
    spots: located,
    unlocated,
  };
  const file = await writeJson(stagePath(regionId, '02-clean'), out);

  log(`   ${located.length} spots kept · ${unlocated.length} unlocated · ${notes.excluded.length} excluded`
    + ` · ${notes.merged.length} merged · ${notes.dropped.length} unusable`);
  for (const u of unlocated) {
    log(`   unlocated ${String(u.id).padEnd(16)} ${u.name} — ${u.proseWords} words, no position`);
  }
  for (const e of notes.excluded) log(`   excluded  ${e.id.padEnd(6)} ${e.name} — ${e.reason}`);
  for (const m of notes.merged) log(`   merged    ${m.absorbed} into ${m.keep} (${m.gapM} m) — ${m.reason}`);
  for (const o of notes.outOfBounds) log(`   ! outside the region envelope: ${o.name} (${o.lat}, ${o.lon})`);
  for (const p of nearDuplicates) {
    log(`   ! unreviewed pair ${p.gapM} m apart: ${p.a.name} (${p.a.id}) / ${p.b.name} (${p.b.id})`);
  }
  for (const w of notes.warnings) log(`   ! ${w}`);

  const auditCount = spots.reduce((n, s) => n + s.audit.length, 0);
  done(`— ${auditCount} field-level corrections -> ${path.relative('.', file)}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await clean(regionArg());
}
