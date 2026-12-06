#!/usr/bin/env node
// The pipeline.
//
//   node pipeline/run.mjs <region> [--from N] [--to N] [--only N[,N]] [--list]
//
// Each stage reads the previous stage's JSON from data/<region>/ and writes its
// own, so any stage can be re-run alone while you work on it. Everything
// fetched from the network is cached in .cache/, which makes every run after
// the first one offline and fast.
//
//   01 extract   pull the region's spots out of the global dataset
//   02 clean     decode prose, normalise vocabulary, merge duplicates
//   03 enrich    coastline, aspect, nearby places, area notes
//   04 imagery   find, score, download and prepare photographs
//   05 compose   score spots, assign tiers, build the page plan
//   06 render    write the book as HTML with inline SVG maps
//   07 pdf       paginate with paged.js and print to PDF

import { loadRegion, regionArg, log } from './lib/io.mjs';
import { extract } from './01-extract.mjs';
import { clean } from './02-clean.mjs';
import { enrich } from './03-enrich.mjs';
import { imagery } from './04-imagery.mjs';
import { compose } from './05-compose.mjs';
import { render } from './06-render.mjs';
import { pdf } from './07-pdf.mjs';

const STAGES = [
  { n: 1, id: 'extract', run: extract, note: 'filter the global dataset' },
  { n: 2, id: 'clean', run: clean, note: 'normalise records and prose' },
  { n: 3, id: 'enrich', run: enrich, note: 'coastline, aspect, area notes (network)' },
  { n: 4, id: 'imagery', run: imagery, note: 'photographs from Wikimedia Commons (network)' },
  { n: 5, id: 'compose', run: compose, note: 'scoring, tiers and the page plan' },
  { n: 6, id: 'render', run: render, note: 'HTML and SVG' },
  { n: 7, id: 'pdf', run: pdf, note: 'paged.js and PDF' },
];

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const [key, inline] = a.slice(2).split('=');
    flags[key] = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return flags;
}

function selectStages(flags) {
  if (flags.only) {
    const wanted = String(flags.only).split(',').map((x) => x.trim());
    return STAGES.filter((s) => wanted.includes(String(s.n)) || wanted.includes(s.id));
  }
  const from = flags.from ? Number(flags.from) : 1;
  const to = flags.to ? Number(flags.to) : STAGES.length;
  return STAGES.filter((s) => s.n >= from && s.n <= to);
}

export async function run(regionId, flags = {}) {
  const region = await loadRegion(regionId);
  const stages = selectStages(flags);

  log(`\n${region.title} — ${region.series}`);
  log(`${stages.length} of ${STAGES.length} stages: ${stages.map((s) => s.id).join(' → ')}`);

  const started = Date.now();
  const results = {};
  for (const stage of stages) {
    try {
      results[stage.id] = await stage.run(regionId);
    } catch (err) {
      log(`\n✗ stage ${stage.n} (${stage.id}) failed:\n  ${err.message}`);
      if (stage.n > 1) {
        log(`  Earlier stages are unaffected; resume with --from ${stage.n} once fixed.`);
      }
      process.exitCode = 1;
      return results;
    }
  }

  const mins = ((Date.now() - started) / 1000 / 60).toFixed(1);
  log(`\n✓ ${region.title} built in ${mins} min`);
  const pdfResult = results.pdf;
  if (pdfResult) {
    log(`  ${pdfResult.pages} pages · ${pdfResult.overflow.length} layout warnings`);
    log(`  build/${regionId}/${regionId}-surf-book.pdf`);
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.list) {
    log('stages:');
    for (const s of STAGES) log(`  ${s.n}  ${s.id.padEnd(9)} ${s.note}`);
  } else {
    await run(regionArg(), flags);
  }
}
