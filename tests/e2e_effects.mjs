// 端到端：主页路径输入（目录 / .html）→ 特效选项卡 → Vanilla-Tilt → Liquid Glass → 自定义注入
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, ensureLogin, SANDBOX } from './sandbox.mjs';
import fs from 'node:fs';
import path from 'node:path';

ensureSandbox(true);
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:8765/';
const SLIDE = 'tests/_e2e_root/deck-3k/slides/01-cover.html';
const SAND = path.resolve(SANDBOX);

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  if (!cond) failures++;
}

const edge = await new Edge({ port: 9339 }).launch();
const waitEditor = async () => {
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")', 15000);
  await sleep(200);
  await edge.waitFor(`(() => {
    const l = document.querySelector('#canvasLoading');
    if (!l.classList.contains('hidden')) return false;
    const d = document.querySelector('#slideFrame').contentDocument;
    return !!(d && d.body && d.querySelector('h1'));
  })()`, 30000, 150);
};

try {
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  const p0 = await edge.eval('({v: document.querySelector("#rootPathInput").value, n: document.querySelectorAll(".deck-card").length})');
  check('主页出现可编辑的路径输入框并回显当前目录', p0.n === 5 && p0.v.endsWith('_e2e_root'), p0);

  // 1) 在网页里输入目录路径
  await edge.eval(`(() => { const i = document.querySelector('#rootPathInput'); i.value = ${JSON.stringify(path.join(SAND, 'design-demos'))}; document.querySelector('#btnApplyRoot').click(); })()`);
  await edge.waitFor('document.querySelectorAll(".deck-card").length === 3', 10000);
  const p1 = await edge.eval('({v: document.querySelector("#rootPathInput").value, n: document.querySelectorAll(".deck-card").length})');
  check('输入目录路径后重新扫描（3 份设计稿）', p1.n === 3 && p1.v.indexOf('design-demos') >= 0, p1);

  // 2) 输入某个 .html 文件路径 → 直接打开所在目录并进入该演示
  const htmlFile = path.join(SAND, 'design-demos', 'dir-1', 'index.html');
  await edge.eval(`(() => { const i = document.querySelector('#rootPathInput'); i.value = ${JSON.stringify(htmlFile)}; document.querySelector('#btnApplyRoot').click(); })()`);
  await waitEditor();
  await edge.waitFor('document.querySelector("#slideFrame").contentDocument.querySelector("h1").textContent.trim().length > 0', 15000);
  const p2 = await edge.eval(`({
    root: document.querySelector('#docPath').textContent,
    name: document.querySelector('#docName').textContent,
    h1: document.querySelector('#slideFrame').contentDocument.querySelector('h1').textContent.trim(),
    thumbs: document.querySelectorAll('.thumb-item').length
  })`);
  check('输入 .html 文件后直接进入这份演示', p2.root === '.' && p2.thumbs === 2 && p2.name.indexOf('方向一') >= 0, p2);

  // 3) 返回主页 → 输入沙盒根目录 → 打开 deck-3k
  await edge.eval('document.querySelector("#btnBack").click()');
  await edge.waitFor('!document.querySelector("#pickerView").classList.contains("hidden")', 10000);
  await edge.eval(`(() => { const i = document.querySelector('#rootPathInput'); i.value = ${JSON.stringify(SAND)}; document.querySelector('#btnApplyRoot').click(); })()`);
  await edge.waitFor('document.querySelectorAll(".deck-card").length === 5', 10000);
  await edge.eval('document.querySelector(".deck-card[data-id=\\"deck-3k\\"]").click()');
  await waitEditor();

  // 4) 特效选项卡
  await edge.eval('document.querySelector(".rtab[data-tab=\\"effects\\"]").click()');
  await sleep(200);
  const fx = await edge.eval(`({
    cards: document.querySelectorAll('#ribbon .fx-card').length,
    tiltBtn: !!document.querySelector('#fxTiltApply'),
    glassBtn: !!document.querySelector('#fxGlassApply'),
    active: document.querySelector('.rtab.active').dataset.tab
  })`);
  check('出现「特效」选项卡与三张兼容卡片', fx.cards === 3 && fx.active === 'effects', fx);
  await edge.screenshot('docs/screenshots/09-effects.png');

  // 选中 h1
  const pt = await edge.eval(`(() => {
    const f = document.querySelector('#slideFrame'); const fr = f.getBoundingClientRect();
    const r = f.contentDocument.querySelector('h1').getBoundingClientRect(); const s = fr.width / 2880;
    return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s };
  })()`);
  await edge.mouseClick(pt.x, pt.y);
  await sleep(200);
  check('选中标题后特效按钮可用', await edge.eval('!document.querySelector("#fxTiltApply").disabled && !document.querySelector("#fxGlassApply").disabled'));

  // 5) Vanilla-Tilt：应用到选中（自动内联脚本）
  await edge.eval('document.querySelector("#fxTiltApply").click()');
  await sleep(1000);
  await edge.waitFor(`(() => {
    const l = document.querySelector('#canvasLoading');
    if (!l.classList.contains('hidden')) return false;
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d && d.querySelector('h1');
    return !!(el && el.hasAttribute('data-tilt') && el.hasAttribute('data-tilt-max'));
  })()`, 20000, 150);
  const tilt = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d.querySelector('h1');
    return { tilt: el.getAttribute('data-tilt'), max: el.getAttribute('data-tilt-max'), label: document.querySelector('#fxTiltApply').textContent, dirty: document.querySelector('#saveStateText').textContent };
  })()`);
  check('Vanilla-Tilt 已应用 data-tilt 到选中元素', tilt.max === '12' && tilt.label === '移除 3D 倾斜' && tilt.dirty === '未保存', tilt);

  // 预览：脚本应运行，VanillaTilt 已自动初始化
  await edge.eval('document.querySelector(".rtab[data-tab=\\"show\\"]").click()');
  await edge.eval('document.querySelector("[data-act=\\"preview\\"]").click()');
  await edge.waitFor('!!document.querySelector("#previewFrame")', 8000);
  await sleep(1200);
  const pv = await edge.eval(`(() => {
    const f = document.querySelector('#previewFrame');
    const w = f.contentWindow, d = f.contentDocument;
    const el = d && d.querySelector('h1');
    return { hasLib: !!(w && w.VanillaTilt), inited: !!(el && el.vanillaTilt), style: el ? (el.style.transform || '') : '' };
  })()`);
  check('预览中 Vanilla-Tilt 脚本运行并自动初始化', pv.hasLib && pv.inited, pv);
  await edge.screenshot('docs/screenshots/10-tilt-preview.png');
  await edge.pressKey('Escape');
  await sleep(300);
  await edge.waitFor('document.querySelector("#modalBackdrop").classList.contains("hidden")', 5000);

  // 6) Liquid Glass（纯 CSS 兼容层）
  await edge.eval('document.querySelector(".rtab[data-tab=\\"effects\\"]").click()');
  await edge.eval('document.querySelector("#fxGlassApply").click()');
  await sleep(700);
  await edge.waitFor(`(() => {
    const l = document.querySelector('#canvasLoading');
    if (!l.classList.contains('hidden')) return false;
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d && d.querySelector('h1');
    return !!(el && el.hasAttribute('data-liquid-glass'));
  })()`, 20000, 150);
  const glass = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d.querySelector('h1');
    const cs = d.defaultView.getComputedStyle(el);
    return {
      attr: el.hasAttribute('data-liquid-glass'),
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter,
      styleTag: !!d.querySelector('style[data-ppt-effect="liquid-glass"]'),
      label: document.querySelector('#fxGlassApply').textContent
    };
  })()`);
  check('Liquid Glass CSS 兼容层生效（backdrop-filter）', glass.attr && /blur/.test(glass.backdrop) && glass.styleTag, glass);
  await edge.screenshot('docs/screenshots/11-liquid-glass.png');

  // 7) 保存 → 写回 HTML
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  const disk = fs.readFileSync(SLIDE, 'utf8');
  check('保存后 HTML 含 data-tilt / data-liquid-glass', disk.includes('data-tilt') && disk.includes('data-liquid-glass'));
  check('保存后含内联 VanillaTilt 脚本与玻璃样式', disk.includes('VanillaTilt') && disk.includes('data-ppt-effect="liquid-glass"'));
  check('保存后无编辑器临时属性', !disk.includes('data-ppt-editor') && !disk.includes('contenteditable'));

  // 8) 自定义注入（CSS 代码 + HTML 片段）
  await edge.eval('document.querySelector("[data-act=\\"fx-custom\\"]").click()');
  await edge.waitFor('!!document.querySelector("#injApply")', 5000);
  await edge.eval(`(() => {
    document.querySelector('#injCssCode').value = '.ppt-fx-check { outline: 3px solid rgb(0, 128, 255); }';
    document.querySelector('#injHtmlCode').value = '<div class="ppt-fx-check">自定义注入</div>';
    document.querySelector('#injApply').click();
  })()`);
  await sleep(700);
  await edge.waitFor(`(() => {
    const l = document.querySelector('#canvasLoading');
    if (!l.classList.contains('hidden')) return false;
    const d = document.querySelector('#slideFrame').contentDocument;
    return !!(d && d.querySelector('.ppt-fx-check') && d.querySelector('style[data-ppt-custom="css"]'));
  })()`, 20000, 150);
  check('自定义 CSS / HTML 已注入当前页', true);
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  const disk2 = fs.readFileSync(SLIDE, 'utf8');
  check('自定义注入已写回磁盘', disk2.includes('data-ppt-custom="css"') && disk2.includes('ppt-fx-check'));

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
