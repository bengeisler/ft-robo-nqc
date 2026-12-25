// language.ts - completion and hover for NQC.
//
// SPDX-License-Identifier: MIT
import * as vscode from 'vscode';
import { API, API_BY_NAME } from '../language/api.mjs';
import { userSymbols, type UserSymbol } from './symbols';

type ApiEntry = { name: string; kind: string; doc: string; signature: string; params: string[] };

const BLOCKS: Record<string, string> = {
  task: 'task ${1:main}()\n{\n\t$0\n}',
  sub: 'sub ${1:name}()\n{\n\t$0\n}',
  if: 'if (${1:condition}) {\n\t$0\n}',
  while: 'while (${1:true}) {\n\t$0\n}',
  repeat: 'repeat (${1:10}) {\n\t$0\n}',
  monitor: 'monitor (EVENT_MASK(${1:1})) {\n\t$0\n}\ncatch {\n\t\n}',
  acquire: 'acquire (${1:ACQUIRE_OUT_A}) {\n\t$0\n}\ncatch {\n\t\n}',
};

function call(name: string, params: string[]): vscode.SnippetString {
  const s = new vscode.SnippetString(name).appendText('(');
  params.forEach((p, i) => {
    if (i) s.appendText(', ');
    s.appendPlaceholder(p.replace(/^.*?(\w+)$/, '$1'));
  });
  return s.appendText(')');
}

function markdown(signature: string, doc: string): vscode.MarkdownString {
  return new vscode.MarkdownString().appendCodeblock(signature, 'nqc').appendMarkdown(doc);
}

const K = vscode.CompletionItemKind;
const API_KINDS: Record<string, vscode.CompletionItemKind> = { function: K.Function, keyword: K.Keyword, constant: K.Constant };
const USER_KINDS: Record<UserSymbol['kind'], vscode.CompletionItemKind> = {
  task: K.Event, sub: K.Function, function: K.Function, macro: K.Constant, variable: K.Variable,
};

function apiItem(e: ApiEntry): vscode.CompletionItem {
  const item = new vscode.CompletionItem(e.name, API_KINDS[e.kind]);
  item.detail = e.signature;
  item.documentation = new vscode.MarkdownString(e.doc);
  if (e.kind === 'function') item.insertText = call(e.name, e.params);
  return item;
}

/** Is the position in a comment or string? (looks at the text before it) */
function inCommentOrString(before: string): boolean {
  const rest = before.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*\n|"[^"\n]*"/g, ' ');
  return /\/\*|\/\/|"[^"\n]*$/.test(rest);
}

export function registerLanguage(context: vscode.ExtensionContext): void {
  const apiItems = (API as ApiEntry[]).map(apiItem);
  const blockItems = Object.entries(BLOCKS).map(([name, body]) => {
    const item = new vscode.CompletionItem({ label: name, description: 'block' }, K.Snippet);
    item.insertText = new vscode.SnippetString(body);
    return item;
  });

  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider('nqc', {
      provideCompletionItems(doc, pos) {
        if (inCommentOrString(doc.getText(new vscode.Range(0, 0, pos.line, pos.character)))) return [];
        const line = doc.lineAt(pos.line).text.slice(0, pos.character);
        if (/^\s*#/.test(line) && !/^\s*#\s*define\s+\w+\S*\s/.test(line)) return [];
        const before = line.replace(/\w*$/, '');
        const symbols = userSymbols(doc.getText());
        // after start/stop only tasks make sense
        const tasksOnly = /\b(start|stop)\s+$/.test(before);
        const user = symbols.filter((s) => (!tasksOnly || s.kind === 'task') && !API_BY_NAME.has(s.name)).map((s) => {
          const item = new vscode.CompletionItem(s.name, USER_KINDS[s.kind]);
          item.detail = s.signature;
          item.documentation = s.doc;
          item.sortText = `0${s.name}`;
          if (s.kind === 'sub' || s.kind === 'function' || (s.kind === 'macro' && s.params.length)) item.insertText = call(s.name, s.params);
          return item;
        });
        return tasksOnly ? user : [...user, ...apiItems, ...blockItems];
      },
    }),
    vscode.languages.registerHoverProvider('nqc', {
      provideHover(doc, pos) {
        const range = doc.getWordRangeAtPosition(pos, /[A-Za-z_]\w*/);
        if (!range || inCommentOrString(doc.getText(new vscode.Range(new vscode.Position(0, 0), range.start)))) return undefined;
        const name = doc.getText(range);
        const user = userSymbols(doc.getText()).find((s) => s.name === name);
        if (user) return new vscode.Hover(markdown(user.signature, user.doc), range);
        const e = API_BY_NAME.get(name) as ApiEntry | undefined;
        return e && new vscode.Hover(markdown(e.signature, e.doc), range);
      },
    }),
  );
}
