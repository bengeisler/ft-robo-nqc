// build.mjs - bundle the extension into dist/:
//   extension.js, core.cjs (for the tests), nqc.tmLanguage.json,
//   assets/ (compiler, VM, headers, examples) and prebuilds/ (USB for macOS)
//
// Needs the compiler, the VM and the interface programs from the repository's
// Makefile: make wasm web-nqc robo   (see vscode/README.md)
//
// SPDX-License-Identifier: MIT
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { grammar } from '../language/grammar.mjs';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repo = path.dirname(here);
const dist = path.join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(path.join(dist, 'assets/firmware'), { recursive: true });

const copy = (from, to) => {
  const src = path.join(repo, from);
  if (!existsSync(src)) {
    console.error(`${from} is missing: run "make wasm web-nqc robo" in the repository first (see vscode/README.md)`);
    process.exit(1);
  }
  cpSync(src, path.join(dist, 'assets', to), { recursive: true });
};
copy('build/site/nqc.js', 'nqc.js');
copy('build/site/robovm.wasm', 'robovm.wasm');
copy('nqc/robo.nqh', 'robo.nqh');
copy('examples', 'examples');
for (const slot of ['flash1', 'flash2', 'ram']) copy(`build/robo/robovm_${slot}.bin`, `firmware/robovm_${slot}.bin`);

writeFileSync(path.join(dist, 'nqc.tmLanguage.json'), JSON.stringify(grammar(), null, 1));

// node-usb looks for its binary relative to its own folder, which is gone in
// a bundle. macOS only: one binary for Intel and Apple Silicon.
const MAC = 'darwin-x64+arm64';
cpSync(path.join(here, 'node_modules/usb/prebuilds', MAC), path.join(dist, 'prebuilds', MAC), { recursive: true });
const usbBinary = {
  name: 'usb-binary',
  setup(b) {
    b.onResolve({ filter: /^node-gyp-build$/ }, () => ({ path: 'usb-binary', namespace: 'usb-binary' }));
    b.onLoad({ filter: /.*/, namespace: 'usb-binary' }, () => ({
      loader: 'js',
      contents: `module.exports = () => {
        if (process.platform !== 'darwin') throw new Error('USB is only supported on macOS so far.');
        return module.require(require('node:path').join(__dirname, 'prebuilds', ${JSON.stringify(MAC)}, 'node.napi.node'));
      };`,
    }));
  },
};

const common = {
  bundle: true, platform: 'node', format: 'cjs', target: 'node20', sourcemap: false,
  absWorkingDir: here, plugins: [usbBinary], logLevel: 'warning',
};
await build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', external: ['vscode'] });
await build({ ...common, entryPoints: ['src/core.ts'], outfile: 'dist/core.cjs' });
