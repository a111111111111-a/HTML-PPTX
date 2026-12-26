// 验证目录边界（UI 层）：输入启动目录之外的路径被拒绝；目录选择器不能越出 allowedRoot
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, ensureLogin, SANDBOX } from './sandbox.mjs';
import path from 'node:path';

ensureSandbox(true);
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:8765/';
let fail = 0;
const check = (n, c, extra) => { console.log((c ? 'PASS  ' : 'FAIL  ') + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); if (!c) fail++; };

const edge = await new Edge({ port: 9345 }).launch();
try {
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  const before = await edge.eval("fetch('/api/bootstrap').then(r => r.json())");
  const outside = path.dirname(path.resolve(SANDBOX)); // 沙盒的上一级目录（启动目录之外，但确实存在）
  check('allowedRoot 等于启动目录（沙盒根）', before.allowedRoot === before.root, before.root);

  await edge.eval(`(() => { const i = document.querySelector('#rootPathInput'); i.value = ${JSON.stringify(outside)}; document.querySelector('#btnApplyRoot').click(); })()`);
  await sleep(900);
  const toastText = await edge.eval('Array.from(document.querySelectorAll(".toast")).map(t => t.textContent).join(" | ")');
  const after = await edge.eval("fetch('/api/bootstrap').then(r => r.json())");
  check('输入启动目录之外的路径 → 提示拒绝', /只能访问启动时指定目录|只能访问.*启动/.test(toastText), toastText);
  check('root 保持不变（没有被切走）', after.root === before.root, after.root);

  await edge.eval('document.querySelector("#btnPickRoot").click()');
  await sleep(500);
  const modal = await edge.eval(`({
    open: !document.querySelector('#modalBackdrop').classList.contains('hidden'),
    hasUp: [...document.querySelectorAll('#modalBox .dir-item')].some(b => b.textContent.includes('上一级目录')),
    now: document.querySelector('#modalBox .dir-now') ? document.querySelector('#modalBox .dir-now').textContent : '',
    count: document.querySelectorAll('#modalBox .dir-item').length
  })`);
  check('目录选择器打开在 allowedRoot，且没有「上一级目录」', modal.open && !modal.hasUp, modal);
  check('目录选择器当前路径 = allowedRoot', modal.now === before.allowedRoot, modal.now);
  await edge.pressKey('Escape');

  console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
  if (fail) process.exitCode = 1;
} finally { await edge.close(); }
