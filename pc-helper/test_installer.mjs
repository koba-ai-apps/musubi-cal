// test_installer.mjs - node pc-helper/test_installer.mjs [--exe <組んだ exe>] で全部通ること
// 入れる係（installer.mjs）の中身: 版の比べ・設定の足し方・古い形の見つけ方・タスクと削除の登録の中身・入れる流れ（偽の Windows で）・1つにまとめる変換。
// --exe を付けると（Windows だけ）、組んだ exe を本当に動かす: 一時の利用者の場所（LOCALAPPDATA・APPDATA を一時フォルダに）と一時の名前
// （タスク MusubiHelperTest<番号>・古い形のタスク MusubiLegacyTest<番号>）で、古い形を置き換えて入れる → /hello が 200 → 同じ版 → 新しい版 → 外す。
// 本物のタスク（MusubiHelper・TsunaguHelper）・本物の設定（%APPDATA%\tsunagu）は触らない（終わりに一時の物を片付ける）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VERSION, startSender } from './sender.mjs';
import {
  compareVersions, decideInstall, mergeOrigin, parseLegacyAction, taskXml, uninstallValues, helperPaths, ensureConfig,
  install, uninstall, hello, PAGE_ORIGIN, xmlEscape,
} from './installer.mjs';
import * as installer from './installer.mjs';
import { toScope, makeBundle, ASSET_NAME } from './build-exe.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'musubi-installer-test-'));
const exeArg = (() => { const i = process.argv.indexOf('--exe'); return i > 0 ? path.resolve(process.argv[i + 1]) : null; })();

