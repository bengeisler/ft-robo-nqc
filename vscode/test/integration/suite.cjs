// suite.cjs - runs inside VS Code's extension host.
//
// SPDX-License-Identifier: MIT
const assert = require('node:assert/strict');
const vscode = require('vscode');

async function until(what, condition, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await condition();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const tests = {
  async 'the extension starts when an NQC file is opened'(ctx) {
    ctx.doc = await vscode.workspace.openTextDocument({ language: 'nqc', content: '#include "robo.nqh"\nint n;\n// Beeps.\nsub beep() { }\ntask main()\n{\n  n = 5; until (SENSOR_1 == 1);\n  OnFwd(OUT_A); while (true) Wait(1);\n}\n' });
    await vscode.window.showTextDocument(ctx.doc);
    const extension = vscode.extensions.getExtension('bengeisler.robo-nqc');
    await until('activation', () => extension.isActive);
    ctx.api = extension.exports;
  },

  async 'files are recognised by their extension'() {
    const languages = await vscode.languages.getLanguages();
    assert.ok(languages.includes('nqc'));
  },

  async 'errors appear while typing and go away again'({ doc }) {
    const edit = async (fn) => { await vscode.window.activeTextEditor.edit(fn); };
    await edit((b) => b.insert(new vscode.Position(6, 2), 'oops = 1; '));
    const [d] = await until('error', () => { const l = vscode.languages.getDiagnostics(doc.uri); return l.length && l; });
    assert.equal(d.message, "undefined variable 'oops'");
    assert.deepEqual([d.range.start.line, d.range.start.character, d.range.end.character], [6, 2, 6]);
    await edit((b) => b.delete(new vscode.Range(6, 2, 6, 12)));
    await until('no error', () => vscode.languages.getDiagnostics(doc.uri).length === 0);
  },

  async 'completion and hover'({ doc }) {
    const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(6, 2));
    const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
    for (const name of ['OnFwd', 'SENSOR_1', 'beep', 'n', 'repeat']) assert.ok(labels.includes(name), name);
    const text = async (line, column) => (await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, new vscode.Position(line, column)))
      .flatMap((h) => h.contents.map((c) => c.value ?? c)).join('\n');
    assert.match(await text(7, 3), /Switch outputs on, forward/);
    assert.match(await text(3, 5), /Beeps\./);
  },

  async 'run in the simulator, with the panel'({ api }) {
    await vscode.commands.executeCommand('roboNqc.runSimulator');
    const { session } = api;
    assert.equal(session.state.mode, 'simulator');
    await until('variable', () => session.state.variables[0].value === 5);
    assert.ok(vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Robo Interface')), 'panel');
    session.setSwitch(0, true);
    await until('motor', () => session.state.motors[0].state === 'fwd');
    await vscode.commands.executeCommand('roboNqc.stop');
    assert.equal(session.state.mode, 'idle');
  },

  async 'the USB library loads and finds no interface'({ api }) {
    if (process.platform !== 'darwin') return;
    assert.deepEqual(await api.usb.devices(), []);
    api.usb.onDisconnect(() => {});
    await assert.rejects(api.session.connect(), /No Robo Interface found/);
  },
};

exports.run = async () => {
  const ctx = {};
  for (const [name, fn] of Object.entries(tests)) {
    try {
      await fn(ctx);
      console.log(`ok   ${name}`);
    } catch (e) {
      console.error(`FAIL ${name}\n${e.stack}`);
      throw e;
    }
  }
};
