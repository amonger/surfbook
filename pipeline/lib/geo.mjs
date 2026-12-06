// Geometry helpers. Everything here is pure maths on lat/long pairs — no I/O.

export const R_EARTH_KM = 6371.0088;

const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

/** Great-circle distance in kilometres. */
export function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.sqrt(s));
}

/** Initial bearing from a to b, in degrees clockwise from north. */
export function bearingDeg(a, b) {
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

const COMPASS_16 = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

/** Degrees -> 16-point compass abbreviation. */
export function degToCompass(deg) {
  const i = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS_16[i];
}

/**
 * The dataset stores directions as words ("NorthWest"). Map them to degrees so
 * we can draw them on a compass rose.
 */
export const DIRECTION_DEGREES = {
  North: 0, NorthNorthEast: 22.5, NorthEast: 45, EastNorthEast: 67.5,
  East: 90, EastSouthEast: 112.5, SouthEast: 135, SouthSouthEast: 157.5,
  South: 180, SouthSouthWest: 202.5, SouthWest: 225, WestSouthWest: 247.5,
  West: 270, WestNorthWest: 292.5, NorthWest: 315, NorthNorthWest: 337.5,
};

export function directionToDeg(name) {
  if (name == null) return null;
  const key = String(name).replace(/[\s_-]/g, '');
  const match = Object.keys(DIRECTION_DEGREES).find(
    (k) => k.toLowerCase() === key.toLowerCase(),
  );
  return match ? DIRECTION_DEGREES[match] : null;
}

export function directionToAbbr(name) {
  const deg = directionToDeg(name);
  return deg == null ? null : degToCompass(deg);
}

// --- Web Mercator ------------------------------------------------------------
// Maps are drawn in SVG using a Web Mercator projection, which keeps coastline
// shapes recognisable and matches what people are used to seeing.

export function mercator({ lat, lon }) {
  const x = (lon + 180) / 360;
  const sinLat = Math.sin(toRad(Math.max(-85.0511, Math.min(85.0511, lat))));
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { x, y };
}

/**
 * Build a projector that fits `bbox` into a `width` x `height` viewport,
 * preserving aspect ratio (the shorter axis gets padded).
 */
export function makeProjector(bbox, width, height) {
  const min = mercator({ lat: bbox.north, lon: bbox.west }); // top-left
  const max = mercator({ lat: bbox.south, lon: bbox.east }); // bottom-right
  const spanX = max.x - min.x;
  const spanY = max.y - min.y;
  const scale = Math.min(width / spanX, height / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  const project = ({ lat, lon }) => {
    const p = mercator({ lat, lon });
    return [
      (p.x - min.x) * scale + offsetX,
      (p.y - min.y) * scale + offsetY,
    ];
  };
  project.scale = scale;
  /** Length in SVG units of one kilometre at the bbox centre latitude. */
  project.kmToPx = (() => {
    const midLat = (bbox.north + bbox.south) / 2;
    const a = mercator({ lat: midLat, lon: 0 });
    const b = mercator({ lat: midLat, lon: 0.01 });
    const degKm = haversineKm({ lat: midLat, lon: 0 }, { lat: midLat, lon: 0.01 });
    return ((b.x - a.x) * scale) / degKm;
  })();
  return project;
}

/** Bounding box containing all points, expanded by `padKm`. */
export function bboxOf(points, padKm = 0) {
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const bbox = {
    north: Math.max(...lats),
    south: Math.min(...lats),
    east: Math.max(...lons),
    west: Math.min(...lons),
  };
  return padKm > 0 ? padBbox(bbox, padKm) : bbox;
}

export function padBbox(bbox, padKm) {
  const midLat = (bbox.north + bbox.south) / 2;
  const dLat = padKm / 111.32;
  const dLon = padKm / (111.32 * Math.cos(toRad(midLat)) || 1);
  return {
    north: bbox.north + dLat,
    south: bbox.south - dLat,
    east: bbox.east + dLon,
    west: bbox.west - dLon,
  };
}

/** Square-ish bbox of `sizeKm` across, centred on a point. */
export function bboxAround({ lat, lon }, sizeKm) {
  return padBbox({ north: lat, south: lat, east: lon, west: lon }, sizeKm / 2);
}

/** Inverse of `mercator` for the y axis: normalised y back to latitude. */
export function inverseMercatorLat(y) {
  return toDeg(2 * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - Math.PI / 2);
}

/**
 * Grow a bbox on its short axis until it matches a viewport's aspect ratio.
 *
 * Without this a landscape stretch of coast fitted into a portrait map box
 * leaves most of the box empty and shrinks the coastline to a thread. Growing
 * the bbox instead fills the frame and shows more of the surrounding coast,
 * which is what the reader wants anyway. The latitude case is computed in
 * projected space and inverted, because a degree of latitude is not a constant
 * distance up a Mercator map.
 */
export function bboxToAspect(bbox, width, height) {
  const min = mercator({ lat: bbox.north, lon: bbox.west }); // top-left
  const max = mercator({ lat: bbox.south, lon: bbox.east }); // bottom-right
  const spanX = max.x - min.x;
  const spanY = max.y - min.y;
  if (!(spanX > 0) || !(spanY > 0)) return bbox;

  const target = width / height;
  const current = spanX / spanY;

  if (Math.abs(current - target) < 1e-6) return bbox;

  if (current < target) {
    const pad = ((spanY * target) - spanX) / 2;     // in normalised x units
    const dLon = pad * 360;
    return { ...bbox, east: bbox.east + dLon, west: bbox.west - dLon };
  }

  const pad = ((spanX / target) - spanY) / 2;       // in normalised y units
  return {
    ...bbox,
    north: inverseMercatorLat(min.y - pad),
    south: inverseMercatorLat(max.y + pad),
  };
}

export function bboxContains(bbox, { lat, lon }) {
  return (
    lat <= bbox.north && lat >= bbox.south && lon <= bbox.east && lon >= bbox.west
  );
}

/** Does a polyline have any vertex inside the bbox? */
export function lineIntersectsBbox(line, bbox) {
  return line.some((p) => bboxContains(bbox, p));
}
