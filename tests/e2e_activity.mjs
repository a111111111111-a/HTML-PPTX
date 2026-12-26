// 验证：浏览器编辑后 /api/update.clientDirty=true，保存后变回 false（自动更新靠此避免丢改动）
import { Edge, sleep } from './cdp.mjs';
import { ensureLogin } from './sandbox.mjs';

const BASE = 'http://127.0.0.1:8765/';
const getUpdate = async () => JSON.parse(await edge.eval("fetch('/api/update').then(r => r.text())"));
let fail = 0;
const check = (name, cond, extra) => { console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); if (!cond) fail++; };

const edge = await new Edge({ port: 9344 }).launch();
try {
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  await edge.eval('document.querySelector(".deck-card[data-id=\\"deck-3k\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")');
  await sleep(300);
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden") && (() => { const d = document.querySelector("#slideFrame").contentDocument; return !!(d && d.querySelector("h1")); })()', 30000);
  await sleep(800);
  let u = await getUpdate();
  check('打开文稿后 clientDirty=false 且有心跳', u.clientDirty === false && typeof u.clientHeartbeatAge === 'number', u);

  const pt = await edge.eval(`(() => {
    const f = document.querySelector('#slideFrame'); const fr = f.getBoundingClientRect();
    const r = f.contentDocument.querySelector('h1').getBoundingClientRect(); const s = fr.width / 2880;
    return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s };
  })()`);
  await edge.mouseClick(pt.x, pt.y);
  await sleep(150);
  await edge.eval(`(() => { const i = document.querySelector('#fontSize'); i.value = '180'; i.dispatchEvent(new Event('change', { bubbles: true })); document.activeElement && document.activeElement.blur(); })()`);
  await sleep(900);
  u = await getUpdate();
  check('修改后 clientDirty=true', u.clientDirty === true, { dirty: u.clientDirty, age: u.clientHeartbeatAge });

  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  await sleep(800);
  u = await getUpdate();
  check('保存后 clientDirty=false', u.clientDirty === false, { dirty: u.clientDirty, age: u.clientHeartbeatAge });
  console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
  if (fail) process.exitCode = 1;
} finally { await edge.close(); }
