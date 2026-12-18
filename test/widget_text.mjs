// widget_text.mjs - 通知の本文を、アプリのウィジェットが読めるかの試験。node test/widget_text.mjs
// 頁が作る本文（web/sync/calendar.js の noticeWhen）を、アプリが読む純粋な関数（android の NoticeText.java）へ本当に通す。
// Java は javac がある台ならその場で、無ければ BUILD_HOST（ssh の名前・JDK のある台・既定の JDK は ~/opt/jdk）で動かす。
// どちらも無ければ「飛ばした」と言って終わる（失敗にはしない）。
//   BUILD_HOST=<ssh の名前> node test/widget_text.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../web/sync/calendar.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = [
  join(HERE, '..', 'android', 'app', 'src', 'main', 'java', 'io', 'github', 'kobaaiapps', 'musubi', 'NoticeText.java'),
  join(HERE, 'java', 'WidgetTextCheck.java'),
];
const RDIR = 'tmp/tsunagu-widget-text';

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e && e.stack) || e}`); }
}

const JST = (s) => new Date(s + '+09:00').toISOString().replace('.000Z', 'Z'); // Java の Instant.toString と同じ形（ミリ秒が 0 なら出さない）
const NOW = Date.parse('2026-12-16T21:00:00+09:00');

/** 入力の行（今のミリ秒<TAB>本文）を Java へ渡し、出力の行を返す */
function runJava(lines) {
  const input = lines.map(([now, body]) => `${now}\t${body.replace(/\n/g, '\\n')}`).join('\n') + '\n';
  const host = process.env.BUILD_HOST;
  const hasLocal = (() => { try { execFileSync('javac', ['-version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } })();
  let out;
  if (hasLocal) {
    const dir = mkdtempSync(join(tmpdir(), 'tsunagu-wt-'));
    try {
      execFileSync('javac', ['-encoding', 'UTF-8', '-d', dir, ...SRC], { stdio: 'inherit' });
      out = execFileSync('java', ['-Dfile.encoding=UTF-8', '-cp', dir, 'io.github.kobaaiapps.musubi.WidgetTextCheck'], { input, encoding: 'utf8' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } else if (host) {
    execFileSync('ssh', [host, `rm -rf '${RDIR}' && mkdir -p '${RDIR}/src'`]);
    for (const f of SRC) execFileSync('ssh', [host, `cat > '${RDIR}/src/${f.split(/[\\/]/).pop()}'`], { input: readFileSync(f) });
    const run = `J="\${JAVA_HOME:-$HOME/opt/jdk}"; cd '${RDIR}' && "$J/bin/javac" -encoding UTF-8 -d out src/*.java && "$J/bin/java" -Dfile.encoding=UTF-8 -cp out io.github.kobaaiapps.musubi.WidgetTextCheck`;
    out = execFileSync('ssh', [host, run], { input, encoding: 'utf8' });
  } else return null;
  const rows = out.split('\n');
  rows.pop(); // 最後の改行の後
  assert.equal(rows.length, lines.length, 'Java の出力の行数');
  return rows;
}

// 頁が作る本文の元になる予定（今から1年未満の先・今日以降＝年を補って元の日付に戻れる範囲）
const EVENTS = [
  { title: '現場打合せ', allDay: false, start: '2026-12-16T22:32', end: '2026-12-16T23:32' },
  { title: '今日の朝（過ぎた時刻でも今日の日付）', allDay: false, start: '2026-12-16T09:05', end: '2026-12-16T10:00' },
  { title: '終わりが無い', allDay: false, start: '2026-12-17T07:00', end: undefined },
  { title: '夜またぎ', allDay: false, start: '2026-12-18T22:30', end: '2026-12-19T01:00' },
  { title: '年またぎ', allDay: false, start: '2026-12-31T23:00', end: '2027-01-01T01:00' },
  { title: '年明けの終日', allDay: true, start: '2027-01-01', end: '2027-01-01' },
  { title: '何日か続く終日', allDay: true, start: '2026-12-28', end: '2026-12-30' },
  { title: '題に〜が入る〜', allDay: false, start: '2027-03-05T14:00', end: '2027-03-05T15:00' },
  { title: '来年の夏', allDay: false, start: '2027-08-11T08:15', end: '2027-08-11T09:00' },
];

const javaOut = runJava([
  ...EVENTS.map((e) => [NOW, `${e.title}\n${C.noticeWhen(e.start, e.end, e.allDay)}`]),
]);

if (!javaOut) {
  console.log('飛ばした: javac が無く、BUILD_HOST も無い（例: BUILD_HOST=<ssh の名前> node test/widget_text.mjs）');
  process.exit(0);
}

await t('形: 頁が作る本文を、人が読む形にしてある（ISO の形を含まない）', () => {
  for (const e of EVENTS) {
    const when = C.noticeWhen(e.start, e.end, e.allDay);
    assert.ok(/^\d{1,2}月\d{1,2}日\([日月火水木金土]\)/.test(when), when);
    assert.ok(!/\d{4}-\d\d-\d\d|T\d\d:\d\d|Z\b/.test(when), when);
  }
});

await t('ウィジェットが読める: 頁の本文 → NoticeText（Java）→ 元の開始の瞬間に戻る', () => {
  EVENTS.forEach((e, i) => {
    const want = JST(`${e.start}${e.start.length > 10 ? ':00' : 'T00:00:00'}`);
    assert.equal(javaOut[i], `${e.title}\t${want}`, `${e.title}（${C.noticeWhen(e.start, e.end, e.allDay)}）`);
  });
});

// 年は書かれない: 今日から見て一番近い将来の年で補う・読めなければ null（足さない）
const NOW_END_OF_YEAR = Date.parse('2026-12-31T23:30:00+09:00');
const CASES = [
  ['今日の遅い時刻（今日のうち）', NOW_END_OF_YEAR, '会食\n12月31日(木) 23:45〜12月31日(木) 23:59', `会食\t${JST('2026-12-31T23:45:00')}`],
  ['今日の過ぎた時刻でも今日の日付は今年', NOW_END_OF_YEAR, '朝会\n12月31日(木) 08:00〜09:00', `朝会\t${JST('2026-12-31T08:00:00')}`],
  ['昨日の日付は来年', NOW, '昨日の物\n12月15日(火) 10:00〜11:00', `昨日の物\t${JST('2027-12-15T10:00:00')}`],
  ['年が明ける前の1月は来年', NOW, '初詣\n1月1日(金) 終日', `初詣\t${JST('2027-01-01T00:00:00')}`],
  ['閏年でない年の2月29日は次の閏年（2028）', NOW, '閏日\n2月29日(火) 10:00', `閏日\t${JST('2028-02-29T10:00:00')}`],
  ['月日の曜日が半角でなく全角でも読む', NOW, '全角\n12月20日（日） 9:30〜10:30', `全角\t${JST('2026-12-20T09:30:00')}`],
  ['読めない: 古い形（ISO）', NOW, '古い\n2026-12-16T22:32:00.000Z 〜 2026-12-16T23:32:00.000Z', 'null'],
  ['読めない: 日時の行が無い', NOW, '静か', 'null'],
  ['読めない: 空の本文', NOW, '', 'null'],
  ['読めない: 題が空', NOW, '\n12月17日(木) 10:00', 'null'],
  ['読めない: 月日が範囲外', NOW, '変\n13月40日(月) 10:00', 'null'],
  ['読めない: 時刻が範囲外', NOW, '変\n12月17日(木) 25:00', 'null'],
  ['読めない: 日時の行が壊れている', NOW, '変\nへんな値', 'null'],
];
const caseOut = runJava(CASES.map(([, now, body]) => [now, body]));
for (let i = 0; i < CASES.length; i++) {
  await t(`年の補い・読めない形: ${CASES[i][0]}`, () => assert.equal(caseOut[i], CASES[i][3]));
}

console.log(`\n${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
