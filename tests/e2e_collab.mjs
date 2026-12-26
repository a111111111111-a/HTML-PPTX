// 服务端管理台（/admin：建管理员、账号管理、目录管理、日志）+ 编辑器登录 / 批注 / 讨论 / 保存
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, SANDBOX } from './sandbox.mjs';
import fs from 'node:fs';
import path from 'node:path';

ensureSandbox(true);
const BASE = 'http://127.0.0.1:8765/';
const SAND = path.resolve(SANDBOX);
const EXTRA = path.resolve('tests/_e2e_extra_dir');
const SINGLE = '初二十五班2026-2027元旦晚会_3K离线版.html';
fs.rmSync(EXTRA, { recursive: true, force: true });
fs.mkdirSync(EXTRA, { recursive: true });
fs.copyFileSync(path.join(SAND, SINGLE), path.join(EXTRA, SINGLE));

let fail = 0;
const check = (n, c, extra) => { console.log((c ? 'PASS  ' : 'FAIL  ') + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); if (!c) fail++; };
const setVal = (edge, id, v) => edge.eval(`(() => { const el = document.querySelector(${JSON.stringify(id)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);

const edge = await new Edge({ port: 9346 }).launch();
try {
  // ---------- 1) 编辑网页不再提供首次建号 / 目录选择，只提示去服务端管理台 ----------
  await edge.goto(BASE);
  await edge.waitFor('!document.querySelector("#setupPane").classList.contains("hidden")', 15000);
  const gate = await edge.eval(`({
    setupPane: !document.querySelector('#setupPane').classList.contains('hidden'),
    hasSetupForm: !!document.querySelector('#setupForm'),
    hasPathInput: !!document.querySelector('#rootPathInput'),
    hasPickBtn: !!document.querySelector('#btnPickRoot'),
    adminLink: !!document.querySelector('#setupPane a[href="/admin"]')
  })`);
  check('首次访问编辑器：不提供建号/目录选择，只给服务端管理台入口', gate.setupPane && !gate.hasSetupForm && !gate.hasPathInput && !gate.hasPickBtn && gate.adminLink, gate);

  // ---------- 2) 打开本机服务端管理台 /admin → 首次创建管理员 ----------
  await edge.goto(BASE + 'admin');
  await edge.waitFor('!document.querySelector("#setupForm").classList.contains("hidden")', 15000);
  check('管理台首次使用显示「创建管理员账号」表单', true);
  await setVal(edge, '#setupUser', 'boss');
  await setVal(edge, '#setupName', '老板');
  await setVal(edge, '#setupPass', 'boss-pass-1234');
  await setVal(edge, '#setupPass2', 'boss-pass-1234');
  await edge.eval('document.querySelector("#setupForm button[type=submit]").click()');
  await edge.waitFor('!document.querySelector("#panelView").classList.contains("hidden") && document.querySelector("#activeDir").textContent.length > 3', 30000);
  const adminState = await edge.eval(`({
    active: document.querySelector('#activeDir').textContent,
    users: document.querySelector('#userList').textContent,
    dirs: document.querySelector('#dirList').textContent,
    who: document.querySelector('#who').textContent
  })`);
  check('管理台登录成功并显示当前目录 / 账号', adminState.active === SAND && adminState.users.includes('boss') && adminState.dirs.includes(SAND) && adminState.who.includes('老板'), adminState.who);

  // ---------- 3) 管理台创建成员账号 alice ----------
  await setVal(edge, '#newUser', 'alice');
  await setVal(edge, '#newName', 'Alice');
  await setVal(edge, '#newPass', 'alice-pass-1234');
  await edge.eval('document.querySelector("#newRole").value = "user"');
  await edge.eval('document.querySelector("#btnAddUser").click()');
  await edge.waitFor('[...document.querySelectorAll("#userList .row")].some(e => e.textContent.includes("alice"))', 10000);
  check('管理台 UI 创建账号 alice 成功', true);

  // ---------- 4) 管理台目录管理：添加外部目录 → 设为当前 → 浏览 → 切回 ----------
  await setVal(edge, '#dirInput', EXTRA);
  await edge.eval('document.querySelector("#btnAddDir").click()');
  await edge.waitFor(`[...document.querySelectorAll("#dirList .row")].some(e => e.textContent.includes(${JSON.stringify(EXTRA)}))`, 10000);
  check('管理台添加目录成功', true);
  await edge.eval(`Array.from(document.querySelectorAll("#dirList [data-activate]")).find(b => b.dataset.activate === ${JSON.stringify(EXTRA)}).click()`);
  await edge.waitFor(`document.querySelector('#activeDir').textContent === ${JSON.stringify(EXTRA)}`, 10000);
  const bootExtra = await edge.eval("fetch('/api/bootstrap').then(r => r.json())");
  check('设为当前后，编辑器扫描目录切换到新目录', bootExtra.root === EXTRA && bootExtra.decks.length === 1, { root: bootExtra.root, decks: bootExtra.decks.length });

  await setVal(edge, '#dirInput', EXTRA);
  await edge.eval('document.querySelector("#btnBrowseDir").click()');
  await edge.waitFor('!document.querySelector("#browser").classList.contains("hidden") && document.querySelector("#browserNow").textContent.length > 3', 10000);
  const bNow = await edge.eval('document.querySelector("#browserNow").textContent');
  check('管理台目录浏览器可浏览任意目录', bNow === EXTRA, bNow);
  await edge.eval('document.querySelector("#browserClose").click()');

  await edge.eval(`Array.from(document.querySelectorAll("#dirList [data-activate]")).find(b => b.dataset.activate === ${JSON.stringify(SAND)}).click()`);
  await edge.waitFor(`document.querySelector('#activeDir').textContent === ${JSON.stringify(SAND)}`, 10000);
  const bootBack = await edge.eval("fetch('/api/bootstrap').then(r => r.json())");
  check('切回原演示目录成功（5 份演示）', bootBack.root === SAND && bootBack.decks.length === 5, { root: bootBack.root, decks: bootBack.decks.length });

  // ---------- 5) 编辑器：不再有目录选择；管理员登录 ----------
  await edge.goto(BASE);
  await edge.waitFor('!document.querySelector("#loginForm").classList.contains("hidden")', 15000);
  await setVal(edge, '#loginUser', 'boss');
  await setVal(edge, '#loginPass', 'boss-pass-1234');
  await edge.eval('document.querySelector("#loginForm button[type=submit]").click()');
  await edge.waitFor('document.querySelectorAll(".deck-card").length === 5', 30000);
  const ui = await edge.eval(`({
    chip: document.querySelector('#userChip').textContent,
    root: document.querySelector('#rootDisplay').textContent,
    noDirUi: !document.querySelector('#rootPathInput') && !document.querySelector('#btnPickRoot') && !document.querySelector('#btnApplyRoot') && !document.querySelector('#btnAdminUsers') && !document.querySelector('#setupForm'),
    adminLinkVisible: !Array.from(document.querySelectorAll('.admin-console-link')).every(a => a.classList.contains('hidden')),
    cards: document.querySelectorAll('.deck-card').length
  })`);
  check('编辑器主页：无目录选择 / 无账号管理，显示服务端设置的目录', ui.noDirUi && ui.root === SAND && ui.cards === 5 && ui.chip.includes('老板'), ui);
  check('本机管理员可见「管理台」入口', ui.adminLinkVisible);

  // ---------- 6) 批注 / 备注 / 讨论 ----------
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
  await edge.eval('document.querySelector(".rp-tab[data-rtab=\\"discuss\\"]").click()');
  await sleep(200);
  await setVal(edge, '#discussText', '讨论区消息XYZ：这个开场视频换成新版？');
  await edge.eval('document.querySelector("#discussCite").click()');
  await edge.eval('document.querySelector("#btnPostDiscuss").click()');
  await edge.waitFor('document.querySelectorAll(".discuss-card").length === 1', 10000);
  check('批注框 / 备注框 / 讨论区创建成功', true);

  // ---------- 7) 退出 → alice 登录 → 看不到管理台入口，不能切目录 ----------
  await edge.eval('document.querySelector("#btnLogout").click()');
  await edge.waitFor('!document.querySelector("#loginView").classList.contains("hidden")', 15000);
  await sleep(400);
  await setVal(edge, '#loginUser', 'alice');
  await setVal(edge, '#loginPass', 'alice-pass-1234');
  await edge.eval('document.querySelector("#loginForm button[type=submit]").click()');
  await edge.waitFor('document.querySelectorAll(".deck-card").length === 5', 30000);
  const aUi = await edge.eval(`({
    chip: document.querySelector('#userChip').textContent,
    adminLinksHidden: Array.from(document.querySelectorAll('.admin-console-link')).every(a => a.classList.contains('hidden'))
  })`);
  check('alice 登录（普通成员），管理台入口隐藏', aUi.chip.includes('Alice') && aUi.adminLinksHidden, aUi.chip);

  // alice 调旧目录接口 → 403
  const deny = await edge.eval(`(async () => {
    const boot = await (await fetch('/api/bootstrap')).json();
    const h = { 'Content-Type': 'application/json', 'X-Editor-Token': boot.token };
    const r1 = await fetch('/api/root', { method: 'POST', headers: h, body: JSON.stringify({ path: ${JSON.stringify(EXTRA)} }) });
    const r2 = await fetch('/api/listdirs?path=' + encodeURIComponent(${JSON.stringify(EXTRA)}));
    const r3 = await fetch('/api/admin/directories');
    return { root: r1.status, listdirs: r2.status, adminDirs: r3.status };
  })()`);
  check('普通成员调用目录/管理接口被拒绝（403）', deny.root === 403 && deny.listdirs === 403 && deny.adminDirs === 403, deny);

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

  // alice 修改并保存一次 → save 操作日志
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

  // ---------- 8) 批注/讨论不进幻灯片 HTML；数据文件与审计 ----------
  const deckText = await edge.eval("fetch('/api/deck?id=deck-3k').then(r => r.json()).then(d => JSON.stringify(d))");
  check('批注 / 备注 / 讨论未写进幻灯片 HTML（放映不显示）', !deckText.includes('这是批注内容ABC') && !deckText.includes('这是备注框XYZ') && !deckText.includes('讨论区消息XYZ'));

  const dataDir = path.join(SAND, '.html-ppt-editor');
  const users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8')).users;
  const alice = users.find((u) => u.username === 'alice');
  check('users.json：账号已保存且密码为哈希（无明文）', users.length === 2 && !!alice && !JSON.stringify(users).includes('alice-pass-1234') && !!alice.hash);
  const settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  check('settings.json：目录列表持久化（含 EXTRA 和当前目录）', settings.directories.some((d) => d.path === EXTRA) && settings.active === SAND, { active: settings.active, count: settings.directories.length });
  const audit = fs.readFileSync(path.join(dataDir, 'audit.log'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const actions = audit.map((e) => e.action);
  const aliceSave = audit.find((e) => e.action === 'save' && e.user === 'alice' && e.detail && e.detail.deck === 'deck-3k');
  check('audit.log：账号 / 目录 / 批注 / 讨论 / 保存全部记录',
    ['admin.user.create', 'admin.directory.add', 'admin.directory.activate', 'annotation.add', 'discussion.add'].every((a) => actions.includes(a)) && !!aliceSave,
    [...new Set(actions)]);
  check('audit.log：save 记录含账号与文稿/页数', !!aliceSave && aliceSave.detail.slides > 0, aliceSave && { user: aliceSave.user, slides: aliceSave.detail.slides, deck: aliceSave.detail.deck });
  check('audit.log：alice 的登录 / 讨论也有记录', audit.some((e) => e.action === 'auth.login' && e.user === 'alice') &&
    audit.some((e) => e.action === 'discussion.add' && e.user === 'alice'));

  console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
  if (fail) process.exitCode = 1;
} finally {
  await edge.close();
  try { fs.rmSync(EXTRA, { recursive: true, force: true }); } catch (err) { /* ignore */ }
}
