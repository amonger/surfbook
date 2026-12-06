#!/usr/bin/env node
// Stage 06 — render.
//
// Walks the page plan from stage 05 and writes the book as a single HTML
// document, with every map and diagram inlined as SVG. The output is both the
// input to the PDF stage and a readable artefact in its own right.

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  loadRegion, readJson, writeJson, stagePath, buildPath, regionArg, log, step, ensureDir,
} from './lib/io.mjs';
import { escapeHtml } from './lib/text.mjs';
import { TEMPLATES } from '../templates/book.mjs';

/**
 * Hands each image out once. Chapter openers and the cover have already claimed
 * their frames in stage 05; this keeps the same photograph from appearing twice
 * in a book where a spot may have four and its neighbour none.
 */
function makeImageBroker(composed) {
  const claimed = new Set();
  if (composed.cover) claimed.add(composed.cover.image.files.hero.src);
  for (const ch of composed.chapters) {
    if (ch.opener) claimed.add(ch.opener.image.files.hero.src);
  }
  const assigned = new Map();

  return {
    claimed,
    /** The best unclaimed image for a spot, falling back to its best overall. */
    plateFor(spot) {
      if (assigned.has(spot.id)) return assigned.get(spot.id);
      const free = spot.images.find((i) => !claimed.has(i.files.hero.src));
      const chosen = free ?? spot.images[0] ?? null;
      if (chosen) claimed.add(chosen.files.hero.src);
      assigned.set(spot.id, chosen);
      return chosen;
    },
  };
}

export async function render(regionId) {
  const done = step(`06 render — ${regionId}`);
  const composed = await readJson(stagePath(regionId, '05-compose'));
  const raw = await readJson(stagePath(regionId, '01-raw'));
  const clean = await readJson(stagePath(regionId, '02-clean'));
  const outDir = await ensureDir(buildPath(regionId));

  // Unlocated spots are looked up the same way as any other; they simply
  // never appear on a map.
  const byId = new Map([...composed.spots, ...(composed.unlocated ?? [])].map((s) => [s.id, s]));
  const chapterById = new Map(composed.chapters.map((c) => [c.id, c]));
  const broker = makeImageBroker(composed);

  // Page numbers are needed by the contents page, which is itself page 4, so
  // the plan is walked once to build the index before any page is rendered.
  const pageOf = new Map();
  for (const page of composed.plan) {
    if (page.spot && !pageOf.has(page.spot)) pageOf.set(page.spot, page.index);
    for (const id of page.spots ?? []) if (!pageOf.has(id)) pageOf.set(id, page.index);
  }

  const ctx = {
    ...composed,
    byId,
    chapterById,
    pageOf,
    usedImages: broker.claimed,
    plateFor: broker.plateFor,
    sourceCount: raw.sourceCount,
    excluded: clean.notes.excluded,
    added: composed.spots.filter((s) => s.addedFrom),
    pageCount: composed.plan.length,
    generatedAt: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
  };

  const sections = [];
  const missing = [];
  for (const page of composed.plan) {
    const template = TEMPLATES[page.type];
    if (!template) {
      missing.push(page.type);
      sections.push(`<section class="sheet"><!-- no template for ${escapeHtml(page.type)} --></section>`);
      continue;
    }
    ctx.pageNumber = page.index;
    sections.push(template(ctx, page));
  }

  const css = await fs.readFile(path.resolve('styles/book.css'), 'utf8');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(composed.region.title)} — ${escapeHtml(composed.region.series)}</title>
<style>
${css}
</style>
</head>
<body>
${sections.join('\n')}
</body>
</html>
`;

  const file = path.join(outDir, 'book.html');
  await fs.writeFile(file, html);
  await writeJson(stagePath(regionId, '06-render'), {
    regionId,
    renderedAt: new Date().toISOString(),
    pages: composed.plan.length,
    pageOf: Object.fromEntries(pageOf),
    imagesUsed: broker.claimed.size,
  });

  if (missing.length) log(`   ! no template for page types: ${[...new Set(missing)].join(', ')}`);
  log(`   ${composed.plan.length} pages, ${broker.claimed.size} photographs placed`);
  log(`   ${(html.length / 1024).toFixed(0)} KB of HTML`);
  done(`-> ${path.relative('.', file)}`);
  return { file, html };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await render(regionArg());
}
