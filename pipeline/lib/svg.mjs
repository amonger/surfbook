// Drawing. Every map and diagram in the book is SVG generated from the data —
// nothing is a screenshot of a web map, so everything stays sharp at any size,
// matches the book's palette, and carries only the information the page needs.
//
// The coastline is drawn in the manner of an engraved admiralty chart: a fine
// shore line with a few parallel strokes fading off on the seaward side. That
// convention is available to us for free, because OpenStreetMap draws coastline
// ways with the land on the left, so the sea side of every segment is known.

import { makeProjector, bboxToAspect, haversineKm, bearingDeg } from './geo.mjs';
import { escapeHtml } from './text.mjs';

export const PALETTE = {
  ink: '#101C24',
  inkSoft: '#46545E',
  paper: '#F6F2EA',
  rule: '#C8BFB0',
  sea: '#2A5F73',
  seaPale: '#8FB2BE',
  sand: '#D8C7A3',
  accent: '#BC512C',
  white: '#FFFFFF',
};

const f = (n) => Math.round(n * 100) / 100;

/** Polyline points -> SVG path data. */
function toPath(points) {
  if (!points.length) return '';
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)} ${f(y)}`).join(' ');
}

/**
 * Offset a projected polyline to its seaward side by `d` SVG units.
 *
 * In SVG the y axis points down, which flips handedness: the geographic left
 * (land) of a segment running (dx, dy) is (dy, -dx), so the sea is (-dy, dx).
 */
function offsetSeaward(points, d) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    out.push([points[i][0] - (dy / len) * d, points[i][1] + (dx / len) * d]);
  }
  return out;
}

/** Drop vertices closer together than `minPx`, which halves the file size. */
function simplify(points, minPx = 0.6) {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(points[i][0] - last[0], points[i][1] - last[1]) >= minPx) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Keep only lines with a vertex inside the viewport (plus a margin). */
function visible(projected, width, height, margin = 40) {
  return projected.filter((pts) => pts.some(([x, y]) =>
    x > -margin && x < width + margin && y > -margin && y < height + margin));
}

/**
 * The region, chapter and locale maps all come from here.
 *
 * @param {object} o
 * @param {object} o.bbox          geographic extent to fit
 * @param {Array}  o.coastline     mainland shoreline, arrays of {lat, lon}
 * @param {Array}  [o.islands]     closed ways: rocks and islands
 * @param {Array}  [o.spots]       {lat, lon, name, tier, label, highlight}
 * @param {Array}  [o.places]      {lat, lon, name, kind} settlement labels
 * @param {number} o.width, o.height
 * @param {object} [o.style]       visual weight: 'locale' | 'chapter' | 'region'
 */
export function coastMap({
  bbox, coastline, islands = [], spots = [], places = [],
  width, height, style = 'chapter', scaleBar = true, compass = true,
}) {
  // Grow the extent to the frame's shape first, so the map fills its box
  // instead of floating in the middle of it.
  const framed = bboxToAspect(bbox, width, height);
  const project = makeProjector(framed, width, height);
  const weights = {
    locale: { shore: 1.4, hatch: [2, 4, 6.4, 9.2, 12.6], hatchWidth: 0.55, label: 9, dot: 5, simplify: 0.35 },
    chapter: { shore: 0.9, hatch: [2.2, 4.6, 7.4], hatchWidth: 0.45, label: 8.5, dot: 4.5, simplify: 0.6 },
    region: { shore: 0.7, hatch: [2.6, 5.4], hatchWidth: 0.4, label: 8, dot: 4, simplify: 1.0 },
  }[style];

  const projectLine = (line) => simplify(line.map((p) => project(p)), weights.simplify);
  const shore = visible(coastline.map(projectLine), width, height);
  const isles = visible(islands.map(projectLine), width, height);

  const parts = [];

  // Seaward hatching, drawn furthest-out first so the shore line sits on top.
  for (let h = weights.hatch.length - 1; h >= 0; h--) {
    const d = weights.hatch[h];
    const opacity = f(Math.max(0.05, 0.34 - h * 0.06));
    const paths = shore.map((pts) => toPath(offsetSeaward(pts, d))).join(' ');
    parts.push(
      `<path d="${paths}" fill="none" stroke="${PALETTE.sea}" `
      + `stroke-width="${weights.hatchWidth}" stroke-opacity="${opacity}" `
      + 'stroke-linecap="round" stroke-linejoin="round"/>',
    );
  }

  // The shoreline itself.
  parts.push(
    `<path d="${shore.map(toPath).join(' ')}" fill="none" stroke="${PALETTE.ink}" `
    + `stroke-width="${weights.shore}" stroke-linejoin="round" stroke-linecap="round"/>`,
  );

  // Islands and offshore rocks, filled so they read as land at small sizes.
  if (isles.length) {
    parts.push(
      `<path d="${isles.map((p) => `${toPath(p)}Z`).join(' ')}" fill="${PALETTE.ink}" `
      + `fill-opacity="0.12" stroke="${PALETTE.ink}" stroke-width="${weights.shore * 0.8}"/>`,
    );
  }

  // Settlement labels, below the spot markers in the stacking order.
  for (const p of places) {
    const [x, y] = project(p);
    if (x < 8 || x > width - 8 || y < 10 || y > height - 8) continue;
    parts.push(
      `<circle cx="${f(x)}" cy="${f(y)}" r="1.6" fill="${PALETTE.inkSoft}"/>`
      + `<text x="${f(x + 4)}" y="${f(y + 3)}" class="map-place">${escapeHtml(p.name)}</text>`,
    );
  }

  // Spot markers.
  for (const s of spots) {
    const [x, y] = project(s);
    const r = s.highlight ? weights.dot * 1.5 : weights.dot;
    const fill = s.highlight ? PALETTE.accent : PALETTE.ink;
    parts.push(
      `<g class="map-spot${s.highlight ? ' is-highlight' : ''}">`
      + (s.highlight
        ? `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r + 4)}" fill="none" `
          + `stroke="${PALETTE.accent}" stroke-width="0.8" stroke-opacity="0.5"/>`
        : '')
      + `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${PALETTE.paper}" `
      + `stroke="${fill}" stroke-width="1.4"/>`
      + `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.38)}" fill="${fill}"/>`
      + (s.label
        ? `<text x="${f(x)}" y="${f(y - r - 4)}" class="map-spot-label${s.highlight ? ' is-highlight' : ''}">`
          + `${escapeHtml(s.label)}</text>`
        : '')
      + '</g>',
    );
  }

  if (scaleBar) parts.push(drawScaleBar(project, width, height));
  if (compass) parts.push(drawNorthArrow(width, height));

  return `<svg class="map map--${style}" viewBox="0 0 ${width} ${height}" `
    + `preserveAspectRatio="none" role="img">${parts.join('')}</svg>`;
}

