#!/usr/bin/env node
// Stage 01 — extract.
//
// Pull the region's spots out of the 12 MB global dataset by geopath prefix,
// then add any the dataset is missing. No interpretation happens here; this is
// a deterministic filter so the big file only has to be parsed once per build.
//
// `additionalSpots` exists because finaldata.json is one snapshot of a
// community site, and it has gaps: breaks that were on Wannasurf but are not in
// this export. A spot added that way carries the source it came from all the
// way to the book's data-notes page, so a reader can tell which records came
// from the dataset and which were transcribed from somewhere else.

import path from 'node:path';
import { loadRegion, readJson, writeJson, stagePath, regionArg, log, step } from './lib/io.mjs';

const SOURCE = process.env.SURFBOOK_SOURCE
  || path.resolve('surf-server/finaldata.json');

/** Fields an added record must carry before it can be laid out at all. */
const REQUIRED = ['id', 'name', 'geopath', 'lat', 'long'];

/**
 * A secret spot needs no position — that is what makes it one — but it still
 * needs a name and a geopath, because the geopath is what files it under the
 * right chapter.
 */
const REQUIRED_SECRET = ['name', 'geopath'];

/**
 * Validate a hand-added record and normalise it into the shape the rest of the
 * pipeline expects. Returns `{ spot }` or `{ problem }` — never a half-record,
 * because a spot with no coordinates cannot be mapped, ordered along the coast,
 * or given a locale map, and would fail silently much later.
 */
function prepareAdditional(entry, region, { secret = false } = {}) {
  const required = secret ? REQUIRED_SECRET : REQUIRED;
  const missing = required.filter((f) => entry[f] == null || entry[f] === '');
  if (missing.length) {
    return { problem: `${entry.name ?? entry.id ?? 'unnamed entry'}: missing ${missing.join(', ')}` };
  }
  const prefixes = region.source.geopathPrefixes;
  if (!prefixes.some((p) => String(entry.geopath).startsWith(p))) {
    return {
      problem: `${entry.name}: geopath "${entry.geopath}" is outside this region's prefixes`,
    };
  }
  const { source, ...record } = entry;
  return {
    spot: {
      // The dataset's own field shape, so stage 02 needs no special case.
      status: 'ONLINE',
      active: '1',
      alias: record.name,
      access_description: '',
      tips_description: '',
      overview_description: '',
      general_description: '',
      webcam_url: '',
      power: [],
      good_swell_direction: [],
      good_wind_direction: [],
      dangers: [],
      ...record,
      // Provenance travels with the record to the printed page.
      _added: source ?? { note: 'added by region config; no source recorded' },
      ...(secret ? { _secret: true } : {}),
    },
  };
}

export async function extract(regionId) {
  const done = step(`01 extract — ${regionId}`);
  const region = await loadRegion(regionId);
  const all = await readJson(SOURCE);
  log(`   source: ${path.relative('.', SOURCE)} (${all.length} spots worldwide)`);

  const prefixes = region.source.geopathPrefixes;
  const matched = all.filter((s) =>
    typeof s.geopath === 'string' && prefixes.some((p) => s.geopath.startsWith(p)),
  );

  // Spots the snapshot is missing, supplied by the region config.
  const added = [];
  const problems = [];
  const existingIds = new Set(matched.map((s) => String(s.id)));
  for (const entry of region.additionalSpots ?? []) {
    if (existingIds.has(String(entry.id))) {
      problems.push(`${entry.name}: id ${entry.id} already exists in the dataset`);
      continue;
    }
    const { spot, problem } = prepareAdditional(entry, region);
    if (problem) problems.push(problem);
    else {
      added.push(spot);
      existingIds.add(String(spot.id));
    }
  }

  // Spots named by the region config with no position. They are records like
  // any other and get cleaned like any other; they simply cannot be mapped.
  const secret = [];
  let secretSeq = 0;
  for (const entry of region.secretSpots ?? []) {
    const withId = { id: entry.id ?? `secret-${++secretSeq}`, ...entry };
    const { spot, problem } = prepareAdditional(withId, region, { secret: true });
    if (problem) problems.push(problem);
    else secret.push(spot);
  }

  const spots = [...matched, ...added, ...secret];

  const byPrefix = {};
  for (const p of prefixes) {
    byPrefix[p] = spots.filter((s) => s.geopath.startsWith(p)).length;
    if (byPrefix[p] === 0) log(`   ! no spots matched prefix ${p}`);
  }
  for (const [p, n] of Object.entries(byPrefix)) log(`   ${String(n).padStart(4)}  ${p}`);

  for (const a of added) {
    log(`   + added ${a.name} — not in the dataset; from ${a._added.url ?? a._added.note}`);
  }
  if (secret.length) log(`   + ${secret.length} named with no position — they become secret spots`);
  for (const p of problems) log(`   ! additionalSpots — ${p}; not included`);

  const out = {
    regionId,
    extractedAt: new Date().toISOString(),
    source: path.relative('.', SOURCE),
    sourceCount: all.length,
    counts: byPrefix,
    addedCount: added.length,
    secretCount: secret.length,
    additionalProblems: problems,
    spots,
  };
  const file = await writeJson(stagePath(regionId, '01-raw'), out);
  done(`— ${spots.length} spots (${matched.length} from the dataset, ${added.length} added,`
    + ` ${secret.length} unlocated) -> ${path.relative('.', file)}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await extract(regionArg());
}
