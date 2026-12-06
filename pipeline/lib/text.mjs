// Text normalisation. The source dataset is two decades of user-submitted prose
// that has been HTML-escaped (sometimes twice), so it needs real cleaning before
// it can be typeset.

import he from 'he';

/**
 * Decode entities repeatedly — the data contains `&amp;quot;` and similar
 * double-escaped sequences — then turn `<br>` into real paragraph breaks.
 */
export function decodeSource(raw) {
  if (!raw) return '';
  let s = String(raw);
  for (let i = 0; i < 3 && /&[a-z#0-9]+;/i.test(s); i++) s = he.decode(s);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/?(p|div)[^>]*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ''); // strip any surviving markup
  return s;
}

/** Collapse whitespace, normalise punctuation, drop filler-only content. */
export function cleanProse(raw) {
  let s = decodeSource(raw);
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/ *\n */g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  s = s.trim();
  // Typographic niceties for print.
  s = s.replace(/(\w)'(\w)/g, '$1’$2');      // don't -> don’t
  s = s.replace(/(\w)'(?=\s|$|[.,;:!?)])/g, '$1’'); // minutes' -> minutes’
  s = s.replace(/(^|[\s(])"/g, '$1“').replace(/"/g, '”');
  s = s.replace(/\.\.\./g, '…');
  s = s.replace(/ -- | - /g, ' – ');
  // Contributors typed straight into a web form, and a dozen sentences in this
  // dataset run together with no space after the stop. Only the unambiguous
  // cases are repaired: a lower-case letter, a stop, then a capital; or a comma
  // followed by any letter. A stop followed by lower case is left alone,
  // because that is where "e.g." and web addresses live.
  s = s.replace(/([a-z])([.!?])([)\]”’]?)([A-Z])/g, '$1$2$3 $4');
  s = s.replace(/([a-z]),([A-Za-z])/g, '$1, $2');
  return s;
}

/**
 * Split into paragraphs.
 *
 * The source mixes two kinds of line break: deliberate `<br />` paragraphing,
 * and hard-wrapping left over from a fixed-width textarea. Splitting on every
 * newline shatters sentences ("Schools, / campsites, pubs..."), so a single
 * break only ends a paragraph when the line before it ends a sentence. Blank
 * lines always end one.
 */
export function paragraphs(raw) {
  const s = cleanProse(raw);
  if (!s) return [];
  const out = [];
  let current = '';
  for (const block of s.split(/\n{2,}/)) {
    for (const line of block.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      current = current ? `${current} ${trimmed}` : trimmed;
      if (/[.!?…][”’")\]]?$/.test(trimmed)) {
        out.push(current);
        current = '';
      }
    }
    if (current) { out.push(current); current = ''; }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Paragraphs, then glued back together so very short fragments do not become
 * their own paragraph. Used for body copy; `paragraphs()` is the raw split.
 */
export function proseBlocks(raw, { minWords = 18 } = {}) {
  const parts = paragraphs(raw);
  const out = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev && wordCount(prev) < minWords) out[out.length - 1] = `${prev} ${p}`;
    else out.push(p);
  }
  // A trailing stub reads better attached to what precedes it.
  if (out.length > 1 && wordCount(out[out.length - 1]) < minWords) {
    const tail = out.pop();
    out[out.length - 1] = `${out[out.length - 1]} ${tail}`;
  }
  return out;
}

/** Sentence-ish split, good enough for pulling a pull-quote or a lede. */
export function sentences(raw) {
  const s = cleanProse(raw).replace(/\n+/g, ' ');
  if (!s) return [];
  return s
    .split(/(?<=[.!?])\s+(?=[A-Z0-9“"'])/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function wordCount(raw) {
  const s = cleanProse(raw);
  return s ? s.split(/\s+/).length : 0;
}

/** First n sentences, capped at maxChars, used for standfirsts and captions. */
export function excerpt(raw, { maxChars = 240, maxSentences = 3 } = {}) {
  const parts = sentences(raw).slice(0, maxSentences);
  let out = '';
  for (const p of parts) {
    if (out && (out + ' ' + p).length > maxChars) break;
    out = out ? `${out} ${p}` : p;
    if (out.length >= maxChars) break;
  }
  if (!out) return '';
  if (out.length > maxChars) out = out.slice(0, maxChars - 1).replace(/\s+\S*$/, '') + '…';
  return out;
}

export function slugify(s) {
  return String(s)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'untitled';
}

/** Dataset names are inconsistently cased ("gwithian", "Jabba_s", "LUSTY"). */
export function titleCaseName(raw) {
  let s = decodeSource(raw).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const LOWER = new Set(['of', 'the', 'and', 'at', 'on', 'in', 'to', 'by', 'a', 'an', 'de', 'le', 'la']);
  const ROMAN = /^(?:i{1,3}|iv|v|vi{1,3}|ix|x)$/i;
  const allCaps = s === s.toUpperCase();
  const allLower = s === s.toLowerCase();
  if (!allCaps && !allLower) return s; // already deliberately cased
  const words = s.toLowerCase().split(' ');
  return words
    .map((w, i) => {
      if (i > 0 && LOWER.has(w)) return w;
      if (ROMAN.test(w)) return w.toUpperCase();
      return w.replace(/^([a-z])/, (m) => m.toUpperCase())
              .replace(/^(mc|o[’'])([a-z])/, (_, p, c) => p + c.toUpperCase());
    })
    .join(' ');
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Strip the markup Commons puts in its Artist/Credit metadata fields. */
export function stripWikiHtml(s) {
  if (!s) return '';
  return cleanProse(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
