// Page templates.
//
// One function per page type in the plan. They take prepared data and return
// HTML; no page here fetches, computes or decides anything, so the look of the
// book can be changed without touching the pipeline, and a page's content is
// always exactly what stage 05 planned.

import { escapeHtml, excerpt } from '../pipeline/lib/text.mjs';
import { coastMap, compassRose, tideBar, sizeBar, barChart } from '../pipeline/lib/svg.mjs';
import { bboxAround } from '../pipeline/lib/geo.mjs';

const esc = escapeHtml;

/** Drop empty values so a panel never prints a dangling label. */
const rows = (pairs) => pairs
  .filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
  .map(([k, v, strong]) =>
    `<div class="panel__row"><span class="panel__key">${esc(k)}</span>`
    + `<span class="panel__val${strong ? ' panel__val--strong' : ''}">${esc(v)}</span></div>`)
  .join('');

const tags = (list, kind = '') => (list ?? [])
  .map((t) => `<span class="tag${kind}">${esc(t)}</span>`).join('');

// --- Fitting ----------------------------------------------------------------
// These pages are fixed-size, so content that does not fit is clipped rather
// than reflowed. Both the side column and the body copy are therefore built to
// a measured budget instead of being poured in and hoped for: each side block
// declares what it costs in millimetres, and prose is trimmed on a sentence
// boundary to the number of characters the column can actually hold.
//
// The budgets below come from the page geometry in styles/book.css. The PDF
// stage re-measures the result in the browser and reports anything that still
// overflows, so these numbers are checked rather than trusted.

const BUDGET = {
  detailSideMm: 120,
  standardSideMm: 113,
  detailBodyChars: 1750,
  standardBodyChars: 1320,
  gapMm: 4,
};

/* Measured block heights, in millimetres, taken from the rendered page rather
   than derived from the stylesheet — padding, leading and tag wrapping make
   the arithmetic answer about half the truth. */
const COST = {
  panelTitleMm: 7,
  panelRowMm: 6.1,
  tagRowMm: 6.5,
  localeMapMm: 38,
  roseMm: 46.8,
  roseNoteLineMm: 5.6,
  roseNoteCharsPerLine: 40,
  tideTitleMm: 4,
  tideBarMm: 11,
  areaMm: 34,
};

/**
 * Take side-column blocks in priority order and keep those that fit.
 * Each block is `{ mm, html }`; anything that would overflow is dropped, so a
 * spot with an unusually full record loses its least important panel rather
 * than having its compass rose sliced in half by the page edge.
 */
function fitBlocks(blocks, budgetMm) {
  const kept = [];
  let used = 0;
  for (const b of blocks) {
    if (!b || !b.html) continue;
    const cost = b.mm + (kept.length ? BUDGET.gapMm : 0);
    if (used + cost > budgetMm) continue;
    used += cost;
    kept.push(b);
  }
  return kept.map((b) => b.html).join('');
}

/** Trim prose to a character budget, cutting at the last sentence that fits. */
function fitProse(prose, keys, budgetChars) {
  const out = [];
  let used = 0;
  for (const key of keys) {
    const section = prose[key];
    if (!section) continue;
    const headingCost = 40;
    if (used + headingCost >= budgetChars) break;
    used += headingCost;

    const blocks = [];
    for (const block of section.blocks) {
      if (used + block.length <= budgetChars) {
        blocks.push(block);
        used += block.length;
        continue;
      }
      // Partial paragraph: keep whole sentences only.
      const room = budgetChars - used;
      if (room > 160) {
        const sentences = block.split(/(?<=[.!?\u2026])\s+/);
        let partial = '';
        for (const sentence of sentences) {
          if (partial.length + sentence.length > room) break;
          partial += (partial ? ' ' : '') + sentence;
        }
        if (partial.length > 120) {
          blocks.push(`${partial} \u2026`);
          used += partial.length;
        }
      }
      break;
    }
    if (blocks.length) {
      out.push(`<h4>${esc(section.heading)}</h4>${blocks.map((b) => `<p>${esc(b)}</p>`).join('')}`);
    }
    if (used >= budgetChars) break;
  }
  return out.join('');
}

/** "2.4 km SE of Croyde, facing WNW" — the one-line locator under a title. */
function whereLine(spot) {
  const bits = [];
  const s = spot.area?.settlement;
  if (s) bits.push(`${s.km < 0.6 ? 'At' : `${s.km} km ${s.bearing} of`} ${s.title}`);
  if (spot.aspect) bits.push(`Faces ${spot.aspect.facing}${spot.aspect.confident ? '' : ' (approx.)'}`);
  if (spot.facts.waveType) bits.push(spot.facts.waveType);
  return bits.join(' · ');
}

function folio(index, side = 'right') {
  if (index <= 3) return '';
  return `<div class="folio folio--outer-${side}">${index}</div>`;
}

function runhead(text, side = 'right') {
  return text ? `<div class="runhead runhead--${side}">${esc(text)}</div>` : '';
}

/** The credit line every licensed photograph must carry. */
function credit(image, dark = false) {
  if (!image) return '';
  const caption = image.caption && image.caption.length < 170 ? `${esc(image.caption)} — ` : '';
  return `<div class="plate-caption${dark ? ' plate-caption--dark' : ''}">`
    + `${caption}${esc(image.attribution.line)}</div>`;
}

