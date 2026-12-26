// 端到端：宽松 JS 清单（design-demos/dir-1，未加引号的 key）也能编辑并保存
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, ensureLogin } from './sandbox.mjs';
import fs from 'node:fs';

ensureSandbox(true);
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:8765/';
const ROOT = 'tests/_e2e_root/design-demos/dir-1';

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  if (!cond) failures++;
}

const edge = await new Edge({ port: 9336 }).launch();
try {
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  await edge.eval('document.querySelector(".deck-card[data-id=\\"design-demos/dir-1\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")');
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden") && (() => { const d = document.querySelector("#slideFrame").contentDocument; return !!(d && d.querySelector("h1")); })()', 30000);
  await sleep(500);
  const info = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    return {
      h1: d.querySelector('h1').textContent.trim(),
      size: document.querySelector('#sbSize').textContent,
      thumbs: document.querySelectorAll('.thumb-item').length,
      zoom: document.querySelector('#zoomLabel').textContent,
      pageLabel: document.querySelector('#slideLabelInput').value
    };
  })()`);
  check('宽松 manifest 的设计稿可打开', info.thumbs === 2 && info.size === '1920 × 1080', info);
  check('第一页标题正确', info.h1.indexOf('岁末') >= 0 || info.h1.indexOf('元旦') >= 0 || info.h1.indexOf('2027') >= 0, info.h1);

  // 字号改为 100 并保存
  const fontInfo = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const h1 = d.querySelector('h1');
    return { font: getComputedStyle(h1).fontSize };
  })()`);
  const pt = await edge.eval(`(() => {
    const f = document.querySelector('#slideFrame'); const fr = f.getBoundingClientRect();
    const d = f.contentDocument; const el = d.querySelector('h1');
    const r = el.getBoundingClientRect(); const s = fr.width / 1920;
    return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s };
  })()`);
  await edge.mouseClick(pt.x, pt.y);
  await sleep(150);
  const sel = await edge.eval('({ tag: document.querySelector("#objTag").textContent, hidden: document.querySelector("#objOverlay") ? true : document.querySelector("#selectOverlay").classList.contains("hidden") })');
  check('设计稿元素可选中', sel.tag === '<h1>' && !sel.hidden, sel);
  await edge.eval(`(() => { const i = document.querySelector('#fontSize'); i.value = '100'; i.dispatchEvent(new Event('change', { bubbles: true })); document.activeElement && document.activeElement.blur(); })()`);
  await sleep(200);
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  const slideDisk = fs.readFileSync(ROOT + '/slides/01-cover.html', 'utf8');
  const indexDisk = fs.readFileSync(ROOT + '/index.html', 'utf8');
  check('设计稿保存后写回内联样式', /font-size:\s*100px/.test(slideDisk), String(fontInfo));
  check('设计稿 index 清单被更新为合法 JSON 数组', indexDisk.includes('"file": "slides/01-cover.html"') || indexDisk.includes('"file":"slides/01-cover.html"'), indexDisk.slice(0, 300));
  check('保存后仍有两页标签', indexDisk.includes('封面 · 黑板剧场开场主屏') && indexDisk.includes('40分钟弹性流程与教室控场'));

  // 撤销并保存恢复
  await edge.pressKey('z', { modifiers: 2 });
  await sleep(500);
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden")', 15000);
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  check('设计稿撤销并保存后恢复', !/font-size:\s*100px/.test(fs.readFileSync(ROOT + '/slides/01-cover.html', 'utf8')));

  // 缩略图/大纲切换冒烟
  await edge.eval('document.querySelector(".lp-tab[data-ltab=\\"outline\\"]").click()');
  await edge.waitFor('document.querySelectorAll(".outline-line").length > 0', 5000);
  const outlineCount = await edge.eval('document.querySelectorAll(".outline-line").length');
  check('大纲面板列出文字', outlineCount > 0, outlineCount);
  await edge.eval('(() => { const i = document.querySelector("#outlineSearch"); i.value = "岁末"; i.dispatchEvent(new Event("input", { bubbles: true })); })()');
  await sleep(300);
  const filtered = await edge.eval('document.querySelectorAll(".outline-line").length');
  console.log('outline lines after filter:', filtered);

  console.log(failures ? `\n${failures} 项失败` : '\n全部通过');
  if (failures) process.exitCode = 1;
} catch (err) {
  console.error('E2E ERROR:', err);
  console.error(edge.consoleLogs.slice(-20));
  await edge.screenshot('docs/screenshots/e2e-error.png').catch(() => {});
  process.exitCode = 1;
} finally {
  await edge.close();
}