function drawScaleBar(project, width, height) {
  // Choose a round distance that occupies roughly a fifth of the map.
  const targetPx = width * 0.2;
  const candidates = [0.5, 1, 2, 5, 10, 20, 50, 100];
  const km = candidates.find((c) => c * project.kmToPx >= targetPx) ?? 100;
  const px = km * project.kmToPx;
  const x = 16;
  const y = height - 16;
  return `<g class="map-scale">`
    + `<line x1="${f(x)}" y1="${f(y)}" x2="${f(x + px)}" y2="${f(y)}" `
    + `stroke="${PALETTE.ink}" stroke-width="1"/>`
    + `<line x1="${f(x)}" y1="${f(y - 3)}" x2="${f(x)}" y2="${f(y + 3)}" stroke="${PALETTE.ink}" stroke-width="1"/>`
    + `<line x1="${f(x + px)}" y1="${f(y - 3)}" x2="${f(x + px)}" y2="${f(y + 3)}" stroke="${PALETTE.ink}" stroke-width="1"/>`
    + `<text x="${f(x + px / 2)}" y="${f(y - 6)}" class="map-scale-label">${km} km</text>`
    + '</g>';
}

function drawNorthArrow(width, height) {
  const x = width - 22;
  const y = 24;
  return `<g class="map-north">`
    + `<line x1="${f(x)}" y1="${f(y + 10)}" x2="${f(x)}" y2="${f(y - 8)}" stroke="${PALETTE.ink}" stroke-width="0.9"/>`
    + `<path d="M${f(x)} ${f(y - 12)}L${f(x - 3)} ${f(y - 5)}L${f(x + 3)} ${f(y - 5)}Z" fill="${PALETTE.ink}"/>`
    + `<text x="${f(x)}" y="${f(y + 19)}" class="map-north-label">N</text>`
    + '</g>';
}