function proseSection(prose, keys) {
  return keys
    .filter((k) => prose[k])
    .map((k) => `<h4>${esc(prose[k].heading)}</h4>`
      + prose[k].blocks.map((b) => `<p>${esc(b)}</p>`).join(''))
    .join('');
}

// --- Data panel and diagrams -------------------------------------------------

/**
 * The full record, and a short version for pages that cannot afford it.
 * A standard page has room for about seven rows beside its compass rose, so
 * the short form keeps the facts a reader actually navigates by.
 */
function panelFields(spot, compact) {
  const f = spot.facts;
  const d = spot.display;
  const full = [
    ['Type', f.waveType, true],
    ['Breaks', f.waveDirection],
    ['Rated', f.quality, true],
    ['Bottom', f.bottom],
    ['Suits', f.experience],
    ['Consistency', f.frequency],
    ['Ride', d.lengthBest],
    ['Tide', f.tide],
    ['Movement', f.movement],
    ['Works from', d.startsWorkingAt],
    ['Holds', d.holdsUpTo],
    ['Weekday', f.weekCrowd],
    ['Weekend', f.weekendCrowd],
    ['Access', d.accessTime],
    ['Finding it', f.easyToFind],
  ];
  const short = [
    ['Type', f.waveType, true],
    ['Rated', f.quality, true],
    ['Bottom', f.bottom],
    ['Suits', f.experience],
    ['Tide', f.tide],
    ['Access', d.accessTime],
  ];
  return (compact ? short : full).filter(([, v]) => v != null && v !== '');
}

/**
 * How many lines a row of tags wraps to.
 * Counting tags is not enough — "Rips and undertow" is three times the width of
 * "Rocks", and it is the long ones that push a compass rose off the page.
 */
function tagRows(list, columnMm) {
  if (!list?.length) return 0;
  const widthMm = list.reduce((w, t) => w + t.length * 1.15 + 4.5, 0);
  return Math.max(1, Math.ceil(widthMm / columnMm));
}

function dataPanelMm(spot, { compact = false, columns = 1, columnMm = 58 } = {}) {
  const n = panelFields(spot, compact).length;
  const lines = (compact ? 0 : tagRows(spot.facts.power, columnMm))
    + tagRows(spot.dangers, columnMm);
  return COST.panelTitleMm
    + Math.ceil(n / columns) * COST.panelRowMm
    + lines * COST.tagRowMm;
}

function dataPanel(spot, { title = 'The record', compact = false, wide = false } = {}) {
  const f = spot.facts;
  return `<div class="panel${wide ? ' panel--wide' : ''}">
    <div class="panel__title">${esc(title)}</div>
    <div class="panel__rows">${rows(panelFields(spot, compact))}</div>
    ${!compact && f.power.length ? `<div class="tags">${tags(f.power)}</div>` : ''}
    ${spot.dangers.length ? `<div class="tags">${tags(spot.dangers, ' tag--danger')}</div>` : ''}
  </div>`;
}

/** Height of a rose block including however many lines its note runs to. */
function roseMm(spot) {
  if (!spot.aspect && !spot.swell.length) return 0;
  const note = spot.exposure?.note;
  const lines = note ? Math.ceil(note.length / COST.roseNoteCharsPerLine) : 0;
  return COST.roseMm + lines * COST.roseNoteLineMm;
}

function roseBlock(spot, size = 150) {
  if (!spot.aspect && !spot.swell.length) return '';
  const trust = spot.exposure?.trustSwell ?? true;
  const note = spot.exposure?.note;
  return `<div class="diagram">
    <div class="diagram__title">Aspect, swell and wind</div>
    ${compassRose({
      size,
      facingDeg: spot.aspect?.facingDeg ?? null,
      swell: spot.swell,
      wind: spot.wind,
      trustSwell: trust,
    })}
    ${note ? `<p class="diagram__note">${esc(note)}</p>` : ''}
  </div>`;
}

function tideBlock(spot) {
  if (!spot.facts.tide && !spot.facts.startsWorkingAt) return '';
  return `<div class="diagram">
    <div class="diagram__title">Tide and size window</div>
    ${spot.facts.tide ? tideBar({ tide: spot.facts.tide, movement: spot.facts.movement }) : ''}
    ${spot.facts.startsWorkingAt
      ? sizeBar({
        startRank: spot.ranks.startsWorkingAt,
        holdRank: spot.ranks.holdsUpTo,
        startLabel: spot.display.startsWorkingAt,
        holdLabel: spot.display.holdsUpTo,
      })
      : ''}
  </div>`;
}

function localeMap(spot, ctx, { spanKm = 5, width = 420, height = 311 } = {}) {
  const bbox = bboxAround(spot, spanKm);
  const nearby = ctx.spots
    .filter((s) => Math.abs(s.lat - spot.lat) < 0.07 && Math.abs(s.lon - spot.lon) < 0.11);
  const places = ctx.places
    .filter((p) => ['town', 'village', 'city'].includes(p.kind))
    .filter((p) => Math.abs(p.lat - spot.lat) < 0.07 && Math.abs(p.lon - spot.lon) < 0.11)
    .slice(0, 10);
  return `<div class="locale-map">${coastMap({
    bbox,
    coastline: ctx.coastline,
    islands: ctx.islands,
    places,
    spots: nearby.map((s) => ({
      lat: s.lat, lon: s.lon,
      label: s.name,
      highlight: s.id === spot.id,
    })),
    width,
    height,
    style: 'locale',
  })}</div>`;
}

