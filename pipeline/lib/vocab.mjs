// Controlled vocabulary for the dataset's enumerated fields.
//
// Every one of these fields is a closed set in the source — there is no free
// text — so the tables below are exhaustive, enumerated from all 6,243 records.
// `normalise()` therefore treats an unmapped value as a data-quality warning
// rather than passing it through, which is how a future dataset revision gets
// noticed instead of silently printed.
//
// Regenerate the coverage check with: node pipeline/lib/vocab.mjs --audit

// Values meaning "no answer". The source writes a literal "error" string for
// unanswered questions in some fields and "Don't know" in others.
const NULLISH = new Set([
  '', 'error', "don't know", 'dont know', 'unknown', 'n/a', 'na', 'none', '-', '?',
]);

export function isNullish(value) {
  return value == null || NULLISH.has(String(value).trim().toLowerCase());
}

/**
 * Build a normaliser over a `{ canonical: { source: [...], rank?, short? } }`
 * table. Returns `{ value, unknown }` so callers can audit misses.
 */
function build(name, table) {
  const index = new Map();
  for (const [canonical, entry] of Object.entries(table)) {
    for (const src of [canonical, ...(entry.source ?? [])]) {
      index.set(src.toLowerCase().trim(), canonical);
    }
  }
  const fn = (value) => {
    if (isNullish(value)) return { value: null, unknown: false };
    const hit = index.get(String(value).toLowerCase().trim());
    return hit ? { value: hit, unknown: false } : { value: null, unknown: true };
  };
  fn.field = name;
  fn.table = table;
  fn.canonical = Object.keys(table);
  fn.meta = (canonical) => table[canonical] ?? {};
  fn.rank = (value) => {
    const { value: c } = fn(value);
    return c == null ? null : (table[c]?.rank ?? null);
  };
  fn.short = (value) => {
    const { value: c } = fn(value);
    return c == null ? null : (table[c]?.short ?? c.toLowerCase());
  };
  return fn;
}

// --- Wave type ---------------------------------------------------------------

export const waveType = build('wave_type', {
  'Beach break':     { source: ['Beach-break'], short: 'beach break' },
  'Reef break':      { source: ['Reef-rocky'], short: 'rock reef' },
  'Coral reef':      { source: ['Reef-coral'], short: 'coral reef' },
  'Artificial reef': { source: ['Reef-artificial'], short: 'artificial reef' },
  'Point break':     { source: ['Point-break'], short: 'point' },
  'Sand bar':        { source: ['Sand-bar'], short: 'sandbar' },
  Rivermouth:        { source: ['Rivermouth'], short: 'rivermouth' },
  'Breakwater':      { source: ['breakwater/jetty'], short: 'breakwater' },
});

// --- Quality -----------------------------------------------------------------
// Ordinal. `rank` drives feature-spot selection in stage 05.

export const quality = build('wave_quality', {
  'World class':      { source: ['World Class'], rank: 5 },
  'Totally epic':     { source: ['Totally Epic'], rank: 4 },
  'Regional classic': { source: ['Regional Classic'], rank: 3 },
  Ordinary:           { source: ['Normal'], rank: 2 },
  Sloppy:             { source: [], rank: 1 },
  Choss:              { source: [], rank: 0 },
});

// --- Who it suits ------------------------------------------------------------

export const experience = build('experience', {
  'Beginners welcome':   { source: ['Beginners wave'], rank: 0 },
  'All surfers':         { source: [], rank: 1 },
  'Experienced surfers': { source: [], rank: 2 },
  'Experts only':        { source: ['Pros or kamikaze only...'], rank: 3 },
});

// --- Sea bed -----------------------------------------------------------------

