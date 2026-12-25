import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { API } from '../language/api.mjs';
import { asset, compile, core, ext } from './helpers.mjs';

const require = createRequire(import.meta.url);
const oniguruma = require('vscode-oniguruma');
const { INITIAL, Registry, parseRawGrammar } = require('vscode-textmate');

async function loadGrammar() {
  await oniguruma.loadWASM(readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer);
  const file = ext('dist/nqc.tmLanguage.json');
  const registry = new Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (p) => new oniguruma.OnigScanner(p),
      createOnigString: (s) => new oniguruma.OnigString(s),
    }),
    loadGrammar: async () => parseRawGrammar(readFileSync(file, 'utf8'), file),
  });
  return registry.loadGrammar('source.nqc');
}
const grammar = await loadGrammar();

/** [text, innermost scope] of every token that isn't blank */
function tokens(source) {
  let stack = INITIAL;
  const out = [];
  for (const line of source.split('\n')) {
    const r = grammar.tokenizeLine(line, stack);
    stack = r.ruleStack;
    for (const t of r.tokens) {
      const text = line.slice(t.startIndex, t.endIndex).trim();
      if (text) out.push([text, t.scopes.at(-1).replace(/\.nqc$/, '')]);
    }
  }
  return out;
}
const scope = (source, text) => tokens(source).find((t) => t[0] === text)?.[1];

test('highlighting', () => {
  const src = `#include "robo.nqh"
#define SPEED 0x1F
int n = 12; // count /* no
/* multi
task line */ task main()
{
  until (SENSOR_1 == 1);
  start blink;
  OnFwd(OUT_A + M2); myFunction(true);
}
sub blink() { }`;
  assert.equal(scope(src, '#include'), 'keyword.control.directive.include');
  assert.equal(scope(src, '"robo.nqh"'), 'string.quoted.double.include');
  assert.equal(scope(src, 'SPEED'), 'entity.name.function.preprocessor');
  assert.equal(scope(src, '0x1F'), 'constant.numeric.hex');
  assert.equal(scope(src, 'int'), 'storage.type');
  assert.equal(scope(src, 'count /* no'), 'comment.line.double-slash');
  assert.equal(scope(src, 'task line'), 'comment.block');
  assert.equal(scope(src, 'main'), 'entity.name.function');
  assert.equal(scope(src, 'until'), 'keyword.control');
  assert.equal(scope(src, 'SENSOR_1'), 'support.constant');
  assert.equal(scope(src, 'start'), 'keyword.control.task');
  assert.equal(scope(src, 'blink'), 'entity.name.function');
  assert.equal(scope(src, 'OnFwd'), 'support.function');
  assert.equal(scope(src, 'M2'), 'support.constant');
  assert.equal(scope(src, 'myFunction'), 'entity.name.function');
  assert.equal(scope(src, 'true'), 'constant.language');
});

test('every name of the API is highlighted', () => {
  for (const e of API) {
    const s = tokens(`x ${e.name} y`).find((t) => t[0] === e.name)?.[1];
    assert.match(s ?? 'none', /^(support|keyword|storage|constant)/, e.name);
  }
});

test('every function and constant exists in the compiler with these parameters', async () => {
  // compile a use of each; one program per group keeps within NQC's limits
  const args = {
    outputs: 'OUT_A', sensor: 'SENSOR_1', config: 'SENSOR_TOUCH', event: '1', source: 'SENSOR_1', condition: 'true',
  };
  const lines = API.filter((e) => e.kind !== 'keyword').map((e) => {
    if (e.kind === 'constant') return `x = ${/^SENSOR_[1-8]$|^I[1-8]$|^INPUT_/.test(e.name) ? e.name : `(${e.name})`};`;
    const isRobo = e.name === 'SetRoboEvent';
    const use = `${e.name}(${e.params.map((p) => (isRobo && p === 'source' ? 'EVENT_SRC_I4' : args[p] ?? '1')).join(', ')})`;
    return { use, name: e.name };
  });
  const failures = [];
  await Promise.all(lines.map(async (l) => {
    const forms = typeof l === 'string' ? [l] : [`${l.use};`, `x = ${l.use};`];
    let last;
    for (const f of forms) {
      last = await compile(`#include "robo.nqh"\ntask main() { int x; ${f} }\n`);
      if (last.rcx) return;
    }
    failures.push(`${forms[0]} ${last.problems[0]?.message}`);
  }));
  assert.deepEqual(failures, []);
});

test('every public name of robo.nqh is in the API', () => {
  const known = new Set(API.map((e) => e.name));
  const names = [...readFileSync(asset('robo.nqh'), 'utf8').matchAll(/^#define\s+([A-Za-z]\w*)/gm)].map((m) => m[1]);
  assert.ok(names.length > 40);
  assert.deepEqual(names.filter((n) => n !== 'ROBO_NQH' && !known.has(n)), []);
});

test('names defined in the program', () => {
  const text = `#define SPEED 7 // fast
#define TWICE(x) ((x)*2)
int a, b = 3;   // int c;
// Drives forward.
// Then stops.
void drive(int time, const int &power)
{
  int local;
}
sub beep() { }
task main() { }`;
  const s = Object.fromEntries(core.userSymbols(text).map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(s).sort(), ['SPEED', 'TWICE', 'a', 'b', 'beep', 'drive', 'local', 'main']);
  assert.equal(s.SPEED.signature, '#define SPEED 7');
  assert.deepEqual(s.TWICE.params, ['x']);
  assert.equal(s.drive.doc, 'Drives forward.\nThen stops.');
  assert.equal(s.drive.signature, 'void drive(int time, const int &power)');
  assert.equal(s.main.kind, 'task');
});

test('the examples have no unknown words in capitals', () => {
  // a constant that the highlighting doesn't know would show here
  for (const n of readdirSync(asset('examples'))) {
    const text = readFileSync(asset(`examples/${n}`), 'utf8');
    const own = new Set(core.userSymbols(text).map((s) => s.name));
    for (const [word, s] of tokens(text)) {
      if (/^(OUT|SENSOR|INPUT|EVENT|ACQUIRE|SOUND)_\w+$/.test(word) && !own.has(word)) assert.match(s, /^support/, `${n}: ${word}`);
    }
  }
});