let pass = 0, fail = 0, skip = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.stack || e.message}`); }
}
function freePort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 中身の判断 ----------
await t('① 版の比べ（数の並びで比べる・桁の数が違っても）', () => {
  assert.equal(compareVersions('1.0.10', '1.0.9'), 1);
  assert.equal(compareVersions('1.0.4', '1.0.4'), 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.9.9', '1.0.0'), -1);
  assert.equal(compareVersions('', '1.0.0'), -1);
});
await t('① 何をするか: 無い・exe が無い＝入れる／新しい＝置き換え／同じ／入っている方が新しい', () => {
  assert.equal(decideInstall({ installed: null, exeExists: false, current: '1.0.4' }), 'install');
  assert.equal(decideInstall({ installed: '1.0.4', exeExists: false, current: '1.0.4' }), 'install');
  assert.equal(decideInstall({ installed: '1.0.3', exeExists: true, current: '1.0.4' }), 'upgrade');
  assert.equal(decideInstall({ installed: '1.0.4', exeExists: true, current: '1.0.4' }), 'same');
  assert.equal(decideInstall({ installed: '1.1.0', exeExists: true, current: '1.0.4' }), 'newer-installed');
});
await t('② 設定の足し方: 無ければ作る・あれば足すだけ（port とほかの origin はそのまま）・もうあれば変えない・壊れていれば作り直す', () => {
  assert.deepEqual(mergeOrigin(null), { config: { port: 8793, origins: [PAGE_ORIGIN] }, changed: true, broken: false });
  const r = mergeOrigin(JSON.stringify({ port: 18000, origins: ['https://example.invalid'] }));
  assert.deepEqual(r, { config: { port: 18000, origins: ['https://example.invalid', PAGE_ORIGIN] }, changed: true, broken: false });
  const same = mergeOrigin('﻿' + JSON.stringify({ port: 8793, origins: [PAGE_ORIGIN + '/musubi-cal/'] }));
  assert.equal(same.changed, false, 'path 付きでも origin が同じなら足さない');
  assert.deepEqual(mergeOrigin(JSON.stringify({})).config.origins, [PAGE_ORIGIN]);
  const br = mergeOrigin('{bad');
  assert.equal(br.broken, true);
  assert.deepEqual(br.config, { port: 8793, origins: [PAGE_ORIGIN] });
  assert.equal(mergeOrigin(JSON.stringify({ port: 'x' })).broken, true, '不正な値も壊れた扱い');
});
await t('② ensureConfig: 変える前に .bak・壊れていれば .broken-<時刻> に元を残す・変えない時は書かない', () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'cfg-'));
  const f = path.join(dir, 'tsunagu', 'helper.json');
  assert.deepEqual(ensureConfig(f), { port: 8793, origins: [PAGE_ORIGIN], changed: true, broken: false });
  assert.ok(!fs.existsSync(f + '.bak'), '無かった時は控えなし');
  const before = fs.statSync(f).mtimeMs;
  assert.equal(ensureConfig(f).changed, false);
  assert.equal(fs.statSync(f).mtimeMs, before);
  fs.writeFileSync(f, JSON.stringify({ port: 9999, origins: ['https://example.invalid'] }));
  assert.deepEqual(ensureConfig(f).origins, ['https://example.invalid', PAGE_ORIGIN]);
  assert.equal(JSON.parse(fs.readFileSync(f + '.bak', 'utf8')).port, 9999);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).port, 9999);
  fs.writeFileSync(f, '{bad');
  assert.equal(ensureConfig(f).broken, true);
  const kept = fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('helper.json.broken-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(f), kept[0]), 'utf8'), '{bad');
});
await t('③ 古い形の見つけ方: install.ps1 の形（\' で囲んだ道）・" で囲んだ道・ほかのタスクは見ない', () => {
  const ps = String.raw`powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& 'C:\Program Files\nodejs\node.exe' 'C:\Users\a\repo\pc-helper\sender.mjs'; exit $LASTEXITCODE"`;
  assert.equal(parseLegacyAction(ps), String.raw`C:\Users\a\repo\pc-helper\sender.mjs`);
  assert.equal(parseLegacyAction(String.raw`C:\node.exe "C:\Users\a\x y\sender.mjs" --config "C:\c.json"`), String.raw`C:\Users\a\x y\sender.mjs`);
  assert.equal(parseLegacyAction('C:\\Windows\\notepad.exe'), null);
  assert.equal(parseLegacyAction(null), null);
});
await t('④ タスクの中身: ログオン時・隠れて・時間の上限なし・二重に起こさない・字は XML で囲む', () => {
  const x = taskXml({ exe: 'C:\\A&B\\musubi-helper.exe', args: '--run --config "C:\\c.json"', workDir: 'C:\\A&B', userId: 'PC\\a', description: '<説明>' });
  for (const s of ['<LogonTrigger>', '<Hidden>true</Hidden>', '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '<LogonType>InteractiveToken</LogonType>', '<RunLevel>LeastPrivilege</RunLevel>', '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    'C:\\A&amp;B\\musubi-helper.exe', '--run --config &quot;C:\\c.json&quot;', '&lt;説明&gt;', '<UserId>PC\\a</UserId>']) {
    assert.ok(x.includes(s), '無い: ' + s);
  }
  // 落ちたヘルパーを戻す起動条件: 登録した時から 10 分おきにずっと（Duration を書かない＝無期限）
  assert.match(x, /<Triggers>[\s\S]*<TimeTrigger><Repetition><Interval>PT10M<\/Interval><StopAtDurationEnd>false<\/StopAtDurationEnd><\/Repetition><StartBoundary>2000-01-01T00:00:00<\/StartBoundary><Enabled>true<\/Enabled><\/TimeTrigger>[\s\S]*<\/Triggers>/);
  assert.ok(!x.includes('<Duration>'));
  assert.equal(xmlEscape('a<b>&"'), 'a&lt;b&gt;&amp;&quot;');
});
await t('④ 「インストールされているアプリ」の値: 削除で --uninstall・版・大きさ（KB）', () => {
  const v = Object.fromEntries(uninstallValues({ exe: 'C:\\L\\musubi\\musubi-helper.exe', installDir: 'C:\\L\\musubi', version: '1.0.4', sizeBytes: 2048 }).map(([n, , val]) => [n, val]));
  assert.equal(v.UninstallString, '"C:\\L\\musubi\\musubi-helper.exe" --uninstall');
  assert.equal(v.DisplayVersion, '1.0.4');
  assert.equal(v.EstimatedSize, 2);
  assert.equal(v.NoModify, 1);
  assert.ok(v.DisplayName.includes('むす日'));
});
await t('④ 置き場: LOCALAPPDATA\\musubi・APPDATA\\tsunagu\\helper.json・名前は環境変数で替えられる（変な字は断る）', () => {
  const p = helperPaths({ LOCALAPPDATA: path.join('X', 'L'), APPDATA: path.join('X', 'R'), MUSUBI_HELPER_ID: 'T1', MUSUBI_HELPER_QUIET: '1' });
  assert.equal(p.exe, path.join('X', 'L', 'musubi', 'musubi-helper.exe'));
  assert.equal(p.configFile, path.join('X', 'R', 'tsunagu', 'helper.json'));
  assert.equal(p.id, 'T1');
  assert.equal(p.legacyTask, 'TsunaguHelper');
  assert.equal(p.quiet, true);
  assert.throws(() => helperPaths({ MUSUBI_HELPER_ID: 'a b' }));
});

