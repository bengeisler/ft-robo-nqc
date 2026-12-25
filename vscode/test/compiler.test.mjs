import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { asset, compile, core } from './helpers.mjs';

const at = (p) => [p.file, p.line, p.column, p.endColumn, p.severity, p.message];

test('all examples compile', async () => {
  const names = readdirSync(asset('examples'));
  assert.ok(names.length >= 9);
  await Promise.all(names.map(async (n) => {
    const r = await compile(readFileSync(asset(`examples/${n}`), 'utf8'));
    assert.deepEqual(r.problems, [], n);
    assert.equal(Buffer.from(r.rcx.subarray(0, 4)).toString(), 'RCXI');
  }));
});

test('errors have exact positions; the follow-up error is dropped', async () => {
  const r = await compile('#include "robo.nqh"\ntask main()\n{\n\ty = 2;\n}\n');
  assert.equal(r.rcx, null);
  assert.deepEqual(r.problems.map(at), [['/work/my program.nqc', 3, 1, 2, 'error', "undefined variable 'y'"]]);
});

test('umlauts before an error do not shift it', async () => {
  const r = await compile('task main() { /* für Größe */ y = 2; }');
  const line = 'task main() { /* für Größe */ y = 2; }';
  assert.equal(r.problems[0].column, line.indexOf('y = 2'));
});

test('CRLF, BOM and a missing line end', async () => {
  const r = await compile('\uFEFF#include "robo.nqh"\r\ntask main()\r\n{\r\n  x = 1;\r\n}');
  assert.deepEqual(r.problems.map((p) => [p.line, p.column]), [[3, 2]]);
  assert.ok((await compile('task main() { Wait(1); } // end')).rcx);
});

test('errors without a position and warnings', async () => {
  const none = await compile('void f() {}\n');
  assert.deepEqual(none.problems.map(at), [['/work/my program.nqc', 0, 0, 0, 'error', "task 'main' not defined"]]);
  const warn = await compile('#warning hello\ntask main() {}\n');
  assert.ok(warn.rcx);
  assert.deepEqual(warn.problems.map((p) => p.severity), ['warning']);
});

test('includes: own folder, parent folder, include path, nested', async () => {
  const files = {
    '/work/lib/a.nqh': '#include "b.nqh"\n#define A B\n',
    '/work/b.nqh': '#define B 5\n',
    '/up.nqh': 'int up;\n',
    '/shared/s.nqh': 'void s() { Wait(1); }\n',
  };
  const text = '#include "lib/a.nqh"\n#include "../up.nqh"\n#include "s.nqh"\ntask main() { up = A; s(); }\n';
  const r = await compile(text, files, { includeDirs: ['/shared'] });
  assert.deepEqual(r.problems, []);
  assert.ok(r.rcx);
});

test('an error in an include is reported there', async () => {
  const r = await compile('#include "lib/a.nqh"\ntask main() { f(); }\n', { '/work/lib/a.nqh': '\nvoid f() { z = 3; }\n' });
  assert.deepEqual(at(r.problems[0]).slice(0, 3), ['/work/lib/a.nqh', 1, 11]);
});

test('missing and circular includes', async () => {
  const missing = await compile('#include "no.nqh"\ntask main() {}\n');
  assert.match(missing.problems[0].message, /could not open file no\.nqh/);
  assert.equal(missing.problems[0].line, 0);
  const files = { '/work/a.nqh': '#ifndef A\n#define A 1\n#include "b.nqh"\n#endif\n', '/work/b.nqh': '#include "a.nqh"\n' };
  assert.ok((await compile('#include "a.nqh"\ntask main() { Wait(A); }\n', files)).rcx);
});

test('names of the global variables', async () => {
  const r = await compile('int speed;\nint count;\ntask main() { speed = 1; count = 2; }\n');
  assert.deepEqual([...core.readSymbols(r.rcx).values()], ['speed', 'count']);
});

test('compiling leaves the exit code of the process alone', async () => {
  await compile('nonsense');
  assert.equal(process.exitCode, undefined);
});
