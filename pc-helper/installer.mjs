// installer.mjs - むす日の「PC の送る係」を Windows に入れる・外す係。build-exe.mjs が sender.mjs と一緒に1つの exe
// （musubi-helper-windows-x64.exe）に固める。node を別に入れなくても動く。管理者は要らない（今の利用者の場所とタスクだけ）。
//
//   引数なし（ダブルクリック）… 入れる: 自分を %LOCALAPPDATA%\musubi\musubi-helper.exe へ写す → 設定 %APPDATA%\tsunagu\helper.json に
//                                頁の origin を足す（あれば足すだけ）→ ログオン時と 10 分おきに隠れて起こすタスクを登録 → すぐ起こす →
//                                「インストールされているアプリ」に載せる → 知らせの窓。新しい版なら置き換え、同じ版なら「もう入っています」
//                                （タスクが無い・古い形なら作り直す）。
//                                古い形（install.ps1 で node と sender.mjs を登録したタスク TsunaguHelper）があれば止めて外す。
//   --run [sender の引数]      … タスクから: 送る係として待つ（node sender.mjs と同じ動き・記録は exe の隣の helper.log）
//   --uninstall               … 止めて外す（設定ファイルは残す）。「インストールされているアプリ」の削除もこれを呼ぶ
//   --version                 … 版を出す
// 試験のための環境変数（ふだんは要らない）: LOCALAPPDATA・APPDATA（置き場と設定の場所）・MUSUBI_HELPER_ID（タスクと削除の登録の名前・
//   既定 MusubiHelper）・MUSUBI_HELPER_LEGACY_TASK（古い形のタスク名・既定 TsunaguHelper）・MUSUBI_HELPER_QUIET=1（知らせの窓を出さない）
import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync, unlinkSync, statSync, renameSync, appendFileSync, readdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawnSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { VERSION, DEFAULT_PORT, validateConfig, saveConfig, runCli } from './sender.mjs';

/** 頁（公開版）の origin。設定ファイルの origins に足す */
export const PAGE_ORIGIN = 'https://koba-ai-apps.github.io';
export const EXE_NAME = 'musubi-helper.exe';
export const APP_NAME = 'むす日 PC ヘルパー';
const TITLE = 'むす日';
const LOG_MAX = 256 * 1024;
const REPEAT_EVERY = 'PT10M'; // ヘルパーが落ちた時に戻すための、タスクの繰り返しの間隔

// ---------- 中身の判断（試験する所） ----------

/** 置き場と名前。env は試験で差し替える */
export function helperPaths(env = process.env) {
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const roaming = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const id = env.MUSUBI_HELPER_ID || 'MusubiHelper';
  const legacyTask = env.MUSUBI_HELPER_LEGACY_TASK || 'TsunaguHelper';
  for (const n of [id, legacyTask]) if (!/^[A-Za-z0-9_-]{1,64}$/.test(n)) throw new Error('名前に使えない字があります: ' + n);
  const installDir = path.join(local, 'musubi');
  return {
    installDir,
    exe: path.join(installDir, EXE_NAME),
    configFile: path.join(roaming, 'tsunagu', 'helper.json'),
    id,
    legacyTask,
    quiet: env.MUSUBI_HELPER_QUIET === '1',
  };
}

/** 版を比べる（'1.2.3' の数の並び）。a が新しければ 1・同じ 0・古ければ -1 */
export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 何をするか。installed は登録の版（無ければ null） → 'install'|'upgrade'|'same'|'newer-installed' */
export function decideInstall({ installed, exeExists, current }) {
  if (!installed || !exeExists) return 'install';
  const c = compareVersions(current, installed);
  if (c > 0) return 'upgrade';
  if (c === 0) return 'same';
  return 'newer-installed';
}

/**
 * 設定ファイルの中身（無ければ null）に origin を足す。壊れていれば作り直す（呼び手が元を控えに残す）。
 * → {config, changed, broken}。port と、ほかの origin はそのまま。
 */
export function mergeOrigin(text, origin = PAGE_ORIGIN) {
  if (text === null || text === undefined) return { config: validateConfig({ port: DEFAULT_PORT, origins: [origin] }), changed: true, broken: false };
  let cfg;
  try { cfg = validateConfig(JSON.parse(String(text).replace(/^﻿/, ''))); }
  catch (_) { return { config: validateConfig({ port: DEFAULT_PORT, origins: [origin] }), changed: true, broken: true }; }
  const o = new URL(origin).origin;
  if (cfg.origins.includes(o)) return { config: cfg, changed: false, broken: false };
  return { config: { port: cfg.port, origins: [...cfg.origins, o] }, changed: true, broken: false };
}