// ---------- 入れる流れ（偽の Windows: タスクを起こす＝この中で送る係を起こす） ----------
function fakeSys({ legacy = null } = {}) {
  const calls = [];
  const s = {
    calls, reg: null, task: false, server: null, port: 0, legacy,
    installedVersion: () => (s.reg ? s.reg.DisplayVersion : null),
    writeUninstallKey: (id, values) => { calls.push('reg'); s.reg = Object.fromEntries(values.map(([n, , v]) => [n, v])); },
    deleteUninstallKey: () => { calls.push('unreg'); s.reg = null; },
    createTask: (id, xml) => { calls.push('task'); s.task = xml; },
    queryTask: () => s.task || null,
    runTask: () => { calls.push('run'); if (s.task && !s.server) s.server = startSender({ port: s.port, origins: [PAGE_ORIGIN], log: () => {} }); return !!s.task; },
    endTask: async () => { calls.push('end'); if (s.server) { const x = s.server; s.server = null; await (await x).close(); } },
    deleteTask: () => { calls.push('deltask'); s.task = false; },
    legacyAction: () => s.legacy,
    removeLegacy: (name, script) => { calls.push('legacy:' + script); s.legacy = null; },
    killExe: () => calls.push('kill'),
    selfDelete: () => calls.push('selfdel'),
  };
  return s;
}
await t('⑤ 入れる流れ（偽の Windows）: 古い形を外して入れる → 同じ版 → 新しい版に置き換え → 入っている方が新しい → 外す', async () => {
  const root = fs.mkdtempSync(path.join(tmpRoot, 'flow-'));
  const p = helperPaths({ LOCALAPPDATA: path.join(root, 'L'), APPDATA: path.join(root, 'R'), MUSUBI_HELPER_ID: 'FlowTest' });
  const self = path.join(root, 'dl', ASSET_NAME);
  fs.mkdirSync(path.dirname(self), { recursive: true });
  fs.writeFileSync(self, 'exe');
  const port = await freePort();
  fs.mkdirSync(path.dirname(p.configFile), { recursive: true });
  fs.writeFileSync(p.configFile, JSON.stringify({ port, origins: ['https://example.invalid'] }));
  const sys = fakeSys({ legacy: String.raw`powershell.exe -Command "& 'C:\n\node.exe' 'C:\old\sender.mjs'; exit $LASTEXITCODE"` });
  sys.port = port;
  try {
    let r = await install({ p, sys, self });
    assert.equal(r.code, 'installed', r.message);
    assert.equal(r.legacyRemoved, true);
    assert.ok(sys.calls.includes('legacy:C:\\old\\sender.mjs'));
    assert.ok(sys.calls.indexOf('legacy:C:\\old\\sender.mjs') < sys.calls.indexOf('task'), '古い形を先に外す');
    assert.equal(fs.readFileSync(p.exe, 'utf8'), 'exe', '自分を置き場へ写した');
    assert.deepEqual(JSON.parse(fs.readFileSync(p.configFile, 'utf8')), { port, origins: ['https://example.invalid', PAGE_ORIGIN] });
    assert.equal(sys.reg.DisplayVersion, VERSION);
    assert.ok(sys.task.includes(`--run --config &quot;${xmlEscape(p.configFile)}&quot;`), 'タスクは設定ファイルを名指しして起こす');
    assert.deepEqual(await hello(port), { name: 'tsunagu-sender', version: VERSION });
    assert.match(r.message, /入れました.*むす日の画面に戻ってください/);

    sys.calls.length = 0;
    r = await install({ p, sys, self });
    assert.equal(r.code, 'same', r.message);
    assert.ok(!sys.calls.includes('task'), '同じ版は登録し直さない');
    assert.match(r.message, /もう入っています/);

    sys.reg.DisplayVersion = '0.0.1';
    fs.writeFileSync(self, 'exe2');
    r = await install({ p, sys, self });
    assert.equal(r.code, 'upgraded', r.message);
    assert.equal(fs.readFileSync(p.exe, 'utf8'), 'exe2');
    assert.equal(sys.reg.DisplayVersion, VERSION);

    sys.reg.DisplayVersion = '99.0.0';
    sys.calls.length = 0;
    r = await install({ p, sys, self });
    assert.equal(r.code, 'newer');
    assert.deepEqual(sys.calls, [], '何も触らない');

    await sys.endTask();
    r = await uninstall({ p, sys, self });
    assert.equal(r.code, 'uninstalled');
    assert.equal(sys.reg, null);
    assert.equal(sys.task, false);
    assert.ok(!fs.existsSync(p.exe), 'ほかの場所から外した時は exe をすぐ消す');
    assert.ok(fs.existsSync(p.configFile), '設定は残す');
    r = await uninstall({ p, sys, self: p.exe });
    assert.ok(sys.calls.includes('selfdel'), '入れた exe 自身から外す時は、終わった後に消す');
  } finally { await sys.endTask(); }
});
await t('⑤ ポートをほかの物が使っていたら、入れずに訳を返す', async () => {
  const root = fs.mkdtempSync(path.join(tmpRoot, 'busy-'));
  const p = helperPaths({ LOCALAPPDATA: path.join(root, 'L'), APPDATA: path.join(root, 'R') });
  const port = await freePort();
  fs.mkdirSync(path.dirname(p.configFile), { recursive: true });
  fs.writeFileSync(p.configFile, JSON.stringify({ port, origins: [PAGE_ORIGIN] }));
  const other = await startSender({ port, origins: [PAGE_ORIGIN], log: () => {} }); // 止められない別の係
  try {
    const sys = fakeSys();
    sys.port = port;
    const self = path.join(root, 'x.exe');
    fs.writeFileSync(self, 'x');
    const r = await install({ p, sys, self });
    assert.equal(r.code, 'port-busy');
    assert.ok(!sys.calls.includes('task'));
  } finally { await other.close(); }
});

