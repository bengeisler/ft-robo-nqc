// run.mjs - test the packaged extension in a real VS Code (downloaded by
// @vscode/test-electron). No Robo Interface needed.
//
//   npm run package && npm run test:vscode        (or: run.mjs <file.vsix>)
//
// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const here = path.dirname(fileURLToPath(import.meta.url));
const vsix = path.resolve(process.argv[2] ?? path.join(here, '../../robo-nqc.vsix'));
const tmp = mkdtempSync(path.join(tmpdir(), 'nqc-'));      // short: VS Code's socket path is limited
try {
  execFileSync('unzip', ['-q', vsix, '-d', path.join(tmp, 'x')]);
  await runTests({
    extensionDevelopmentPath: path.join(tmp, 'x', 'extension'),
    extensionTestsPath: path.join(here, 'suite.cjs'),
    launchArgs: ['--disable-extensions', '--disable-workspace-trust', '--user-data-dir', path.join(tmp, 'u')],
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
