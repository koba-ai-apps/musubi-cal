// widget_core.mjs - ウィジェットの純粋な部品（android の core）と、manifest・ウィジェットの定義・色の表の決まりの試験。node test/widget_core.mjs
// Java（test/java/CoreTest.java）を javac がある台ならその場で、無ければ BUILD_HOST で動かす（どちらも無ければ「飛ばした」）。
//   BUILD_HOST=<ssh の名前> node test/widget_core.mjs
import { runJava } from './javarun.mjs';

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
