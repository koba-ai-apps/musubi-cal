// make-icons.mjs - PWA のアイコン（PNG）を、決まった絵 design/icons/gemini-01.svg から作り直す。
//   node test/make-icons.mjs
// Playwright の Chromium で SVG を描いて写真（PNG）にする。playwright の場所は PLAYWRIGHT_DIR でも指せる（e2e.mjs と同じ探し方）。
// 作る物（web/icons/）:
//   icon-192.png / icon-512.png ... purpose any。地は角丸の四角（角の外は透明）
//   icon-maskable-512.png ........ purpose maskable。地の色で正方形を塗りつぶし、絵を安全域（直径80%の円）に収める
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'design', 'icons', 'gemini-01.svg');
const OUT = join(HERE, '..', 'web', 'icons');
const PAPER = '#f3efe7';      // 地の色（和紙）
const CORNER = 0.22;          // any の角の丸み（一辺に対する半径の割合）
const MASK_SCALE = 1.2;       // maskable で絵を広げる倍率（絵の外側は中心から約 49/160 → 59/160 ＝ 直径 74% で、安全域 80% の中）

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const tries = [() => req('playwright')];
  if (process.env.PLAYWRIGHT_DIR) tries.push(() => req(process.env.PLAYWRIGHT_DIR));
  for (const c of [join(homedir(), 'AppData', 'Local', 'npm-cache', '_npx'), join(homedir(), '.npm', '_npx')]) {
    if (!existsSync(c)) continue;
    for (const d of readdirSync(c)) tries.push(() => req(join(c, d, 'node_modules', 'playwright')));
  }
  for (const f of tries) { try { return f(); } catch (_) { /* 次へ */ } }
  throw new Error('playwright が見つかりません（PLAYWRIGHT_DIR に playwright のフォルダを指定できます）');
}

async function launch(chromium) {
  try { return await chromium.launch(); } catch (e) {
    for (const b of [join(homedir(), 'AppData', 'Local', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
      if (!existsSync(b)) continue;
      for (const d of readdirSync(b).sort().reverse()) {
        for (const rel of ['chrome-headless-shell-win64/chrome-headless-shell.exe', 'chrome-win64/chrome.exe', 'chrome-linux/chrome', 'chrome-linux/headless_shell']) {
          const p = join(b, d, ...rel.split('/'));
          if (d.startsWith('chromium') && existsSync(p)) {
            try { return await chromium.launch({ executablePath: p }); } catch (_) { /* 次の候補 */ }
          }
        }
      }
    }
    throw e;
  }
}

const svg = readFileSync(SRC, 'utf8');
const inner = svg.replace(/<svg[^>]*>/, '').replace('</svg>', '');
const vb = '0 0 160 160';
const cx = 80;
/** size px の PNG にする。maskable の時は地の色で全面を塗り、絵を MASK_SCALE 倍して中央に置く */
function html(size, maskable) {
  const body = maskable
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${size}" height="${size}" style="display:block"><rect width="160" height="160" fill="${PAPER}"/><g transform="translate(${cx} ${cx}) scale(${MASK_SCALE}) translate(-${cx} -${cx})">${inner}</g></svg>`
    : `<div style="width:${size}px;height:${size}px;border-radius:${Math.round(size * CORNER)}px;overflow:hidden"><svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${size}" height="${size}" style="display:block">${inner}</svg></div>`;
  return `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}</style></head><body>${body}</body></html>`;
}

const { chromium } = loadPlaywright();
const browser = await launch(chromium);
try {
  mkdirSync(OUT, { recursive: true });
  const jobs = [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['icon-maskable-512.png', 512, true]];
  for (const [name, size, maskable] of jobs) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(html(size, maskable));
    const buf = await page.screenshot({ omitBackground: !maskable, clip: { x: 0, y: 0, width: size, height: size } });
    writeFileSync(join(OUT, name), buf);
    await page.close();
    console.log('作りました:', join(OUT, name));
  }
  // 通知の小さなアイコン（白一色・透明の上）。Chrome の通知の委任はビットマップしか使わない（vector の drawable は読めず Chrome のマークになる）ので PNG で持つ。
  //   web/icons/badge-96.png ............................. 頁の通知の badge（sw.js）
  //   android/app/src/main/res/drawable-nodpi/ic_notify.png ... FamilyDelegation の SMALL_ICON・リマインダーの通知
  const GLYPH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="96" height="96" style="display:block">
<path d="M3.5,10.5 L12,3.5 L20.5,10.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
<path fill="#fff" d="M6.5,12.5h3.5a1,1 0 0 1 1,1v2a1,1 0 0 1 -1,1h-3.5a1,1 0 0 1 -1,-1v-2a1,1 0 0 1 1,-1z M6.5,18h3.5a1,1 0 0 1 1,1v2a1,1 0 0 1 -1,1h-3.5a1,1 0 0 1 -1,-1v-2a1,1 0 0 1 1,-1z M14,18h3.5a1,1 0 0 1 1,1v2a1,1 0 0 1 -1,1h-3.5a1,1 0 0 1 -1,-1v-2a1,1 0 0 1 1,-1z M13.2,14.5a2.3,2.3 0 1 0 4.6,0a2.3,2.3 0 1 0 -4.6,0z"/></svg>`;
  const glyphPage = await browser.newPage({ viewport: { width: 96, height: 96 }, deviceScaleFactor: 1 });
  await glyphPage.setContent(`<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}</style></head><body>${GLYPH}</body></html>`);
  const glyph = await glyphPage.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: 96, height: 96 } });
  await glyphPage.close();
  const NODPI = join(HERE, '..', 'android', 'app', 'src', 'main', 'res', 'drawable-nodpi');
  mkdirSync(NODPI, { recursive: true });
  for (const p of [join(OUT, 'badge-96.png'), join(NODPI, 'ic_notify.png')]) {
    writeFileSync(p, glyph);
    console.log('作りました:', p);
  }
} finally {
  await browser.close();
}
