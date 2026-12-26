// 极简 Chrome DevTools Protocol 客户端（无第三方依赖，Node 24 自带 WebSocket/fetch）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

export class Edge {
  constructor(opts = {}) {
    this.port = opts.port || 9333;
    this.userDataDir = opts.userDataDir || path.join(os.tmpdir(), 'ppt-editor-cdp-' + Date.now());
    this.proc = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventWaiters = [];
    this.consoleLogs = [];
  }

  async launch() {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    this.proc = spawn(EDGE, [
      '--headless=new',
      `--remote-debugging-port=${this.port}`,
      `--user-data-dir=${this.userDataDir}`,
      '--window-size=1440,900',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--hide-scrollbars',
      'about:blank',
    ], { stdio: 'ignore' });

    let version = null;
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/json/version`);
        if (r.ok) { version = await r.json(); break; }
      } catch { /* retry */ }
      await sleep(150);
    }
    if (!version) throw new Error('Edge 没有在调试端口上就绪');
    this.version = version;

    let target = null;
    for (let i = 0; i < 40; i++) {
      const list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
      await sleep(150);
    }
    if (!target) throw new Error('没有找到 page target');

    this.ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        if (msg.method === 'Runtime.consoleAPICalled') {
          const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
          this.consoleLogs.push(text);
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params.exceptionDetails;
          this.consoleLogs.push('EXCEPTION: ' + (d.exception?.description || d.text));
        }
        if (msg.method === 'Page.javascriptDialogOpening') {
          this.dialogs = this.dialogs || [];
          this.dialogs.push(msg.params.message);
          this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        }
        // wake waiters
        this.eventWaiters = this.eventWaiters.filter((w) => {
          if (w.method === msg.method) { w.resolve(msg.params); return false; }
          return true;
        });
      }
    };
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    return this;
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const waiter = { method, resolve };
      this.eventWaiters.push(waiter);
      setTimeout(() => {
        const i = this.eventWaiters.indexOf(waiter);
        if (i >= 0) { this.eventWaiters.splice(i, 1); reject(new Error('等待事件超时: ' + method)); }
      }, timeoutMs);
    });
  }

  async eval(expression, opts = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: opts.awaitPromise !== false,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error('页面执行出错: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + '\n' + expression.slice(0, 300));
    }
    return r.result.value;
  }

  async waitFor(expression, timeoutMs = 20000, interval = 120) {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeoutMs) {
      try {
        const v = await this.eval(expression);
        if (v) return v;
      } catch (err) { lastErr = err; }
      await sleep(interval);
    }
    throw new Error('waitFor 超时: ' + expression + (lastErr ? '\n' + lastErr.message : ''));
  }

  async goto(url) {
    const loaded = this.waitEvent('Page.loadEventFired', 20000);
    await this.send('Page.navigate', { url });
    await loaded;
    await this.waitFor('document.readyState === "complete"');
  }

  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }

  async mouseClick(x, y, opts = {}) {
    const count = opts.clickCount || 1;
    const modifiers = opts.modifiers || 0;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', modifiers });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button: 'left', clickCount: count, modifiers,
    });
    await sleep(25);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button: 'left', clickCount: count, modifiers,
    });
    await sleep(40);
  }

  async doubleClick(x, y) {
    await this.mouseClick(x, y, { clickCount: 1 });
    await sleep(60);
    await this.mouseClick(x, y, { clickCount: 2 });
  }

  async mouseDown(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  }

  async mouseMove(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
  }

  async mouseUp(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async drag(x1, y1, x2, y2, steps = 8) {
    await this.mouseDown(x1, y1);
    for (let i = 1; i <= steps; i++) {
      await this.mouseMove(x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps);
      await sleep(20);
    }
    await this.mouseUp(x2, y2);
    await sleep(80);
  }

  async pressKey(key, opts = {}) {
    const modifiers = opts.modifiers || 0; // 1=Alt 2=Ctrl 4=Meta 8=Shift
    const info = this.keyInfo(key);
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: info.key, code: info.code, windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk, modifiers,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: info.key, code: info.code, windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk, modifiers,
    });
    await sleep(80);
  }

  keyInfo(key) {
    if (key === 'F5') return { key: 'F5', code: 'F5', vk: 116 };
    if (key === 'Escape') return { key: 'Escape', code: 'Escape', vk: 27 };
    if (key === 'PageUp') return { key: 'PageUp', code: 'PageUp', vk: 33 };
    if (key === 'PageDown') return { key: 'PageDown', code: 'PageDown', vk: 34 };
    if (key === 'Delete') return { key: 'Delete', code: 'Delete', vk: 46 };
    if (key === 'Backspace') return { key: 'Backspace', code: 'Backspace', vk: 8 };
    if (key === 'Enter') return { key: 'Enter', code: 'Enter', vk: 13 };
    if (key === 'ArrowLeft') return { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 };
    if (key === 'ArrowUp') return { key: 'ArrowUp', code: 'ArrowUp', vk: 38 };
    if (key === 'ArrowRight') return { key: 'ArrowRight', code: 'ArrowRight', vk: 39 };
    if (key === 'ArrowDown') return { key: 'ArrowDown', code: 'ArrowDown', vk: 40 };
    const upper = key.toUpperCase();
    const vk = upper.charCodeAt(0);
    return { key, code: 'Key' + upper, vk };
  }

  async close() {
    try { this.ws?.close(); } catch { /* ignore */ }
    try {
      if (this.proc && process.platform === 'win32') {
        // Windows：必须杀整棵进程树，否则残留的 renderer 会占用调试端口 / 用户数据目录
        spawnSync('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        this.proc?.kill();
      }
    } catch { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(this.userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
