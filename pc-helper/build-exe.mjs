// build-exe.mjs - 送る係（sender.mjs）と入れる係（installer.mjs）を、1つの Windows の exe に固める（Node の single executable application）。
//   node pc-helper/build-exe.mjs [--node <Windows の node.exe>] [--out <exe の道>]   … 組む（既定の出し先 pc-helper/dist/musubi-helper-windows-x64.exe）
//   node pc-helper/build-exe.mjs --bundle-only                                     … 1つの .cjs にまとめるだけ（どの OS でも・試験が使う）
// 組むのは Windows の台で（中に入れる node.exe を動かして下ごしらえの塊を作るため）。既定はこの台本を動かしている node（22 以上）。
// 組む流れ: 2つの ES モジュールを1つの CommonJS にまとめる → node --experimental-sea-config で塊を作る → node.exe の写しに postject で入れる →
//   窓の出ない形（GUI サブシステム）に替える → --version で確かめる。postject は npx で取る（版を固定）。組んだ exe はリポジトリに入れない（dist/ は .gitignore）。
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, openSync, readSync, writeSync, closeSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ASSET_NAME = 'musubi-helper-windows-x64.exe';
const POSTJECT = 'postject@1.0.0-alpha.6';
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

/**
 * ES モジュールの字を、関数の中に閉じた CommonJS の字に直す（この2つのファイルが使う形だけ・知らない形は止める）。
 * import は node: の部品か ./sender.mjs（先にまとめた __sender から取る）だけ。import.meta の行（直に動かした時の起動）は外す。
 */
export function toScope(src, varName) {
  const names = [];
  const out = [];
  for (const line of src.split(/\r?\n/)) {
    if (line.includes('import.meta') && !/^\s*\/\//.test(line)) {
      if (!/^if \(process\.argv\[1\] && import\.meta\.url/.test(line)) throw new Error(`${varName}: import.meta は起動の1行だけにしてください: ${line}`);
      continue;
    }
    let m;
    if ((m = line.match(/^import (\w+) from '(node:[\w/]+)';$/))) { out.push(`const ${m[1]} = require('${m[2]}');`); continue; }
    if ((m = line.match(/^import \{([^}]+)\} from '(node:[\w/]+)';$/)) && !/\bas\b/.test(m[1])) { out.push(`const {${m[1]}} = require('${m[2]}');`); continue; }
    if ((m = line.match(/^import \{([^}]+)\} from '\.\/sender\.mjs';$/)) && !/\bas\b/.test(m[1])) { out.push(`const {${m[1]}} = __sender;`); continue; }
    if (/^\s*import[\s{]/.test(line)) throw new Error(`${varName}: まとめられない import です: ${line}`);
    if ((m = line.match(/^export (async function|function|const|let|class) (\w+)/))) {
      names.push(m[2]);
      out.push(line.replace(/^export /, ''));
      continue;
    }
    if (/^export\b/.test(line)) throw new Error(`${varName}: まとめられない export です: ${line}`);
    out.push(line);
  }
  return `const ${varName} = (() => {\n${out.join('\n')}\nreturn { ${names.join(', ')} };\n})();\n`;
}

/** exe の中身（1つの CommonJS）の字 */
export function makeBundle(dir = here) {
  const sender = readFileSync(path.join(dir, 'sender.mjs'), 'utf8');
  const installer = readFileSync(path.join(dir, 'installer.mjs'), 'utf8');
  return `'use strict';
// build-exe.mjs が sender.mjs と installer.mjs から作った物（手で直さない）
${toScope(sender, '__sender')}
${toScope(installer, '__installer')}
const __isSea = (() => { try { return require('node:sea').isSea(); } catch (_) { return false; } })();
__installer.main(process.argv.slice(2), { isSea: __isSea });
`;
}