/** 古い形のタスクの動かし方（「Execute Arguments」の文字）から sender.mjs の道を取る。古い形でなければ null */
export function parseLegacyAction(text) {
  const s = String(text || '');
  const m = s.match(/'([^']*?sender\.mjs)'/i) || s.match(/"([^"]*?sender\.mjs)"/i) || s.match(/(\S*sender\.mjs)/i);
  return m ? m[1] : null;
}

export function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * タスクの中身（schtasks /create /xml に渡す）。ログオン時と 10 分おき（動いていれば IgnoreNew で重ねない）・隠れて・時間の上限なし。
 * RestartOnFailure は起動そのものに失敗した時だけなので、途中で落ちた物は 10 分おきの方で戻る。
 */
export function taskXml({ exe, args, workDir, userId, description }) {
  const u = xmlEscape(userId);
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${xmlEscape(description)}</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>${u}</UserId></LogonTrigger>
    <TimeTrigger><Repetition><Interval>${REPEAT_EVERY}</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>2000-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>${u}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xmlEscape(exe)}</Command><Arguments>${xmlEscape(args)}</Arguments><WorkingDirectory>${xmlEscape(workDir)}</WorkingDirectory></Exec></Actions>
</Task>
`;
}

/** 「インストールされているアプリ」に載せる値（HKCU の Uninstall の下）→ [[名前, 種類, 値]] */
export function uninstallValues({ exe, installDir, version, sizeBytes }) {
  return [
    ['DisplayName', 'String', APP_NAME],
    ['DisplayVersion', 'String', version],
    ['Publisher', 'String', 'musubi-cal'],
    ['DisplayIcon', 'String', exe],
    ['InstallLocation', 'String', installDir],
    ['UninstallString', 'String', `"${exe}" --uninstall`],
    ['QuietUninstallString', 'String', `"${exe}" --uninstall`],
    ['URLInfoAbout', 'String', 'https://koba-ai-apps.github.io/musubi-cal/'],
    ['NoModify', 'DWord', 1],
    ['NoRepair', 'DWord', 1],
    ['EstimatedSize', 'DWord', Math.ceil((sizeBytes || 0) / 1024)],
  ];
}

/** PowerShell の ' で囲む字 */
export function psQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

/** 設定ファイルに頁の origin を足す（無ければ作る・壊れていれば控えに残して作り直す・変える時は .bak に控え）→ {port, origins, changed} */
export function ensureConfig(file, origin = PAGE_ORIGIN) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const r = mergeOrigin(text, origin);
  if (r.changed) {
    if (text !== null) {
      const keep = r.broken ? `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}` : `${file}.bak`;
      writeFileSync(keep, text, 'utf8');
    }
    saveConfig(file, r.config);
  }
  return { ...r.config, changed: r.changed, broken: r.broken };
}

/** 送る係の /hello を1回聞く → {name, version} か null */
export function hello(port, { origin = PAGE_ORIGIN, timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    // agent: false＝毎回新しい接続（止めた前の係への接続を使い回して、すぐ切られるのを避ける）
    const req = http.request({ host: '127.0.0.1', port, path: '/hello', method: 'GET', timeout: timeoutMs, agent: false,
      headers: { Origin: origin, Host: `127.0.0.1:${port}` } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null);
        try { resolve(JSON.parse(b)); } catch (_) { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(null));
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 送る係が答えるまで待つ（want が版なら、その版が答えるまで）→ {name, version} か null */
export async function waitHello(port, { want = null, timeoutMs = 15000 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const h = await hello(port);
    if (h && h.name === 'tsunagu-sender' && (!want || h.version === want)) return h;
    await sleep(500);
  }
  return null;
}

/** 誰も答えなくなるまで待つ → true（空いた） */
export async function waitGone(port, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!(await hello(port, { timeoutMs: 800 }))) return true;
    await sleep(400);
  }
  return false;
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// ---------- Windows への操作（試験では一時の名前と置き場で動かす） ----------

/**
 * Windows の道具（System32 の下）の全部の道。名前だけで起こすと、起こした側のフォルダ（ダウンロード等）の同じ名前の偽物が先に動く。
 * SystemRoot が無い・「ドライブ文字:\フォルダ」の形でない・道に使えない字がある時は C:\Windows（名前だけには戻さない）。
 */
export function systemTool(name, env = process.env) {
  const root = String(env.SystemRoot || '');
  const ok = /^[A-Za-z]:\\[^"<>|?*%:]+$/.test(root);
  return path.win32.join(ok ? root : 'C:\\Windows', 'System32', name);
}

/** プログラムの起こし方（試験で差し替えて、何を起こすかを見る） */
export const io = { spawnSync, spawn };

function run(tool, args) {
  return io.spawnSync(systemTool(tool), args, { windowsHide: true, encoding: 'utf8' });
}

function ps(script) {
  const full = '[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$ErrorActionPreference = "Stop"\n' + script;
  const r = run('WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(full, 'utf16le').toString('base64')]);
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

const regKey = (id) => `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${id}`;

export const windowsSys = {
  installedVersion(id) {
    const r = ps(`$p = Get-ItemProperty -Path ${psQuote(regKey(id))} -ErrorAction SilentlyContinue\nif ($p) { $p.DisplayVersion }`);
    return r.ok && r.out ? r.out : null;
  },
  writeUninstallKey(id, values) {
    const lines = [`$k = ${psQuote(regKey(id))}`, 'New-Item -Path $k -Force | Out-Null'];
    for (const [n, t, v] of values) {
      lines.push(`New-ItemProperty -Path $k -Name ${psQuote(n)} -PropertyType ${t} -Value ${t === 'DWord' ? Number(v) : psQuote(v)} -Force | Out-Null`);
    }
    const r = ps(lines.join('\n'));
    if (!r.ok) throw new Error('「インストールされているアプリ」に載せられません: ' + r.err.slice(0, 300));
  },
  deleteUninstallKey(id) {
    ps(`Remove-Item -Path ${psQuote(regKey(id))} -Recurse -Force -ErrorAction SilentlyContinue`);
  },
  taskExists(name) { return run('schtasks.exe', ['/query', '/tn', name]).status === 0; },
  /** タスクの中身（XML の字）。無ければ null */
  queryTask(name) {
    const r = run('schtasks.exe', ['/query', '/tn', name, '/xml']);
    return r.status === 0 ? String(r.stdout || '').replace(/\0/g, '') : null;
  },
  createTask(name, xml) {
    const f = path.join(os.tmpdir(), `musubi-task-${process.pid}-${Date.now()}.xml`);
    writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
    try {
      const r = run('schtasks.exe', ['/create', '/tn', name, '/xml', f, '/f']);
      if (r.status !== 0) throw new Error('タスクを登録できません: ' + String(r.stderr || r.stdout).trim().slice(0, 300));
    } finally { try { unlinkSync(f); } catch (_) { /* 残っても害は無い */ } }
  },
  runTask(name) { return run('schtasks.exe', ['/run', '/tn', name]).status === 0; },
  endTask(name) { run('schtasks.exe', ['/end', '/tn', name]); },
  deleteTask(name) { run('schtasks.exe', ['/delete', '/tn', name, '/f']); },
  /** 古い形のタスクの動かし方の文字（無ければ null） */
  legacyAction(name) {
    const r = ps(`$t = Get-ScheduledTask -TaskName ${psQuote(name)} -ErrorAction SilentlyContinue\nif ($t) { $t.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" } }`);
    return r.ok && r.out ? r.out : null;
  },
  /** 古い形を止めて外す: タスクを止めて消し、その sender.mjs を動かしている node を止める */
  removeLegacy(name, scriptPath) {
    run('schtasks.exe', ['/end', '/tn', name]);
    run('schtasks.exe', ['/delete', '/tn', name, '/f']);
    ps(`$s = ${psQuote(scriptPath.toLowerCase())}
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($s) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  },
  /** その道の exe を動かしているもの（自分は除く）を止める */
  killExe(exe) {
    ps(`$e = ${psQuote(exe)}
Get-CimInstance Win32_Process -Filter ${psQuote(`Name = '${path.basename(exe)}'`)} -ErrorAction SilentlyContinue |
  Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $e) -and ($_.ProcessId -ne ${process.pid}) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  },
  /**
   * 自分（入れた exe）が終わった後に、exe と記録と置き場を消す。
   * Windows の Node は切り離さない子を「親が終わると一緒に止める」ので切り離す（detached）。切り離すと窓（端末）が無いため、
   * PowerShell や ping などの窓を持つ種類は動かない・窓が出るおそれがある＝cmd の組み込みの命令だけで、消せるまで繰り返す（消せたら終わる）。
   * 待ちは set /p: 標準入力の書き口は親だけが持つので、親が終わる（知らせの窓を閉じる）まで CPU を使わずに止まる。
   */
  selfDelete(exe, dir) {
    const inner = `for /l %i in (1,1,200000) do @(set /p "_=" & del /f /q "${exe}" 2>nul & if not exist "${exe}" (del /f /q "${dir}\\helper.log*" 2>nul & rmdir "${dir}" 2>nul & exit))`;
    const c = io.spawn(systemTool('cmd.exe'), ['/d', '/s', '/c', `"${inner}"`], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, windowsVerbatimArguments: true });
    c.stdin.unref(); // 書き口を持ったまま、親は待たずに終われる
    c.unref();
  },
  message(text, kind = 'Information') {
    ps(`Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form
$f.TopMost = $true
[void][System.Windows.Forms.MessageBox]::Show($f, ${psQuote(text)}, ${psQuote(TITLE)}, 'OK', ${psQuote(kind)})
$f.Dispose()`);
  },
};

