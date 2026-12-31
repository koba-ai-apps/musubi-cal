// deps-check.mjs - 使っている部品に既知の穴が無いかを、公開の一覧 OSV（https://osv.dev）に聞く。
//   node deps-check.mjs <android のフォルダ>
// 見る物: Gradle の lock（app/gradle.lockfile＝アプリに入る部品・buildscript-gradle.lockfile＝組む道具の部品）。送るのは部品の名前と版だけ。
// 終わりの値: 0＝アプリに入る部品に穴なし／1＝ある・聞けない・lock が無い（見ていないのに「無い」と言わない）。
// 組む道具だけの部品はアプリに入らないので、出すだけで止めない。画面（web/）と PC ヘルパーは外の部品を使わない。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('使い方: node deps-check.mjs <android のフォルダ>'); process.exit(2); }
const read = (f, keep) => readFileSync(join(dir, f), 'utf8').split(/\r?\n/)
  .map((l) => /^([^#=:\s]+:[^:=]+):([^=]+)=(.*)$/.exec(l)).filter((m) => m && keep(m[3].split(',')))
  .map((m) => ({ name: m[1], version: m[2] }));

async function ask(list) {
  const r = await fetch('https://api.osv.dev/v1/querybatch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ queries: list.map((p) => ({ package: { ecosystem: 'Maven', name: p.name }, version: p.version })) }),
  });
  if (!r.ok) throw new Error('OSV ' + r.status);
  const { results } = await r.json();
  if (!Array.isArray(results) || results.length !== list.length) throw new Error('OSV の返事の数が合わない');
  return results.flatMap((x, i) => (x.vulns || []).map((v) => `${list[i].name}:${list[i].version}  https://osv.dev/vulnerability/${v.id}`));
}

try {
  const app = read('app/gradle.lockfile', (confs) => confs.includes('releaseRuntimeClasspath'));
  const tool = read('buildscript-gradle.lockfile', () => true);
  if (!app.length || !tool.length) throw new Error('lock に部品が無い');
  // 見落としの確かめ: 穴があると分かっている古い部品が、ちゃんと「ある」と返るか
  if (!(await ask([{ name: 'org.apache.logging.log4j:log4j-core', version: '2.14.1' }])).length) throw new Error('OSV が既知の穴を返さない');
  const [a, t] = [await ask(app), await ask(tool)];
  console.log(`アプリに入る部品 ${app.length} 件・既知の穴 ${a.length} 件`);
  a.forEach((x) => console.log('  ' + x));
  console.log(`組む道具の部品 ${tool.length} 件・既知の穴 ${t.length} 件（アプリには入らない）`);
  new Map(t.map((x) => [x.split('  ')[0], t.filter((y) => y.startsWith(x.split('  ')[0] + ' ')).length])).forEach((n, p) => console.log(`  ${p}  ${n} 件`));
  process.exitCode = a.length ? 1 : 0;
} catch (e) { console.error('点検できない: ' + e.message); process.exitCode = 1; }
