// compiler.ts - run the NQC compiler (WebAssembly) on a program and its
// includes and turn its messages into problems with exact positions.
//
// SPDX-License-Identifier: MIT
import * as path from 'node:path';

export interface Problem {
  file: string;            // path on disk; '' if NQC gave no position
  line: number;            // from 0
  column: number;          // from 0, in UTF-16 units
  endColumn: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface CompileInput {
  file: string;                                   // absolute path of the program
  text: string;
  includeDirs?: string[];                         // absolute paths
  readFile(file: string): string | undefined;     // undefined: no such file
}

export interface CompileResult {
  rcx: Uint8Array | null;
  problems: Problem[];
  output: string;
}

interface NqcModule {
  FS: {
    mkdirTree(p: string): void;
    writeFile(p: string, data: string | Uint8Array): void;
    readFile(p: string): Uint8Array;
    chdir(p: string): void;
  };
  callMain(args: string[]): number;
}
export type NqcFactory = (opts: { print(t: string): void; printErr(t: string): void }) => Promise<NqcModule>;

const HEADERS = '/robo';                          // the bundled headers
const OUT = '/program.rcx';

// Files keep their path below /disk in the compiler's file system, so that
// includes like "../lib/x.nqh" work.
const toVirtual = (file: string) => `/disk/${file.replace(/\\/g, '/').replace(/^\/+/, '')}`;

/** NQC wants a line end at the end of the file and knows only LF. */
const normalize = (text: string) => {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return t.endsWith('\n') ? t : `${t}\n`;
};

export class Compiler {
  /** headers: files that every program can include, e.g. robo.nqh */
  constructor(private readonly factory: NqcFactory, private readonly headers: Record<string, string>) {}

  async compile(input: CompileInput): Promise<CompileResult> {
    const lines: string[] = [];
    const add = (t: string) => { lines.push(t); };
    // a new instance every time: NQC keeps global state between runs
    const nqc = await this.factory({ print: add, printErr: add });

    const sources = new Map<string, { file: string; text: string }>();    // by virtual path
    const cwd = path.dirname(input.file);
    const dirs = [cwd, ...(input.includeDirs ?? [])];
    const put = (file: string, raw: string) => {
      const v = toVirtual(file);
      if (sources.has(v)) return;
      const text = normalize(raw);
      sources.set(v, { file, text });
      nqc.FS.mkdirTree(path.posix.dirname(v));
      nqc.FS.writeFile(v, text);
      // NQC looks for includes in the current folder, then in the -I folders
      // (not next to the including file)
      for (const m of text.matchAll(/^[ \t]*#[ \t]*include[ \t]*"([^"\n]+)"/gm)) {
        for (const dir of dirs) {
          const candidate = path.resolve(dir, m[1]);
          const content = sources.has(toVirtual(candidate)) ? undefined : input.readFile(candidate);
          if (content !== undefined) { put(candidate, content); break; }
          if (sources.has(toVirtual(candidate))) break;
        }
      }
    };

    nqc.FS.mkdirTree(HEADERS);
    for (const [name, text] of Object.entries(this.headers)) nqc.FS.writeFile(`${HEADERS}/${name}`, normalize(text));
    for (const dir of dirs) nqc.FS.mkdirTree(toVirtual(dir));
    put(input.file, input.text);
    nqc.FS.chdir(toVirtual(cwd));

    const args = ['-TRCX2', ...dirs.slice(1).map((d) => `-I${toVirtual(d)}/`), `-I${HEADERS}/`,
      `-O${OUT}`, `./${path.basename(input.file)}`];
    const exitCode = process.exitCode;            // emscripten sets it
    let rc: number;
    try {
      rc = nqc.callMain(args);
    } catch (e) {
      add(`Compiler crashed: ${e instanceof Error ? e.message : String(e)}`);
      rc = -1;
    } finally {
      process.exitCode = exitCode;
    }

    const problems = parseMessages(lines, (name) => {
      const v = path.posix.resolve(toVirtual(cwd), name);
      return sources.get(v) ?? { file: '', text: '' };
    });
    if (rc !== 0 && !problems.some((p) => p.severity === 'error')) {
      problems.push({ file: '', line: 0, column: 0, endColumn: 0, severity: 'error', message: lines.join(' ').trim() || `NQC failed (${rc})` });
    }
    for (const p of problems) if (!p.file) p.file = input.file;
    return { rcx: rc === 0 ? nqc.FS.readFile(OUT) : null, problems, output: lines.join('\n') };
  }
}

/** Column in UTF-16 units for a column in bytes (NQC counts UTF-8 bytes). */
function byteToColumn(line: string, bytes: number): number {
  return Buffer.from(line, 'utf8').subarray(0, bytes).toString('utf8').length;
}

/**
 * NQC's messages:
 *   # Error: undefined variable 'y'
 *   File "program.nqc" ; line 7
 *   #  y = 2;
 *   #  ^
 *   #------...
 * The two last lines are missing when there is no position.
 */
export function parseMessages(lines: string[], source: (name: string) => { file: string; text: string }): Problem[] {
  const problems: Problem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^# (Error|Warning): (.*)$/);
    if (!head) continue;
    const p: Problem = {
      file: '', line: 0, column: 0, endColumn: 0,
      severity: head[1] === 'Error' ? 'error' : 'warning', message: head[2],
    };
    const where = lines[i + 1]?.match(/^File "(.*)" ; line (\d+)$/);
    if (where) {
      const src = source(where[1]);
      p.file = src.file;
      p.line = Number(where[2]) - 1;
      const text = src.text.split('\n')[p.line] ?? '';
      const mark = lines[i + 3]?.match(/^# ( *)(\^+)/);
      if (mark) {
        p.column = byteToColumn(text, mark[1].length);
        p.endColumn = byteToColumn(text, mark[1].length + mark[2].length);
      } else {
        p.column = text.length - text.trimStart().length;
        p.endColumn = text.length;
      }
      if (!src.file) p.message = `${p.message} (in ${where[1]}, line ${where[2]})`;
      if (!src.file) p.line = p.column = p.endColumn = 0;
    }
    // "undefined variable" is followed by "not a legal target" for the same word
    const last = problems.at(-1);
    if (last && last.file === p.file && last.line === p.line && last.column === p.column
      && /not a legal target/.test(p.message) && /undefined variable/.test(last.message)) continue;
    problems.push(p);
  }
  return problems;
}

/** Names of the global variables (index -> name) from the end of an .rcx file. */
export function readSymbols(rcx: Uint8Array): Map<number, string> {
  const map = new Map<number, string>();
  const dv = new DataView(rcx.buffer, rcx.byteOffset, rcx.byteLength);
  const fragments = dv.getUint16(6, true);
  const symbols = dv.getUint16(8, true);
  let off = 12;
  for (let i = 0; i < fragments; i++) off += 4 + ((dv.getUint16(off + 2, true) + 3) & ~3);
  for (let i = 0; i < symbols && off + 4 <= rcx.length; i++) {
    const [type, index, len] = rcx.subarray(off, off + 3);
    const name = new TextDecoder().decode(rcx.subarray(off + 4, off + 4 + Math.max(0, len - 1)));
    if (type === 2 && index < 32 && !map.has(index)) map.set(index, name);
    off += 4 + len;
  }
  return map;
}