// --- Compass rose ------------------------------------------------------------

const ROSE_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * One diagram carrying the three directional facts about a break: which way it
 * faces, where its swell comes from, and which wind grooms it. Reading them
 * together is how you tell a wrap-around point from an exposed beach.
 */
export function compassRose({
  size = 150, facingDeg = null, swell = [], wind = [], trustSwell = true,
}) {
  const c = size / 2;
  const rOuter = size * 0.44;
  const rSwell = size * 0.39;
  const rInner = size * 0.26;
  const parts = [];
  const polar = (deg, r) => [
    c + r * Math.sin((deg * Math.PI) / 180),
    c - r * Math.cos((deg * Math.PI) / 180),
  ];

  // Graticule.
  parts.push(`<circle cx="${c}" cy="${c}" r="${f(rOuter)}" fill="none" stroke="${PALETTE.rule}" stroke-width="0.6"/>`);
  parts.push(`<circle cx="${c}" cy="${c}" r="${f(rInner)}" fill="none" stroke="${PALETTE.rule}" stroke-width="0.4"/>`);
  for (let d = 0; d < 360; d += 22.5) {
    const major = d % 90 === 0;
    const [x1, y1] = polar(d, rInner);
    const [x2, y2] = polar(d, major ? rOuter : rOuter - 4);
    parts.push(
      `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" `
      + `stroke="${PALETTE.rule}" stroke-width="${major ? 0.6 : 0.35}"/>`,
    );
  }

  // Swell window: a wedge per listed direction, pointing inwards from outside.
  if (trustSwell) {
    for (const s of swell) {
      const half = 11.25;
      const [ax, ay] = polar(s.deg - half, rSwell);
      const [bx, by] = polar(s.deg + half, rSwell);
      const [mx, my] = polar(s.deg, rInner + 2);
      parts.push(
        `<path d="M${f(ax)} ${f(ay)}L${f(bx)} ${f(by)}L${f(mx)} ${f(my)}Z" `
        + `fill="${PALETTE.sea}" fill-opacity="0.78"/>`,
      );
    }
  }

  // Grooming winds: short ticks just outside the rose.
  for (const w of wind) {
    const [x1, y1] = polar(w.deg, rOuter + 2.5);
    const [x2, y2] = polar(w.deg, rOuter + 7);
    parts.push(
      `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" `
      + `stroke="${PALETTE.accent}" stroke-width="2" stroke-linecap="round"/>`,
    );
  }

  // Which way the break looks: an arrow from the centre out to sea.
  if (facingDeg != null) {
    const [tx, ty] = polar(facingDeg, rInner - 3);
    const [hx, hy] = polar(facingDeg, rInner + 4);
    const [lx, ly] = polar(facingDeg - 7, rInner - 3);
    const [rx, ry] = polar(facingDeg + 7, rInner - 3);
    parts.push(
      `<line x1="${c}" y1="${c}" x2="${f(tx)}" y2="${f(ty)}" stroke="${PALETTE.ink}" stroke-width="1.6"/>`
      + `<path d="M${f(hx)} ${f(hy)}L${f(lx)} ${f(ly)}L${f(rx)} ${f(ry)}Z" fill="${PALETTE.ink}"/>`,
    );
  }
  parts.push(`<circle cx="${c}" cy="${c}" r="1.8" fill="${PALETTE.ink}"/>`);

  for (const [i, label] of ROSE_POINTS.entries()) {
    const [x, y] = polar(i * 45, rOuter + 12);
    parts.push(`<text x="${f(x)}" y="${f(y + 3)}" class="rose-label">${label}</text>`);
  }

  return `<svg class="rose" viewBox="0 0 ${size} ${size}" role="img">${parts.join('')}</svg>`;
}

