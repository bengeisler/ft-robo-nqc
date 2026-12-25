// panel.ts - the panel with motors, inputs, messages, log and variables
// (media/panel.js shows it).
//
// SPDX-License-Identifier: MIT
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { LogLine, Session } from './session';

const REFRESH = 50;          // ms between two updates of the panel

export class Panel {
  private panel: vscode.WebviewPanel | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly context: vscode.ExtensionContext, private readonly session: Session) {
    session.on('state', () => this.schedule());
    session.on('log', (line: LogLine) => this.post({ type: 'log', lines: [line] }));
    session.on('clear', () => this.post({ type: 'clear' }));
    session.on('tone', (hz: number, ms: number) => this.post({ type: 'tone', hz, ms }));
  }

  show(): void {
    if (this.panel) { this.panel.reveal(undefined, true); return; }
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel('roboNqc.panel', 'Robo Interface',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [media] });
    this.panel = panel;
    panel.webview.onDidReceiveMessage((m) => this.receive(m));
    panel.onDidChangeViewState(() => this.session.setLive(panel.visible));
    panel.onDidDispose(() => { this.panel = undefined; this.session.setLive(false); });
    panel.webview.html = this.html(panel.webview, media);
    this.session.setLive(true);
  }

  private post(message: unknown): void { void this.panel?.webview.postMessage(message); }

  private schedule(): void {
    if (!this.panel || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.post({ type: 'state', state: this.session.state });
    }, REFRESH);
  }

  private receive(m: { type: string; index: number; value: number; closed: boolean; command: string }): void {
    switch (m.type) {
      case 'ready':
        this.post({ type: 'clear' });
        this.post({ type: 'log', lines: this.session.logLines });
        this.post({ type: 'state', state: this.session.state });
        break;
      case 'switch': this.session.setSwitch(m.index, m.closed); break;
      case 'analog': this.session.setAnalog(m.index, m.value); break;
      case 'message': this.session.sendMessage(m.value); break;
      case 'command': void vscode.commands.executeCommand(`roboNqc.${m.command}`); break;
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name)).toString();
    const nonce = randomBytes(16).toString('hex');
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="${uri('panel.css')}">
  <title>Robo Interface</title>
</head>
<body>
  <script nonce="${nonce}" src="${uri('panel.js')}"></script>
</body>
</html>`;
  }
}
