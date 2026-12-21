// e2e.mjs - 画面との結合の試験。node test/e2e.mjs
// web/ を小さな配り口（serve.mjs）で配り、Playwright の Chromium（ヘッドレス）で開いて、
// 最初の設定（新しく作る）→ 予定を1件足す → リスト・月に出る → 開き直しても残る、までを pageerror 0 件で確かめる。
// 通知の許可と購読はヘッドレスでは失敗してよい（その時は syncStatus が offline になること）。画面写真は test/shots/ に置く（git に入れない）。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots');

/** playwright の場所: 普通の解決 → PLAYWRIGHT_DIR → npx の置き場（npm-cache/_npx/*）を探す */
function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const tries = [() => req('playwright')];
  if (process.env.PLAYWRIGHT_DIR) tries.push(() => req(process.env.PLAYWRIGHT_DIR));
  const caches = [join(homedir(), 'AppData', 'Local', 'npm-cache', '_npx'), join(homedir(), '.npm', '_npx')];
  for (const c of caches) {
    if (!existsSync(c)) continue;
    for (const d of readdirSync(c)) tries.push(() => req(join(c, d, 'node_modules', 'playwright')));
  }
  for (const f of tries) { try { return f(); } catch (_) { /* 次へ */ } }
  throw new Error('playwright が見つかりません（PLAYWRIGHT_DIR に playwright のフォルダを指定できます）');
}

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e && e.stack) || e}`); }
}

mkdirSync(SHOTS, { recursive: true });
const { chromium } = loadPlaywright();
const srv = await startServer();
/** 既定の Chromium が無い時（playwright の版と入っている Chromium の版が違う時）は、入っている物を探して使う */
async function launch() {
  try { return await chromium.launch(); } catch (e) {
    const bases = [join(homedir(), 'AppData', 'Local', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')];
    for (const b of bases) {
      if (!existsSync(b)) continue;
      for (const d of readdirSync(b).sort().reverse()) {
        for (const rel of ['chrome-headless-shell-win64/chrome-headless-shell.exe', 'chrome-win64/chrome.exe', 'chrome-linux/chrome', 'chrome-linux/headless_shell']) {
          const p = join(b, d, ...rel.split('/'));
          if ((d.startsWith('chromium')) && existsSync(p)) {
            try { return await chromium.launch({ executablePath: p }); } catch (_) { /* 次の候補 */ }
          }
        }
      }
    }
    throw e;
  }
}
const browser = await launch();
const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  // PC ヘルパー（127.0.0.1:8793）を探す問い合わせ（直し11の helperStatus）は、試験の台に本物の PC ヘルパーが入っていると
  // CORS で断られ（試験の頁の origin は許していない）、無ければつながらずに、どちらもブラウザが console.error を出す＝画面の誤りではないので数えない
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text(), url = (m.location() && m.location().url) || '';
    if (t.includes('127.0.0.1:8793') || url.startsWith('http://127.0.0.1:8793')) return;
    errors.push('console.error: ' + t);
  });

  const clickText = (text, opt = {}) => page.locator(`button:has-text("${text}")`).first().click({ timeout: 8000, ...opt });

  await t('本物の Store が読まれる（store-mock ではない）・manifest が足される・アイコンが読める', async () => {
    await page.goto(srv.url);
    await page.waitForSelector('.setup-shell', { timeout: 10000 });
    assert.equal(await page.evaluate(() => !!window.Store && !window.Store.__isMock), true);
    assert.equal(await page.evaluate(() => document.querySelector('link[rel="manifest"]').getAttribute('href')), 'manifest.webmanifest');
    const m = await (await fetch(srv.url + 'manifest.webmanifest')).json();
    assert.equal(m.display, 'standalone');
    for (const i of m.icons) assert.equal((await fetch(srv.url + i.src)).status, 200, i.src);
    assert.equal(await page.evaluate(() => window.Store.isSetupDone()), false);
    // 約束の版3の口が Store にある（招く側が見比べて受け入れる）
    assert.deepEqual(await page.evaluate(() => ['pendingJoins', 'acceptJoin', 'rejectJoin', 'on'].map((k) => typeof window.Store[k])), ['function', 'function', 'function', 'function']);
  });

  await t('最初の設定（新しく作る）が最後まで進む', async () => {
    await clickText('はじめる');
    await page.fill('input.kit-input', 'パパ');
    await page.screenshot({ path: join(SHOTS, '1-setup-name.png') });
    await clickText('次へ');
    await clickText('新しく作る');
    // 約束の版3: QR を作った時点では確認コードを出さない（数字は、加わる側が QR を読んでから pendingJoins の code に出る）
    await page.waitForSelector('.qr-box svg path', { state: 'attached', timeout: 8000 });
    assert.equal(await page.locator('.qr-code-num').count(), 0, '確認コードは申し込みが来るまで出さない');
    assert.deepEqual(await page.evaluate(() => window.Store.pendingJoins()), [], '申し込みはまだ無い');
    await page.screenshot({ path: join(SHOTS, '2-setup-invite.png') });
    await clickText('次へ進む');
    await clickText('通知を許可して次へ'); // ヘッドレスでは許可されない（それでも進む）
    await clickText('設定を終える');
    await clickText('予定表を開く');
    await page.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.Store.isSetupDone()), true);
    const me = await page.evaluate(() => window.Store.members());
    assert.equal(me.length, 1);
    assert.equal(me[0].name, 'パパ');
    assert.equal(me[0].isMe, true);
  });

  await t('通知の購読ができない環境では、画面が止まらず syncStatus が offline になる', async () => {
    const s = await page.evaluate(() => window.Store.syncStatus());
    assert.equal(s.state, 'offline');
    assert.equal(s.pendingCount, 0);
    assert.equal((await page.evaluate(() => window.Store.devices())).length, 1);
  });

  await t('予定を1件足すと、リストにも月にも出る', async () => {
    await clickText('予定を追加');
    await page.fill('input.kit-input >> nth=0', '結合試験の予定');
    await page.screenshot({ path: join(SHOTS, '3-editor.png') });
    await clickText('保存');
    await page.waitForTimeout(600);
    await page.locator('.view-seg button', { hasText: 'リスト' }).click();
    await page.waitForSelector('text=結合試験の予定', { timeout: 8000 });
    await page.screenshot({ path: join(SHOTS, '4-list.png') });
    await page.locator('.view-seg button', { hasText: /^月$/ }).click();
    await page.waitForSelector('.view-seg button.on:text-is("月")', { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.waitForSelector('text=結合試験の予定', { timeout: 8000 });
    await page.screenshot({ path: join(SHOTS, '5-month.png') });
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
    const evs = await page.evaluate((d) => window.Store.events(d, d), today);
    assert.equal(evs.length, 1);
    assert.equal(evs[0].title, '結合試験の予定');
    const days = await page.evaluate((d) => window.Store.days(d, d), today);
    assert.match(days[0].rokuyo, /^(大安|赤口|先勝|友引|先負|仏滅)$/);
  });

  await t('頁を開き直しても、設定の完了と予定が IndexedDB から戻る（サービスワーカーも登録される）', async () => {
    await page.reload();
    await page.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await page.waitForSelector('text=結合試験の予定', { timeout: 8000 });
    const reg = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return r ? (r.active || r.waiting || r.installing || {}).scriptURL || '' : '';
    });
    assert.match(reg, /\/sw\.js$/);
  });

  // アプリの橋のまね: アプリから最初に来る message（origin が android-app://・port 付き）を頁へ届け、頁がウィジェットへ渡す物を port で受ける
  await t('ウィジェットへ頁から渡す: 橋が開いた時・予定が変わった時に、今から先の 5 件（開始は ISO の瞬間）と予定表の写し。同じ中身は送り直さない', async () => {
    await page.evaluate(() => {
      window.__w = [];
      const ch = new MessageChannel();
      window.__ch = ch;     // 後の試験（sync-now）でアプリからの頼みを送るのに使う
      // アプリ（Bridge.java）と同じく、受け取ったら widget-ok・alarms-ok を返す（返さないと頁が死んだ橋と見切る）
      ch.port1.onmessage = (e) => {
        try {
          const m = JSON.parse(e.data);
          window.__w.push(m);
          if (m && (m.type === 'widget' || m.type === 'alarms')) ch.port1.postMessage(JSON.stringify({ type: m.type + '-ok' }));
        } catch (_) { /* 無視 */ }
      };
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://io.github.kobaaiapps.musubi', ports: [ch.port2] }));
    });
    const widgets = () => page.evaluate(() => window.__w.filter((m) => m && m.type === 'widget'));
    // 橋が開いた時
    await page.waitForFunction(() => window.__w.some((m) => m && m.type === 'widget'), null, { timeout: 5000 });
    // 予定が変わった時（明日 10:00 の予定を足す）
    const d = await page.evaluate(async () => {
      const day = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE');
      await window.Store.saveEvent({ title: 'ウィジェット試験', allDay: false, start: day + 'T10:00', end: day + 'T11:00', members: [], reminders: [] });
      return { day, iso: new Date(day + 'T10:00').toISOString() };
    });
    await page.waitForFunction(() => window.__w.some((m) => m && m.type === 'widget' && m.items.some((i) => i.title === 'ウィジェット試験')), null, { timeout: 5000 });
    const last = (await widgets()).pop();
    assert.ok(last.items.length >= 1 && last.items.length <= 5, `件数 ${last.items.length}`);
    for (const it of last.items) {
      assert.match(it.start, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, 'ISO 8601 の瞬間（Java の Instant.parse が読める形）');
      assert.ok(Date.parse(it.start) >= Date.now() - 5000, '今から先だけ');
    }
    assert.deepEqual(last.items.map((i) => Date.parse(i.start)), last.items.map((i) => Date.parse(i.start)).sort((a, b) => a - b), '開始の早い順');
    assert.equal(last.items.find((i) => i.title === 'ウィジェット試験').start, d.iso);
    // 約束の版2: 前の版のアプリのための items に加えて、予定表の写し feed（新しいアプリのウィジェットが端末の中で描く元）
    assert.equal(last.v, 2);
    assert.equal(last.feed.v, 1);
    assert.match(last.feed.today, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(last.feed.from < last.feed.today && last.feed.today < last.feed.to, '今日を含む範囲（前 1 か月〜先 3 か月の升目）');
    assert.deepEqual(last.feed.members.map((m) => m.name), ['パパ']);
    const fe = last.feed.events.find((e) => e.title === 'ウィジェット試験');
    assert.deepEqual([fe.date, fe.end_date, fe.start_time, fe.end_time, fe.members], [d.day, d.day, '10:00', '11:00', []]);
    assert.ok(last.feed.events.some((e) => e.title === '結合試験の予定'), '今日の予定も写しに入る');
    assert.ok(Object.keys(last.feed.rokuyo).length > 100 && last.feed.holidays && typeof last.feed.holidays === 'object', '六曜と祝日');
    // 頁へ戻った時: 中身が変わっていなければ（同じ橋へ 30 分以内）送り直さない＝大きな写しを行き来のたびに送らない。変わっていれば送る
    const before = (await widgets()).length;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(1500);
    assert.equal((await widgets()).length, before, '同じ中身は送り直さない');
    await page.evaluate(async () => {
      const day = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE');
      await window.Store.saveEvent({ title: 'ウィジェット試験2', allDay: false, start: day + 'T12:00', end: day + 'T13:00', members: [], reminders: [] });
    });
    await page.waitForFunction((n) => window.__w.filter((m) => m && m.type === 'widget').length > n, before, { timeout: 5000 });
  });

  await t('ウィジェットの写し: 自分だけの予定は private: true で載る・設定で六曜を切ると写しから消える・メモは載らない', async () => {
    const day = await page.evaluate(async () => {
      const d = new Date(Date.now() + 3 * 86400000).toLocaleDateString('sv-SE');
      await window.Store.saveEvent({ title: '自分だけの試験', allDay: true, start: d, end: d, members: [], reminders: [], private: true, memo: 'ないしょのメモ' });
      return d;
    });
    const lastFeed = () => page.evaluate(() => { const l = window.__w.filter((m) => m && m.type === 'widget' && m.feed); return l[l.length - 1].feed; });
    await page.waitForFunction(() => window.__w.some((m) => m && m.type === 'widget' && m.feed && m.feed.events.some((e) => e.title === '自分だけの試験')), null, { timeout: 5000 });
    const f1 = await lastFeed();
    const pe = f1.events.find((e) => e.title === '自分だけの試験');
    assert.deepEqual([pe.date, pe.private, pe.start_time], [day, true, undefined]);
    assert.ok(!JSON.stringify(f1).includes('ないしょのメモ'), 'メモは載らない');
    await page.evaluate(() => window.Store.setSettings({ showRokuyo: false }));
    await page.waitForFunction(() => { const l = window.__w.filter((m) => m && m.type === 'widget' && m.feed); return l.length && Object.keys(l[l.length - 1].feed.rokuyo).length === 0; }, null, { timeout: 5000 });
    await page.evaluate(() => window.Store.setSettings({ showRokuyo: true }));
    await page.waitForFunction(() => { const l = window.__w.filter((m) => m && m.type === 'widget' && m.feed); return l.length && Object.keys(l[l.length - 1].feed.rokuyo).length > 100; }, null, { timeout: 5000 });
  });

  await t('リマインダー（版5）: 橋があれば、今から先の一覧（key・at はミリ秒・題・本文の日時）をアプリへ渡す。設定で切ると空の一覧', async () => {
    const d = await page.evaluate(async () => {
      const day = new Date(Date.now() + 2 * 86400000).toLocaleDateString('sv-SE');
      await window.Store.saveEvent({ title: 'リマインダー試験', allDay: false, start: day + 'T10:00', end: day + 'T11:00', members: [], reminders: [15, { days: 1, time: '20:00' }] });
      return { at15: new Date(day + 'T09:45').getTime() };
    });
    const pick = () => page.evaluate(() => {
      const list = window.__w.filter((m) => m && m.type === 'alarms');
      return list.length ? list[list.length - 1].items : null;
    });
    await page.waitForFunction(() => window.__w.some((m) => m && m.type === 'alarms' && m.items.some((i) => i.title === 'リマインダー試験')), null, { timeout: 5000 });
    const items = (await pick()).filter((i) => i.title === 'リマインダー試験');
    assert.equal(items.length, 2);
    assert.equal(items[1].at, d.at15);
    assert.equal(typeof items[0].key, 'string');
    assert.match(items[0].text, /^\d+月\d+日\(.\) 10:00〜11:00$/);
    await page.evaluate(() => window.Store.setSettings({ notify: { beforeEvent: false } }));
    await page.waitForFunction(() => { const l = window.__w.filter((m) => m && m.type === 'alarms'); return l.length && l[l.length - 1].items.length === 0; }, null, { timeout: 5000 });
    await page.evaluate(() => window.Store.setSettings({ notify: { beforeEvent: true } }));
  });

  // ホーム画面のウィジェットで押した日: アプリは起動の URL に ?d=YYYY-MM-DD を付けて開く。頁はその日を選んで開き、URL から d を外す
  await t('押した日を開く（?d=）: 月ならその月を開いてその日を選ぶ・リストならその日の所まで送る・d は URL から外れ他の値は残る・壊れた値は無視', async () => {
    const label = () => page.locator('.tb-period-text').first().innerText();
    const ready = () => page.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    const urlOf = () => new URL(page.url());
    const view = async (name) => {
      await page.locator('.view-seg button', { hasText: name }).click();
      await page.waitForSelector(`.view-seg button.on:text-is("${name}")`, { timeout: 8000 });
    };
    await page.goto(srv.url);
    await ready();
    const now = await page.evaluate(() => { const n = new Date(); return `${n.getFullYear()}年${n.getMonth() + 1}月`; });

    // 月: その月を開き、その日が選ばれる。d だけが外れ、ほかの値と # は残る
    await view('月');
    await page.goto(srv.url + '?d=2027-03-15&x=1#h');
    await ready();
    await page.waitForSelector('.mcell.sel', { timeout: 8000 });
    assert.equal(await label(), '2027年3月');
    assert.equal(await page.locator('.mcell.sel').first().getAttribute('data-date'), '2027-03-15');
    assert.equal(urlOf().search, '?x=1');
    assert.equal(urlOf().hash, '#h');
    await page.reload();                                    // 外れているので、開き直しては移らない
    await ready();
    assert.equal(await label(), now);

    // リスト: その日の週のリストを開き、その日を選ぶ。その日に予定が無ければ次に予定のある日の所まで送る
    await page.evaluate(async () => {
      for (let i = -5; i < 24; i++) {                       // 15〜16 日と 20 日から先（17〜19 日は予定なし）
        if (i < 0 && i > -4) continue;
        const d = new Date(2027, 2, 20 + i).toLocaleDateString('sv-SE');
        await window.Store.saveEvent({ title: `日の予定${i + 5}`, allDay: true, start: d, end: d, members: [], reminders: [] });
      }
    });
    await view('リスト');
    await page.goto(srv.url + '?d=2027-03-18');            // 18 日は予定なし・次は 20 日
    await ready();
    await page.waitForSelector('[data-list-date="2027-03-20"]', { timeout: 8000 });
    assert.equal(urlOf().search, '');
    assert.equal(await page.locator('.cal-pane').nth(1).locator('.strip-day.sel .strip-num').innerText(), '18');
    const pos = await page.evaluate(() => {
      const pane = document.querySelectorAll('.cal-pane')[1];             // 3 枚並びの真ん中
      const sc = pane.querySelector('.list-scroll');
      const g = pane.querySelector('[data-list-date="2027-03-20"]').getBoundingClientRect().top;
      return { gap: g - sc.getBoundingClientRect().top, scrollTop: sc.scrollTop };
    });
    assert.ok(pos.scrollTop > 0 && Math.abs(pos.gap) <= 8, `その日の所まで送られる ${JSON.stringify(pos)}`);

    // 壊れた値・存在しない日・範囲の外は無視（今のまま開く）。どれも URL から外れる
    await view('月');
    for (const bad of ['abc', '2027-13-40', '2027-02-30', '20270315', '0001-01-01', '99999-01-01', '2027-03-15x', '']) {
      await page.goto(srv.url + '?d=' + encodeURIComponent(bad));
      await ready();
      assert.equal(await label(), now, `壊れた値 ${bad}`);
      assert.equal(urlOf().search, '', `壊れた値 ${bad} も URL から外す`);
    }
    await page.goto(srv.url);
    await ready();
  });

  // 直し14: 文字の大きさは設定の子ページだけで変える（設定の頁に調整バーを置かない＝指でなぞって勝手に変わらない）
  const scaleRow = () => page.locator('button.kit-row', { hasText: '文字の大きさ' }).first();
  await t('直し14 文字の大きさ: 設定の頁に調整バーが無く、子ページの3本で変えると戻った時の要約が変わる・［標準に戻す］で戻る', async () => {
    await page.locator('button[aria-label="設定"]').first().click();
    await scaleRow().waitFor({ timeout: 8000 });
    assert.equal(await page.locator('.kit-set-wrap input[type="range"]').count(), 0, '設定の頁に調整バーがある');
    assert.match(await scaleRow().innerText(), /標準/);
    await scaleRow().click();
    await page.waitForFunction(() => document.querySelectorAll('input[type="range"]').length === 3, null, { timeout: 8000 });
    await page.evaluate(() => {
      const r = document.querySelector('input[type="range"]');
      r.value = '120';
      r.dispatchEvent(new Event('input', { bubbles: true }));
      r.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.locator('button', { hasText: '‹ 設定' }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('button.kit-row')].some((b) => /見出し 120%/.test(b.innerText)), null, { timeout: 8000 });
    await scaleRow().click();
    await clickText('標準に戻す');
    await page.locator('button', { hasText: '‹ 設定' }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('button.kit-row')].some((b) => /文字の大きさ/.test(b.innerText) && /標準/.test(b.innerText)), null, { timeout: 8000 });
  });

  // 直し14: 招待は QR を読むのが主。共有できる端末は［LINE などで送る］が主ボタン、できない端末は［招待コードをコピー］が主ボタン
  await t('直し14 招待: QR の上に手順2行・共有の有無で主ボタンが替わる（共有あり＝LINE などで送る／なし＝招待コードをコピー）', async () => {
    const inviteRow = () => page.locator('button.kit-row', { hasText: 'メンバーを招待' }).first();
    const firstAction = async () => {
      await page.waitForSelector('.invite-actions-stack button', { timeout: 8000 });
      return page.evaluate(() => {
        const b = document.querySelector('.invite-actions-stack button');
        return { primary: b.classList.contains('primary'), text: b.innerText.trim(), steps: document.querySelectorAll('.invite-steps-box .invite-step-line').length };
      });
    };
    for (const share of [true, false]) {
      await page.evaluate((on) => {
        Object.defineProperty(Navigator.prototype, 'share', { value: on ? async () => {} : undefined, configurable: true, writable: true });
      }, share);
      await inviteRow().click();
      const a = await firstAction();
      assert.equal(a.steps, 2, '手順の行');
      assert.equal(a.primary, true, '先頭は主ボタン');
      assert.equal(a.text, share ? 'LINE などで送る' : '招待コードをコピー');
      await page.locator('button', { hasText: '‹ 設定' }).first().click();
      await inviteRow().waitFor({ timeout: 8000 });
    }
    await page.keyboard.press('Escape');
  });

  // 直し15: 月表示をウィジェットと同じ出し方に（終日・複数日は連続帯、時刻付き単日は縦線＋字・祝日段の下揃え）・同期ランプ化・追加ボタン1つ化
  await t('直し15 月表示: 終日と複数日は連続の塗り帯・時刻あり単日は縦線＋字・帯が上で時刻あり単日が下・祝日段の下から揃う', async () => {
    await page.evaluate(async () => {
      await window.Store.saveEvent({ title: '複数日終日帯', allDay: true, start: '2027-04-12', end: '2027-04-14', members: [], reminders: [] });
      await window.Store.saveEvent({ title: '単日終日帯', allDay: true, start: '2027-04-12', end: '2027-04-12', members: [], reminders: [] });
      await window.Store.saveEvent({ title: '時刻あり単日', allDay: false, start: '2027-04-12T10:00', end: '2027-04-12T11:00', members: [], reminders: [] });
      await window.Store.saveEvent({ title: '複数日時刻帯', allDay: false, start: '2027-04-15T09:00', end: '2027-04-16T18:00', members: [], reminders: [] });
      await window.Store.saveEvent({ title: '祝日週の予定', allDay: false, start: '2027-04-28T14:00', end: '2027-04-28T15:00', members: [], reminders: [] });
    });
    await page.goto(srv.url + '?d=2027-04-12');
    await page.waitForSelector('text=複数日終日帯', { timeout: 10000 });
    await page.screenshot({ path: join(SHOTS, '6-month-pc.png') });
    const res = await page.evaluate(() => {
      const pane = document.querySelectorAll('.cal-pane')[1];
      const byTitle = (t) => [...pane.querySelectorAll('.mchip')].filter((b) => b.innerText.includes(t));
      const info = (t) => {
        const list = byTitle(t);
        const el = list[0];
        if (!el) return null;
        return {
          count: list.length,
          isTimed: el.classList.contains('is-timed'),
          isSpan: el.classList.contains('is-span'),
          col: el.style.gridColumn,
          row: Number(el.style.gridRow),
          bg: getComputedStyle(el).backgroundColor,
        };
      };
      const holWeekEv = byTitle('祝日週の予定')[0];
      const holEl = holWeekEv && holWeekEv.closest('.mweek')
        ? holWeekEv.closest('.mweek').querySelector('.mcell-top.has-hol > .mcell-hol')
        : null;
      const holTop = holEl ? holEl.parentElement.getBoundingClientRect().bottom : 0;
      const evTop = holWeekEv ? holWeekEv.getBoundingClientRect().top : 0;
      return {
        spanAll: info('複数日終日帯'),
        singleAll: info('単日終日帯'),
        singleTimed: info('時刻あり単日'),
        spanTimed: info('複数日時刻帯'),
        hasDirectHol: !!holEl,
        alignedBelowHol: holEl && holWeekEv ? evTop >= holTop - 1 : false,
      };
    });
    assert.equal(res.spanAll.count, 1, '複数日終日は1本に連結');
    assert.equal(res.spanAll.isTimed, false);
    assert.equal(res.spanAll.isSpan, true);
    assert.equal(res.spanAll.col, '2 / 5');
    assert.notEqual(res.spanAll.bg, 'rgba(0, 0, 0, 0)');
    assert.equal(res.singleAll.isTimed, false);
    assert.notEqual(res.singleAll.bg, 'rgba(0, 0, 0, 0)');
    assert.equal(res.spanTimed.count, 1, '日をまたぐ時刻つき予定も1本の帯');
    assert.equal(res.spanTimed.isTimed, false);
    assert.equal(res.spanTimed.col, '5 / 7');
    assert.equal(res.singleTimed.isTimed, true, '時刻あり単日は縦線＋字');
    assert.equal(res.singleTimed.bg, 'rgba(0, 0, 0, 0)');
    assert.ok(res.spanAll.row < res.singleAll.row && res.singleAll.row < res.singleTimed.row, '並び: 長い帯 → 短い帯 → 時刻あり単日');
    assert.equal(res.hasDirectHol, true, '祝日名は mcell-top 直下の独立段');
    assert.equal(res.alignedBelowHol, true, '祝日週は全日の予定が祝日段の下から始まる');
  });

  await t('直し15 同期ランプと追加ボタン1つ化: 下部バーが無く上部ランプを押すと状態が出る・縦長スマホでも追加ボタンは1つで横はみ出しなし', async () => {
    const desk = await page.evaluate(() => {
      const lamp = document.querySelector('.topbar .sync-lamp-btn');
      const dot = lamp && lamp.querySelector('.sync-lamp-dot');
      const fab = document.querySelector('.add-fab');
      return {
        hasBottombar: !!document.querySelector('.bottombar'),
        lampH: lamp ? lamp.getBoundingClientRect().height : 0,
        lampAria: lamp ? lamp.getAttribute('aria-label') : '',
        dotAnim: dot ? getComputedStyle(dot).animationName : '',
        fabCount: document.querySelectorAll('.add-fab').length,
        fabH: fab ? fab.getBoundingClientRect().height : 0,
        agendaAddCount: document.querySelectorAll('.month-agenda-add').length,
      };
    });
    assert.equal(desk.hasBottombar, false, '下の帯は常時表示しない');
    assert.ok(desk.lampH >= 44, `ランプ高さ ${desk.lampH}`);
    assert.match(desk.lampAria, /オフライン/);
    assert.equal(desk.dotAnim, 'none', 'ランプは点滅・アニメーションしない');
    assert.equal(desk.fabCount, 1);
    assert.ok(desk.fabH >= 44, `追加ボタン高さ ${desk.fabH}`);
    assert.equal(desk.agendaAddCount, 0);

    await page.locator('.sync-lamp-btn').click();
    await page.waitForSelector('.sync-popover', { timeout: 5000 });
    assert.match(await page.locator('.sync-popover').innerText(), /オフライン/);
    assert.equal(await page.locator('.sync-lamp-btn').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sync-popover', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('.sync-lamp-btn').getAttribute('aria-expanded'), 'false');

    // 縦長スマホ（375px・320px）で追加ボタンが1つだけ・横はみ出しなしを確かめる
    for (const vp of [{ width: 375, height: 812 }, { width: 320, height: 659 }]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(400);
      if (vp.width === 375) await page.screenshot({ path: join(SHOTS, '7-month-mobile.png') });
      const mob = await page.evaluate(() => {
        const fab = document.querySelector('.add-fab');
        const lamp = document.querySelector('.sync-lamp-btn');
        const agenda = document.querySelector('.month-agenda');
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          agendaShown: !!(agenda && !agenda.hidden),
          agendaAddCount: document.querySelectorAll('.month-agenda-add').length,
          fabCount: document.querySelectorAll('.add-fab').length,
          fabH: fab ? fab.getBoundingClientRect().height : 0,
          lampH: lamp ? lamp.getBoundingClientRect().height : 0,
        };
      });
      assert.equal(mob.overflowX, false, `${vp.width}px で横はみ出しなし`);
      assert.equal(mob.agendaShown, true, `${vp.width}px 縦長月表示の下部一覧`);
      assert.equal(mob.agendaAddCount, 0, `${vp.width}px で＋予定ボタンが無い`);
      assert.equal(mob.fabCount, 1, `${vp.width}px で追加ボタンは1つ`);
      assert.ok(mob.fabH >= 44, `${vp.width}px 追加ボタン高さ ${mob.fabH}`);
      assert.ok(mob.lampH >= 44, `${vp.width}px ランプ高さ ${mob.lampH}`);
    }
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.waitForTimeout(200);
  });

  // 不具合・ご要望を送る（2026-12-21）: 公開リポジトリの新しい issue の画面を、版と端末を書き入れて開く
  await t('不具合・ご要望を送る: GitHub の新しい issue の画面を、版と端末の種類を書き入れて開く', async () => {
    await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await page.locator('button[aria-label="設定"]').first().click();
    const row = page.locator('button.kit-row', { hasText: '不具合・ご要望を送る' }).first();
    await row.waitFor({ timeout: 8000 });
    await row.click();
    await page.waitForFunction(() => window.__opened.length > 0, null, { timeout: 5000 });
    const u = new URL(await page.evaluate(() => window.__opened[0]));
    assert.equal(u.origin + u.pathname, 'https://github.com/koba-ai-apps/musubi-cal/issues/new');
    const body = u.searchParams.get('body');
    assert.match(body, /むす日のバージョン: \d+\.\d+\.\d+/);
    assert.match(body, /端末・ブラウザ: \S+/);
    assert.ok(u.searchParams.get('title'));
    await page.keyboard.press('Escape');
  });

  // ウィジェットの ↻（アプリから {type:'sync-now'}）: 頁を前に出さず・読み込み直さずに、写しをすぐ送り直す（同じ中身でも）。知らない頼みは無視する
  await t('sync-now: アプリから頼まれたら、同じ中身でも予定表の写しを送り直す（受け取った時刻を進めるため）・知らない種類の頼みでは何も送らない・頁は読み込み直されない', async () => {
    // 前の試験の後で頁が読み込み直されている事があるので、橋のまねをここで開く（アプリと同じく widget-ok・alarms-ok を返す）
    await page.evaluate(() => {
      window.__w = [];
      const ch = new MessageChannel();
      window.__ch = ch;
      ch.port1.onmessage = (e) => {
        try {
          const m = JSON.parse(e.data);
          window.__w.push(m);
          if (m && (m.type === 'widget' || m.type === 'alarms')) ch.port1.postMessage(JSON.stringify({ type: m.type + '-ok' }));
        } catch (_) { /* 無視 */ }
      };
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://io.github.kobaaiapps.musubi', ports: [ch.port2] }));
      window.__marker = 'same-page';
    });
    await page.waitForFunction(() => window.__w.some((m) => m && m.type === 'widget'), null, { timeout: 5000 });
    const count = () => page.evaluate(() => window.__w.filter((m) => m && m.type === 'widget').length);
    await page.waitForTimeout(1500);               // 直前の送りが落ち着くまで
    const before = await count();
    await page.evaluate(() => window.__ch.port1.postMessage(JSON.stringify({ type: 'zzz-unknown' })));
    await page.waitForTimeout(1200);
    assert.equal(await count(), before, '知らない頼みでは何も送らない（古い頁・新しい頼みと同じ扱い）');
    await page.evaluate(() => window.__ch.port1.postMessage(JSON.stringify({ type: 'sync-now' })));
    await page.waitForFunction((n) => window.__w.filter((m) => m && m.type === 'widget').length > n, before, { timeout: 5000 });
    const last = await page.evaluate(() => { const l = window.__w.filter((m) => m && m.type === 'widget'); return l[l.length - 1]; });
    assert.equal(last.v, 2);
    assert.ok(last.feed && last.feed.events.length > 0, '写しも一緒に送る');
    assert.ok(last.at && Date.now() - Date.parse(last.at) < 6000, 'at は今（アプリが受け取った時刻を進める）');
    assert.equal(await page.evaluate(() => window.__marker), 'same-page', '頁は読み込み直されない');
    // もう一度頼んでも、また送る（30 分の重複よけを越える）
    const n2 = await count();
    await page.evaluate(() => window.__ch.port1.postMessage(JSON.stringify({ type: 'sync-now' })));
    await page.waitForFunction((n) => window.__w.filter((m) => m && m.type === 'widget').length > n, n2, { timeout: 5000 });
  });

  // 橋が死んだ時の案内（transport の見切り＝受け取りの返事が来ない）: アプリの中の頁だけ（橋の無いブラウザーでは起きない）
  await t('橋が死んだ時の案内: 返事が来ないと「アプリとのつながりが切れました」の帯が出る・押すと閉じる・同じ起動の間は1回だけ', async () => {
    assert.equal(await page.locator('.bridge-banner:visible').count(), 0, '橋が生きている間は出ない');
    // 返事をしない新しい橋（アプリのプロセスだけ入れ替わって、前の橋の受け手が死んだ形）
    const deadBridge = () => page.evaluate(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { /* 返事をしない */ };
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://io.github.kobaaiapps.musubi', ports: [ch.port2] }));
    });
    await deadBridge();
    await page.waitForSelector('.bridge-banner:visible', { timeout: 20000 });     // 受け取りの返事を 10 秒待って見切る
    const msg = (await page.locator('.bridge-banner').innerText()).trim();
    assert.equal(msg, 'アプリとのつながりが切れました。ホーム画面のアイコンから開き直してください');
    assert.equal(await page.locator('.bridge-banner button').count(), 0, 'ボタンは無い');
    await page.locator('.bridge-banner').click();
    await page.waitForSelector('.bridge-banner', { state: 'hidden', timeout: 3000 });
    // 同じ起動の間は1回だけ: また死んだ橋が来ても、もう出さない
    await deadBridge();
    await page.waitForTimeout(13000);
    assert.equal(await page.locator('.bridge-banner:visible').count(), 0, '同じ起動の間は1回だけ');
  });

  await t('画面のエラー（pageerror・console.error）が 0 件', () => {
    // 通知の許可・購読ができない環境で出る警告は console.warn なので数えない
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  await srv.close();
}
console.log(`\n${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
