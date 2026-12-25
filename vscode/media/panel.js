// panel.js - runs in the webview; src/panel.ts is the other side.
//
// SPDX-License-Identifier: MIT
/* global acquireVsCodeApi */
(() => {
  const vscode = acquireVsCodeApi();
  const send = (type, data = {}) => vscode.postMessage({ type, ...data });

  document.body.innerHTML = `
    <div class="row">
      <span id="status" class="status" role="status"></span><span id="program" class="muted"></span>
      <span class="grow"></span><span id="clock" class="clock muted"></span>
      <button id="stop">Stop</button>
    </div>
    <div id="connection" class="row">
      <span id="info" class="muted grow"></span>
      <button id="connect"></button>
    </div>
    <div id="hint" hidden>The program runs on the interface by itself; you can unplug the USB cable.
      There are no live values, because USB traffic can disturb a running program.
      <div class="row" style="margin-top: 6px"><button id="check">Check if it still runs</button></div></div>
    <h2>Motors</h2><div id="motors" class="motors"></div>
    <h2>Digital inputs <small id="digital-hint"></small></h2><div id="switches" class="switches"></div>
    <h2>Analog inputs <small>raw 0–1023</small></h2><div id="analog" class="analog"></div>
    <h2>Message to the program</h2>
    <form id="message" class="row"><input id="value" type="number" min="1" max="255" value="1" aria-label="Message value"><button>Send</button></form>
    <h2>Log</h2><div id="log" tabindex="0" aria-label="Log"></div>
    <h2>Variables</h2><table><tbody id="variables"></tbody></table><div id="no-variables" class="muted">No global variables.</div>`;
  const $ = (id) => document.getElementById(id);
  const make = (parent, tag, props = {}) => parent.appendChild(Object.assign(document.createElement(tag), props));

  const motors = ['A', 'B', 'C', 'D'].map((letter, i) => {
    const el = make($('motors'), 'div', { className: 'motor' });
    make(el, 'div', { className: 'name', textContent: `M${i + 1}` });
    make(el, 'div', { className: 'muted', textContent: `OUT_${letter}` });
    const icon = make(el, 'div', { className: 'icon', textContent: '○' });
    icon.setAttribute('aria-hidden', 'true');
    const text = make(el, 'div', { className: 'muted' });
    return { icon, text, bar: make(make(el, 'div', { className: 'bar' }), 'div') };
  });

  const switches = Array.from({ length: 8 }, (_, i) => {
    const b = make($('switches'), 'button', { textContent: `I${i + 1}`, title: `SENSOR_${i + 1}` });
    b.addEventListener('click', () => send('switch', { index: i, closed: b.getAttribute('aria-pressed') !== 'true' }));
    return b;
  });

  const analog = ['AX', 'AY', 'A1', 'A2', 'D1', 'D2'].map((name, i) => {
    make($('analog'), 'label', { textContent: name, htmlFor: name });
    const range = make($('analog'), 'input', { type: 'range', min: 0, max: 1023, value: 0, id: name });
    const out = make($('analog'), 'output');
    range.addEventListener('input', () => { out.textContent = range.value; send('analog', { index: i, value: Number(range.value) }); });
    return { range, out };
  });

  $('stop').addEventListener('click', () => send('command', { command: 'stop' }));
  $('check').addEventListener('click', () => send('command', { command: 'check' }));
  $('connect').addEventListener('click', () => send('command', { command: $('connect').dataset.command }));
  $('message').addEventListener('submit', (e) => {
    e.preventDefault();
    send('message', { value: Math.max(0, Math.min(255, Math.trunc(Number($('value').value)) || 0)) });
  });

  function showState(s) {
    const onPc = s.mode === 'simulator' || s.mode === 'online';
    $('status').textContent = s.status;
    $('status').className = `status ${s.statusKind}`;
    $('program').textContent = s.program;
    $('clock').textContent = onPc || s.time ? `${(s.time / 1000).toFixed(1)} s` : '';
    $('stop').disabled = s.mode === 'idle';
    $('info').textContent = s.connected ? s.info : 'Interface not connected';
    $('connect').textContent = s.connected ? 'Disconnect' : 'Connect';
    $('connect').dataset.command = s.connected ? 'disconnect' : 'connect';
    $('hint').hidden = s.mode !== 'interface';
    const stale = s.mode === 'interface';
    for (const id of ['motors', 'switches', 'analog']) $(id).classList.toggle('stale', stale);
    $('digital-hint').textContent = stale ? 'not read while the program runs' : s.inputsFromInterface ? 'read from the interface' : 'click to close or open a switch';
    s.motors.forEach((m, i) => {
      const on = m.state === 'fwd' || m.state === 'rev';
      const { icon, text, bar } = motors[i];
      icon.textContent = on ? '⟳' : m.state === 'brake' ? '■' : '○';
      icon.className = `icon ${on ? m.state : ''}`;
      icon.style.animationDuration = on ? `${1.6 - m.power * 0.18}s` : '';
      text.textContent = on ? `${m.state} ${m.power}` : m.state === 'brake' ? 'off' : 'float';
      bar.style.width = on ? `${((m.power + 1) / 8) * 100}%` : '0';
    });
    switches.forEach((b, i) => {
      b.setAttribute('aria-pressed', String(s.inputs.digital[i]));
      b.disabled = s.inputsFromInterface;
    });
    analog.forEach(({ range, out }, i) => {
      range.disabled = s.inputsFromInterface;
      if (document.activeElement === range && !s.inputsFromInterface) return;   // being dragged
      range.value = s.inputs.analog[i];
      out.textContent = s.inputs.analog[i];
    });
    $('message').querySelector('button').disabled = !onPc;
    $('no-variables').hidden = s.variables.length > 0;
    $('variables').replaceChildren(...s.variables.map((v) => {
      const tr = document.createElement('tr');
      make(tr, 'td', { textContent: v.name });
      make(tr, 'td', { textContent: v.value });
      return tr;
    }));
  }

  function showLog(lines) {
    const log = $('log');
    const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
    for (const l of lines) {
      make(log, 'div', { className: l.kind, textContent: `${(l.time / 1000).toFixed(2).padStart(7)} s  ${l.text}` });
    }
    while (log.childNodes.length > 300) log.firstChild.remove();
    if (atEnd) log.scrollTop = log.scrollHeight;
  }

  let audio;
  function tone(hz, ms) {
    try {
      audio ??= new AudioContext();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'square';
      osc.frequency.value = hz;
      gain.gain.value = 0.05;
      osc.connect(gain).connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + Math.min(ms, 2000) / 1000);
    } catch { /* no sound */ }
  }

  window.addEventListener('message', ({ data }) => {
    switch (data.type) {
      case 'state': showState(data.state); break;
      case 'log': showLog(data.lines); break;
      case 'clear': $('log').replaceChildren(); break;
      case 'tone': tone(data.hz, data.ms); break;
    }
  });
  send('ready');
})();