// 一時の場所に入れた形を作る（偽の Windows）
async function installedFlow(prefix) {
  const root = fs.mkdtempSync(path.join(tmpRoot, prefix));
  const p = helperPaths({ LOCALAPPDATA: path.join(root, 'L'), APPDATA: path.join(root, 'R') });
  const self = path.join(root, 'x.exe');
  fs.writeFileSync(self, 'x');
  const port = await freePort();
  fs.mkdirSync(path.dirname(p.configFile), { recursive: true });
  fs.writeFileSync(p.configFile, JSON.stringify({ port, origins: [PAGE_ORIGIN] }));
  const sys = fakeSys();
  sys.port = port;
  assert.equal((await install({ p, sys, self })).code, 'installed');
  sys.calls.length = 0;
  return { p, self, port, sys };
}
await t('⑤ 同じ版をもう一度: タスクが消えていれば作り直す・繰り返しの無い古いタスクは替える・そのままなら触らない', async () => {
  const { p, self, sys } = await installedFlow('same-');
  try {
    let r = await install({ p, sys, self });
    assert.equal(r.code, 'same', r.message);
    assert.ok(!sys.calls.includes('task') && !sys.calls.includes('kill') && !sys.calls.includes('end'), sys.calls.join(' '));

    await sys.endTask();
    sys.task = false;
    r = await install({ p, sys, self });
    assert.equal(r.code, 'same', r.message);
    assert.match(String(sys.task), /<Interval>PT10M<\/Interval>/, 'タスクを作り直していない');

    sys.task = '<Task><Triggers><LogonTrigger/></Triggers></Task>';
    sys.calls.length = 0;
    r = await install({ p, sys, self });
    assert.equal(r.code, 'same', r.message);
    assert.match(sys.task, /<Interval>PT10M<\/Interval>/, '古いタスクのまま');
    assert.ok(sys.calls.indexOf('end') >= 0 && sys.calls.indexOf('end') < sys.calls.indexOf('task'), '動いている古い物を止めてから');
  } finally { await sys.endTask(); }
});
await t('⑤ 置き換えの間はタスクを外す（10 分おきの起動が古い物を起こさない）・置き換えられなければ戻す', async () => {
  const { p, self, port, sys } = await installedFlow('swap-');
  try {
    sys.reg.DisplayVersion = '0.0.1';
    let r = await install({ p, sys, self });
    assert.equal(r.code, 'upgraded', r.message);
    const at = (c) => sys.calls.indexOf(c);
    assert.ok(at('deltask') >= 0 && at('deltask') < at('kill') && at('kill') < at('task'), sys.calls.join(' '));

    await sys.endTask();
    const other = await startSender({ port, origins: [PAGE_ORIGIN], log: () => {} });
    try {
      sys.reg.DisplayVersion = '0.0.1';
      r = await install({ p, sys, self });
      assert.equal(r.code, 'port-busy', r.message);
      assert.ok(sys.task, 'ポートで断った時にタスクが消えたまま');
      fs.rmSync(self);
    } finally { await other.close(); }
    await assert.rejects(install({ p, sys, self })); // 写す元が無い＝写しに失敗
    assert.ok(sys.task, '写しに失敗した時にタスクが消えたまま');
  } finally { await sys.endTask(); }
});