export const bottom = build('spot_bottom', {
  Sand:                { source: ['Sandy'] },
  'Sand over rock':    { source: ['Sandy with rock'] },
  'Flat rock':         { source: ['Flat rocks'] },
  'Flat rock and sand':{ source: ['Flat rocks with sand'] },
  Boulders:            { source: [] },
  Reef:                { source: ['Reef (coral, sharp rocks etc..)', 'Reef (coral,sharp rocks etc..)'] },
  'Reef and sand':     { source: ['Reef (coral,sharp rocks etc..) with sand', 'Reef (coral, sharp rocks etc..) with sand'] },
});

// --- Consistency -------------------------------------------------------------

export const frequency = build('frequency', {
  'Very consistent': { source: ['Very consistent (150 day/year)'], rank: 4, short: 'works most days' },
  Regular:           { source: [], rank: 3, short: 'works regularly' },
  Occasional:        { source: ['Sometimes break'], rank: 2, short: 'works sometimes' },
  Rare:              { source: ['Rarely break (5day/year)'], rank: 1, short: 'rarely breaks' },
});

// --- Tide --------------------------------------------------------------------

export const tide = build('best_tide', {
  'All tides':    { source: [] },
  'Low only':     { source: ['Low tide only'] },
  'Low to mid':   { source: ['Low and mid tide'] },
  'Mid':          { source: ['Mid tide'] },
  'Mid to high':  { source: ['Mid and high tide'] },
  'High only':    { source: ['High tide only'] },
});

export const movement = build('movement', {
  'Rising':        { source: ['Rising tide'] },
  'Falling':       { source: ['Falling tide'] },
  'Either way':    { source: ['Rising and falling tides'] },
});

// --- Ride length -------------------------------------------------------------

export const waveLength = build('wave_length', {
  // The 2009 site spelled this without the space; records transcribed from
  // archived pages use that form.
  'Short':       { source: ['Short (< 50m)', 'Short (<50m)'], rank: 1, short: 'under 50 m' },
  'Normal':      { source: ['Normal (50 to 150m)'], rank: 2, short: '50–150 m' },
  'Long':        { source: ['Long (150 to 300 m)'], rank: 3, short: '150–300 m' },
  'Very long':   { source: ['Very Long (300 to 500 m)'], rank: 4, short: '300–500 m' },
  'Exceptional': { source: ['Exceptional (>500m)'], rank: 5, short: 'over 500 m' },
});

// --- Crowds ------------------------------------------------------------------

export const crowd = build('crowd', {
  Empty:           { source: [], rank: 0 },
  'A few surfers': { source: ['Few surfers'], rank: 1 },
  Crowded:         { source: [], rank: 2 },
  'Very crowded':  { source: ['Ultra crowded'], rank: 3 },
});

// --- Getting there -----------------------------------------------------------

export const accessTime = build('spot_access_time', {
  'Park and paddle':      { source: ['Instant access (< 5min)'], rank: 0, short: 'roadside' },
  'Short walk':           { source: ['short walk (5-15 mn)'], rank: 1, short: '5–15 min walk' },
  'A good walk':          { source: ['good walk (15-30 mn)'], rank: 2, short: '15–30 min walk' },
  'A long walk':          { source: ['long walk (>30 mn)'], rank: 3, short: 'over 30 min walk' },
});

export const easyToFind = build('easy_to_find', {
  'Easy to find': { source: [], rank: 0 },
  'Findable':     { source: ['OK'], rank: 1 },
  'Hard to find': { source: [], rank: 2 },
});

export const publicAccess = build('public_access', {
  'Public access':  { source: [] },
  'Private access': { source: [] },
});

export const specialAccess = build('special_access', {
  'Four-wheel drive': { source: ['4x4'] },
  'Long paddle or boat': { source: ['Paddle > 20mn or Boat'] },
  'Boat only':        { source: ['By boat only'] },
  'Plane only':       { source: ['By plane only'] },
});

export const waveDirection = build('wave_direction', {
  'Right and left': { source: [], short: 'both ways' },
  Right:            { source: [], short: 'right' },
  Left:             { source: [], short: 'left' },
});

