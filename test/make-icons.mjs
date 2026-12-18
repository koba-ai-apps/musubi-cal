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
} finally {
  await browser.close();
}