// ---------- Windows の道具の起こし方（起こさずに記録する） ----------
await t('⑧ 道具の道: SystemRoot の下の System32・無い／変な値は C:\\Windows（名前だけには戻さない）', () => {
  assert.equal(typeof installer.systemTool, 'function');
  assert.equal(installer.systemTool('schtasks.exe', { SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\schtasks.exe');
  for (const bad of [undefined, '', 'Windows', '.\\x', '\\\\server\\share', 'C:', 'C:\\a"b', '%SystemRoot%']) {
    assert.equal(installer.systemTool('cmd.exe', { SystemRoot: bad }), 'C:\\Windows\\System32\\cmd.exe', String(bad));
  }
});
await t('⑧ Windows への操作が起こす物は全部 System32 の下の全部の道', () => {
  assert.ok(installer.io, '起こし方を差し替えられない'); // 無いまま下を呼ぶと本物が動くので、ここで止める
  const real = { ...installer.io };
  const seen = [];
  installer.io.spawnSync = (cmd) => { seen.push(cmd); return { status: 0, stdout: 'x', stderr: '' }; };
  installer.io.spawn = (cmd) => { seen.push(cmd); return { unref() {}, stdin: { unref() {}, on() {} } }; };
  try {
    const w = installer.windowsSys;
    w.installedVersion('T'); w.writeUninstallKey('T', []); w.deleteUninstallKey('T');
    w.taskExists('T'); w.queryTask('T'); w.createTask('T', '<x/>'); w.runTask('T'); w.endTask('T'); w.deleteTask('T');
    w.legacyAction('T'); w.removeLegacy('T', 'C:\\x\\sender.mjs'); w.killExe('C:\\x\\a.exe'); w.message('m');
    w.selfDelete('C:\\x\\a.exe', 'C:\\x');
  } finally { Object.assign(installer.io, real); }
  const sys32 = installer.systemTool('');
  const names = new Set(seen.map((c) => c.slice(sys32.length).replace(/^\\/, '').toLowerCase()));
  for (const c of seen) assert.ok(path.win32.isAbsolute(c) && c.toLowerCase().startsWith(sys32.toLowerCase()), '名前だけで起こしている: ' + c);
  assert.deepEqual([...names].sort(), ['cmd.exe', 'schtasks.exe', 'windowspowershell\\v1.0\\powershell.exe']);
});

// ---------- 1つにまとめる ----------
await t('⑥ まとめる変換: node: の部品と ./sender.mjs だけ・知らない import は止める・まとめた物が動く', () => {
  assert.match(toScope("import fs from 'node:fs';\nexport const A = 1;\nexport function f() {}\n", '__x'), /const fs = require\('node:fs'\);[\s\S]*return \{ A, f \};/);
  assert.throws(() => toScope("import x from 'left-pad';\n", '__x'), /まとめられない import/);
  assert.throws(() => toScope("export default 1;\n", '__x'), /まとめられない export/);
  assert.throws(() => toScope("const u = import.meta.url;\n", '__x'), /import\.meta/);
  const f = path.join(tmpRoot, 'bundle.cjs');
  fs.writeFileSync(f, makeBundle(here));
  const r = spawnSync(process.execPath, [f, '--version'], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), VERSION, r.stderr);
});

// ---------- 組んだ exe を本当に動かす（Windows・--exe の時だけ） ----------
function ps(script) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from('[Console]::OutputEncoding = [Text.Encoding]::UTF8\n' + script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true });
  return String(r.stdout || '').trim();
}
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const taskExists = (n) => spawnSync('schtasks.exe', ['/query', '/tn', n], { windowsHide: true }).status === 0;