// --- Swell size windows ------------------------------------------------------
// Kept as a closed set because the strings are inconsistently spaced and the
// book prints them in a fixed metric/imperial format.

export const startsWorkingAt = build('starts_working_at', {
  'Under 1 m':  { source: ['Less than 1m / 3ft'], rank: 1, short: 'under 1 m · 3 ft' },
  '1–1.5 m':    { source: ['1.0m-1.5m / 3ft-5ft'], rank: 2, short: '1–1.5 m · 3–5 ft' },
  '1.5–2 m':    { source: ['1.5m-2m /5ft-6ft'], rank: 3, short: '1.5–2 m · 5–6 ft' },
  '2–2.5 m':    { source: ['2m-2.5m / 6ft-8ft'], rank: 4, short: '2–2.5 m · 6–8 ft' },
  '2.5–3 m':    { source: ['2.5m-3m / 8ft-10ft'], rank: 5, short: '2.5–3 m · 8–10 ft' },
  '3–3.5 m':    { source: ['3m-3.5m / 10ft-12ft'], rank: 6, short: '3–3.5 m · 10–12 ft' },
  'Over 3.5 m': { source: ['Over 3.5m / 12ft'], rank: 7, short: 'over 3.5 m · 12 ft' },
});

export const holdsUpTo = build('holds_up_to', {
  '1 m plus':   { source: ['1m+ / 3ft+'], rank: 1, short: '1 m+ · 3 ft+' },
  '2 m plus':   { source: ['2m+ / 6ft+'], rank: 2, short: '2 m+ · 6 ft+' },
  '2.5 m plus': { source: ['2.5m+ / 8ft+'], rank: 3, short: '2.5 m+ · 8 ft+' },
  '3 m plus':   { source: ['3m+ / 10ft+'], rank: 4, short: '3 m+ · 10 ft+' },
  '4 m plus':   { source: ['4m+ / 12ft'], rank: 5, short: '4 m+ · 12 ft+' },
  '5 m plus':   { source: ['5m / 16 ft and over'], rank: 6, short: '5 m+ · 16 ft+' },
});

export const distance = build('distance', {
  'In town':      { source: ['In the city'], rank: 0 },
  'Short drive':  { source: ['Take a car'], rank: 1 },
  'Day trip':     { source: [], rank: 2 },
  'Weekend trip': { source: ['Week-end trip'], rank: 3 },
  'Surf trip':    { source: [], rank: 4 },
  'Pilgrimage':   { source: ['Sell the house, wife and kids'], rank: 5 },
});

// --- Character tags ---------------------------------------------------------

export const power = build('power', {
  Powerful:  { source: [] },
  Hollow:    { source: [] },
  Fast:      { source: [] },
  Slabbing:  { source: ['Slab'] },
  Ledgy:     { source: ['Ledgey'] },
  Fun:       { source: [] },
  Ordinary:  { source: [] },
  Gutless:   { source: ['Powerless'] },
});

// --- Dangers -----------------------------------------------------------------

export const danger = build('dangers', {
  Rocks:               { source: [] },
  'Rips and undertow': { source: ['Rips / undertow'] },
  Localism:            { source: [] },
  Sharks:              { source: [] },
  'Shark nets':        { source: ['Shark protected'] },
  'Sea urchins':       { source: ['Urchins'] },
  Pollution:           { source: [] },
  'Man-made hazards':  { source: ['Man-made danger (buoys etc..)'] },
  'Private beach':     { source: [] },
  'Nudist beach':      { source: ['Nudist colony (France only!)'] },
  Mines:               { source: ['Mines (Angola only !)'] },
});

/**
 * Some danger checkboxes are scoped by the form to one country, or describe
 * hazards absent from temperate Atlantic water. Drop them by rule.
 */
