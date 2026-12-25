// symbols.ts - names defined in an NQC source, for completion and hover.
//
// SPDX-License-Identifier: MIT

export interface UserSymbol {
  name: string;
  kind: 'task' | 'sub' | 'function' | 'macro' | 'variable';
  signature: string;
  params: string[];
  doc: string;               // the comment above the definition
}

/** Replace comments and strings by spaces, so that positions stay the same. */
function blank(text: string): string {
  return text.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"[^"\n]*"?/g, (m) => m.replace(/[^\n]/g, ' '));
}

function commentAbove(lines: string[], line: number): string {
  const out: string[] = [];
  let i = line - 1;
  while (i >= 0 && /^\s*\/\//.test(lines[i])) out.unshift(lines[i--].replace(/^\s*\/\/+ ?/, ''));
  return out.join('\n').trim();
}

export function userSymbols(text: string): UserSymbol[] {
  const lines = text.split('\n');
  const code = blank(text);
  const found = new Map<string, UserSymbol>();
  const add = (index: number, s: Omit<UserSymbol, 'doc'>) => {
    if (found.has(s.name)) return;
    found.set(s.name, { ...s, doc: commentAbove(lines, code.slice(0, index).split('\n').length - 1) });
  };
  const split = (params: string) => params.split(',').map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean);

  for (const m of code.matchAll(/^[ \t]*(task|sub|void)[ \t]+(\w+)[ \t]*\(([^)]*)\)/gm)) {
    const params = split(m[3]);
    const kind = m[1] === 'void' ? 'function' : m[1] as 'task' | 'sub';
    add(m.index + m[0].indexOf(m[1]), { name: m[2], kind, signature: `${m[1]} ${m[2]}(${params.join(', ')})`, params });
  }
  for (const m of code.matchAll(/^[ \t]*#[ \t]*define[ \t]+(\w+)(\([^)\n]*\))?/gm)) {
    const line = code.slice(0, m.index).split('\n').length - 1;
    const value = lines[line].slice(m[0].length).replace(/\/\/.*$/, '').trim();
    add(m.index, {
      name: m[1], kind: 'macro', signature: `#define ${m[1]}${m[2] ?? ''} ${value}`.trim(),
      params: m[2] ? split(m[2].slice(1, -1)) : [],
    });
  }
  for (const m of code.matchAll(/\bint[ \t]+([^;(){}\n]+)[;\n]/g)) {
    for (const part of m[1].split(',')) {
      const name = part.match(/^\s*(\w+)/)?.[1];
      if (name) add(m.index, { name, kind: 'variable', signature: `int ${name}${part.match(/\[[^\]]*\]/)?.[0] ?? ''}`, params: [] });
    }
  }
  return [...found.values()];
}