// 外した後の片付け（Windows だけ・一時フォルダの node の写しを「入れた exe」に見立てる。タスクも登録も触らない）
if (process.platform === 'win32') {
  await t('⑨ 外した後の片付け: 自分が終わるまで CPU を使わず・窓も出さずに待ち、終わったら exe と置き場を消す', async () => {
    const dir = path.join(tmpRoot, 'self del (1)', 'musubi');
    const exe = path.join(dir, 'musubi-helper.exe');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(process.execPath, exe);
    fs.writeFileSync(path.join(dir, 'helper.log'), 'x');
    const script = path.join(tmpRoot, 'selfdel.mjs');
    fs.writeFileSync(script, `import { windowsSys } from ${JSON.stringify(pathToFileURL(path.join(here, 'installer.mjs')).href)};
windowsSys.selfDelete(process.execPath, ${JSON.stringify(dir)});
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000); // 知らせの窓を開いたままの代わり
`);
    const child = spawn(exe, [script], { stdio: 'ignore', windowsHide: true, cwd: os.tmpdir() });
    const exited = new Promise((r) => child.on('exit', r));
    await sleep(3000);
    const seen = ps(`Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${q(dir)}) } | ForEach-Object {
  $kids = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($_.ProcessId)").Count
  "$([int](($_.KernelModeTime + $_.UserModeTime) / 10000)) $kids $([int64](Get-Process -Id $_.ProcessId).MainWindowHandle)" }`);
    const kept = fs.existsSync(exe);
    const code = await Promise.race([exited, sleep(30000).then(() => { child.kill(); return 'timeout'; })]);
    for (let i = 0; i < 60 && fs.existsSync(dir); i++) await sleep(300);
    assert.match(seen, /^\d+ \d+ \d+$/, '片付けの cmd が 1 つ待っていない: ' + seen);
    const [cpuMs, kids, window] = seen.split(' ').map(Number);
    assert.ok(cpuMs < 500, `待つ間に CPU を使っている（${cpuMs}ms）`);
    assert.equal(kids, 0, '別のプログラム（窓の元）を起こしている');
    assert.equal(window, 0, '窓がある');
    assert.ok(kept, '動いている間は exe が残る');
    assert.equal(code, 0, '片付けを頼んだ側が終わらない');
    assert.ok(!fs.existsSync(dir), '置き場が消えていない');
  });
} else {
  skip++;
  console.log('skip ⑨ 外した後の片付け（Windows だけ）');
}

