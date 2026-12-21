// widget_core.mjs - ウィジェットの純粋な部品（android の core）と、manifest・ウィジェットの定義・色の表の決まりの試験。node test/widget_core.mjs
// Java（test/java/CoreTest.java）を javac がある台ならその場で、無ければ BUILD_HOST で動かす（どちらも無ければ「飛ばした」）。
//   BUILD_HOST=<ssh の名前> node test/widget_core.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runJava, checkPng } from './javarun.mjs';

// res/drawable-nodpi の PNG（ウィジェット選びの見本 pv_*.png・通知のアイコン）が全部まともな PNG（IEND がある・inflate できる・大きさが 0 でない）。
// pv_month.png が途中で切れたまま入っていて、月のカレンダーだけ選ぶ時の見本が出なかった（2026-12-21 試験機）。Java が無い台でも動かす
const NODPI = join(dirname(fileURLToPath(import.meta.url)), '..', 'android', 'app', 'src', 'main', 'res', 'drawable-nodpi');
const pngs = readdirSync(NODPI).filter((f) => f.endsWith('.png')).sort();
let pngBad = 0;
for (const need of ['pv_list.png', 'pv_today.png', 'pv_next.png', 'pv_month.png', 'ic_notify.png']) if (!pngs.includes(need)) { console.log('NG ' + need + ' が無い'); pngBad++; }
for (const f of pngs) {
  const res = checkPng(readFileSync(join(NODPI, f)));
  console.log((res.ok ? 'ok  ' : 'NG  ') + 'drawable-nodpi/' + f + (res.ok ? '  ' + res.w + 'x' + res.h : '  ' + res.why));
  if (!res.ok) pngBad++;
}
// 見張りの見張り: 切れた絵・壊れた絵を、ちゃんと断る
const good = readFileSync(join(NODPI, 'pv_next.png'));
for (const [name, buf] of [['空', Buffer.alloc(0)], ['末尾 12 バイト（IEND）が無い', good.subarray(0, good.length - 12)], ['半分で切れた', good.subarray(0, good.length >> 1)],
  ['1 バイト壊れた', Buffer.concat([good.subarray(0, 100), Buffer.from([good[100] ^ 0xff]), good.subarray(101)])]]) {
  const res = checkPng(buf);
  console.log((res.ok ? 'NG  ' : 'ok  ') + 'png-check は断る: ' + name + (res.ok ? '（通ってしまった）' : '  → ' + res.why));
  if (res.ok) pngBad++;
}
if (pngBad) { console.log('\n失敗: PNG の確かめが ' + pngBad + ' 件通りませんでした'); process.exit(1); }
console.log('PNG ' + (pngs.length + 4) + ' 通過 / 0 失敗\n');

const r = runJava({ tests: ['CoreTest.java'], main: 'CoreTest', args: ['<root>'] });
if (!r) {
  console.log('飛ばした: javac が無く、BUILD_HOST も無い（例: BUILD_HOST=<ssh の名前> node test/widget_core.mjs）');
  process.exit(0);
}
const lines = r.out.split('\n').filter(Boolean);
for (const l of lines) console.log(l);
const last = lines[lines.length - 1] || '';
const m = /^OK (\d+)\/(\d+)$/.exec(last);
if (r.code !== 0 || !m) {
  console.log('\n失敗: CoreTest が通りませんでした');
  process.exit(1);
}
console.log(`\n${m[1]} 通過 / 0 失敗`);