function areaBlock(spot) {
  const a = spot.area?.feature ?? spot.area?.settlement;
  if (!a) return '';
  const meta = spot.area.feature
    ? 'The place itself'
    : `${a.kind ?? 'Nearby'}${a.population ? ` · pop. ${a.population.toLocaleString('en-GB')}` : ''}`;
  return `<div class="area">
    <div class="area__title">${esc(a.title)}</div>
    <div class="area__meta">${esc(meta)}</div>
    <div class="area__text">${esc(a.note)}</div>
  </div>`;
}

function amenityLine(spot) {
  const c = spot.amenities?.counts ?? {};
  const order = ['Car park', 'Toilets', 'Café', 'Pub', 'Campsite', 'Caravan site', 'Surf shop', 'Lifeguard', 'Lifeboat station'];
  const bits = order.filter((k) => c[k]).map((k) => `${k}${c[k] > 1 ? ` ×${c[k]}` : ''}`);
  if (!bits.length) return '';
  return `<div class="panel">
    <div class="panel__title">Within ${spot.amenities.radiusKm} km</div>
    <div class="tags">${tags(bits)}</div>
  </div>`;
}

// --- Pages -------------------------------------------------------------------

export function cover(ctx) {
  const { region, cover: c } = ctx;
  return `<section class="sheet sheet--dark">
    ${c ? `<img class="bleed bleed--top" src="${esc(c.image.files.hero.src)}" alt="">` : ''}
    <div class="scrim"></div>
    <div class="cover-type">
      <div class="cover-series">${esc(region.series)}</div>
      <h1 class="cover-title">${esc(region.title)}</h1>
      <div class="cover-sub">${esc(region.subtitle)}</div>
    </div>
    ${credit(c?.image)}
  </section>`;
}

export function halfTitle(ctx) {
  return `<section class="sheet sheet--pad">
    <div class="halftitle"><div class="halftitle-word">${esc(ctx.region.title)}</div></div>
  </section>`;
}

export function title(ctx) {
  const { region, stats } = ctx;
  return `<section class="sheet sheet--pad">
    <div class="title-grid">
      <div class="title-main">
        <div class="label">${esc(region.series)}</div>
        <hr class="rule rule--heavy title-rule">
        <h1 class="title-word">${esc(region.title)}</h1>
        <div class="title-sub">${esc(region.subtitle)}</div>
        <div class="title-meta">
          ${stats.spots} spots · ${stats.chapters} coasts · ${stats.photographs} photographs<br>
          ${esc(region.edition)}
        </div>
      </div>
      <div>
        <div class="label">About this volume</div>
        <hr class="rule" style="margin:2mm 0 3mm">
        <p style="font-size:8.6pt;line-height:1.56;color:var(--ink-soft)">
          Every spot in this book is a real entry in a surfers' database built up over two
          decades. The descriptions are theirs. What has been added is the measuring:
          the direction each break faces, worked out from the shape of the coastline;
          what lies within walking distance; and what the place is, beyond the wave.
        </p>
      </div>
    </div>
  </section>`;
}

export function contents(ctx) {
  const chapters = ctx.chapters.map((ch) => {
    const lines = ch.spots.map((id) => {
      const s = ctx.byId.get(id);
      return `<div class="toc-line">
        <span class="toc-line__name">${esc(s.name)}</span>
        <span class="toc-line__dots"></span>
        <span class="toc-line__tier">${s.tier === 'feature' ? 'Spread' : s.tier === 'standard' ? 'Page' : 'Gazetteer'}</span>
        <span class="toc-line__page">${ctx.pageOf.get(s.id) ?? ''}</span>
      </div>`;
    }).join('');
    return `<div class="toc-chapter">
      <div class="toc-chapter-title">${esc(ch.title)}</div>
      <div class="toc-chapter-sub">${esc(ch.subtitle)}</div>
      ${lines}
    </div>`;
  }).join('');

  // The back matter was previously unlisted, which made the secret-spots page
  // findable only by accident.
  const backLines = [
    ['secret-spots', 'Secret spots', 'List'],
    ['data-notes', 'Notes on the data', 'Notes'],
    ['credits', 'Photographs', 'Credits'],
  ].map(([type, label, kind]) => {
    const page = (ctx.plan ?? []).find((pg) => pg.type === type);
    if (!page) return '';
    return `<div class="toc-line">
      <span class="toc-line__name">${esc(label)}</span>
      <span class="toc-line__dots"></span>
      <span class="toc-line__tier">${esc(kind)}</span>
      <span class="toc-line__page">${page.index}</span>
    </div>`;
  }).join('');

  const back = backLines
    ? `<div class="toc-chapter">
        <div class="toc-chapter-title">At the back</div>
        <div class="toc-chapter-sub">What could not be mapped, and where it all came from</div>
        ${backLines}
      </div>`
    : '';

  // The conditions lookup is the one page a reader comes back to before every
  // session, so it gets a line of its own above the chapters.
  const lookup = (ctx.plan ?? []).find((pg) => pg.type === 'conditions-grid');
  const lookupLine = lookup
    ? `<div class="toc-line toc-line--lookup">
        <span class="toc-line__name">Where to go today: swell and wind, spot by spot</span>
        <span class="toc-line__dots"></span>
        <span class="toc-line__tier">Lookup</span>
        <span class="toc-line__page">${lookup.index}</span>
      </div>`
    : '';

  return `<section class="sheet sheet--pad">
    ${runhead(ctx.region.title)}
    <div class="label">Contents</div>
    <hr class="rule rule--heavy" style="margin:2mm 0 0">
    ${lookupLine}
    <div class="contents-grid">${chapters}${back}</div>
    ${folio(ctx.pageNumber)}
  </section>`;
}