function copyWithRetry(from, to) {
  for (let i = 0; ; i++) {
    try { copyFileSync(from, to); return; } catch (e) {
      if (i >= 40 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); // 止めた係が exe を放すまで少し待つ
    }
  }
}

// ---------- 入れる・外す ----------

/** 入れる → {ok, code, message}。sys は Windows への操作（試験では一時の名前で） */
export async function install({ p = helperPaths(), sys = windowsSys, self = process.execPath } = {}) {
  const installed = sys.installedVersion(p.id);
  const action = decideInstall({ installed, exeExists: existsSync(p.exe), current: VERSION });
  if (action === 'newer-installed') {
    return { ok: true, code: 'newer', message: `${APP_NAME} の新しい版（${installed}）がもう入っています。そのまま使えます。` };
  }
  const cfg = ensureConfig(p.configFile);
  const registerTask = () => {
    const who = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : String(process.env.USERNAME || os.userInfo().username);
    sys.createTask(p.id, taskXml({
      exe: p.exe, args: `--run --config "${p.configFile}"`, workDir: p.installDir, userId: who,
      description: 'むす日（予定表）の PC ヘルパー。127.0.0.1 だけで待ち、むす日の頁が作った通知を配達先へ送る',
    }));
  };

  if (action === 'same') {
    const task = sys.queryTask(p.id);
    const stale = !task || !task.includes(`<Interval>${REPEAT_EVERY}</Interval>`); // 消えている・繰り返しの無い前の形
    if (cfg.changed || stale) sys.endTask(p.id);
    if (stale) { sys.killExe(p.exe); registerTask(); }
    sys.runTask(p.id);
    const h = await waitHello(cfg.port, { want: VERSION });
    if (h) return { ok: true, code: 'same', message: `${APP_NAME} はもう入っています（版 ${VERSION}）。むす日の画面に戻ってください。` };
    return { ok: false, code: 'same-not-running', message: `${APP_NAME} は入っていますが、動きを確かめられませんでした。PC を再起動してから、むす日の画面を開き直してください。` };
  }

  // 古い形（install.ps1 で登録した node と sender.mjs）を止めて外す（同じ port を取り合わない）
  let legacyRemoved = false;
  const legacy = sys.legacyAction(p.legacyTask);
  const legacyScript = legacy && parseLegacyAction(legacy);
  if (legacyScript) { sys.removeLegacy(p.legacyTask, legacyScript); legacyRemoved = true; }

  // 今の物を止めてから置き換える。10 分おきの起動が置き換えの途中で古い物を起こさないように、タスクは先に外す
  sys.endTask(p.id);
  sys.deleteTask(p.id);
  sys.killExe(p.exe);
  let replaced = false;
  try {
    if (!(await waitGone(cfg.port))) {
      return { ok: false, code: 'port-busy', message: `ほかのプログラムがポート ${cfg.port} を使っているため、${APP_NAME} を起動できません。PC を再起動してから、もう一度ダブルクリックしてください。` };
    }
    mkdirSync(p.installDir, { recursive: true });
    if (!samePath(self, p.exe)) copyWithRetry(self, p.exe);
    replaced = true;
  } finally {
    if (!replaced && existsSync(p.exe)) registerTask(); // 置き換えられなければ、前の物のタスクを戻す
  }
  try { unlinkSync(p.exe + ':Zone.Identifier'); } catch (_) { /* 無い時もある */ }

  registerTask();
  sys.writeUninstallKey(p.id, uninstallValues({ exe: p.exe, installDir: p.installDir, version: VERSION, sizeBytes: statSync(p.exe).size }));
  sys.runTask(p.id);
  const h = await waitHello(cfg.port, { want: VERSION });
  const note = legacyRemoved ? '（前の形の送る係は止めて外しました）' : '';
  if (h) {
    return { ok: true, code: action === 'upgrade' ? 'upgraded' : 'installed', legacyRemoved,
      message: `${APP_NAME} を${action === 'upgrade' ? '新しい版に置き換えました' : '入れました'}${note}。むす日の画面に戻ってください。` };
  }
  return { ok: false, code: 'not-running', legacyRemoved,
    message: `${APP_NAME} を入れましたが、動きを確かめられませんでした${note}。PC を再起動してから、むす日の画面を開き直してください。` };
}

