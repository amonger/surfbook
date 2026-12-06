// Cached, rate-limited, retrying HTTP. Every external response is written to
// .cache/ keyed by request, so re-running the pipeline is offline and instant.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const CACHE_DIR = path.resolve('.cache');

const UA = 'surfbook/0.1 (regional surf book pipeline; contact: haveacigaro@gmail.com)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Per-host politeness: minimum gap between requests to the same host. */
const HOST_DELAY_MS = {
  'overpass-api.de': 2000,
  'overpass.kumi.systems': 1500,
  'overpass.private.coffee': 1500,
  'commons.wikimedia.org': 250,
  'en.wikipedia.org': 250,
  'upload.wikimedia.org': 120,
  default: 400,
};
const lastHit = new Map();

async function throttle(host) {
  const gap = HOST_DELAY_MS[host] ?? HOST_DELAY_MS.default;
  const last = lastHit.get(host) ?? 0;
  const wait = last + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(host, Date.now());
}

function keyFor(url, body) {
  return createHash('sha1').update(`${url}|${body ?? ''}`).digest('hex');
}

async function readCache(file) {
  try {
    return await fs.readFile(file);
  } catch {
    return null;
  }
}

/**
 * Fetch with disk cache. Returns `{ buffer, fromCache }`.
 *
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} [opts.body]     POST body (urlencoded); omit for GET
 * @param {string} [opts.ns]       cache sub-directory, for tidiness
 * @param {string} [opts.ext]      cache file extension
 * @param {number} [opts.retries]
 * @param {(buf: Buffer) => boolean} [opts.validate] reject bad-but-200 responses
 */
export async function fetchCached(opts) {
  const {
    url, body, ns = 'misc', ext = 'bin', retries = 4,
    validate, timeoutMs = 60000, label,
  } = opts;

  const dir = path.join(CACHE_DIR, ns);
  const file = path.join(dir, `${keyFor(url, body)}.${ext}`);
  const cached = await readCache(file);
  if (cached && cached.length && (!validate || validate(cached))) {
    return { buffer: cached, fromCache: true };
  }

  const host = new URL(url).host;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      const backoff = Math.min(30000, 2000 * 2 ** (attempt - 1));
      process.stderr.write(`    retry ${attempt}/${retries} in ${backoff}ms — ${label ?? url}\n`);
      await sleep(backoff);
    }
    await throttle(host);
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(url, {
        method: body == null ? 'GET' : 'POST',
        headers: {
          'User-Agent': UA,
          ...(body == null
            ? {}
            : { 'Content-Type': 'application/x-www-form-urlencoded' }),
        },
        body,
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));

      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} ${res.statusText}`);
        // 4xx other than rate-limiting will not change on retry — a missing
        // Wikipedia article is a fact, not a transient failure.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          err.terminal = true;
        }
        throw err;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('empty response');
      if (validate && !validate(buf)) {
        throw new Error(`response failed validation: ${buf.subarray(0, 120).toString()}`);
      }
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, buf);
      return { buffer: buf, fromCache: false };
    } catch (err) {
      lastErr = err;
      if (err.terminal) break;
    }
  }
  const err = new Error(
    `fetch failed: ${label ?? url}\n  ${lastErr?.message}`,
  );
  err.terminal = lastErr?.terminal ?? false;
  throw err;
}

/**
 * Fetch JSON.
 *
 * `validateJson(data)` is checked against the parsed body, both for fresh
 * responses and for anything already in the cache, so a response that was
 * wrong when it was stored is re-fetched rather than reused.
 */
export async function fetchJson(opts) {
  const { validateJson, ...rest } = opts;
  const { buffer, fromCache } = await fetchCached({
    ext: 'json',
    validate: (b) => {
      const first = b.subarray(0, 1).toString();
      if (first !== '{' && first !== '[') return false;
      if (!validateJson) return true;
      try {
        return validateJson(JSON.parse(b.toString('utf8')));
      } catch {
        return false;
      }
    },
    ...rest,
  });
  return { data: JSON.parse(buffer.toString('utf8')), fromCache };
}

/**
 * Fetch from a MediaWiki API.
 *
 * MediaWiki signals overload and bad requests with HTTP 200 and an `error`
 * object in the body — `cirrussearch-too-busy-error` is common on Commons
 * geosearch. Without this check those get treated as "no results" and cached,
 * which silently leaves the best spot in the book with no photograph.
 */
export async function mediawikiJson(opts) {
  return fetchJson({
    retries: 5,
    ...opts,
    validateJson: (data) => {
      if (data?.error) {
        process.stderr.write(`    mediawiki error: ${data.error.code} — ${opts.label ?? ''}\n`);
        return false;
      }
      return opts.validateJson ? opts.validateJson(data) : true;
    },
  });
}

/**
 * Overpass with endpoint fallback — the public instances are frequently at
 * capacity, and a 200 response can still carry an HTML error page.
 */
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export async function overpass(query, label) {
  const body = new URLSearchParams({ data: query }).toString();
  let lastErr;
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const { data, fromCache } = await fetchJson({
        url, body, ns: 'overpass', retries: 2, timeoutMs: 120000,
        label: `overpass ${label ?? ''} via ${new URL(url).host}`,
      });
      if (!Array.isArray(data.elements)) throw new Error('no elements[] in response');
      return { elements: data.elements, fromCache };
    } catch (err) {
      lastErr = err;
      process.stderr.write(
        `    overpass endpoint failed (${new URL(url).host}), trying next\n`,
      );
    }
  }
  throw new Error(`all Overpass endpoints failed for ${label}\n  ${lastErr?.message}`);
}