export function regionIntro(ctx) {
  const { stats, region } = ctx;
  const stat = (num, label) => `<div class="stat"><div class="stat__num">${num}</div><div class="stat__label">${esc(label)}</div></div>`;
  return `<section class="sheet sheet--pad">
    ${runhead(region.title)}
    <div class="intro">
      <div class="intro__lead">
        <div class="label">The region</div>
        <hr class="rule rule--heavy" style="margin:2mm 0 5mm">
        <span class="big">${esc(region.title)} has two coasts that could hardly be less alike, and that is
        the whole of its appeal: when one is unsurfable, the other is often at its best.</span>
        <p class="drop">${esc(region.chapters[0].intro.split('. ').slice(0, 3).join('. '))}.</p>
        <p>${esc(region.chapters[1].intro.split('. ').slice(0, 3).join('. '))}.</p>
      </div>
      <div>
        <div class="intro__stats">
          ${stat(stats.spots, 'spots recorded')}
          ${stat(stats.photographs, 'photographs')}
          ${stat(stats.waveTypes[0]?.count ?? 0, `${stats.waveTypes[0]?.label ?? ''}s`)}
          ${stat(`${stats.coastKmByChapter.reduce((a, b) => a + b, 0)}`, 'km between spots')}
        </div>
        <div class="charts">
          <div class="diagram">
            <div class="diagram__title">What breaks here</div>
            ${barChart({ rows: stats.waveTypes })}
          </div>
          <div class="diagram">
            <div class="diagram__title">Which way they face</div>
            ${barChart({ rows: stats.facing })}
          </div>
          <div class="diagram">
            <div class="diagram__title">How they are rated</div>
            ${barChart({ rows: stats.quality })}
          </div>
        </div>
      </div>
    </div>
    ${folio(ctx.pageNumber)}
  </section>`;
}

export function chapterOpener(ctx, page) {
  const ch = ctx.chapterById.get(page.chapter);
  const n = ctx.chapters.indexOf(ch) + 1;
  const img = ch.opener?.image;
  return `<section class="sheet sheet--dark">
    ${img ? `<img class="bleed" src="${esc(img.files.hero.src)}" alt="">` : ''}
    <div class="scrim scrim--left"></div>
    <div class="chapter-type">
      <div class="chapter-number">Part ${n}</div>
      <h2 class="chapter-title">${esc(ch.title)}</h2>
      <div class="chapter-sub">${esc(ch.subtitle)}</div>
      <p class="chapter-epigraph">${esc(ch.epigraph)}</p>
    </div>
    ${credit(img)}
  </section>`;
}

export function chapterMap(ctx, page) {
  const ch = ctx.chapterById.get(page.chapter);
  const spots = ch.spots.map((id) => ctx.byId.get(id));
  const places = ctx.places
    .filter((p) => ['town', 'city'].includes(p.kind))
    .filter((p) => p.lat <= ch.bbox.north && p.lat >= ch.bbox.south
      && p.lon <= ch.bbox.east && p.lon >= ch.bbox.west)
    .sort((a, b) => (b.population ?? 0) - (a.population ?? 0))
    .slice(0, 12);

  const key = spots.map((s, i) => `<div class="map-key__row">
      <span class="map-key__num">${i + 1}</span>
      <span>${esc(s.name)}</span>
    </div>`).join('');

  // Facts the map cannot show, pulled from the spots on it.
  const facing = {};
  for (const s of spots) if (s.aspect) facing[s.aspect.facing] = (facing[s.aspect.facing] ?? 0) + 1;
  const facingRows = Object.entries(facing)
    .sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([label, count]) => ({ label, count }));

  return `<section class="sheet sheet--pad">
    ${runhead(ch.title)}
    <div class="map-page">
      <div class="map-page__map">${coastMap({
        bbox: ch.bbox,
        coastline: ctx.coastline,
        islands: ctx.islands,
        places,
        spots: spots.map((s, i) => ({ lat: s.lat, lon: s.lon, label: String(i + 1), highlight: false })),
        width: 940,
        height: 440,
        style: 'chapter',
      })}</div>
      <div class="map-page__side">
        <div>
          <div class="label">${esc(ch.title)}</div>
          <hr class="rule rule--heavy" style="margin:2mm 0 0">
          <p class="map-intro">${esc(ch.intro)}</p>
        </div>
        <div class="map-key">
          <div class="panel__title">The spots, east to west</div>
          <div class="map-key__cols">${key}</div>
        </div>
        <div class="diagram">
          <div class="diagram__title">Which way this coast faces</div>
          ${barChart({ rows: facingRows, width: 300, rowHeight: 16, labelWidth: 46 })}
        </div>
      </div>
    </div>
    ${folio(ctx.pageNumber)}
  </section>`;
}

