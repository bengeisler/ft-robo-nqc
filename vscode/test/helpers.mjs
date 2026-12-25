import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const core = require('../dist/core.cjs');
export const asset = (p) => fileURLToPath(new URL(`../dist/assets/${p}`, import.meta.url));
export const ext = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));

export const compiler = new core.Compiler(require(asset('nqc.js')), { 'robo.nqh': readFileSync(asset('robo.nqh'), 'utf8') });

/** Compile text; files: other files by absolute path. */
export const compile = (text, files = {}, options = {}) =>
  compiler.compile({ file: '/work/my program.nqc', text, readFile: (f) => files[f], ...options });

export async function rcx(text) {
  const r = await compile(text);
  if (!r.rcx) throw new Error(r.output);
  return r.rcx;
}

export async function until(condition, what, ms = 3000) {
  const end = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