/** 外す（設定ファイルは残す）→ {ok, code, message} */
export async function uninstall({ p = helperPaths(), sys = windowsSys, self = process.execPath } = {}) {
  sys.endTask(p.id);
  sys.deleteTask(p.id);
  sys.killExe(p.exe);
  sys.deleteUninstallKey(p.id);
  if (samePath(self, p.exe)) {
    sys.selfDelete(p.exe, p.installDir);
  } else {
    for (let i = 0; i < 20 && existsSync(p.exe); i++) {
      try { unlinkSync(p.exe); } catch (_) { await sleep(250); }
    }
    try { for (const f of readdirSync(p.installDir)) if (f.startsWith('helper.log')) unlinkSync(path.join(p.installDir, f)); } catch (_) { /* 無い */ }
    try { rmdirSync(p.installDir); } catch (_) { /* 空でない・無い */ }
  }
  return { ok: true, code: 'uninstalled', message: `${APP_NAME} を外しました。設定（${p.configFile}）は残してあります。` };
}

/** --run: 送る係として待つ。記録は logFile へ（大きくなったら1つ前に回す） */
export async function runMode(argv, { logFile = null } = {}) {
  let log = (s) => console.log(s);
  if (logFile) {
    try { if (statSync(logFile).size > LOG_MAX) renameSync(logFile, logFile + '.old'); } catch (_) { /* まだ無い */ }
    log = (s) => { try { appendFileSync(logFile, s + '\n', 'utf8'); } catch (_) { /* 書けなくても送る係は止めない */ } };
  }
  const i = argv.indexOf('--config');
  if (i >= 0 && argv[i + 1]) {
    try { ensureConfig(argv[i + 1]); } catch (e) { log('設定ファイルを直せません: ' + e.message); }
  }
  return runCli(argv, { log, logError: log });
}

