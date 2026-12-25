// grammar.mjs - TextMate grammar for NQC; the names of the API come from
// api.mjs. scripts/build.mjs writes it to dist/nqc.tmLanguage.json.
//
// SPDX-License-Identifier: MIT
import { API } from './api.mjs';

const words = (list) => `\\b(?:${[...list].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)).join('|')})\\b`;
const names = (kind) => API.filter((e) => e.kind === kind).map((e) => e.name);

export function grammar() {
  return {
    $schema: 'https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json',
    name: 'NQC',
    scopeName: 'source.nqc',
    patterns: [{ include: '#comments' }, { include: '#preprocessor' }, { include: '#code' }],
    repository: {
      comments: {
        patterns: [
          { name: 'comment.block.nqc', begin: '/\\*', end: '\\*/', beginCaptures: { 0: { name: 'punctuation.definition.comment.begin.nqc' } }, endCaptures: { 0: { name: 'punctuation.definition.comment.end.nqc' } } },
          { name: 'comment.line.double-slash.nqc', begin: '//', end: '$', beginCaptures: { 0: { name: 'punctuation.definition.comment.nqc' } } },
        ],
      },
      preprocessor: {
        patterns: [
          {
            match: '^\\s*(#\\s*include)\\s*("[^"]*"?)',
            captures: { 1: { name: 'keyword.control.directive.include.nqc' }, 2: { name: 'string.quoted.double.include.nqc' } },
          },
          {
            match: '^\\s*(#\\s*define)\\s+(\\w+)(\\([^)]*\\))?',
            captures: {
              1: { name: 'keyword.control.directive.define.nqc' },
              2: { name: 'entity.name.function.preprocessor.nqc' },
              3: { patterns: [{ name: 'variable.parameter.preprocessor.nqc', match: '\\w+' }] },
            },
          },
          {
            match: '^\\s*(#\\s*(?:undef|ifdef|ifndef))\\s+(\\w+)',
            captures: { 1: { name: 'keyword.control.directive.conditional.nqc' }, 2: { name: 'entity.name.function.preprocessor.nqc' } },
          },
          { match: '^\\s*(#\\s*(?:if|elif|else|endif))\\b', captures: { 1: { name: 'keyword.control.directive.conditional.nqc' } } },
          {
            match: '^\\s*(#\\s*(?:error|warning|pragma))\\b(.*)$',
            captures: { 1: { name: 'keyword.control.directive.nqc' }, 2: { name: 'string.unquoted.nqc' } },
          },
        ],
      },
      code: {
        patterns: [
          {
            match: '\\b(task|sub|void)\\s+(\\w+)',
            captures: { 1: { name: 'storage.type.function.nqc' }, 2: { name: 'entity.name.function.nqc' } },
          },
          {
            match: '\\b(start|stop)\\s+(\\w+)',
            captures: { 1: { name: 'keyword.control.task.nqc' }, 2: { name: 'entity.name.function.nqc' } },
          },
          { name: 'keyword.control.nqc', match: words(['if', 'else', 'while', 'do', 'for', 'repeat', 'switch', 'case', 'default', 'break', 'continue', 'return', 'goto', 'monitor', 'acquire', 'catch', 'until', 'start', 'stop']) },
          { name: 'storage.type.nqc', match: words(['int', 'void', 'task', 'sub', 'asm', '__sensor', '__type', '__event_src', '__taskid', '__nolist', '__res']) },
          { name: 'storage.modifier.nqc', match: '\\bconst\\b' },
          { name: 'constant.language.nqc', match: '\\b(?:true|false)\\b' },
          { name: 'support.function.nqc', match: words([...names('function').filter((n) => n !== 'until'), 'abs', 'sign']) },
          { name: 'support.constant.nqc', match: words(names('constant')) },
          { name: 'constant.numeric.hex.nqc', match: '\\b0[xX][0-9a-fA-F]+\\b' },
          { name: 'constant.numeric.decimal.nqc', match: '\\b[0-9]+\\b' },
          { name: 'string.quoted.double.nqc', begin: '"', end: '"|$' },
          { name: 'entity.name.function.nqc', match: '\\b[A-Za-z_]\\w*(?=\\s*\\()' },
          { name: 'keyword.operator.nqc', match: '\\|\\|=|\\+-=|<<=|>>=|&&|\\|\\||<<|>>|[-+*/%&|^=!<>]=|\\+\\+|--|[-+*/%&|^~!<>=?@]' },
        ],
      },
    },
  };
}
