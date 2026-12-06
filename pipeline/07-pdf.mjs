#!/usr/bin/env node
// Stage 07 — PDF.
//
// Runs the rendered HTML through paged.js inside headless Chrome, then prints
// to PDF. paged.js does the work a browser's own print path cannot: real page
// boxes at the trim size, bleed and crop marks, and a chance to inspect the
// paginated result before it is printed.
//
// The page plan in stage 05 says exactly how many pages the book should be, so
// this stage checks the pagination against it. A mismatch means content
// overflowed a page — the one failure mode that silently ruins a designed book.

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import {
  readJson, stagePath, buildPath, regionArg, log, step, exists,
} from './lib/io.mjs';

/** Chrome locations to try, in order, before giving up with instructions. */
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

async function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (await exists(c)) return c;
  }
  throw new Error(
    'no Chrome found. Install Google Chrome, or set CHROME_PATH to a Chromium binary.',
  );
}

export async function pdf(regionId, { keepOpen = false } = {}) {
  const done = step(`07 pdf — ${regionId}`);
  const htmlFile = buildPath(regionId, 'book.html');
  if (!(await exists(htmlFile))) throw new Error(`${htmlFile} not found — run stage 06 first`);

  const plan = await readJson(stagePath(regionId, '05-compose'));
  const expectedPages = plan.plan.length;

  const executablePath = await findChrome();
  log(`   chrome: ${executablePath}`);

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--allow-file-access-from-files', '--font-render-hinting=none'],
  });

  try {
    const page = await browser.newPage();
    const consoleErrors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => consoleErrors.push(String(e)));
    const failedRequests = [];
    page.on('requestfailed', (r) => failedRequests.push(`${r.url().slice(0, 110)} — ${r.failure()?.errorText}`));

    await page.goto(pathToFileURL(htmlFile).href, {
      waitUntil: 'networkidle0',
      timeout: 180000,
    });

    // Fonts must be resolved before paged.js measures anything, or every line
    // break is computed against a fallback face and the layout shifts.
    await page.evaluate(() => document.fonts.ready);

    const polyfill = path.resolve('node_modules/pagedjs/dist/paged.polyfill.min.js');
    await page.addScriptTag({ path: polyfill });

    log('   paginating…');
    const result = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const count = () => document.querySelectorAll('.pagedjs_page').length;

      // paged.js appends pages one at a time, so the mere existence of
      // .pagedjs_pages means it has started, not that it has finished. Wait for
      // the count to stop growing, and separately for the 'rendered' event —
      // whichever lands first still has to pass the stability check.
      let rendered = false;
      window.PagedPolyfill?.on?.('rendered', () => { rendered = true; });

      const deadline = Date.now() + 240000;
      let stable = 0;
      let last = -1;
      while (Date.now() < deadline) {
        await sleep(250);
        const n = count();
        if (n > 0 && n === last) stable++;
        else stable = 0;
        last = n;
        if (n > 0 && (stable >= 8 || (rendered && stable >= 3))) break;
      }
      await sleep(600);

      // Overflow detection.
      //
      // Every sheet sets overflow:hidden so a too-long passage is silently
      // clipped rather than pushing the design apart — which means nothing
      // visibly breaks and the fault reaches print. scrollHeight still reports
      // the true content size through a clip, so each box that is expected to
      // contain its content is measured directly. Multi-column boxes overflow
      // sideways by creating another column, so width is checked too.
      const WATCH = [
        '.sheet', '.standard__body', '.standard__side', '.detail__body',
        '.detail__side', '.gazetteer__grid', '.backmatter__body',
        '.map-page__side', '.intro__stats',
      ];
      const overflow = [];
      const sheets = [...document.querySelectorAll('.pagedjs_page')];
      sheets.forEach((pageEl, i) => {
        for (const sel of WATCH) {
          for (const el of pageEl.querySelectorAll(sel)) {
            const overY = el.scrollHeight - el.clientHeight;
            const overX = el.scrollWidth - el.clientWidth;
            if (overY > 3 || overX > 3) {
              overflow.push({
                page: i + 1,
                selector: sel,
                overY: Math.max(0, overY),
                overX: Math.max(0, overX),
                label: el.closest('.sheet')?.querySelector(
                  '.feature-name, .standard__name, .detail__title, .gazetteer__title, .chapter-title',
                )?.textContent?.trim().slice(0, 28) ?? '',
              });
            }
          }
        }
      });

      return {
        rendered,
        timedOut: Date.now() >= deadline,
        pages: sheets.length,
        overflow,
      };
    });

    log(`   paged.js produced ${result.pages} pages (plan expects ${expectedPages})`);
    if (result.pages !== expectedPages) {
      log(`   ! pagination differs from the plan by ${result.pages - expectedPages} page(s)`);
      log('     — content overflowed a fixed-size page; check the pages listed below');
    }
    for (const o of result.overflow) {
      log(`   ! page ${String(o.page).padStart(2)} ${o.selector.padEnd(18)}`
        + ` overflows${o.overY ? ` ${o.overY}px down` : ''}${o.overX ? ` ${o.overX}px across` : ''}`
        + `${o.label ? `  — ${o.label}` : ''}`);
    }
    if (!result.overflow.length) log('   no overflow: every box contains its content');
    for (const e of consoleErrors.slice(0, 8)) log(`   ! console: ${e.slice(0, 160)}`);
    for (const r of failedRequests.slice(0, 8)) log(`   ! request failed: ${r}`);

    const pdfFile = buildPath(regionId, `${regionId}-surf-book.pdf`);
    await page.pdf({
      path: pdfFile,
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      timeout: 300000,
    });

    const { size } = await fs.stat(pdfFile);
    log(`   ${(size / 1024 / 1024).toFixed(1)} MB`);
    done(`-> ${path.relative('.', pdfFile)}`);
    return { file: pdfFile, pages: result.pages, overflow: result.overflow };
  } finally {
    if (!keepOpen) await browser.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await pdf(regionArg());
}