// --- Small data diagrams -----------------------------------------------------

const TIDE_WINDOWS = {
  'All tides': [0, 3],
  'Low only': [0, 1],
  'Low to mid': [0, 2],
  Mid: [1, 2],
  'Mid to high': [1, 3],
  'High only': [2, 3],
};

/** A four-step low-to-high bar with the working window filled. */
export function tideBar({ tide, movement, width = 150, height = 26 }) {
  const steps = 3;
  const win = TIDE_WINDOWS[tide];
  const padX = 2;
  const barW = width - padX * 2;
  const y = 9;
  const parts = [
    `<line x1="${padX}" y1="${y}" x2="${f(padX + barW)}" y2="${y}" `
    + `stroke="${PALETTE.rule}" stroke-width="3" stroke-linecap="round"/>`,
  ];
  if (win) {
    const x1 = padX + (barW * win[0]) / steps;
    const x2 = padX + (barW * win[1]) / steps;
    parts.push(
      `<line x1="${f(x1)}" y1="${y}" x2="${f(x2)}" y2="${y}" `
      + `stroke="${PALETTE.sea}" stroke-width="5" stroke-linecap="round"/>`,
    );
  }
  for (let i = 0; i <= steps; i++) {
    const x = padX + (barW * i) / steps;
    parts.push(`<circle cx="${f(x)}" cy="${y}" r="1.5" fill="${PALETTE.paper}" stroke="${PALETTE.inkSoft}" stroke-width="0.7"/>`);
  }
  parts.push(`<text x="${padX}" y="${height - 2}" class="bar-label">LOW</text>`);
  parts.push(`<text x="${f(width - padX)}" y="${height - 2}" class="bar-label bar-label--end">HIGH</text>`);
  if (movement) {
    parts.push(`<text x="${f(width / 2)}" y="${height - 2}" class="bar-label bar-label--mid">${escapeHtml(movement.toUpperCase())}</text>`);
  }
  return `<svg class="bar" viewBox="0 0 ${width} ${height}" role="img">${parts.join('')}</svg>`;
}

/** The swell-size window the break works through, on a shared 0–7 scale. */
export function sizeBar({ startRank, holdRank, startLabel, holdLabel, width = 150, height = 26 }) {
  const max = 7;
  const padX = 2;
  const barW = width - padX * 2;
  const y = 9;
  const parts = [
    `<line x1="${padX}" y1="${y}" x2="${f(padX + barW)}" y2="${y}" `
    + `stroke="${PALETTE.rule}" stroke-width="3" stroke-linecap="round"/>`,
  ];
  if (startRank != null) {
    const x1 = padX + (barW * (startRank - 1)) / max;
    // holdsUpTo is its own shorter scale; map it onto the same axis.
    const holdOnScale = holdRank == null ? max : Math.min(max, holdRank + 1);
    const x2 = padX + (barW * holdOnScale) / max;
    parts.push(
      `<line x1="${f(x1)}" y1="${y}" x2="${f(x2)}" y2="${y}" `
      + `stroke="${PALETTE.sea}" stroke-width="5" stroke-linecap="round"/>`,
    );
  }
  if (startLabel) parts.push(`<text x="${padX}" y="${height - 2}" class="bar-label">${escapeHtml(startLabel.toUpperCase())}</text>`);
  if (holdLabel) parts.push(`<text x="${f(width - padX)}" y="${height - 2}" class="bar-label bar-label--end">${escapeHtml(holdLabel.toUpperCase())}</text>`);
  return `<svg class="bar" viewBox="0 0 ${width} ${height}" role="img">${parts.join('')}</svg>`;
}