/** PE の Subsystem を GUI（2）に替える＝ダブルクリック・タスクから起こしても黒い窓を出さない */
export function setGuiSubsystem(file) {
  const fd = openSync(file, 'r+');
  try {
    const b = Buffer.alloc(4);
    readSync(fd, b, 0, 4, 0x3c);
    const pe = b.readUInt32LE(0);
    const sig = Buffer.alloc(4);
    readSync(fd, sig, 0, 4, pe);
    if (sig.toString('latin1') !== 'PE\0\0') throw new Error('PE の形ではありません: ' + file);
    const off = pe + 24 + 68; // 光学ヘッダの Subsystem（PE32 も PE32+ も同じ位置）
    const s = Buffer.alloc(2);
    readSync(fd, s, 0, 2, off);
    const was = s.readUInt16LE(0);
    if (was !== 2 && was !== 3) throw new Error(`思っていない Subsystem です（${was}）`);
    s.writeUInt16LE(2);
    writeSync(fd, s, 0, 2, off);
    return was;
  } finally { closeSync(fd); }
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`失敗: ${cmd} ${args.join(' ')}（${r.error ? r.error.message : '終わりの番号 ' + r.status}）`);
  return r;
}

function parseArgs(argv) {
  const a = { node: process.execPath, out: path.join(here, 'dist', ASSET_NAME), bundleOnly: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--node') a.node = argv[++i];
    else if (argv[i] === '--out') a.out = path.resolve(argv[++i]);
    else if (argv[i] === '--bundle-only') a.bundleOnly = true;
    else throw new Error('知らない引数です: ' + argv[i]);
  }
  return a;
}

export function build(argv) {
  const a = parseArgs(argv);
  const dist = path.dirname(a.out);
  mkdirSync(dist, { recursive: true });
  const bundle = path.join(dist, 'bundle.cjs');
  writeFileSync(bundle, makeBundle(), 'utf8');
  console.log('まとめた: ' + bundle);
  if (a.bundleOnly) return { bundle };
  if (process.platform !== 'win32') throw new Error('exe を組むのは Windows の台で（中に入れる node.exe を動かすため）。ほかの台では --bundle-only だけ');

  const nodeVer = spawnSync(a.node, ['-p', 'process.versions.node'], { encoding: 'utf8' }).stdout.trim();
  if (!nodeVer || Number(nodeVer.split('.')[0]) < 22) throw new Error(`node が古いか動きません（${nodeVer || '?'}・22 以上が要る）: ${a.node}`);
  const blob = path.join(dist, 'sea-prep.blob');
  const cfg = path.join(dist, 'sea-config.json');
  writeFileSync(cfg, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false }, null, 2));
  sh(a.node, ['--experimental-sea-config', cfg]);
  copyFileSync(a.node, a.out);
  // npx は .cmd なので shell を通す（道は " で囲む）
  sh(`npx --yes ${POSTJECT} "${a.out}" NODE_SEA_BLOB "${blob}" --sentinel-fuse ${FUSE}`, [], { shell: true });
  setGuiSubsystem(a.out);
  const v = spawnSync(a.out, ['--version'], { encoding: 'utf8' });
  const want = (readFileSync(path.join(here, 'sender.mjs'), 'utf8').match(/export const VERSION = '([^']+)'/) || [])[1];
  if (v.status !== 0 || v.stdout.trim() !== want) throw new Error(`組んだ exe が答えません（${JSON.stringify(v.stdout)}・版 ${want} のはず）`);
  const sha = createHash('sha256').update(readFileSync(a.out)).digest('hex');
  const size = statSync(a.out).size;
  console.log(`組んだ: ${a.out}`);
  console.log(`  版 ${want}・中の node ${nodeVer}・大きさ ${(size / 1024 / 1024).toFixed(1)} MB（${size} バイト）`);
  console.log(`  sha256 ${sha}`);
  return { out: a.out, version: want, size, sha };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { build(process.argv.slice(2)); } catch (e) { console.error('組めません: ' + e.message); process.exit(1); }
}
