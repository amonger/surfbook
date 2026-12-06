// Stage plumbing: where each pipeline stage reads and writes, plus logging.

import fs from 'node:fs/promises';
import path from 'node:path';

export const ROOT = path.resolve('.');
export const DATA_DIR = path.join(ROOT, 'data');
export const BUILD_DIR = path.join(ROOT, 'build');
export const REGION_DIR = path.join(ROOT, 'regions');

export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

/** data/<region>/<name>.json — the handoff between stages. */
export function stagePath(regionId, name) {
  return path.join(DATA_DIR, regionId, `${name}.json`);
}

export function buildPath(regionId, ...parts) {
  return path.join(BUILD_DIR, regionId, ...parts);
}

export async function loadRegion(regionId) {
  const file = path.join(REGION_DIR, `${regionId}.json`);
  try {
    return await readJson(file);
  } catch (err) {
    if (err.code === 'ENOENT') {
      const available = (await fs.readdir(REGION_DIR))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''));
      throw new Error(
        `unknown region "${regionId}". Available: ${available.join(', ') || '(none)'}`,
      );
    }
    throw err;
  }
}

/** Region id from argv or env, defaulting to devon. */
export function regionArg() {
  const fromArgs = process.argv.slice(2).find((a) => !a.startsWith('-'));
  return fromArgs || process.env.SURFBOOK_REGION || 'devon';
}

export function log(...args) {
  process.stdout.write(`${args.join(' ')}\n`);
}

export function step(name) {
  const started = Date.now();
  log(`\n── ${name}`);
  return (note = '') => log(`   done in ${((Date.now() - started) / 1000).toFixed(1)}s ${note}`);
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}
