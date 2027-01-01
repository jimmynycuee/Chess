// 更新網頁版資源網址上的版本號（?v=…），包含模組之間的 import，
// 讓手機不會把新舊版的檔案混在一起用。改了 src/ 或 web/ 之後、部署之前執行。
// 用法：node tools/bump-version.mjs <版本，例如 20270101b>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const version = process.argv[2];
if (!/^\w+$/.test(version || '')) {
  console.error('用法：node tools/bump-version.mjs <版本>');
  process.exit(1);
}
const root = new URL('../', import.meta.url);
for (const dir of ['src/', 'web/']) {
  for (const name of readdirSync(new URL(dir, root))) {
    if (!/\.(js|html)$/.test(name)) continue;
    const file = new URL(dir + name, root);
    const text = readFileSync(file, 'utf8');
    const next = name.endsWith('.js')
      ? text.replace(/((?:from|import) ')(\.[^'?]+\.js)(?:\?v=\w+)?(';)/g, `$1$2?v=${version}$3`)
      : text.replace(/((?:src|href)="[^":?]+\.(?:js|css))(?:\?v=\w+)?(")/g, `$1?v=${version}$2`);
    if (next !== text) {
      writeFileSync(file, next);
      console.log(dir + name);
    }
  }
}