export function featurePlate(ctx, page) {
  const spot = ctx.byId.get(page.spot);
  const img = ctx.plateFor(spot);
  return `<section class="sheet sheet--dark">
    ${img ? `<img class="bleed" src="${esc(img.files.hero.src)}" alt="">` : ''}
    <div class="scrim"></div>
    <div class="feature-plate__type">
      <div class="feature-eyebrow">${esc(ctx.chapterById.get(page.chapter).title)}</div>
      <h2 class="feature-name">${esc(spot.name)}</h2>
      ${spot.standfirst ? `<p class="feature-standfirst">${esc(spot.standfirst)}</p>` : ''}
    </div>
    ${credit(img)}
    ${folio(ctx.pageNumber, 'left')}
  </section>`;
}

export function featureDetail(ctx, page) {
  const spot = ctx.byId.get(page.spot);

  // The side column is built to a budget: the locale map and the record are
  // always worth the space, the diagrams next, and anything that will not fit
  // is dropped rather than clipped. The area note and the amenity list read
  // perfectly well inside the text column, so they go there instead.
  const side = fitBlocks([
    { mm: COST.localeMapMm, html: localeMap(spot, ctx, { width: 420, height: 311 }) },
    { mm: roseMm(spot), html: roseBlock(spot, 150) },
    {
      mm: COST.tideTitleMm + (spot.facts.tide ? COST.tideBarMm : 0)
        + (spot.facts.startsWorkingAt ? COST.tideBarMm : 0),
      html: tideBlock(spot),
    },
    { mm: COST.areaMm, html: areaBlock(spot) },
  ], BUDGET.detailSideMm);

  // Whatever the side column could not take goes into the text, where it reads
  // as part of the piece rather than as a leftover.
  const areaInBody = side.includes('class="area"') ? '' : areaBlock(spot);
  const body = fitProse(spot.prose, ['overview', 'general', 'tips', 'access'],
    BUDGET.detailBodyChars - (areaInBody ? 420 : 0));

  return `<section class="sheet sheet--pad">
    ${runhead(spot.name)}
    <div class="detail">
      <div class="detail__head">
        <div class="detail__title">${esc(spot.name)}</div>
        <div class="detail__where">${esc(whereLine(spot))}</div>
        <hr class="rule rule--heavy" style="margin:3mm 0 0">
      </div>
      <div class="detail__body">
        ${body}
        ${areaInBody}
      </div>
      <div class="detail__side">${side}</div>
      <div class="detail__strip">${dataPanel(spot, { wide: true })}</div>
    </div>
    ${folio(ctx.pageNumber)}
  </section>`;
}

export function standard(ctx, page) {
  const spot = ctx.byId.get(page.spot);
  const img = ctx.plateFor(spot);
  const verso = ctx.pageNumber % 2 === 0;

  const side = fitBlocks([
    { mm: dataPanelMm(spot, { compact: true }), html: dataPanel(spot, { compact: true }) },
    { mm: roseMm(spot), html: roseBlock(spot, 128) },
    {
      mm: COST.tideTitleMm + (spot.facts.tide ? COST.tideBarMm : 0)
        + (spot.facts.startsWorkingAt ? COST.tideBarMm : 0),
      html: tideBlock(spot),
    },
  ], BUDGET.standardSideMm);

  const area = areaBlock(spot);
  const body = fitProse(spot.prose, ['general', 'tips', 'access'],
    BUDGET.standardBodyChars - (area ? 420 : 0));

  return `<section class="sheet ${verso ? 'sheet--pad-verso' : 'sheet--pad'}">
    ${runhead(ctx.chapterById.get(page.chapter).title, verso ? 'left' : 'right')}
    <div class="standard">
      <div class="standard__photo">
        ${img ? `<img src="${esc(img.files.plate.src)}" alt="">` : ''}
      </div>
      <div class="standard__head">
        <h3 class="standard__name">${esc(spot.name)}</h3>
        <div class="standard__where">${esc(whereLine(spot))}</div>
        ${spot.standfirst ? `<p class="standard__standfirst">${esc(spot.standfirst)}</p>` : ''}
      </div>
      <div class="standard__body">
        ${body}
        ${area}
      </div>
      <div class="standard__side">${side}</div>
    </div>
    ${img ? credit(img, true) : ''}
    ${folio(ctx.pageNumber, verso ? 'left' : 'right')}
  </section>`;
}

