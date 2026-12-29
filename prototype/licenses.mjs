// 用完即弃：列出全部运行依赖的许可证。用法：node licenses.mjs <node_modules>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const groups = {}; let noText = [];
const visit = (dir) => {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    if (name.startsWith('@')) { visit(join(dir, name)); continue; }
    const p = join(dir, name);
    if (!existsSync(join(p, 'package.json'))) continue;
    const j = JSON.parse(readFileSync(join(p, 'package.json'), 'utf8'));
    if (j.name?.startsWith('@green-fruit/')) continue;
    const l = typeof j.license === 'string' ? j.license : JSON.stringify(j.license ?? j.licenses ?? '没写');
    (groups[l] ??= new Set()).add(`${j.name}@${j.version}`);
    if (!readdirSync(p).some((f) => /^(licen[cs]e|copying|notice)/i.test(f))) noText.push(`${j.name} (${l})`);
    visit(join(p, 'node_modules'));
  }
};
visit(process.argv[2]);
for (const [l, s] of Object.entries(groups).sort((a, b) => b[1].size - a[1].size)) console.log(`${l}: ${s.size}`, s.size < 12 ? [...s].join(', ') : '');
console.log(`包里没有许可证原文的 ${noText.length} 个：`, noText.join(', '));
