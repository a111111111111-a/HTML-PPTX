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
