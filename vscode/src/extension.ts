// extension.ts - NQC for the fischertechnik Robo Interface in VS Code.
//
// SPDX-License-Identifier: MIT
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SLOT_FILES } from '../../web/rvmimage.js';
import { Compiler, type CompileResult, type NqcFactory } from './compiler';
import { registerLanguage } from './language';
import { Panel } from './panel';
import { NodeUsb, SLOTS, message, type Slot, type UsbProvider } from './robot';
import { Session } from './session';

let session: Session | undefined;

/** Returned by activate(), for the integration test. */
export interface TestApi { session: Session; usb: UsbProvider }

export async function activate(context: vscode.ExtensionContext): Promise<TestApi> {
  const asset = (...p: string[]) => context.asAbsolutePath(path.join('dist', 'assets', ...p));
  const config = (scope?: vscode.Uri) => vscode.workspace.getConfiguration('roboNqc', scope);

  // --------------------------------------------------------- compiler

  let factory: NqcFactory | undefined;
  const compiler = new Compiler(
    (opts) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      factory ??= module.require(asset('nqc.js')) as NqcFactory;
      return factory(opts);
    },
    { 'robo.nqh': fs.readFileSync(asset('robo.nqh'), 'utf8') },
  );
  const diagnostics = vscode.languages.createDiagnosticCollection('nqc');
  const output = vscode.window.createOutputChannel('Robo NQC');
  context.subscriptions.push(diagnostics, output);

  const isProgram = (doc: vscode.TextDocument) => doc.languageId === 'nqc' && !doc.fileName.endsWith('.nqh')
    && (doc.uri.scheme === 'file' || doc.uri.scheme === 'untitled');
  const folderOf = (doc: vscode.TextDocument) => (vscode.workspace.getWorkspaceFolder(doc.uri) ?? vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;

  // files with problems of each program: an include can have problems, too
  const reported = new Map<string, Map<string, vscode.Diagnostic[]>>();
  function report(program: vscode.Uri, byFile: Map<string, vscode.Diagnostic[]> | undefined): void {
    const touched = new Set([...(reported.get(program.toString())?.keys() ?? []), ...(byFile?.keys() ?? [])]);
    if (byFile) reported.set(program.toString(), byFile); else reported.delete(program.toString());
    for (const file of touched) {
      const all = new Map<string, vscode.Diagnostic>();     // two programs can report the same
      for (const files of reported.values()) {
        for (const d of files.get(file) ?? []) all.set(`${d.range.start.line}:${d.range.start.character}:${d.message}`, d);
      }
      diagnostics.set(vscode.Uri.parse(file, true), [...all.values()]);
    }
  }

  async function compile(doc: vscode.TextDocument): Promise<CompileResult> {
    const version = doc.version;
    const root = folderOf(doc);
    const untitled = doc.uri.scheme !== 'file';
    const file = untitled ? path.join(root ?? os.tmpdir(), path.basename(doc.uri.path)) : doc.uri.fsPath;
    const result = await compiler.compile({
      file,
      text: doc.getText(),
      includeDirs: config(doc.uri).get<string[]>('includePaths', []).map((d) => path.resolve(root ?? path.dirname(file), d)),
      readFile: (name) => {
        const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && d.uri.fsPath === name);
        if (open) return open.getText();
        try { return fs.readFileSync(name, 'utf8'); } catch { return undefined; }
      },
    });
    if (doc.isClosed || doc.version !== version) return result;       // changed meanwhile
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const p of result.problems) {
      const uri = (p.file === file ? doc.uri : vscode.Uri.file(p.file)).toString();
      const d = new vscode.Diagnostic(new vscode.Range(p.line, p.column, p.line, p.endColumn), p.message,
        p.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
      d.source = 'nqc';
      byFile.set(uri, [...(byFile.get(uri) ?? []), d]);
    }
    report(doc.uri, byFile);
    return result;
  }

  const timers = new Map<string, NodeJS.Timeout>();
  function checkSoon(doc: vscode.TextDocument, delay: number): void {
    if (doc.languageId !== 'nqc') return;
    if (!isProgram(doc)) {                          // a header: check the open programs
      for (const d of vscode.workspace.textDocuments) if (isProgram(d)) checkSoon(d, delay);
      return;
    }
    const key = doc.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      if (!doc.isClosed) compile(doc).catch((e) => output.appendLine(`check failed: ${message(e)}`));
    }, delay));
  }
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((d) => { if (isProgram(d)) checkSoon(d, 0); }),
    vscode.workspace.onDidSaveTextDocument((d) => checkSoon(d, 0)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length && config(e.document.uri).get('checkWhileTyping', true)) checkSoon(e.document, 400);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      clearTimeout(timers.get(d.uri.toString()));
      timers.delete(d.uri.toString());
      report(d.uri, undefined);
    }),
    { dispose: () => timers.forEach((t) => clearTimeout(t)) },
  );
  vscode.workspace.textDocuments.forEach((d) => { if (isProgram(d)) checkSoon(d, 0); });

  // ---------------------------------------------------------- session

  const usb = new NodeUsb();
  const s = await Session.create({
    vm: fs.readFileSync(asset('robovm.wasm')),
    usb,
    vmImage: (slot: Slot) => fs.readFileSync(asset('firmware', (SLOT_FILES as Record<Slot, string>)[slot])),
    swapDirection: () => config().get('swapMotorDirection', false),
  });
  session = s;
  const panel = new Panel(context, s);
  registerLanguage(context);

  s.on('log', (l: { time: number; text: string }) => output.appendLine(`${(l.time / 1000).toFixed(2).padStart(7)} s  ${l.text}`));
  s.on('lost', (reason: string) => void vscode.window.showWarningMessage(`Robo NQC: ${reason}.`));

  const statusBar = vscode.window.createStatusBarItem('roboNqc.status', vscode.StatusBarAlignment.Left, 0);
  statusBar.name = 'Robo NQC';
  statusBar.command = 'roboNqc.menu';
  let shown = '';
  const updateStatus = () => {
    const st = s.state;
    const icon = st.mode !== 'idle' ? '$(debug-start)' : st.connected ? '$(circuit-board)' : '$(plug)';
    const text = st.mode !== 'idle' ? `Robo: ${st.status}` : st.connected ? 'Robo: connected' : 'Robo: not connected';
    if (`${icon} ${text}` === shown) return;
    shown = `${icon} ${text}`;
    statusBar.text = shown;
    statusBar.tooltip = [st.info, st.mode === 'interface' ? 'The end of a program on the interface is only noticed when you check.' : '', 'Click for all actions.'].filter(Boolean).join('\n');
    void vscode.commands.executeCommand('setContext', 'roboNqc.running', st.mode !== 'idle');
    void vscode.commands.executeCommand('setContext', 'roboNqc.connected', st.connected);
  };
  s.on('state', updateStatus);
  updateStatus();
  statusBar.show();
  context.subscriptions.push(statusBar);

  // --------------------------------------------------------- commands

  let watching = false;
  async function connect(): Promise<void> {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Connecting the Robo Interface' }, () => s.connect());
    if (!watching) { watching = true; s.watchUnplug(); }
  }

  // the panel can have the focus, then the last program counts
  let lastProgram: vscode.TextDocument | undefined;
  const remember = (e: vscode.TextEditor | undefined) => { if (e && isProgram(e.document)) lastProgram = e.document; };
  remember(vscode.window.activeTextEditor);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(remember));

  async function compileCurrent(arg?: unknown): Promise<{ rcx: Uint8Array; name: string; doc: vscode.TextDocument }> {
    const active = vscode.window.activeTextEditor?.document;
    let doc = arg instanceof vscode.Uri ? await vscode.workspace.openTextDocument(arg) : active?.languageId === 'nqc' ? active : lastProgram;
    if (doc && !isProgram(doc) && doc.fileName.endsWith('.nqh')) throw new Error('This is a header (.nqh). Open the program (.nqc) that includes it.');
    if (doc?.isClosed) doc = undefined;
    if (!doc) throw new Error('Open an NQC program (.nqc) first.');
    const result = await compile(doc);
    if (!result.rcx) {
      void vscode.commands.executeCommand('workbench.actions.view.problems');
      const errors = result.problems.filter((p) => p.severity === 'error');
      throw new Error(`The program has ${errors.length === 1 ? 'an error' : `${errors.length} errors`}: ${errors[0].message}`);
    }
    return { rcx: result.rcx, name: path.basename(doc.fileName), doc };
  }

  const SETTING: Record<string, Slot> = { ram: 2, flash1: 0, flash2: 1 };
  async function chooseSlot(): Promise<Slot | undefined> {
    const setting = SETTING[config().get('programSlot', 'ask')];
    if (setting === 2) return 2;
    const names = await s.storedPrograms();
    let slot = setting as Slot | undefined;
    if (slot === undefined) {
      const items = ([2, 0, 1] as Slot[]).map((n) => ({
        label: SLOTS[n],
        description: names[n] ?? 'empty',
        detail: n === 2 ? 'Until the interface is switched off' : 'Stays on the interface',
        slot: n,
      }));
      slot = (await vscode.window.showQuickPick(items, { title: 'Where should the program be stored?' }))?.slot;
      if (slot === undefined || slot === 2) return slot;
    }
    if (names[slot]) {
      const ok = await vscode.window.showWarningMessage(`Replace the program "${names[slot]}" in ${SLOTS[slot]}?`, { modal: true }, 'Replace');
      if (ok !== 'Replace') return undefined;
    }
    return slot;
  }

  const commands: Record<string, (arg?: unknown) => Promise<unknown> | unknown> = {
    async runSimulator(arg) {
      const { rcx, name } = await compileCurrent(arg);
      panel.show();
      await s.run(rcx, name, false);
    },
    async runOnline(arg) {
      const { rcx, name } = await compileCurrent(arg);
      await connect();
      panel.show();
      await s.run(rcx, name, true);
    },
    async download(arg) {
      const { rcx, name } = await compileCurrent(arg);
      await connect();
      await s.stop();                    // before any other USB traffic
      const slot = await chooseSlot();
      if (slot === undefined) return;
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Downloading ${name} to ${SLOTS[slot]}` },
        async (progress) => {
          let last = 0;
          await s.download(rcx, name, slot, (done, total) => {
            const percent = (done / total) * 100;
            progress.report({ increment: percent - last });
            last = percent;
          });
        });
      void vscode.window.showInformationMessage(`${name} runs on the interface (${SLOTS[slot]}). You can unplug the USB cable.`);
    },
    stop: () => s.stop(),
    async startStored() {
      await connect();
      await s.stop();                    // before any other USB traffic
      const names = await s.storedPrograms();
      const items = ([0, 1, 2] as Slot[]).filter((n) => names[n]).map((n) => ({ label: names[n]!, description: SLOTS[n], slot: n }));
      if (!items.length) throw new Error('There are no programs on the interface.');
      const choice = await vscode.window.showQuickPick(items, { title: 'Which program should be started?' });
      if (choice) await s.startStored(choice.slot);
    },
    async check() {
      const running = await s.checkInterface();
      void vscode.window.showInformationMessage(running ? 'A program is running on the interface.' : 'No program is running on the interface.');
    },
    connect,
    disconnect: () => s.disconnect(),
    showPanel: () => panel.show(),
    async saveRcx(arg) {
      const { rcx, name, doc } = await compileCurrent(arg);
      const dir = doc.uri.scheme === 'file' ? path.dirname(doc.uri.fsPath) : folderOf(doc) ?? os.homedir();
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(dir, `${name.replace(/\.nqc$/, '')}.rcx`)),
        filters: { 'RCX program': ['rcx'] },
      });
      if (target) await vscode.workspace.fs.writeFile(target, rcx);
    },
    async openExample() {
      const names = fs.readdirSync(asset('examples')).filter((f) => f.endsWith('.nqc')).sort();
      const choice = await vscode.window.showQuickPick(names, { title: 'Open an example as a new file' });
      if (!choice) return;
      const doc = await vscode.workspace.openTextDocument({ language: 'nqc', content: fs.readFileSync(asset('examples', choice), 'utf8') });
      await vscode.window.showTextDocument(doc);
    },
    async menu() {
      const st = s.state;
      const items: [boolean, string, string][] = [
        [st.mode !== 'idle', '$(debug-stop) Stop', 'stop'],
        [st.mode === 'interface', '$(question) Check whether the program still runs', 'check'],
        [true, '$(play) Run in the simulator', 'runSimulator'],
        [true, '$(radio-tower) Run online', 'runOnline'],
        [true, '$(cloud-download) Download to the interface and start', 'download'],
        [true, '$(list-unordered) Start a program stored on the interface', 'startStored'],
        [true, '$(circuit-board) Show the interface panel', 'showPanel'],
        [!st.connected, '$(plug) Connect the interface', 'connect'],
        [st.connected, '$(debug-disconnect) Disconnect the interface', 'disconnect'],
        [true, '$(book) Open an example', 'openExample'],
      ];
      const choice = await vscode.window.showQuickPick(items.filter((i) => i[0]).map(([, label, command]) => ({ label, command })),
        { title: st.connected ? st.info : 'Robo Interface not connected' });
      if (choice) await vscode.commands.executeCommand(`roboNqc.${choice.command}`);
    },
  };
  for (const [name, fn] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`roboNqc.${name}`, async (arg?: unknown) => {
      try {
        await fn(arg);
      } catch (e) {
        output.appendLine(`${name}: ${e instanceof Error ? e.stack : e}`);
        void vscode.window.showErrorMessage(`Robo NQC: ${message(e)}`);
      }
    }));
  }
  return { session: s, usb };
}

/** VS Code waits for this: no motor may go on running without a program. */
export async function deactivate(): Promise<void> { await session?.dispose(); }
