// javarun.mjs - Java の試験を、javac がある台ならその場で、無ければ BUILD_HOST（ssh の名前・JDK のある台・既定の JDK は ~/opt/jdk）で動かす。
// widget_core.mjs・widget_feed.mjs が使う（widget_text.mjs と同じ流儀）。どちらも無ければ null を返す（呼び手は「飛ばした」と言って終わる）。
//   BUILD_HOST=<ssh の名前> node test/widget_core.mjs
import { execFileSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ANDROID = join(HERE, '..', 'android');
const MAIN = join(ANDROID, 'app', 'src', 'main');
const CORE_REL = ['android', 'app', 'src', 'main', 'java', 'io', 'github', 'kobaaiapps', 'musubi', 'core'];   // 組む物の置き場の中での core の場所
/** 字と色の部品（Tokens.java）の置き場: 公開用の写しは android/style-src・リポジトリは android-common/style/src */
const STYLE = [join(ANDROID, 'style-src', 'io', 'github', 'kobaaiapps', 'style'), join(HERE, '..', '..', 'android-common', 'style', 'src', 'io', 'github', 'kobaaiapps', 'style')]
  .find((d) => existsSync(join(d, 'Tokens.java')));

const hasLocalJavac = () => { try { execFileSync('javac', ['-version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } };

/**
 * core と Tokens と、試験の Java（test/java/<name>.java）を組んで main を動かす。
 *   tests … 試験の Java のファイル名（test/java の中）の並び・main … 動かすクラス名（既定の包みなし）・args … main への引数（'<root>' は android の置き場に替わる）
 * → { code, out } か、動かせる台が無ければ null
 */
export function runJava({ tests, main, args = [], input = '' }) {
  if (!STYLE) throw new Error('Tokens.java が見つかりません（android/style-src か android-common/style/src）');
  const host = process.env.BUILD_HOST;
  const local = hasLocalJavac();
  if (!local && !host) return null;
  const stage = mkdtempSync(join(tmpdir(), 'musubi-java-'));
  try {
    // 組む物をひとまとめの置き場に写す（遠くの台へはこれを送る）
    cpSync(MAIN, join(stage, 'android', 'app', 'src', 'main'), { recursive: true, filter: (p) => !/\.(png|webp|jpg|ttf)$/i.test(p) });
    mkdirSync(join(stage, 'style'));
    cpSync(join(STYLE, 'Tokens.java'), join(stage, 'style', 'Tokens.java'));
    mkdirSync(join(stage, 'test'));
    for (const t of tests) cpSync(join(HERE, 'java', t), join(stage, 'test', t));
    const coreFiles = readdirSync(join(stage, ...CORE_REL)).filter((f) => f.endsWith('.java'));
    const srcs = [...coreFiles.map((f) => CORE_REL.join('/') + '/' + f), 'style/Tokens.java', ...tests.map((t) => 'test/' + t)];
    const root = 'android';
    const argv = args.map((a) => (a === '<root>' ? root : a));
    if (local) {
      execFileSync('javac', ['-encoding', 'UTF-8', '-Xlint:-options', '-d', 'out', ...srcs], { cwd: stage, stdio: 'inherit' });
      return exec(() => execFileSync('java', ['-Dfile.encoding=UTF-8', '-cp', 'out', main, ...argv], { cwd: stage, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] }));
    }
    const rdir = 'tmp/musubi-java-test';
    execFileSync('ssh', [host, `rm -rf '${rdir}' && mkdir -p '${rdir}'`]);
    const tar = execFileSync('tar', ['-C', stage, '-cf', '-', '.'], { maxBuffer: 1 << 28 });
    execFileSync('ssh', [host, `tar -C '${rdir}' -xf -`], { input: tar, maxBuffer: 1 << 28 });
    const run = `J="\${JAVA_HOME:-$HOME/opt/jdk}"; cd '${rdir}' && "$J/bin/javac" -encoding UTF-8 -Xlint:-options -d out ${srcs.join(' ')} && "$J/bin/java" -Dfile.encoding=UTF-8 -cp out ${main} ${argv.map((a) => `'${a}'`).join(' ')}`;
    const r = exec(() => execFileSync('ssh', [host, run], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 1 << 28 }));
    execFileSync('ssh', [host, `rm -rf '${rdir}'`]);
    return r;
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

function exec(fn) {
  try { return { code: 0, out: fn() }; } catch (e) { return { code: e.status || 1, out: String(e.stdout || '') }; }
}

// ---- PNG が最後まで正しく書けているかの確かめ（widget_core.mjs の「drawable-nodpi の PNG」と、見本の絵を撮る台本 test/preview/png-check.mjs が使う）。
// 大きさが 0 でない・先頭の印・各塊の CRC・IHDR で始まり IEND で終わる・IDAT が最後まで inflate できる・展開した大きさが 幅×高さ から決まる大きさと合う。
// 切れた絵（IEND が無い・IDAT が途中）を res に入れない・入っていたら試験で落とす（pv_month.png が途中で切れていた・2026-12-21）。公開の写しにも載る（試験の共通の部品）。
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
// 色の種類ごとの 1 画素あたりの成分の数（0=灰 2=RGB 3=パレット 4=灰+α 6=RGBA）
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** buf（PNG の中身）が最後まで正しいか → { ok, why, w, h } */
export function checkPng(buf) {
  const bad = (why) => ({ ok: false, why });
  if (!buf || buf.length === 0) return bad('大きさが 0');
  if (buf.length < SIG.length + 12 * 2 || !buf.subarray(0, 8).equals(SIG)) return bad('PNG の印が無い');
  let pos = 8, ihdr = null, idat = [], iend = false, first = true;
  while (pos < buf.length) {
    if (iend) return bad('IEND の後に余りがある');
    if (pos + 12 > buf.length) return bad('塊の途中で切れている（' + pos + ' バイト目）');
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) return bad(type + ' の途中で切れている（IEND が無い）');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    const crc = buf.readUInt32BE(pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== crc) return bad(type + ' の CRC が合わない');
    if (first && type !== 'IHDR') return bad('IHDR で始まっていない');
    first = false;
    if (type === 'IHDR') {
      if (len !== 13) return bad('IHDR の長さが違う');
      ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') iend = true;
    pos += 12 + len;
  }
  if (!iend) return bad('IEND が無い');
  if (!ihdr || !ihdr.w || !ihdr.h) return bad('IHDR が読めない');
  if (!idat.length) return bad('IDAT が無い');
  let raw;
  try { raw = inflateSync(Buffer.concat(idat)); } catch (e) { return bad('IDAT が inflate できない（' + e.message + '）'); }
  const ch = CHANNELS[ihdr.color];
  if (ch && ihdr.interlace === 0) {
    const want = ihdr.h * (1 + Math.ceil((ihdr.w * ch * ihdr.depth) / 8));
    if (raw.length !== want) return bad('展開した大きさが合わない（' + raw.length + ' ≠ ' + want + '）');
  }
  return { ok: true, why: '', w: ihdr.w, h: ihdr.h };
}