export function gazetteer(ctx, page) {
  const ch = ctx.chapterById.get(page.chapter);
  const entries = page.spots.map((id) => {
    const s = ctx.byId.get(id);
    const img = ctx.plateFor(s);
    const note = s.standfirst || s.prose.tips?.text || s.prose.access?.text || '';
    return `<div class="gaz">
      <div class="gaz__photo">${img ? `<img src="${esc(img.files.thumb.src)}" alt="">` : ''}</div>
      <div class="gaz__name">${esc(s.name)}</div>
      <div class="gaz__where">${esc(whereLine(s))}</div>
      ${note ? `<p class="gaz__text">${esc(note.slice(0, 190))}${note.length > 190 ? '…' : ''}</p>` : ''}
      <dl class="gaz__stats">
        ${[['Rated', s.facts.quality], ['Bottom', s.facts.bottom], ['Tide', s.facts.tide],
          ['Suits', s.facts.experience]]
          .filter(([, v]) => v)
          .map(([k, v]) => `<div class="gaz__stat"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
          .join('')}
      </dl>
    </div>`;
  }).join('');

  const verso = ctx.pageNumber % 2 === 0;
  // Up to four across, so a gazetteer page is always a single row: a second row
  // does not fit under the heading and would be clipped.
  const cols = Math.min(4, Math.max(2, page.spots.length));
  const photoMm = page.spots.length <= 2 ? 72 : page.spots.length === 3 ? 58 : 46;
  return `<section class="sheet ${verso ? 'sheet--pad-verso' : 'sheet--pad'}"
    style="--gaz-cols:${cols};--gaz-photo:${photoMm}mm">
    ${runhead(ch.title, verso ? 'left' : 'right')}
    <div class="gazetteer">
      <div class="gazetteer__head">
        <h3 class="gazetteer__title">Also on this coast${page.parts > 1 ? ` (${page.part}/${page.parts})` : ''}</h3>
        <p class="gazetteer__intro">Breaks with a thinner record — fickle, hard to reach, or simply
        never written up. Several are well known locally; the database is quiet about them.</p>
        <hr class="rule rule--heavy" style="margin:3mm 0 0">
      </div>
      <div class="gazetteer__grid">${entries}</div>
    </div>
    ${folio(ctx.pageNumber, verso ? 'left' : 'right')}
  </section>`;
}

export function blank(ctx) {
  return `<section class="sheet">${folio(ctx.pageNumber, ctx.pageNumber % 2 === 0 ? 'left' : 'right')}</section>`;
}

export function dataNotes(ctx) {
  const w = ctx.warnings ?? [];
  const EDIT = /description (re)?written for this edition/;
  const audits = ctx.spots
    .flatMap((s) => s.audit.map((a) => ({ name: s.name, ...a })))
    .filter((a) => !EDIT.test(a.action));
  const rewritten = ctx.spots.filter((s) => s.audit.some((a) => EDIT.test(a.action))).length;
  return `<section class="sheet sheet--pad">
    ${runhead('Notes on the data')}
    <div class="backmatter">
      <h3 class="backmatter__title">Notes on the data</h3>
      <hr class="rule rule--heavy">
      <div class="backmatter__body">
        <h4>Where it comes from</h4>
        <p>Spot records are taken from a community surf database of ${ctx.sourceCount.toLocaleString('en-GB')}
        entries worldwide, of which ${ctx.stats.spots} fall in this region. Measurements, ratings, tides and
        swell windows are the database's own and have not been altered — only translated into consistent
        wording.</p>

        <h4>About the descriptions</h4>
        <p>The descriptions were written piecemeal over many years, and read like it. For this edition the
        prose of ${rewritten} spots has been rewritten in a single voice. Every practical detail survives the
        edit — tides, rips, parking, hazards and the way in — and nothing has been added that the records do
        not support. What has gone is the slang, the asides about who is and is not welcome, and a handful of
        names and addresses that had no business in a book.</p>

        <h4>What was corrected</h4>
        ${audits.length
          ? audits.map((a) => `<p class="credit-line"><strong>${esc(a.name)}</strong> — ${esc(a.action)}${a.from ? `: “${esc(String(a.from).slice(0, 60))}”` : ''}</p>`).join('')
          : '<p>No field-level corrections were needed.</p>'}

        <h4>What was added</h4>
        ${(ctx.added ?? []).length
          ? ctx.added.map((a) => `<p class="credit-line"><strong>${esc(a.name)}</strong> —
            ${esc(a.addedFrom.note ?? 'transcribed from a separate source.')}</p>`).join('')
          : '<p>Every spot in this volume came from the dataset.</p>'}

        <h4>What was excluded</h4>
        ${(ctx.excluded ?? []).map((e) => `<p class="credit-line"><strong>${esc(e.name)}</strong> — ${esc(e.reason)}</p>`).join('')
          || '<p>Nothing was excluded.</p>'}

        <h4>How aspect was measured</h4>
        <p>The direction each break faces is not in the source. It is computed from the OpenStreetMap
        coastline, which is drawn with the land on the left of each way, so the seaward normal of the
        shore is known. A chord spanning roughly 1.8 km of shore is used rather than the local tangent,
        and offshore rocks are excluded, because both otherwise turn a south-facing beach north.
        Where the shore doubles back inside that span the figure is marked approximate.</p>

        <h4>Disagreements found</h4>
        ${w.length
          ? w.map((x) => `<p class="credit-line">${esc(x)}</p>`).join('')
          : '<p>None.</p>'}
      </div>
    </div>
    ${folio(ctx.pageNumber)}
  </section>`;
}

export function credits(ctx) {
  const seen = new Map();
  for (const s of ctx.spots) {
    for (const img of s.images) {
      if (!ctx.usedImages.has(img.files.hero.src)) continue;
      seen.set(img.files.hero.src, { img, spot: s });
    }
  }
  const lines = [...seen.values()]
    .sort((a, b) => a.spot.name.localeCompare(b.spot.name))
    .map(({ img, spot }) => `<p class="credit-line"><strong>${esc(spot.name)}</strong> — “${esc(img.title.replace(/\.[a-z]+$/i, ''))}”, ${esc(img.attribution.photographer)}, ${esc(img.attribution.licence)}, via Wikimedia Commons.</p>`)
    .join('');
  return `<section class="sheet sheet--pad">
    ${runhead('Photographs')}
    <div class="backmatter">
      <h3 class="backmatter__title">Photographs</h3>
      <hr class="rule rule--heavy">
      <div class="backmatter__body">
        <h4>Credits and licences</h4>
        <p>Every photograph in this book is reproduced under a licence that permits it. Images marked
        CC BY or CC BY-SA require attribution and are credited below; CC0 and public-domain images are
        credited as a courtesy. Many are from the Geograph British Isles project, whose contributors
        have photographed almost every square kilometre of this coast.</p>
        ${lines}
      </div>
    </div>
    ${folio(ctx.pageNumber)}
  </section>`;
}

export function colophon(ctx) {
  const { region } = ctx;
  return `<section class="sheet sheet--pad">
    <div class="colophon">
      <div class="label">${esc(region.series)}</div>
      <h3 style="font-size:28pt;font-weight:300;letter-spacing:-0.02em">${esc(region.title)}</h3>
      <hr class="rule" style="width:40mm">
      <p class="colophon__text">${esc(region.colophonNote)}</p>
      <p class="colophon__text">
        Set in Spectral and IBM Plex Sans Condensed. Maps and diagrams drawn as vector
        graphics from OpenStreetMap coastline data, © OpenStreetMap contributors, ODbL.
        Typeset with paged.js. Generated ${esc(ctx.generatedAt)}.
      </p>
      <p class="colophon__text" style="color:var(--ink-faint)">
        ${ctx.stats.spots} spots · ${ctx.stats.photographs} photographs · ${ctx.pageCount} pages
      </p>
    </div>
  </section>`;
}


/**
 * Spots the region is known to hold but for which no position was ever
 * recorded. Text only: there is no coordinate to map, no photograph tied to a
 * place, and nothing to put in a record panel.
 */
export function secretSpots(ctx, page) {
  const ch = ctx.chapterById.get(page.chapter);
  const spots = (page.spots ?? []).map((id) => ctx.byId.get(id)).filter(Boolean);
  const described = spots.filter((s) => (s.proseWords ?? 0) > 0).length;
  const cols = described ? 2 : 3;

  const entry = (s) => {
    const facts = [
      s.facts?.waveType, s.facts?.quality, s.facts?.bottom,
      s.facts?.tide && `${s.facts.tide} tide`, s.facts?.experience,
    ].filter(Boolean);
    const prose = ['overview', 'general', 'tips', 'access']
      .map((k) => s.prose?.[k])
      .filter(Boolean);
    return `<li class="secret__entry">
      <div class="secret__name">${esc(s.name)}</div>
      ${facts.length ? `<div class="secret__facts">${facts.map(esc).join(' · ')}</div>` : ''}
      ${prose.map((p) => `<div class="secret__block">
        <div class="secret__heading">${esc(p.heading)}</div>
        <p class="secret__text">${esc(excerpt(p.text, { maxChars: 460, maxSentences: 4 }))}</p>
      </div>`).join('')}
      ${!facts.length && !prose.length && described
        ? '<div class="secret__facts secret__facts--none">No record beyond the name</div>' : ''}
    </li>`;
  };

  return `<section class="sheet ${ctx.pageNumber % 2 === 0 ? 'sheet--pad-verso' : 'sheet--pad'}"
    style="--secret-cols:${cols}">
    ${runhead(ch ? ch.title : 'Secret spots', ctx.pageNumber % 2 === 0 ? 'left' : 'right')}
    <div class="backmatter">
      <h3 class="backmatter__title">Secret spots${page.parts > 1 ? ` (${page.part}/${page.parts})` : ''}</h3>
      <hr class="rule rule--heavy">
      <p class="secret__intro">Every coast keeps a few. These are breaks ${
        esc(ch ? ch.title.replace(/^The /, 'the ') : 'this region')} is known to hold and for which no
      position was ever written down — no coordinate, no map reference. They are not withheld here out of
      discretion; we simply do not know where they are.
      ${described
        ? `What is recorded of them is set out below, because it is still worth having if you mean to surf
           there. For the rest, ask around: a name offered in a car park is worth more than a pin on a map.`
        : `Nor is anything else recorded of them — these are names and nothing more. Ask around: a name
           offered in a car park is worth more than a pin on a map.`}</p>
      <ul class="secret__list">${spots.map(entry).join('')}</ul>
      ${ctx.region.secretSpotsNote
        ? `<p class="secret__source">${esc(ctx.region.secretSpotsNote)}</p>` : ''}
    </div>
  </section>`;
}

// --- Conditions lookup -------------------------------------------------------
// A spread at the front for reading a forecast against the book. Stage 05 has
// already decided which spot goes in which cell; these only set it out.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function conditionsGrid(ctx) {
  const { points, grid, counts, rows } = ctx.conditions;
  const verso = ctx.pageNumber % 2 === 0;
  const head = points.map((w) => `<th class="cond-grid__wind" scope="col">${w}</th>`).join('');
  const body = points.map((sw) => {
    const cells = points.map((w) => {
      const ids = grid[sw][w];
      const picks = ids.map((id) => {
        const s = ctx.byId.get(id);
        return `<span class="pick">${esc(s.name)}<span class="pick__page">${ctx.pageOf.get(id) ?? ''}</span></span>`;
      }).join('');
      return `<td class="${ids.length ? '' : 'is-empty'}">${picks}</td>`;
    }).join('');
    return `<tr><th class="cond-grid__swell" scope="row">${sw}</th>${cells}</tr>`;
  }).join('');

  const left = rows.length - counts.inGrid;
  return `<section class="sheet ${verso ? 'sheet--pad-verso' : 'sheet--pad'}">
    ${runhead(ctx.region.title, verso ? 'left' : 'right')}
    <div class="cond">
      <div class="cond__head">
        <div>
          <div class="label">Where to go today</div>
          <hr class="rule rule--heavy" style="margin:2mm 0 3mm">
          <h3 class="cond__title">Swell and wind</h3>
        </div>
        <p class="cond__intro">Find the forecast swell direction down the left and the wind along the top.
        Where the two cross are the spots that want both, each with the page it is on. The wind given
        for a spot is the one it is best in, which is usually offshore.</p>
      </div>
      <table class="cond-grid">
        <thead><tr><th class="cond-grid__corner"><span>Swell from</span><span>Wind from</span></th>${head}</tr></thead>
        <tbody>${body}</tbody>
      </table>
      <p class="cond__foot">Directions are where the swell and wind come from, on eight points.
      ${counts.inGrid} spots have both on record and appear above.${left
        ? ` The other ${plural(left, 'is', 'are')} in the table opposite with whatever ${left === 1 ? 'its record holds' : 'their records hold'}.`
        : ''} Direction is only the start: tide, size and the notes on each spot's page still decide the day.</p>
    </div>
    ${folio(ctx.pageNumber, verso ? 'left' : 'right')}
  </section>`;
}

export function conditionsTable(ctx) {
  const { points, rows, counts } = ctx.conditions;
  const verso = ctx.pageNumber % 2 === 0;
  const span = points.length;

  const marks = (list, cls) => points
    .map((p) => `<td class="cond-table__dir${list.includes(p) ? ` is-${cls}` : ''}">${list.includes(p) ? '<i></i>' : ''}</td>`)
    .join('');
  const gap = (text) => `<td class="cond-table__none" colspan="${span}">${esc(text)}</td>`;

  const body = ctx.chapters.map((ch) => {
    const mine = rows.filter((r) => r.chapter === ch.id);
    if (!mine.length) return '';
    const lines = mine.map((r) => {
      const s = ctx.byId.get(r.id);
      const page = ctx.pageOf.get(r.id) ?? '';
      let swell;
      if (r.swell.length) swell = marks(r.swell, 'swell');
      else if (r.swellDoubted) swell = gap(`Record doubted — see page ${page}`);
      else swell = gap('Not recorded');
      const wind = r.wind.length ? marks(r.wind, 'wind') : gap('Not recorded');
      return `<tr>
        <th class="cond-table__name" scope="row">${esc(s.name)}</th>
        <td class="cond-table__facing">${esc(r.facing ?? '')}</td>
        ${swell}
        ${wind}
        <td class="cond-table__tide">${esc(r.tide ?? '')}</td>
        <td class="cond-table__page">${page}</td>
      </tr>`;
    }).join('');
    return `<tr class="cond-table__chapter"><th colspan="${span * 2 + 4}">${esc(ch.title)}</th></tr>${lines}`;
  }).join('');

  const dirHead = points.map((p) => `<th class="cond-table__pt">${p}</th>`).join('');
  return `<section class="sheet ${verso ? 'sheet--pad-verso' : 'sheet--pad'}">
    ${runhead(ctx.region.title, verso ? 'left' : 'right')}
    <div class="cond">
      <div class="cond__head">
        <div>
          <div class="label">Every spot at a glance</div>
          <hr class="rule rule--heavy" style="margin:2mm 0 3mm">
          <h3 class="cond__title">What each spot wants</h3>
        </div>
        <p class="cond__intro">The same records, spot by spot and in book order: the way each break
        faces, the swell it works on, the wind that suits it and the tide it prefers.</p>
      </div>
      <table class="cond-table">
        <thead>
          <tr class="cond-table__group">
            <th></th><th></th>
            <th colspan="${span}" class="is-swell">Swell from</th>
            <th colspan="${span}" class="is-wind">Wind from</th>
            <th></th><th></th>
          </tr>
          <tr>
            <th class="cond-table__name">Spot</th><th>Faces</th>
            ${dirHead}${dirHead}
            <th class="cond-table__tide">Tide</th><th class="cond-table__page">Page</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
      ${counts.doubted
        ? `<p class="cond__foot">Where a spot's recorded swell points away from the way it faces, the record
        is not believed and the spot is left out of the grid; its own page explains.</p>`
        : ''}
    </div>
    ${folio(ctx.pageNumber, verso ? 'left' : 'right')}
  </section>`;
}

export const TEMPLATES = {
  'conditions-grid': conditionsGrid,
  'conditions-table': conditionsTable,
  cover,
  'half-title': halfTitle,
  title,
  contents,
  'region-intro': regionIntro,
  'chapter-opener': chapterOpener,
  'chapter-map': chapterMap,
  'feature-plate': featurePlate,
  'feature-detail': featureDetail,
  standard,
  gazetteer,
  blank,
  'secret-spots': secretSpots,
  'data-notes': dataNotes,
  credits,
  colophon,
};
