// javarun.mjs - Java の試験を、javac がある台ならその場で、無ければ BUILD_HOST（ssh の名前・JDK のある台・既定の JDK は ~/opt/jdk）で動かす。
// widget_core.mjs・widget_feed.mjs が使う（widget_text.mjs と同じ流儀）。どちらも無ければ null を返す（呼び手は「飛ばした」と言って終わる）。
//   BUILD_HOST=<ssh の名前> node test/widget_core.mjs
import { execFileSync } from 'node:child_process';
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
