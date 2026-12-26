// 冒烟：打开主页 → 打开 deck-3k → 等画布加载 → 截图
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, ensureLogin } from './sandbox.mjs';
import fs from 'node:fs';

ensureSandbox(false);
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:8765/';
const SHOTS = 'docs/screenshots';

const edge = await new Edge({ port: 9335 }).launch();
try {
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  const overview = await edge.eval(`({
    cards: [...document.querySelectorAll('.deck-card')].map(c => ({id: c.dataset.id, title: c.querySelector('.deck-title').textContent.trim()})),
    count: document.querySelector('#deckCount').textContent,
    root: document.querySelector('#rootPathInput').value
  })`);
  console.log('picker:', JSON.stringify(overview, null, 2));
  await sleep(2500);
  await edge.screenshot(SHOTS + '/01-picker.png');

  await edge.eval('document.querySelector(".deck-card").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")');
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden") && (() => { const d = document.querySelector("#slideFrame").contentDocument; return !!(d && d.body && d.querySelector("h1")); })()', 30000);
  await sleep(600);
  const info = await edge.eval(`(() => {
    const f = document.querySelector('#slideFrame');
    const d = f.contentDocument;
    return {
      docName: document.querySelector('#docName').textContent,
      h1: d.querySelector('h1') ? d.querySelector('h1').textContent : null,
      title: d.title,
      thumbs: document.querySelectorAll('.thumb-item').length,
      activeThumbs: document.querySelectorAll('.thumb-item.active').length,
      loadedThumbs: [...document.querySelectorAll('.thumb-item iframe')].filter(i => i.srcdoc || i.getAttribute('srcdoc')).length,
      zoom: document.querySelector('#zoomLabel').textContent,
      canvasW: document.querySelector('#slideCanvas').style.width,
      slideLabel: document.querySelector('#slideLabelInput').value,
      status: document.querySelector('#sbSlide').textContent,
      editableCount: d.querySelectorAll('[contenteditable]').length,
      scriptsInDoc: d.querySelectorAll('script').length,
    };
  })()`);
  console.log('editor:', JSON.stringify(info, null, 2));
  await edge.screenshot(SHOTS + '/02-editor.png');
  console.log('console:', edge.consoleLogs.slice(-20));
} catch (err) {
  console.error('E2E FAILED:', err);
  await edge.screenshot(SHOTS + '/e2e-error.png').catch(() => {});
  console.error('console:', edge.consoleLogs.slice(-30));
  process.exitCode = 1;
} finally {
  await edge.close();
}