function say(s) { try { process.stdout.write(s + '\n'); } catch (_) { /* 窓の無い起動では出し先が無い */ } }

/** exe の入り口 */
export async function main(argv, { isSea = false } = {}) {
  try { process.stdout.on('error', () => {}); } catch (_) { /* 無い */ }
  const p = helperPaths();
  const show = (r) => {
    say(`RESULT ${r.code}: ${r.message}`);
    if (!p.quiet) windowsSys.message(r.message, r.ok ? 'Information' : 'Warning');
    process.exitCode = r.ok ? 0 : 1;
  };
  const cmd = argv[0];
  try {
    if (cmd === '--run') return await runMode(argv.slice(1), { logFile: isSea ? path.join(path.dirname(process.execPath), 'helper.log') : null });
    if (cmd === '--version') { say(VERSION); return; }
    if (process.platform !== 'win32') { say('この入れる係は Windows だけで動きます（Linux は install-linux.sh）'); process.exitCode = 2; return; }
    if (cmd === '--uninstall') return show(await uninstall({ p }));
    if (cmd === undefined) return show(await install({ p }));
    show({ ok: false, code: 'bad-args', message: `知らない引数です: ${cmd}（引数なしで入れる・--uninstall で外す）` });
  } catch (e) {
    show({ ok: false, code: 'error', message: `${APP_NAME} を${cmd === '--uninstall' ? '外せません' : '入れられません'}でした: ${e.message}` });
  }
}

// exe に固める時（build-exe.mjs）はこの1行を外す（import.meta を含む行）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