if (exeArg && process.platform === 'win32') {
  const tag = String(process.pid);
  const ID = 'MusubiHelperTest' + tag;
  const LEGACY = 'MusubiLegacyTest' + tag;
  const root = fs.mkdtempSync(path.join(tmpRoot, 'real-'));
  const env = { ...process.env, LOCALAPPDATA: path.join(root, 'L'), APPDATA: path.join(root, 'R'), MUSUBI_HELPER_ID: ID, MUSUBI_HELPER_LEGACY_TASK: LEGACY, MUSUBI_HELPER_QUIET: '1' };
  const p = helperPaths(env);
  const port = await freePort();
  const runExe = (exe, args = []) => {
    const r = spawnSync(exe, args, { env, encoding: 'utf8', timeout: 90000 });
    return { status: r.status, out: String(r.stdout || '').trim() };
  };
  const realBefore = { musubi: taskExists('MusubiHelper'), tsunagu: taskExists('TsunaguHelper') };
  try {
    await t('⑦ 組んだ exe: 古い形（node と sender.mjs のタスク）を止めて置き換えて入れる → /hello が 200・設定に足す・登録が載る', async () => {
      // 古い形の偽物: この試験の一時の設定（同じ port）で node が sender.mjs を動かすタスク
      fs.mkdirSync(path.dirname(p.configFile), { recursive: true });
      fs.writeFileSync(p.configFile, JSON.stringify({ port, origins: ['https://example.invalid', PAGE_ORIGIN] }));
      const legacyDir = path.join(root, 'legacy');
      fs.mkdirSync(legacyDir);
      fs.copyFileSync(path.join(here, 'sender.mjs'), path.join(legacyDir, 'sender.mjs'));
      const who = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
      const xml = taskXml({ exe: process.execPath, args: `"${path.join(legacyDir, 'sender.mjs')}" --config "${p.configFile}"`, workDir: legacyDir, userId: who, description: 'test legacy' });
      const xf = path.join(root, 'legacy.xml');
      fs.writeFileSync(xf, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
      assert.equal(spawnSync('schtasks.exe', ['/create', '/tn', LEGACY, '/xml', xf, '/f'], { windowsHide: true }).status, 0, '古い形の偽物を登録できない');
      spawnSync('schtasks.exe', ['/run', '/tn', LEGACY], { windowsHide: true });
      let h = null;
      for (let i = 0; i < 30 && !h; i++) { h = await hello(port); if (!h) await sleep(300); }
      assert.ok(h, '古い形の偽物が起きない');

      fs.writeFileSync(p.configFile, JSON.stringify({ port, origins: ['https://example.invalid'] })); // 頁の origin が無い設定（足すのを見る）
      const r = runExe(exeArg);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /^RESULT installed: .*前の形の送る係は止めて外しました/m);
      assert.ok(!taskExists(LEGACY), '古い形のタスクが残っている');
      const nodeLeft = ps(`Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${q(legacyDir)}) } | ForEach-Object { $_.ProcessId }`);
      assert.equal(nodeLeft, '', '古い形の node が残っている');
      assert.ok(fs.existsSync(p.exe));
      assert.ok(taskExists(ID));
      assert.deepEqual(JSON.parse(fs.readFileSync(p.configFile, 'utf8')), { port, origins: ['https://example.invalid', PAGE_ORIGIN] });
      const diag = () => {
        let log = '(記録なし)';
        try { log = fs.readFileSync(path.join(p.installDir, 'helper.log'), 'utf8'); } catch (_) { /* 無い */ }
        const procs = ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${q(root)}) } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`);
        const task = spawnSync('schtasks.exe', ['/query', '/tn', ID, '/v', '/fo', 'LIST'], { encoding: 'utf8', windowsHide: true }).stdout;
        return `記録:\n${log}\nプロセス:\n${procs}\nタスク:\n${task}`;
      };
      assert.deepEqual(await hello(port), { name: 'tsunagu-sender', version: VERSION }, '入れた後に答えない。' + diag());
      const owner = ps(`Get-CimInstance Win32_Process -Filter "Name = 'musubi-helper.exe'" | Where-Object { $_.ExecutablePath -ieq ${q(p.exe)} } | ForEach-Object { $_.CommandLine }`);
      assert.match(owner, /--run --config/, '入れた exe が --run で動いている');
      const reg = ps(`(Get-ItemProperty -Path ${q(`HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${ID}`)}).UninstallString`);
      assert.equal(reg, `"${p.exe}" --uninstall`);
      assert.ok(fs.existsSync(path.join(p.installDir, 'helper.log')), '記録が exe の隣にできる');
    });
    await t('⑦ 組んだ exe: もう一度ダブルクリック＝「もう入っています」・登録の版を古くすると置き換える', async () => {
      let r = runExe(exeArg);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /^RESULT same: .*もう入っています/m);
      ps(`Set-ItemProperty -Path ${q(`HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${ID}`)} -Name DisplayVersion -Value '0.0.1'`);
      r = runExe(exeArg);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /^RESULT upgraded: /m);
      assert.deepEqual(await hello(port), { name: 'tsunagu-sender', version: VERSION });
    });
    await t('⑦ 組んだ exe: 入れた exe の --uninstall（「インストールされているアプリ」の削除と同じ）で止めて外す・設定は残す', async () => {
      const r = runExe(p.exe, ['--uninstall']);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /^RESULT uninstalled: /m);
      assert.ok(!taskExists(ID));
      assert.equal(ps(`Test-Path ${q(`HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${ID}`)}`), 'False');
      assert.equal(await hello(port), null, '止まっていない');
      for (let i = 0; i < 30 && fs.existsSync(p.installDir); i++) await sleep(300);
      assert.ok(!fs.existsSync(p.installDir), '置き場が消えていない: ' + (fs.existsSync(p.installDir) ? fs.readdirSync(p.installDir).join(', ') : ''));
      assert.ok(fs.existsSync(p.configFile), '設定が消えた');
    });
  } finally {
    for (const n of [ID, LEGACY]) { spawnSync('schtasks.exe', ['/end', '/tn', n], { windowsHide: true }); spawnSync('schtasks.exe', ['/delete', '/tn', n, '/f'], { windowsHide: true }); }
    ps(`Remove-Item -Path ${q(`HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${ID}`)} -Recurse -Force -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${q(root)}) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
    await sleep(500);
    await t('⑦ 片付け: 本物のタスク（MusubiHelper・TsunaguHelper）の有無は試験の前と同じ', () => {
      assert.deepEqual({ musubi: taskExists('MusubiHelper'), tsunagu: taskExists('TsunaguHelper') }, realBefore);
    });
  }
} else {
  skip++;
  console.log('skip ⑦ 組んだ exe を本当に動かす（Windows で --exe <組んだ exe> を付けた時だけ）');
}

fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });

console.log(`\n${pass} 件合格・${fail} 件失敗${skip ? `・${skip} 件飛ばした` : ''}`);
process.exit(fail ? 1 : 0);
