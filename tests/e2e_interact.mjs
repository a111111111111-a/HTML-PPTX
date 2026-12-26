// 端到端交互测试：选中 → 编辑文字 → 撤销重做 → 保存 → 样式 / 拖动 / 新增页 / 撤销 → 单文件版
import { Edge, sleep } from './cdp.mjs';
import { ensureSandbox, ensureLogin } from './sandbox.mjs';
import fs from 'node:fs';
import path from 'node:path';

ensureSandbox(true);
const BASE = process.env.EDITOR_URL || 'http://127.0.0.1:8765/';
const SHOTS = 'docs/screenshots';
const SANDBOX_SLIDE = 'tests/_e2e_root/deck-3k/slides/01-cover.html';
const SANDBOX_SINGLE = 'tests/_e2e_root/初二十五班2026-2027元旦晚会_3K离线版.html';
const SANDBOX_INDEX = 'tests/_e2e_root/deck-3k/index.html';

let failures = 0;
const results = [];
function check(name, cond, extra) {
  const ok = !!cond;
  results.push({ name, ok });
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}

const edge = await new Edge({ port: 9335 }).launch();

const h1Info = () => edge.eval(`(() => {
  const d = document.querySelector('#slideFrame').contentDocument;
  const el = d && d.querySelector('h1');
  return el ? { text: el.textContent, style: el.getAttribute('style') || '' , editable: el.hasAttribute('contenteditable') } : null;
})()`);

const framePoint = (selector) => edge.eval(`(() => {
  const f = document.querySelector('#slideFrame');
  const fr = f.getBoundingClientRect();
  const d = f.contentDocument;
  const el = d.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const s = fr.width / 2880;
  return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s, w: r.width, h: r.height };
})()`);

const waitLoaded = async (expectH1) => {
  await sleep(120);
  await edge.waitFor(`(() => {
    const l = document.querySelector('#canvasLoading');
    if (!l.classList.contains('hidden')) return false;
    const d = document.querySelector('#slideFrame').contentDocument;
    if (!d || !d.body || !d.querySelector('h1')) return false;
    ${expectH1 ? `if (d.querySelector('h1').textContent !== ${JSON.stringify(expectH1)}) return false;` : ''}
    return true;
  })()`, 30000, 150);
};