/** A small horizontal bar chart, used on the region's statistics spread. */
export function barChart({ rows, width = 300, rowHeight = 18, labelWidth = 118 }) {
  const max = Math.max(...rows.map((r) => r.count), 1);
  const barArea = width - labelWidth - 26;
  const height = rows.length * rowHeight + 4;
  const parts = rows.map((r, i) => {
    const y = i * rowHeight + 12;
    const w = (r.count / max) * barArea;
    return `<text x="0" y="${f(y)}" class="chart-label">${escapeHtml(r.label)}</text>`
      + `<rect x="${labelWidth}" y="${f(y - 7)}" width="${f(w)}" height="7" fill="${PALETTE.sea}" fill-opacity="0.82"/>`
      + `<text x="${f(labelWidth + w + 5)}" y="${f(y)}" class="chart-value">${r.count}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img">${parts.join('')}</svg>`;
}

/**
 * A profile of the coast either side of a spot, which shows at a glance
 * whether it sits on open beach, in a cove, or behind a headland.
 */
export function shoreProfile({ spot, coastline, width = 150, height = 54, spanKm = 4 }) {
  // Find the nearest shoreline way, then walk a fixed distance along it.
  let best = null;
  for (const line of coastline) {
    for (let i = 0; i < line.length; i++) {
      const km = haversineKm(spot, line[i]);
      if (!best || km < best.km) best = { km, line, i };
    }
  }
  if (!best) return '';
  const { line, i } = best;
  const slice = [];
  let acc = 0;
  for (let j = i; j > 0 && acc < spanKm / 2; j--) {
    acc += haversineKm(line[j], line[j - 1]);
    slice.unshift(line[j - 1]);
  }
  slice.push(line[i]);
  acc = 0;
  for (let j = i; j < line.length - 1 && acc < spanKm / 2; j++) {
    acc += haversineKm(line[j], line[j + 1]);
    slice.push(line[j + 1]);
  }
  if (slice.length < 3) return '';

  // Project along the chord: x is distance along, y is deviation from it.
  const a = slice[0];
  const b = slice[slice.length - 1];
  const chordKm = haversineKm(a, b) || 0.001;
  const chordBearing = bearingDeg(a, b);
  const pts = slice.map((p) => {
    const km = haversineKm(a, p);
    const brg = bearingDeg(a, p);
    const theta = ((brg - chordBearing) * Math.PI) / 180;
    return [km * Math.cos(theta), km * Math.sin(theta)];
  });
  const maxDev = Math.max(0.15, ...pts.map(([, y]) => Math.abs(y)));
  const sx = (width - 8) / chordKm;
  const sy = Math.min(sx, (height - 20) / (maxDev * 2));
  const projected = pts.map(([x, y]) => [4 + x * sx, height / 2 - y * sy]);

  const spotKm = haversineKm(a, spot);
  const spotBrg = bearingDeg(a, spot);
  const st = ((spotBrg - chordBearing) * Math.PI) / 180;
  const sxp = 4 + spotKm * Math.cos(st) * sx;
  const syp = height / 2 - spotKm * Math.sin(st) * sy;

  return `<svg class="profile" viewBox="0 0 ${width} ${height}" role="img">`
    + `<path d="${toPath(offsetSeaward(projected, 3))}" fill="none" stroke="${PALETTE.sea}" stroke-width="0.4" stroke-opacity="0.35"/>`
    + `<path d="${toPath(projected)}" fill="none" stroke="${PALETTE.ink}" stroke-width="1" stroke-linejoin="round"/>`
    + `<circle cx="${f(sxp)}" cy="${f(syp)}" r="3" fill="${PALETTE.accent}"/>`
    + `<text x="4" y="${height - 2}" class="bar-label">${f(chordKm)} KM OF SHORE</text>`
    + '</svg>';
}
