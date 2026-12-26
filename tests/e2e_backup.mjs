// 端到端：保存产生备份 → 历史备份弹窗 → 恢复旧版本
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, ensureLogin } from './sandbox.mjs';
import fs from 'node:fs';

ensureSandbox(true);
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:8765/';
const SLIDE = 'tests/_e2e_root/deck-3k/slides/01-cover.html';

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  if (!cond) failures++;
}

const edge = await new Edge({ port: 9337 }).launch();
try {
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  await edge.eval('document.querySelector(".deck-card[data-id=\\"deck-3k\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")');
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden") && (() => { const d = document.querySelector("#slideFrame").contentDocument; return !!(d && d.querySelector("h1")); })()', 30000);
  await sleep(300);

  const pt = await edge.eval(`(() => {
    const f = document.querySelector('#slideFrame'); const fr = f.getBoundingClientRect();
    const r = f.contentDocument.querySelector('h1').getBoundingClientRect(); const s = fr.width / 2880;
    return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s };
  })()`);
  await edge.mouseClick(pt.x, pt.y);
  await sleep(120);
  await edge.eval(`(() => { const i = document.querySelector('#fontSize'); i.value = '180'; i.dispatchEvent(new Event('change', { bubbles: true })); document.activeElement && document.activeElement.blur(); })()`);
  await sleep(200);
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  check('保存后磁盘出现 180px', /font-size:\s*180px/.test(fs.readFileSync(SLIDE, 'utf8')));

  await edge.eval('document.querySelector("#btnBackups").click()');
  await edge.waitFor('document.querySelectorAll(".backup-row").length > 0', 10000);
  const rows = await edge.eval('document.querySelectorAll(".backup-row").length');
  check('历史备份弹窗列出版本', rows > 0, rows);
  await edge.screenshot('docs/screenshots/08-backups.png');

  await edge.eval('document.querySelector(".backup-row [data-restore]").click()');
  await sleep(500);
  await edge.waitFor('document.querySelector("#modalBackdrop").classList.contains("hidden")', 10000);
  await edge.waitFor('(() => { const d = document.querySelector("#slideFrame").contentDocument; if (!d || !d.querySelector("h1")) return false; return getComputedStyle(d.querySelector("h1")).fontSize === "162px"; })()', 20000);
  check('恢复旧版本后字号回到 162px', true);
  check('恢复后磁盘不再有 180px', !/font-size:\s*180px/.test(fs.readFileSync(SLIDE, 'utf8')));
  await sleep(300);

  // 再打开备份列表，应出现“恢复前自动备份”的新条目
  await edge.eval('document.querySelector("#btnBackups").click()');
  await edge.waitFor('document.querySelectorAll(".backup-row").length > 0', 10000);
  const rows2 = await edge.eval('document.querySelectorAll(".backup-row").length');
  check('恢复前自动备份了当前状态', rows2 > rows, { before: rows, after: rows2 });
  await edge.pressKey('Escape');
  await sleep(200);
  check('Esc 关闭备份弹窗', (await edge.eval('document.querySelector("#modalBackdrop").classList.contains("hidden")')) === true);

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
