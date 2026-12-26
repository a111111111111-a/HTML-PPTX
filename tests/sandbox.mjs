// 端到端测试沙盒：从参考目录复制一份可随意修改的副本到 tests/_e2e_root
import fs from 'node:fs';
import path from 'node:path';

export const SANDBOX = 'tests/_e2e_root';
export const REFERENCE = process.env.REFERENCE_ROOT || 'C:\\Users\\Lenovo\\Desktop\\1';

const DIRS = ['deck-3k', 'assets', 'design-demos'];
const SINGLE = '初二十五班2026-2027元旦晚会_3K离线版.html';

export function ensureSandbox(force = false) {
  if (!fs.existsSync(REFERENCE)) {
    throw new Error('找不到参考目录：' + REFERENCE + '（可用环境变量 REFERENCE_ROOT 指定）');
  }
  if (force && fs.existsSync(SANDBOX)) fs.rmSync(SANDBOX, { recursive: true, force: true });
  if (!fs.existsSync(SANDBOX)) {
    fs.mkdirSync(SANDBOX, { recursive: true });
    for (const d of DIRS) fs.cpSync(path.join(REFERENCE, d), path.join(SANDBOX, d), { recursive: true });
    fs.copyFileSync(path.join(REFERENCE, SINGLE), path.join(SANDBOX, SINGLE));
    console.log('[sandbox] 已从参考目录重建 ' + SANDBOX);
  }
  return SANDBOX;
}

export const TEST_USER = { username: 'e2e', display_name: 'E2E 测试', password: 'e2e-pass-1234' };

/**
 * E2E 登录辅助：在页面上下文里调用 /api/auth/status → （首次）setup 或 login，
 * 成功拿到 HttpOnly Cookie 后重新载入页面进入应用。账号只在本机（127.0.0.1）创建。
 */
export async function ensureLogin(edge, base = 'http://127.0.0.1:8765/', user = TEST_USER) {
  const st = await edge.eval(`fetch('/api/auth/status').then(r => r.json())`);
  if (st.authenticated) return st.user;
  const path = (st.needsSetup && st.isLocal) ? '/api/auth/setup' : '/api/auth/login';
  const body = path === '/api/auth/setup'
    ? { username: user.username, display_name: user.display_name, password: user.password }
    : { username: user.username, password: user.password };
  const res = await edge.eval(
    `fetch(${JSON.stringify(path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) })` +
    `.then(async r => ({ status: r.status, data: await r.json() }))`);
  if (res.status !== 200) throw new Error('E2E 登录失败（' + path + '）：' + JSON.stringify(res));
  await edge.goto(base);
  return res.data.user;
}