const DANGER_SCOPE = {
  'Nudist beach': { countries: ['FR'], why: 'form option is labelled "France only"' },
  Mines: { countries: ['AO'], why: 'form option is labelled "Angola only"' },
  'Shark nets': { countries: ['ZA', 'AU'], why: 'netted beaches exist only in South Africa and Australia' },
  'Sea urchins': { countries: ['*warm'], why: 'not a hazard in UK waters' },
};
const WARM_WATER_COUNTRIES = new Set(['AU', 'ZA', 'ID', 'BR', 'MX', 'CR', 'PT', 'ES', 'MA', 'US', 'FR', 'IT', 'GR']);

export function filterDangers(list, { country = 'GB' } = {}) {
  const dangers = [];
  const dropped = [];
  const unknown = [];
  for (const raw of list ?? []) {
    if (isNullish(raw)) continue;
    const { value, unknown: miss } = danger(raw);
    if (miss) { unknown.push(raw); continue; }
    const scope = DANGER_SCOPE[value];
    if (scope) {
      const allowed = scope.countries.includes('*warm')
        ? WARM_WATER_COUNTRIES.has(country)
        : scope.countries.includes(country);
      if (!allowed) { dropped.push({ value, reason: scope.why }); continue; }
    }
    if (!dangers.includes(value)) dangers.push(value);
  }
  return { dangers, dropped, unknown };
}

/** Normalise a list field with a built normaliser, collecting unknowns. */
export function normaliseList(list, fn) {
  const values = [];
  const unknown = [];
  for (const raw of list ?? []) {
    if (isNullish(raw)) continue;
    const { value, unknown: miss } = fn(raw);
    if (miss) unknown.push(raw);
    else if (!values.includes(value)) values.push(value);
  }
  return { values, unknown };
}

// --- Self-audit --------------------------------------------------------------
// `node pipeline/lib/vocab.mjs --audit [path-to-dataset]` proves the tables
// still cover every value in the dataset. Run it after any dataset refresh.

const AUDIT_FIELDS = [
  ['wave_type', waveType], ['wave_quality', quality], ['experience', experience],
  ['spot_bottom', bottom], ['frequency', frequency], ['best_tide', tide],
  ['movement', movement], ['wave_length_normal', waveLength],
  ['wave_length_best', waveLength], ['week_crowd', crowd], ['weekend_crowd', crowd],
  ['spot_access_time', accessTime], ['easy_to_find', easyToFind],
  ['public_access', publicAccess], ['special_access', specialAccess],
  ['wave_direction', waveDirection], ['starts_working_at', startsWorkingAt],
  ['holds_up_to', holdsUpTo], ['distance', distance],
];
const AUDIT_LISTS = [['power', power], ['dangers', danger]];

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--audit')) {
  const { default: fsp } = await import('node:fs/promises');
  const file = process.argv.find((a) => a.endsWith('.json')) ?? 'surf-server/finaldata.json';
  const all = JSON.parse(await fsp.readFile(file, 'utf8'));
  let misses = 0;
  for (const [field, fn] of AUDIT_FIELDS) {
    const bad = new Map();
    for (const s of all) {
      const { unknown } = fn(s[field]);
      if (unknown) bad.set(s[field], (bad.get(s[field]) ?? 0) + 1);
    }
    for (const [v, n] of bad) { console.log(`UNMAPPED ${field}: ${JSON.stringify(v)} (${n}x)`); misses += n; }
  }
  for (const [field, fn] of AUDIT_LISTS) {
    const bad = new Map();
    for (const s of all) {
      for (const v of s[field] ?? []) {
        if (isNullish(v)) continue;
        if (fn(v).unknown) bad.set(v, (bad.get(v) ?? 0) + 1);
      }
    }
    for (const [v, n] of bad) { console.log(`UNMAPPED ${field}: ${JSON.stringify(v)} (${n}x)`); misses += n; }
  }
  console.log(misses === 0
    ? `vocabulary covers all enumerated values in ${all.length} records`
    : `${misses} unmapped values — add them to pipeline/lib/vocab.mjs`);
  process.exit(misses === 0 ? 0 : 1);
}
