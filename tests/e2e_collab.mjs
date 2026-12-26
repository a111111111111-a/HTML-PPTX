// 登录 / 账号管理 / 讨论区 / 批注备注 / 操作日志 —— 一条龙 E2E
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox } from './sandbox.mjs';
import fs from 'node:fs';
import path from 'node:path';

ensureSandbox(true);
const BASE = 'http://127.0.0.1:8765/';
let fail = 0;
const check = (n, c, extra) => { console.log((c ? 'PASS  ' : 'FAIL  ') + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); if (!c) fail++; };
const setVal = (edge, id, v) => edge.eval(`(() => { const el = document.querySelector(${JSON.stringify(id)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);

const edge = await new Edge({ port: 9346 }).launch();
try {
  await edge.goto(BASE);
  await edge.waitFor('!document.querySelector("#setupPane").classList.contains("hidden")', 15000);
  check('首次访问：本机显示“创建管理员账号”表单（UI 建号）', true);

  // 1) UI 创建管理员
  await setVal(edge, '#setupUser', 'boss');
  await setVal(edge, '#setupName', '老板');
  await setVal(edge, '#setupPass', 'boss-pass-1234');
  await setVal(edge, '#setupPass2', 'boss-pass-1234');
  await edge.eval('document.querySelector("#setupForm button[type=submit]").click()');
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0', 30000);
  const chip1 = await edge.eval('document.querySelector("#userChip").textContent');
  const adminVisible = await edge.eval('!document.querySelector("#btnAdminUsers").classList.contains("hidden")');
  check('创建管理员并登录成功', chip1.includes('老板') && chip1.includes('管理员'), chip1);
  check('本机管理员看到「账号管理」入口', adminVisible);

  // 2) 打开 deck，添加批注框 + 备注框
  await edge.eval('document.querySelector(".deck-card[data-id=\\"deck-3k\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")', 15000);
  await sleep(300);
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden") && (() => { const d = document.querySelector("#slideFrame").contentDocument; return !!(d && d.querySelector("h1")); })()', 40000);
  await edge.eval('document.querySelector(".rp-tab[data-rtab=\\"notes\\"]").click()');
  await sleep(200);
  await edge.eval('document.querySelector("input[name=annoKind][value=comment]").click()');
  await setVal(edge, '#annoText', '这是批注内容ABC：标题很有气势');
  await edge.eval('document.querySelector("#btnAddAnno").click()');
  await edge.waitFor('document.querySelectorAll(".anno-card.kind-comment").length === 1', 10000);
  await edge.eval('document.querySelector("input[name=annoKind][value=note]").click()');
  await setVal(edge, '#annoText', '这是备注框XYZ：别忘了彩排时间');
  await edge.eval('document.querySelector("#btnAddAnno").click()');
  await edge.waitFor('document.querySelectorAll(".anno-card.kind-note").length === 1', 10000);
  check('批注框与备注框创建成功（侧栏显示）', true);

  // 3) 讨论区
  await edge.eval('document.querySelector(".rp-tab[data-rtab=\\"discuss\\"]").click()');
  await sleep(200);
  await setVal(edge, '#discussText', '讨论区消息XYZ：这个开场视频换成新版？');
  await edge.eval('document.querySelector("#discussCite").click()');
  await edge.eval('document.querySelector("#btnPostDiscuss").click()');
  await edge.waitFor('document.querySelectorAll(".discuss-card").length === 1', 10000);
  check('讨论区发表成功', true);

  // 4) 账号管理 UI 创建普通账号
  await edge.eval('document.querySelector("#btnAdminUsers").click()');
  await edge.waitFor('!!document.querySelector("#adminCreateForm")', 10000);
  await setVal(edge, '#adminNewUser', 'alice');
  await setVal(edge, '#adminNewName', 'Alice');
  await setVal(edge, '#adminNewPass', 'alice-pass-1234');
  await edge.eval('document.querySelector("#adminNewRole").value = "user"');
  await edge.eval('document.querySelector("#adminCreateForm button[type=submit]").click()');
  await edge.waitFor('[...document.querySelectorAll(".admin-user-row")].some(e => e.textContent.includes("alice"))', 10000);
  check('账号管理 UI 创建新账号 alice 成功', true);
  await edge.eval('document.querySelector("#modalBox .modal-x").click()');
  await sleep(200);

  // 5) 退出 → 用 alice 登录
  await edge.eval('document.querySelector("#btnLogout").click()');
  await edge.waitFor('!document.querySelector("#loginView").classList.contains("hidden")', 15000);
  await sleep(400);
  await setVal(edge, '#loginUser', 'alice');
  await setVal(edge, '#loginPass', 'alice-pass-1234');
  await edge.eval('document.querySelector("#loginForm button[type=submit]").click()');
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0', 30000);
  const chip2 = await edge.eval('document.querySelector("#userChip").textContent');
  const adminHiddenForAlice = await edge.eval('document.querySelector("#btnAdminUsers").classList.contains("hidden")');
  check('alice 登录成功（普通成员）', chip2.includes('Alice') && !chip2.includes('管理员'), chip2);
  check('普通成员看不到「账号管理」入口', adminHiddenForAlice);

  // 6) alice 打开同一 deck → 能看到批注/备注/讨论；再发一条讨论；保存一次
  await edge.eval('document.querySelector(".deck-card[data-id=\\"deck-3k\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")', 15000);
  await sleep(400);
  await edge.waitFor('document.querySelector("#canvasLoading").classList.contains("hidden") && (() => { const d = document.querySelector("#slideFrame").contentDocument; return !!(d && d.querySelector("h1")); })()', 40000);
  await edge.eval('document.querySelector(".rp-tab[data-rtab=\\"notes\\"]").click()');
  await sleep(250);
  const seenAnnos = await edge.eval('document.querySelectorAll(".anno-card").length');
  await edge.eval('document.querySelector(".rp-tab[data-rtab=\\"discuss\\"]").click()');
  await sleep(250);
  const seenDiscuss = await edge.eval('document.querySelectorAll(".discuss-card").length');
  check('其他账号能看到批注/备注与讨论', seenAnnos === 2 && seenDiscuss === 1, { seenAnnos, seenDiscuss });
  await setVal(edge, '#discussText', 'alice 的回复：赞成换新版');
  await edge.eval('document.querySelector("#btnPostDiscuss").click()');
  await edge.waitFor('document.querySelectorAll(".discuss-card").length === 2', 10000);

  // 修改并保存一次 → 触发 save 操作日志
  await edge.eval('document.querySelector(".rp-tab[data-rtab=\\"slide\\"]").click()');
  const pt = await edge.eval(`(() => {
    const f = document.querySelector('#slideFrame'); const fr = f.getBoundingClientRect();
    const r = f.contentDocument.querySelector('h1').getBoundingClientRect(); const s = fr.width / 2880;
    return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s };
  })()`);
  await edge.mouseClick(pt.x, pt.y);
  await sleep(150);
  await edge.eval(`(() => { const i = document.querySelector('#fontSize'); i.value = '180'; i.dispatchEvent(new Event('change', { bubbles: true })); document.activeElement && document.activeElement.blur(); })()`);
  await sleep(500);
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  await sleep(600);
  check('alice 修改并保存成功', true);

  // 7) 批注/讨论不在幻灯片 HTML 里 → 放映时不显示
  const deckText = await edge.eval("fetch('/api/deck?id=deck-3k').then(r => r.json()).then(d => JSON.stringify(d))");
  check('批注 / 备注 / 讨论未写进幻灯片 HTML（放映不显示）', !deckText.includes('这是批注内容ABC') && !deckText.includes('这是备注框XYZ') && !deckText.includes('讨论区消息XYZ'));

  // 8) 本机数据文件 & 审计日志
  const dataDir = path.join('tests', '_e2e_root', '.html-ppt-editor');
  const users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8')).users;
  const alice = users.find((u) => u.username === 'alice');
  check('users.json：账号已保存且密码为哈希（无明文）', users.length === 2 && !!alice && !JSON.stringify(users).includes('alice-pass-1234') && !!alice.hash);
  const audit = fs.readFileSync(path.join(dataDir, 'audit.log'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const actions = audit.map((e) => e.action);
  const aliceSave = audit.find((e) => e.action === 'save' && e.user === 'alice' && e.detail && e.detail.deck === 'deck-3k');
  check('audit.log：记录账号创建 / 批注 / 讨论 / 保存', actions.includes('admin.user.create') && actions.includes('annotation.add') && actions.includes('discussion.add') && !!aliceSave, [...new Set(actions)]);
  check('audit.log：save 记录包含账号与文稿/页数', !!aliceSave && aliceSave.detail.slides > 0, aliceSave && { user: aliceSave.user, slides: aliceSave.detail.slides, deck: aliceSave.detail.deck });
  check('audit.log：alice 的讨论 / 登录也有记录', audit.some((e) => e.action === 'auth.login' && e.user === 'alice') && audit.filter((e) => e.action === 'discussion.add' && e.user === 'alice').length === 1);

  console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
  if (fail) process.exitCode = 1;
} finally { await edge.close(); }