try {
  // ---------- 打开 deck-3k ----------
  await edge.goto(BASE);
  await ensureLogin(edge, BASE);
  await edge.waitFor('document.querySelectorAll(".deck-card").length > 0');
  await edge.eval('document.querySelector(".deck-card[data-id=\\"deck-3k\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")');
  await waitLoaded('元旦联欢晚会');

  check('打开 deck-3k 并渲染第一页', (await h1Info()).text === '元旦联欢晚会');
  check('缩略图 15 页', (await edge.eval('document.querySelectorAll(".thumb-item").length')) === 15);
  check('初始状态为已保存', (await edge.eval('document.querySelector("#saveStateText").textContent')) === '已保存');

  // ---------- 单击选中 h1 ----------
  const p1 = await framePoint('h1');
  await edge.mouseClick(p1.x, p1.y);
  await sleep(150);
  const selState = await edge.eval(`({
    overlayHidden: document.querySelector('#selectOverlay').classList.contains('hidden'),
    objTag: document.querySelector('#objTag').textContent,
    rpObjActive: document.querySelector('.rp-tab[data-rtab="obj"]').classList.contains('active'),
    sb: document.querySelector('#sbSelection').textContent,
    fontSize: document.querySelector('#fontSize').value,
    iFontText: document.querySelector('#iFontFamily').selectedOptions[0] ? document.querySelector('#iFontFamily').selectedOptions[0].textContent : ''
  })`);
  check('单击文字块 → 出现选择框', selState.overlayHidden === false, selState);
  check('对象属性显示 h1', selState.objTag === '<h1>');
  check('属性面板字体下拉正确回显「思源宋体」', selState.iFontText === '思源宋体', selState.iFontText);
  check('右侧自动切到「对象属性」', selState.rpObjActive === true);
  check('状态栏显示选中对象', selState.sb.indexOf('<h1>') === 0, selState.sb);
  check('字体大小同步到工具条', selState.fontSize === '162', selState.fontSize);
  await edge.screenshot(SHOTS + '/03-selected.png');

  // ---------- 再次单击进入文字编辑 ----------
  await edge.mouseClick(p1.x, p1.y);
  await edge.mouseClick(p1.x, p1.y);
  await sleep(150);
  const edit1 = await edge.eval(`({
    ce: document.querySelector('#slideFrame').contentDocument.querySelectorAll('[contenteditable]').length,
    sb: document.querySelector('#sbSelection').textContent,
    overlayEditing: document.querySelector('#selectOverlay').classList.contains('editing')
  })`);
  check('再次单击 → 进入文字编辑（contenteditable）', edit1.ce === 1, edit1);
  check('状态栏提示正在编辑', edit1.sb.indexOf('正在编辑文字') === 0, edit1.sb);
  check('选择框变为虚线编辑态', edit1.overlayEditing === true);

  // 全选内容并插入新文字
  await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d.querySelector('h1');
    const r = d.createRange(); r.selectNodeContents(el);
    const s = d.defaultView.getSelection(); s.removeAllRanges(); s.addRange(r);
  })()`);
  await edge.send('Input.insertText', { text: 'E2E 标题测试' });
  await sleep(120);
  check('文字已改写', (await h1Info()).text === 'E2E 标题测试', await h1Info());

  await edge.pressKey('Escape');
  await sleep(200);
  check('Esc 结束编辑并移除 contenteditable', (await edge.eval('document.querySelector("#slideFrame").contentDocument.querySelectorAll("[contenteditable]").length')) === 0);
  check('修改后标记为未保存', (await edge.eval('document.querySelector("#saveStateText").textContent')) === '未保存');

  // ---------- 撤销 / 重做 ----------
  await edge.pressKey('z', { modifiers: 2 });
  await waitLoaded('元旦联欢晚会');
  check('Ctrl+Z 撤销文字修改', (await h1Info()).text === '元旦联欢晚会');
  await edge.pressKey('y', { modifiers: 2 });
  await waitLoaded('E2E 标题测试');
  check('Ctrl+Y 重做文字修改', (await h1Info()).text === 'E2E 标题测试');

  // ---------- 保存 ----------
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  const diskSlide = fs.readFileSync(SANDBOX_SLIDE, 'utf8');
  check('保存到磁盘：含修改后的文字', diskSlide.includes('E2E 标题测试'));
  check('保存后不残留编辑器属性', !diskSlide.includes('data-ppt-editor') && !diskSlide.includes('contenteditable'));
  check('保存后无 <base> 注入', !/<base\b/i.test(diskSlide));
  check('保存后保留 DOCTYPE / 链接 / 类名', diskSlide.startsWith('<!DOCTYPE html>') && diskSlide.includes('shared/tokens.css') && diskSlide.includes('mark-yellow'));
  check('保存产生备份目录', fs.existsSync('tests/_e2e_root/.ppt-editor-backups'));
  const backupDirs = fs.readdirSync('tests/_e2e_root/.ppt-editor-backups');
  const backupHasOld = backupDirs.some((d) => {
    const p = path.join('tests/_e2e_root/.ppt-editor-backups', d, 'deck-3k', 'slides', '01-cover.html');
    return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('元旦联欢晚会') && !fs.readFileSync(p, 'utf8').includes('E2E 标题测试');
  });
  check('备份保存的是旧版本', backupHasOld, backupDirs);

  // 撤销并再次保存恢复原文（保持沙盒整洁）
  await edge.pressKey('z', { modifiers: 2 });
  await waitLoaded('元旦联欢晚会');
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 20000);
  check('撤销并保存后磁盘恢复原文', !fs.readFileSync(SANDBOX_SLIDE, 'utf8').includes('E2E 标题测试'));

  // ---------- 字号工具 ----------
  const p2 = await framePoint('h1');
  await edge.mouseClick(p2.x, p2.y);
  await sleep(100);
  await edge.eval(`(() => {
    const inp = document.querySelector('#fontSize');
    inp.value = '200';
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(150);
  const afterFont = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d.querySelector('h1');
    return { inline: el.style.fontSize, computed: getComputedStyle(el).fontSize, sb: document.querySelector('#saveStateText').textContent };
  })()`);
  check('修改字号 → 内联样式 200px', afterFont.inline === '200px', afterFont);
  check('工具条同步显示 200', (await edge.eval('document.querySelector("#fontSize").value')) === '200');
  await edge.eval('document.activeElement && document.activeElement.blur ? document.activeElement.blur() : null');
  await edge.pressKey('z', { modifiers: 2 });
  await waitLoaded();
  check('撤销字号修改后恢复 162px', (await edge.eval(`getComputedStyle(document.querySelector('#slideFrame').contentDocument.querySelector('h1')).fontSize`)) === '162px');

  // ---------- 拖动 ----------
  const p3 = await framePoint('h1');
  const beforeDrag = await edge.eval(`(() => { const r = document.querySelector('#slideFrame').contentDocument.querySelector('h1').getBoundingClientRect(); return { left: r.left, top: r.top }; })()`);
  await edge.mouseClick(p3.x, p3.y);
  await sleep(60);
  await edge.drag(p3.x, p3.y, p3.x + 45, p3.y + 25, 8);
  await sleep(250);
  const afterDrag = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d.querySelector('h1');
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, translate: el.style.translate || '', overlayLeft: document.querySelector('#selectOverlay').style.left };
  })()`);
  check('拖动对象：translate 产生位移', afterDrag.translate && afterDrag.translate !== 'none', afterDrag.translate);
  check('拖动后对象位置改变', Math.abs(afterDrag.left - beforeDrag.left) > 3 || Math.abs(afterDrag.top - beforeDrag.top) > 3,
    { beforeDrag, afterDrag });
  await edge.pressKey('z', { modifiers: 2 });
  await waitLoaded();
  check('撤销拖动后 translate 消失', (await edge.eval(`document.querySelector('#slideFrame').contentDocument.querySelector('h1').style.translate || ''`)) === '');

  // ---------- 新建页 + 撤销 ----------
  await edge.eval('document.querySelector("#btnAddSlide").click()');
  await edge.waitFor('document.querySelectorAll(".thumb-item").length === 16 && document.querySelector("#sbSlide").textContent.startsWith("第 2 / 16")', 20000);
  await waitLoaded('双击这里，写下标题');
  const newSlideState = await edge.eval(`({
    thumbs: document.querySelectorAll('.thumb-item').length,
    label: document.querySelector('#slideLabelInput').value,
    h1: document.querySelector('#slideFrame').contentDocument.querySelector('h1').textContent,
    title: document.querySelector('#slideFrame').contentDocument.title
  })`);
  check('新建幻灯片插入为第 2 页', newSlideState.thumbs === 16 && newSlideState.label === '新页面', newSlideState);
  check('新页面模板可编辑', newSlideState.h1 === '双击这里，写下标题');
  await edge.screenshot(SHOTS + '/04-new-slide.png');
  await edge.pressKey('z', { modifiers: 2 });
  await waitLoaded('元旦联欢晚会');
  check('Ctrl+Z 撤销新增页', (await edge.eval('document.querySelectorAll(".thumb-item").length')) === 15);

  // ---------- 缩略图切换 ----------
  await edge.eval('document.querySelector(".thumb-item[data-index=\\"1\\"]").click()');
  await edge.waitFor('document.querySelector("#sbSlide").textContent.startsWith("第 2 / 15")', 20000);
  await waitLoaded('今晚流程一览');
  const slide2 = await edge.eval(`({
    label: document.querySelector('#slideLabelInput').value,
    activeIndex: document.querySelector('.thumb-item.active') ? document.querySelector('.thumb-item.active').dataset.index : null
  })`);
  check('点击缩略图切到第 2 页', slide2.label === '02 目录 · 今晚流程一览' && slide2.activeIndex === '1', slide2);
  await edge.screenshot(SHOTS + '/06-slide2.png');

  // ---------- 预览当前页 ----------
  await edge.eval('document.querySelector("[data-act=\\"preview\\"]").click()');
  await edge.waitFor('document.querySelector("#previewFrame") && document.querySelector("#previewFrame").srcdoc', 8000);
  await sleep(600);
  const previewInfo = await edge.eval(`(() => { const f = document.querySelector('#previewFrame'); const d = f.contentDocument; return { hasH1: !!(d && d.querySelector('h1')), text: d && d.querySelector('h1') ? d.querySelector('h1').textContent : null, wrapW: document.querySelector('#previewWrap').style.width }; })()`);
  check('预览模态框渲染当前页', previewInfo.hasH1 && previewInfo.text === '今晚流程一览', previewInfo);
  await edge.screenshot(SHOTS + '/07-preview.png');
  await edge.pressKey('Escape');
  await sleep(300);
  check('Esc 关闭预览', (await edge.eval('document.querySelector("#modalBackdrop").classList.contains("hidden")')) === true);

  // ---------- 返回主页 → 单文件离线版 ----------
  await edge.eval('document.querySelector("#btnBack").click()');
  await edge.waitFor('!document.querySelector("#pickerView").classList.contains("hidden")', 10000);
  await edge.waitFor('document.querySelectorAll(".deck-card").length === 5', 10000);
  const singleCard = await edge.eval('!!document.querySelector(".deck-card[data-id*=\\"离线版\\"]")');
  check('返回主页后仍列出 5 份文稿', singleCard);
  await edge.eval('document.querySelector(".deck-card[data-id*=\\"离线版\\"]").click()');
  await edge.waitFor('!document.querySelector("#editorView").classList.contains("hidden")', 10000);
  await waitLoaded('元旦联欢晚会');
  await sleep(400);
  const singleState = await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const h1 = d.querySelector('h1');
    return {
      docName: document.querySelector('#docName').textContent,
      font: getComputedStyle(h1).fontFamily,
      h1Color: getComputedStyle(h1).color,
      thumbs: document.querySelectorAll('.thumb-item').length,
      bg: getComputedStyle(d.body).backgroundColor,
      shared: !!document.querySelector('#slideFrame').contentDocument.querySelector('style[data-ppt-editor-shared]')
    };
  })()`);
  check('打开单文件离线版', singleState.docName.indexOf('离线全屏版') >= 0, singleState.docName);
  check('单文件版注入了 SHARED_CSS（字体生效）', singleState.shared && singleState.font.indexOf('Noto Serif SC') >= 0, singleState.font);
  check('单文件版主题色生效', singleState.h1Color === 'rgb(43, 13, 14)' || singleState.h1Color === 'rgb(200, 30, 37)' || singleState.h1Color === 'rgb(255, 251, 244)', singleState.h1Color);
  check('单文件版 15 页缩略图', singleState.thumbs === 15);
  await edge.screenshot(SHOTS + '/05-single-editor.png');

  // 单文件版编辑 + 保存
  await sleep(1500); // 等大体积单文件缩略图加载完，主线程空闲
  const sp = await framePoint('h1');
  await edge.mouseClick(sp.x, sp.y);
  await sleep(200);
  const singleSel = await edge.eval(`({tag: document.querySelector('#objTag').textContent, hidden: document.querySelector('#selectOverlay').classList.contains('hidden'), sb: document.querySelector('#sbSelection').textContent})`);
  check('单文件版单击选中标题', singleSel.tag === '<h1>' && !singleSel.hidden, singleSel);
  await edge.mouseClick(sp.x, sp.y);
  await edge.mouseClick(sp.x, sp.y);
  await sleep(250);
  const singleEditable = await edge.eval('document.querySelectorAll("#slideFrame").length && document.querySelector("#slideFrame").contentDocument.querySelectorAll("[contenteditable]").length');
  check('单文件版文字可进入编辑', singleEditable === 1, singleEditable);
  await edge.eval(`(() => {
    const d = document.querySelector('#slideFrame').contentDocument;
    const el = d.querySelector('h1');
    const r = d.createRange(); r.selectNodeContents(el);
    const s = d.defaultView.getSelection(); s.removeAllRanges(); s.addRange(r);
  })()`);
  await edge.send('Input.insertText', { text: '单文件E2E' });
  await edge.pressKey('Escape');
  await sleep(200);
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 30000);
  const singleDisk = fs.readFileSync(SANDBOX_SINGLE, 'utf8');
  check('单文件版保存写回内嵌 HTML', singleDisk.includes('单文件E2E'));
  check('单文件版外壳变量仍在', singleDisk.includes('window.EMBEDDED_SLIDES') && singleDisk.includes('window.SHARED_CSS') && singleDisk.includes('window.DECK_MANIFEST'));
  check('单文件版保存后无编辑器属性', !singleDisk.includes('data-ppt-editor') && !singleDisk.includes('contenteditable'));
  await edge.pressKey('z', { modifiers: 2 });
  await waitLoaded('元旦联欢晚会');
  await edge.pressKey('s', { modifiers: 2 });
  await edge.waitFor('document.querySelector("#saveStateText").textContent === "已保存"', 30000);
  check('单文件版撤销保存后恢复原文', !fs.readFileSync(SANDBOX_SINGLE, 'utf8').includes('单文件E2E'));

  // 退出码与汇总
  console.log('\n==== 汇总: ' + (results.length - failures) + '/' + results.length + ' 通过 ====');
  if (failures) console.log('FAILED:', results.filter((r) => !r.ok).map((r) => r.name));
  console.log('console logs (tail):', edge.consoleLogs.slice(-10));
  if (failures) process.exitCode = 1;
} catch (err) {
  console.error('E2E ERROR:', err);
  console.error('console logs:', edge.consoleLogs.slice(-30));
  await edge.screenshot(SHOTS + '/e2e-error.png').catch(() => {});
  process.exitCode = 1;
} finally {
  await edge.close();
}
