// e2e.mjs - 画面との結合の試験。node test/e2e.mjs
// web/ を小さな配り口（serve.mjs）で配り、Playwright の Chromium（ヘッドレス）で開いて、
// 最初の設定（新しく作る）→ 予定を1件足す → リスト・月に出る → 開き直しても残る、までを pageerror 0 件で確かめる。
// 通知の許可と購読はヘッドレスでは失敗してよい（その時は syncStatus が offline になること）。画面写真は test/shots/ に置く（git に入れない）。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, existsSync, readFileSync } from 'node:fs';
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
    assert.deepEqual(await page.evaluate(() => ['pendingJoins', 'acceptJoin', 'rejectJoin', 'approveJoin', 'cancelJoin', 'on'].map((k) => typeof window.Store[k])), Array(6).fill('function'));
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

  await t('橋の相手: この頁のホストの公認のアプリ（android-app://<頁のホスト>）でない橋は断る', async () => {
    await page.evaluate(async () => {
      window.__bad = [];
      const origins = [location.origin, 'https://example.com', 'x-android-app://' + location.hostname, 'null', '',
        'android-app://other.example', 'android-app://other.example/io.github.kobaaiapps.musubi', 'android-app://io.github.kobaaiapps.musubi',
        'android-app://' + location.hostname + '.other.example', 'android-app://other.example/?' + location.hostname, 'android-app://other.example@' + location.hostname, 'android-app://'];
      for (const origin of origins) {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => window.__bad.push(origin);
        window.dispatchEvent(new MessageEvent('message', { origin, ports: [ch.port2] }));
      }
      const day = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE');
      await window.Store.saveEvent({ title: '橋の相手の確かめ', allDay: false, start: day + 'T08:00', end: day + 'T09:00', members: [], reminders: [] });
    });
    await page.waitForTimeout(1500);
    assert.deepEqual(await page.evaluate(() => window.__bad), [], '何も渡さない');
    assert.equal(await page.evaluate(() => !!window.__tsunaguBridge.getPort()), false, '橋は開かない');
    await page.locator('button[aria-label="設定"]').first().click();
    await page.waitForSelector('text=からの接続を断りました', { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.evaluate(async () => {
      const day = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE');
      for (const e of await window.Store.events(day, day)) if (e.title === '橋の相手の確かめ') await window.Store.deleteEvent(e.id);
    });
  });

  await t('橋の相手: 実機の Chrome の形（ホストだけ）でも、古い Chrome の形（続きにパッケージ名）でも、アプリの橋は開いて写しを渡す。値は設定のアプリ情報に出る', async () => {
    const p = await ctx.newPage();
    try {
      await p.goto(srv.url);
      await p.waitForSelector('text=予定を追加', { timeout: 10000 });
      const host = new URL(srv.url).hostname;
      for (const origin of ['android-app://' + host, 'android-app://' + host + '/', 'android-app://' + host + '/io.github.kobaaiapps.musubi']) {
        await p.evaluate((o) => {
          window.__got = [];
          const ch = new MessageChannel();
          ch.port1.onmessage = (e) => {
            const m = JSON.parse(e.data);
            window.__got.push(m.type);
            ch.port1.postMessage(JSON.stringify({ type: m.type + '-ok' }));
          };
          window.dispatchEvent(new MessageEvent('message', { origin: o, ports: [ch.port2] }));
        }, origin);
        await p.waitForFunction(() => window.__got.includes('widget'), null, { timeout: 5000 });
      }
      await p.locator('button[aria-label="設定"]').first().click();
      await p.waitForSelector(`text=android-app://${host}/io.github.kobaaiapps.musubi`, { timeout: 5000 });
    } finally {
      await p.close();
      await page.evaluate(() => localStorage.removeItem('tsunagu-twa'));
    }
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
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://' + location.hostname + '/io.github.kobaaiapps.musubi', ports: [ch.port2] }));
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
    assert.ok(last.feed.from < last.feed.today && last.feed.today < last.feed.to, '今日を含む範囲（前 12 か月〜先 12 か月の升目）');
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

  await t('招待: QR コードと、招待コードを送る・コピーする口が出る。数字は別の方法で伝える案内がある。入り直す画面には貼り付けの欄がある', async () => {
    const inviteRow = () => page.locator('button.kit-row', { hasText: 'メンバーを招待' }).first();
    await page.evaluate(() => {
      window.__shared = [];
      Object.defineProperty(Navigator.prototype, 'share', { value: async (x) => { window.__shared.push(x); }, configurable: true, writable: true });
    });
    await inviteRow().click();
    await page.waitForSelector('.invite-actions-stack button', { timeout: 8000 });
    const texts = await page.locator('.invite-actions-stack button').allInnerTexts();
    for (const want of ['LINE などで送る', '招待コードをコピー', 'QR コードを作り直す']) assert.ok(texts.some((x) => x.includes(want)), want + ': ' + texts);
    assert.equal(await page.locator('.qr-box svg').count() > 0, true);
    assert.match(await page.locator('.invite-code-notes').innerText(), /電話か目の前/);
    await page.locator('button', { hasText: 'LINE などで送る' }).click();
    const qr = await page.locator('.qr-box').first().getAttribute('data-qr-text');
    assert.equal((await page.evaluate(() => window.__shared))[0].text, qr);
    await page.locator('button', { hasText: '‹ 設定' }).first().click();
    await inviteRow().waitFor({ timeout: 8000 });
    await page.locator('button.kit-row', { hasText: 'グループに入り直す' }).first().click();
    await page.locator('button', { hasText: 'QR を読む' }).click();
    await page.waitForSelector('input[placeholder="招待コードを貼り付け"]', { timeout: 8000 });
    await page.locator('button', { hasText: '‹ 設定' }).first().click();
    await page.keyboard.press('Escape');
  });

  await t('招待 加わる側: カメラで読み取れない端末は、カメラの枠の代わりに貼り付けの案内が出る。戻って「新しく作る」へ行ける', async () => {
    const c = await browser.newContext({ viewport: { width: 375, height: 740 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    try {
      const p = await c.newPage();
      p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
      await p.addInitScript(() => { delete window.BarcodeDetector; });
      await p.goto(srv.url);
      await p.waitForSelector('.setup-shell', { timeout: 10000 });
      const click = (text) => p.locator(`button:has-text("${text}")`).first().click({ timeout: 8000 });
      await click('はじめる');
      await p.fill('input.kit-input', 'こども');
      await click('次へ');
      await click('予定表に加わる');
      await p.waitForSelector('text=この端末ではカメラ読み取りが使えません', { timeout: 5000 });
      assert.equal(await p.locator('input[placeholder="招待コードを貼り付け"]:visible').count(), 1);
      assert.equal(await p.locator('.camera-frame, button:has-text("カメラを起動する")').count(), 0, '使えないカメラの枠とボタンは出さない');
      assert.equal(await p.locator('button:has-text("次へ進む")').count(), 0, '加わらないまま先へ進むボタンは出さない');
      await click('戻って選び直す');
      await p.waitForSelector('button:has-text("新しく作る")', { timeout: 5000 });
      await click('新しく作る');
      await p.waitForSelector('.qr-box svg', { state: 'attached', timeout: 8000 });
    } finally {
      await c.close();
    }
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
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://' + location.hostname + '/io.github.kobaaiapps.musubi', ports: [ch.port2] }));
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
  await t('橋が死んだ時の案内: 返事が来ないと「アプリとのつながりが切れました」の帯と［開き直す］が出る・文を押すと閉じる・また切れたらまた出る', async () => {
    await page.route('**/.well-known/assetlinks.json', (r) => r.fulfill({ json: [] })); // 試験の配り口には無い
    assert.equal(await page.locator('.bridge-banner:visible').count(), 0, '橋が生きている間は出ない');
    // 返事をしない新しい橋（アプリのプロセスだけ入れ替わって、前の橋の受け手が死んだ形）
    const deadBridge = () => page.evaluate(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { /* 返事をしない */ };
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://' + location.hostname + '/io.github.kobaaiapps.musubi', ports: [ch.port2] }));
    });
    await deadBridge();
    await page.waitForSelector('.bridge-banner:visible', { timeout: 20000 });     // 受け取りの返事を 10 秒待って見切る
    const msg = (await page.locator('.bridge-banner').innerText()).trim();
    assert.match(msg, /^アプリとのつながりが切れました。開き直すまで、変更はほかの端末に届きません\s*開き直す$/);
    await page.locator('.bridge-banner .stranded-banner-msg').click();
    await page.waitForSelector('.bridge-banner', { state: 'hidden', timeout: 3000 });
    // 開き直した橋がまた切れたら、また出す（黙って届かないままにしない）
    await deadBridge();
    await page.waitForSelector('.bridge-banner:visible', { timeout: 20000 });
    await page.locator('.bridge-banner .stranded-banner-msg').click();
  });

  // ---- 版 1.0.11: 予定の入力（候補・開始と終了の時刻・繰り返し）。時計を止めた別の端末の状態で確かめる ----
  const contexts = [];
  /** 時計を止めて、最初の設定を済ませた新しい頁を開く（月表示） */
  async function freshPage(at = '2027-06-15T14:37:00+09:00') {
    const c = await browser.newContext({ viewport: { width: 1180, height: 1000 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    await c.clock.setFixedTime(new Date(at));
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => {
      if (m.type() !== 'error') return;
      const text = m.text(), url = (m.location() && m.location().url) || '';
      if (text.includes('127.0.0.1:8793') || url.startsWith('http://127.0.0.1:8793')) return;
      errors.push('console.error: ' + text);
    });
    await p.goto(srv.url);
    await p.waitForSelector('.setup-shell', { timeout: 10000 });
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await p.locator('.view-seg button', { hasText: /^月$/ }).click();
    return p;
  }
  const openNew = async (p) => {
    await p.locator('.add-fab').click();
    await p.waitForSelector('.form-stack', { timeout: 8000 });
  };
  const field = (p, label) => p.locator(`.form-stack .form-field:has(> .form-label:text-is("${label}"))`);
  const startTimeInput = (p) => field(p, '開始').locator('input[type="time"]');
  const startDateInput = (p) => field(p, '開始').locator('input[type="date"]');
  /** [開始日, 開始時刻, 終了日, 終了時刻] */
  const whenVals = async (p) => [
    await startDateInput(p).inputValue(), await startTimeInput(p).inputValue(),
    await field(p, '終了').locator('input[type="date"]').inputValue(), await field(p, '終了').locator('input[type="time"]').inputValue(),
  ];
  const titleInput = (p) => field(p, 'タイトル').locator('input');
  const toggle = (p, label) => p.locator('.form-stack label.kit-row', { hasText: label }).click();
  const save = (p) => p.locator('.tb-btn', { hasText: '保存' }).click();
  const gotoDay = async (p, date, view = '月') => {
    await p.goto(srv.url + '?d=' + date);
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await p.locator('.view-seg button', { hasText: new RegExp(`^${view}$`) }).click();
    await p.waitForSelector(`.view-seg button.on:text-is("${view}")`, { timeout: 8000 });
  };
  const openEditOf = async (p, title, date) => {
    await gotoDay(p, date, 'リスト'); // その日の回を開く（月表示の帯は同じ題が並ぶ）
    await p.locator('.cal-pane').nth(1).locator(`[data-list-date="${date}"] .ev-card`, { hasText: title }).first().click();
    await p.locator('.tb-btn', { hasText: '編集' }).click();
    await p.waitForSelector('.form-stack', { timeout: 8000 });
  };

  await t('1.0.11 時刻: 新しい予定は今の時刻から1時間。開始を変えると終了は1時間後（日をまたげば終了日も翌日・戻せば戻る）', async () => {
    const p = await freshPage();
    await openNew(p);
    assert.deepEqual(await whenVals(p), ['2027-06-15', '14:37', '2027-06-15', '15:37']);
    await startTimeInput(p).fill('09:10');
    assert.deepEqual(await whenVals(p), ['2027-06-15', '09:10', '2027-06-15', '10:10']);
    await startTimeInput(p).fill('23:30');
    assert.deepEqual(await whenVals(p), ['2027-06-15', '23:30', '2027-06-16', '00:30']);
    await startDateInput(p).fill('2027-06-20');
    assert.deepEqual(await whenVals(p), ['2027-06-20', '23:30', '2027-06-21', '00:30'], '日をまたいだまま開始日を変えたら終了日も付いていく');
    await startDateInput(p).fill('2027-06-10');
    assert.deepEqual(await whenVals(p), ['2027-06-10', '23:30', '2027-06-11', '00:30'], '前の日へ変えても2日のまま伸びない');
    await toggle(p, '終日');
    assert.equal(await field(p, '終了').locator('input[type="date"]').inputValue(), '2027-06-10', '終日にしたら翌日は残らない');
    await toggle(p, '終日');
    assert.deepEqual(await whenVals(p), ['2027-06-10', '23:30', '2027-06-11', '00:30'], '終日を外したら元の時刻と翌日');
    await startTimeInput(p).fill('22:00');
    assert.deepEqual(await whenVals(p), ['2027-06-10', '22:00', '2027-06-10', '23:00'], '開始を戻せば終了日も戻る');
    await p.keyboard.press('Escape');

    // 23:40 に開くと、初めから翌日の 0:40
    const q = await freshPage('2027-06-15T23:40:00+09:00');
    await openNew(q);
    assert.deepEqual(await whenVals(q), ['2027-06-15', '23:40', '2027-06-16', '00:40']);
    await toggle(q, '終日');
    await titleInput(q).fill('終日にした予定');
    await save(q);
    await q.waitForSelector('.detail-title', { timeout: 8000 });
    const ev = await q.evaluate(async () => (await window.Store.events('2027-06-01', '2027-06-30')).map((e) => [e.date, e.start, e.end]));
    assert.deepEqual(ev, [['2027-06-15', '2027-06-15', '2027-06-15']], '1日の終日予定として保存');
  });

  await t('1.0.11 時刻: 何日も続く予定は終了に触らない・直す時も開始の1時間後・終日を外すと今の時刻・時刻を空にしても落ちず保存しない', async () => {
    const p = await freshPage();
    await openNew(p);
    await field(p, '終了').locator('input[type="date"]').fill('2027-06-17');
    await startTimeInput(p).fill('23:30');
    assert.deepEqual(await whenVals(p), ['2027-06-15', '23:30', '2027-06-17', '15:37']);
    await p.keyboard.press('Escape');
    await p.locator('.discard-confirm button', { hasText: '破棄する' }).click();

    await openNew(p);
    await titleInput(p).fill('空の時刻');
    await startTimeInput(p).fill('');
    await save(p);
    await p.waitForSelector('.form-err:visible', { timeout: 5000 });
    assert.match(await p.locator('.form-err').innerText(), /時刻を入力してください/);
    await toggle(p, '終日');
    await toggle(p, '終日');
    await startTimeInput(p).fill('08:00');
    assert.deepEqual(await whenVals(p), ['2027-06-15', '08:00', '2027-06-15', '09:00']);
    await field(p, '終了').locator('input[type="time"]').fill('');
    await save(p);
    await p.waitForSelector('.form-err:visible', { timeout: 5000 });
    assert.deepEqual(await p.evaluate(() => window.Store.events('2027-06-01', '2027-06-30')), [], '保存されていない');
    await p.keyboard.press('Escape');

    await p.evaluate(async () => {
      const base = { members: [], reminders: [] };
      await window.Store.saveEvent({ ...base, title: '長い打合せ', allDay: false, start: '2027-06-16T10:00', end: '2027-06-16T12:00' });
      await window.Store.saveEvent({ ...base, title: '夜の当番', allDay: false, start: '2027-06-17T23:30', end: '2027-06-18T00:30' });
      await window.Store.saveEvent({ ...base, title: '終日の用事', allDay: true, start: '2027-06-19', end: '2027-06-19' });
    });
    await openEditOf(p, '長い打合せ', '2027-06-16');
    assert.deepEqual(await whenVals(p), ['2027-06-16', '10:00', '2027-06-16', '12:00'], '開いただけでは変えない');
    await startTimeInput(p).fill('13:00');
    assert.deepEqual(await whenVals(p), ['2027-06-16', '13:00', '2027-06-16', '14:00']);
    await openEditOf(p, '夜の当番', '2027-06-17');
    await startTimeInput(p).fill('20:00');
    assert.deepEqual(await whenVals(p), ['2027-06-17', '20:00', '2027-06-17', '21:00'], '1時間で日をまたぐ予定は、戻すと終了日も戻る');
    await openEditOf(p, '終日の用事', '2027-06-19');
    await toggle(p, '終日');
    assert.deepEqual(await whenVals(p), ['2027-06-19', '14:37', '2027-06-19', '15:37']);
  });

  await t('1.0.11 時刻: 週表示の時間の枠を押して開くと、その枠の時刻から1時間（23時の枠は翌 0:00）', async () => {
    const p = await freshPage();
    await gotoDay(p, '2027-06-15', '週');
    for (const [hour, want] of [[10, ['10:00', '11:00', 0]], [23, ['23:00', '00:00', 1]]]) {
      await p.evaluate((h) => {
        const col = document.querySelectorAll('.cal-pane')[1].querySelectorAll('.wk-col')[2];
        const r = col.getBoundingClientRect();
        col.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + 5, clientY: r.top + (r.height * (h + 0.5)) / 24 }));
      }, hour);
      await p.waitForSelector('.form-stack', { timeout: 8000 });
      const [sd, st, ed, et] = await whenVals(p);
      assert.deepEqual([st, et], want.slice(0, 2));
      assert.equal(Math.round((Date.parse(ed) - Date.parse(sd)) / 86400000), want[2]);
      await p.keyboard.press('Escape');
    }
  });

  const chips = async (p) => p.locator('.suggest-chip').allInnerTexts()
    .then((a) => a.map((s) => s.replace(/\s+/g, ' ').trim()));

  await t('1.0.11 候補: 予定が無ければ、字を打っても出ない', async () => {
    const p = await freshPage();
    await openNew(p);
    await p.waitForTimeout(400);
    assert.equal(await p.locator('.suggest-box:visible').count(), 0);
    await titleInput(p).fill('歯');
    assert.equal(await p.locator('.suggest-box:visible').count(), 0);
  });

  await t('1.0.11 候補: 字を打つまで出ない・打った字で始まる物とよく使う物が先・押すと日付と繰り返し以外を写して閉じる・直す時は出ない', async () => {
    const p = await freshPage();
    const ids = await p.evaluate(async () => {
      const S = window.Store;
      const mama = await S.saveMember({ name: 'ママ', color: '#b4472f' });
      const gone = await S.saveMember({ name: 'いない人', color: '#2e7d4f' });
      const me = (await S.members()).find((m) => m.isMe);
      const add = (title, date, from, to, extra = {}) => S.saveEvent({ title, allDay: false, start: `${date}T${from}`, end: `${date}T${to}`, members: [], reminders: [], ...extra });
      for (const d of ['2027-05-10', '2027-05-17', '2027-05-24']) await add('歯医者', d, '10:00', '11:00', { members: [mama.id], reminders: [60], memo: '保険証を持つ', color: '#2d7a35' });
      await add('会議', '2027-05-11', '13:00', '14:00', { members: [me.id, gone.id] });
      await add('会議', '2027-06-01', '13:00', '14:00', { members: [me.id, gone.id] });
      await add('会議', '2027-05-12', '15:00', '16:00');
      await add('ABC Test', '2027-04-20', '09:00', '10:00');
      await add('内緒の用事', '2027-04-19', '18:00', '19:00', { private: true });
      await S.saveEvent({ title: '旅行', allDay: true, start: '2027-05-01', end: '2027-05-03', members: [], reminders: [] });
      const lesson = await add('習字', '2027-01-05', '16:00', '17:00', { repeat: { freq: 'weekly', interval: 1, until: null } });
      await S.saveEvent({ id: lesson.id, title: '直した回だけ' }, { occurrence: '2027-01-12' });
      const del = await add('消した予定', '2027-06-10', '10:00', '11:00');
      await S.deleteEvent(del.id);
      await add('ゴミ出し', '2027-04-01', '07:00', '07:30');
      await add('お手伝い', '2027-03-01', '07:00', '07:30');
      await add('先の予定', '2027-07-01', '12:00', '13:00');
      await S.removeMember(gone.id);
      return { mama: mama.id, me: me.id };
    });
    await p.waitForFunction(() => document.querySelectorAll('.member-filter .mf-btn').length === 3); // 消したメンバーが画面からも消えるまで（全員・自分・ママ）
    await openNew(p);
    await p.waitForTimeout(400);
    assert.equal(await p.locator('.suggest-box:visible').count(), 0, '字を打つまで出さない');
    await titleInput(p).fill('予定');
    assert.deepEqual(await chips(p), ['先の予定 12:00〜13:00']);
    await titleInput(p).fill('　');
    assert.equal(await p.locator('.suggest-box:visible').count(), 0, '空白だけでは出さない');
    await titleInput(p).fill('会');
    assert.deepEqual(await chips(p), ['会議 13:00〜14:00', '会議 15:00〜16:00'], 'よく使う物が先');
    await p.screenshot({ path: join(SHOTS, 'suggest.png') });
    assert.ok((await p.locator('.suggest-chip').first().boundingBox()).height >= 44);

    await titleInput(p).fill('ａｂｃ ');
    assert.deepEqual(await chips(p), ['ABC Test 09:00〜10:00']);
    await titleInput(p).fill('習');
    assert.deepEqual(await chips(p), ['習字 16:00〜17:00'], '繰り返しは1件と数える');
    await titleInput(p).fill('直した');
    assert.equal(await p.locator('.suggest-box:visible').count(), 0, 'この日だけ直した回は候補にしない');
    await titleInput(p).fill('消した');
    assert.equal(await p.locator('.suggest-box:visible').count(), 0);

    // 日付と繰り返しを先に選んでから押す
    await startDateInput(p).fill('2027-06-20');
    await p.locator('select[aria-label="繰り返し"]').selectOption('weekly');
    await titleInput(p).fill('歯');
    await p.locator('.suggest-chip', { hasText: '歯医者' }).click();
    assert.equal(await titleInput(p).inputValue(), '歯医者');
    assert.equal(await p.locator('.suggest-box:visible').count(), 0, '選んだら閉じる');
    assert.deepEqual(await whenVals(p), ['2027-06-20', '10:00', '2027-06-20', '11:00']);
    assert.equal(await p.locator('select[aria-label="繰り返し"]').inputValue(), 'weekly');
    assert.deepEqual(await field(p, '参加する人').locator('.chip-btn.on').allInnerTexts().then((a) => a.map((s) => s.replace(/\s+/g, ''))), ['マママ']);
    assert.equal(await p.locator('.color-swatch-btn.on').getAttribute('data-hex'), '#2d7a35');
    assert.equal(await p.locator('.form-stack textarea').inputValue(), '保険証を持つ');
    assert.deepEqual(await p.locator('.form-stack .chip-btn[data-rem-key][aria-pressed="true"]').allInnerTexts(), ['1時間前']);

    await titleInput(p).fill('内緒');
    await p.locator('.suggest-chip', { hasText: '内緒の用事' }).click();
    const priv = p.locator('.form-stack label.kit-row', { hasText: '自分だけの予定にする' }).locator('input');
    assert.equal(await priv.isChecked(), true);
    await titleInput(p).fill('旅行');
    await p.locator('.suggest-chip', { hasText: '旅行' }).click();
    assert.equal(await priv.isChecked(), false, '候補が入れた「自分だけ」は、次の候補で元へ戻る');
    // 手で入れた「自分だけ」は、どの候補を押しても残る
    const tap = async (word, chip = word) => {
      await titleInput(p).fill(word);
      await p.locator('.suggest-chip', { hasText: chip }).click();
    };
    await toggle(p, '自分だけの予定にする');
    await tap('内緒', '内緒の用事');
    await tap('旅行');
    assert.equal(await priv.isChecked(), true, '手で入れた「自分だけ」は外さない');
    await toggle(p, '自分だけの予定にする');
    await tap('内緒', '内緒の用事');
    assert.equal(await priv.isChecked(), true);
    await tap('旅行');
    assert.equal(await priv.isChecked(), false);
    assert.equal(await p.locator('.form-stack label.kit-row', { hasText: '終日' }).locator('input').isChecked(), true);
    assert.equal(await field(p, '開始').locator('input[type="date"]').inputValue(), '2027-06-20');
    assert.equal(await field(p, '終了').locator('input[type="date"]').inputValue(), '2027-06-22', '3日の長さを写す');
    await titleInput(p).fill('会議');
    await p.locator('.suggest-chip', { hasText: '13:00' }).click();
    assert.equal(await p.locator('.form-stack label.kit-row', { hasText: '終日' }).locator('input').isChecked(), false);
    assert.deepEqual(await whenVals(p), ['2027-06-20', '13:00', '2027-06-20', '14:00']);
    await save(p);
    await p.waitForSelector('.detail-title', { timeout: 8000 });
    const saved = await p.evaluate(async () => (await window.Store.events('2027-06-20', '2027-06-20')).find((e) => e.title === '会議'));
    assert.deepEqual(saved.members, [ids.me], '今は居ないメンバーは写さない');
    await p.locator('.tb-btn', { hasText: '編集' }).click();
    await p.waitForSelector('.form-stack', { timeout: 8000 });
    await p.waitForTimeout(300);
    assert.equal(await p.locator('.suggest-box:visible').count(), 0, '直す時は出さない');
  });

  await t('1.0.11 候補: 1,500件あっても、集めるのは開いた時の1回だけで、打つたびの絞り込みは速い', async () => {
    const p = await freshPage();
    await p.evaluate(async () => {
      const me = (await window.Store.members()).find((m) => m.isMe);
      const events = [];
      for (let i = 0; i < 1500; i++) {
        const d = new Date(Date.UTC(2024, 0, 1 + (i % 900))).toISOString().slice(0, 10);
        events.push({ id: 'bulk-' + i, title: '取り込み' + (i % 700), allDay: false, start: d + 'T10:00', end: d + 'T11:00', members: [me.id], reminders: [] });
      }
      await window.Store.importFile(JSON.stringify({ members: [], events }));
      window.__calls = 0;
      const orig = window.Store.suggestEvents;
      window.Store.suggestEvents = (...a) => { window.__calls++; return orig(...a); };
    });
    await openNew(p);
    await titleInput(p).fill('取');
    await p.waitForSelector('.suggest-chip', { timeout: 15000 });
    assert.equal(await p.locator('.suggest-chip').count(), 8);
    const ms = await p.evaluate(() => {
      const inp = document.querySelector('.form-stack input.kit-input');
      const times = [];
      for (const v of ['取', '取り', '取り込', '取り込み', '取り込み6', '取り込み69']) {
        const t0 = performance.now();
        inp.value = v;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        times.push(performance.now() - t0);
      }
      return Math.max(...times);
    });
    assert.ok(ms < 100, `1回の絞り込み ${ms} ms`);
    assert.equal(await p.evaluate(() => window.__calls), 1);
  });

  await t('1.0.11 候補: 他の人が入れた予定・他の人だけの取り込んだ予定は出ない（直しても自分の物にならない）・持ち主を付け替えると新しい持ち主の物になる', async () => {
    const p = await freshPage();
    const ids = await p.evaluate(async () => {
      const S = window.Store;
      const mama = await S.saveMember({ name: 'ママ', color: '#b4472f' });
      const me = (await S.members()).find((m) => m.isMe);
      const ev = (id, title, extra) => ({ id, title, allDay: false, start: '2027-06-01T10:00', end: '2027-06-01T11:00', members: [], reminders: [], ...extra });
      await S.importFile(JSON.stringify({ members: [], events: [
        ev('ev-00000000000a', '相手の予定', { updatedBy: mama.id, members: [me.id] }),
        ev('ev-00000000000b', '相手の予定を自分が直す', { updatedBy: mama.id }),
        ev('pi5-1', '取り込み自分', { members: [me.id] }),
        ev('pi5-2', '取り込み相手', { members: [mama.id] }),
        ev('pi5-3', '取り込み全員', {}),
      ] }));
      await S.saveEvent({ id: 'ev-00000000000b', memo: '自分が直した' });
      await S.mirrorImport(JSON.stringify({ members: [], events: [ev('pi5-4', '写し相手', { members: [mama.id] })] }), { prefix: 'pi5-', allowDelete: false, maxDelete: 0 });
      await S.saveEvent({ title: '自分の予定', allDay: false, start: '2027-06-02T10:00', end: '2027-06-02T11:00', members: [mama.id], reminders: [] });
      return { mama: mama.id, me: me.id };
    });
    const titles = () => p.evaluate(async () => (await window.Store.suggestEvents()).map((c) => c.title).sort());
    assert.deepEqual(await titles(), ['取り込み自分', '自分の予定'].sort());
    await openNew(p);
    await titleInput(p).fill('自分');
    await p.waitForSelector('.suggest-chip', { timeout: 5000 });
    assert.equal(await p.locator('.suggest-chip').count(), 2);
    await p.keyboard.press('Escape');
    await p.evaluate((id) => window.Store.setMe(id), ids.mama);
    assert.deepEqual(await titles(), ['取り込み相手', '写し相手', '相手の予定', '相手の予定を自分が直す'].sort(), '付け替えた後は新しい持ち主の物');
  });

  await t('週の時刻の線: 予定の上に見える・予定にマウスを乗せても下にならない・線の上でも予定を押せる・1分ごとに動く（全部のテーマ）', async () => {
    const p = await freshPage();
    await p.evaluate(async () => {
      for (const [k, color] of [['A', '#b4472f'], ['B', '#ff8a80']]) await window.Store.saveEvent({ title: '重なる予定' + k, allDay: false, start: '2027-06-15T09:00', end: '2027-06-15T18:00', members: [], reminders: [], color });
    });
    await gotoDay(p, '2027-06-15', '週');
    const pane = p.locator('.cal-pane').nth(1);
    const line = pane.locator('.wk-now');
    await line.scrollIntoViewIfNeeded();
    /** 線の高さの、左端から右端までの5か所で、線の色が一番上に見えている数（線は押せない部品なので、写真の色で見る） */
    const seen = async () => {
      const b = await line.boundingBox();
      const shot = await p.screenshot({ clip: { x: b.x, y: b.y, width: b.width, height: b.height } });
      return p.evaluate(async ([b64, want]) => {
        const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
        const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
        const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
        const probe = document.createElement('span'); probe.style.color = want; document.body.appendChild(probe);
        const [r0, g0, b0] = getComputedStyle(probe).color.match(/\d+/g).map(Number); probe.remove();
        return [0.1, 0.3, 0.5, 0.7, 0.9].filter((f) => { const d = g.getImageData(Math.floor(img.width * f), Math.floor(img.height / 2), 1, 1).data; return Math.abs(d[0] - r0) + Math.abs(d[1] - g0) + Math.abs(d[2] - b0) < 24; }).length;
      }, [shot.toString('base64'), await line.evaluate((x) => getComputedStyle(x).backgroundColor)]);
    };
    const ev = pane.locator('.wk-ev', { hasText: '重なる予定A' });
    for (const theme of await p.evaluate(async () => [...new Set(Object.keys((await import('./ui/strings.js')).STR.themes))])) {
      await p.evaluate((x) => { document.documentElement.dataset.theme = x; }, theme);
      await p.mouse.move(5, 5);
      await p.waitForTimeout(250);
      assert.equal(await seen(), 5, theme);
      const b = await ev.boundingBox(), l = await line.boundingBox();
      await p.mouse.move(b.x + b.width / 2, l.y - 40);
      await p.waitForTimeout(250);
      assert.ok(await ev.evaluate((x) => x.matches(':hover')));
      assert.equal(await seen(), 5, theme + ': マウスを乗せた時');
    }
    await p.evaluate(() => { document.documentElement.dataset.theme = 'washi'; });
    await p.screenshot({ path: join(SHOTS, 'week-now.png') });
    const top = async () => (await line.boundingBox()).y, y0 = await top();
    await p.context().clock.setFixedTime(new Date('2027-06-15T15:37:00+09:00'));
    await p.evaluate(async () => (await import('./ui/views.js')).moveNowLines());
    const h = await pane.locator('.week-grid').evaluate((x) => x.offsetHeight / 24);
    assert.ok(Math.abs((await top()) - y0 - h) < 1.5, '1時間で1時間ぶん動く');
    const l = await line.boundingBox();
    await p.mouse.click(l.x + l.width * 0.25, l.y + 1);
    await p.waitForSelector('.detail-title', { timeout: 5000 });
  });

  await t('複製: 詳細から、中身を写した新しい予定の入力が開く。元は変わらず、日を変えて保存すると1件増える。繰り返しと「この日だけ直した」印は写さない・やめれば増えない', async () => {
    const p = await freshPage();
    await p.evaluate(async () => {
      const me = (await window.Store.members()).find((m) => m.isMe);
      const ev = await window.Store.saveEvent({ title: '朝礼', allDay: false, start: '2027-07-01T08:00', end: '2027-07-01T08:15', members: [me.id], reminders: [10, 60], memo: '持ち物', color: '#2d7a35', private: true, repeat: { freq: 'weekly', interval: 1, until: '2027-07-31' } });
      await window.Store.saveEvent({ id: ev.id, memo: 'この日だけ' }, { occurrence: '2027-07-08' });
    });
    const list = () => p.evaluate(async () => (await window.Store.events('2027-07-01', '2027-08-31')).map((e) => [e.id, e.start, e.title]));
    const before = await list();
    const openCopy = async () => {
      await gotoDay(p, '2027-07-08', 'リスト');
      await p.locator('.cal-pane').nth(1).locator('[data-list-date="2027-07-08"] .ev-card', { hasText: '朝礼' }).first().click();
      await p.locator('.detail-copy-btn').click();
      await p.waitForSelector('.form-stack', { timeout: 8000 });
    };
    await openCopy();
    await p.screenshot({ path: join(SHOTS, 'copy-form.png') });
    await p.keyboard.press('Escape');
    await p.waitForSelector('.form-stack', { state: 'hidden', timeout: 5000 });
    assert.deepEqual(await list(), before, 'やめれば増えない');
    await openCopy();
    assert.equal(await titleInput(p).inputValue(), '朝礼');
    assert.equal(await p.locator('.suggest-box:visible').count(), 0);
    assert.equal(await p.locator('.scope-seg').count(), 0, '「この日だけ」の選びは出ない');
    assert.equal(await p.locator('select[aria-label="繰り返し"]').inputValue(), '');
    assert.equal(await p.locator('.form-stack textarea').inputValue(), 'この日だけ');
    await startDateInput(p).fill('2027-08-05');
    await save(p);
    await p.waitForSelector('.detail-title', { timeout: 8000 });
    const after = await p.evaluate(async () => window.Store.events('2027-07-01', '2027-08-31'));
    const added = after.filter((e) => !before.some(([id]) => id === e.id));
    assert.equal(after.length, before.length + 1);
    assert.deepEqual(added.map((e) => [e.title, e.start, e.end, e.reminders, e.memo, e.color, e.private, !!e.repeat, !!e.overridden]), [['朝礼', '2027-08-05T08:00', '2027-08-05T08:15', [10, 60], 'この日だけ', '#2d7a35', true, false, false]]);
    assert.deepEqual((await list()).filter(([id]) => before.some(([b]) => b === id)), before, '元は変わらない');
  });

  /** 今の月表示（真ん中の頁）で、その題の帯がある日の並び */
  const monthDates = (p, title) => p.evaluate((t2) => {
    const out = [];
    for (const week of document.querySelectorAll('.cal-pane')[1].querySelectorAll('.mweek')) {
      const cells = [...week.querySelectorAll('.mcell')];
      for (const chip of week.querySelectorAll('.mchip')) {
        if (chip.innerText.includes(t2)) out.push(cells[parseInt(chip.style.gridColumn, 10) - 1].dataset.date);
      }
    }
    return out.sort();
  }, title);
  const listDates = (p, title) => p.evaluate((t2) => [...document.querySelectorAll('.cal-pane')[1].querySelectorAll('[data-list-date]')]
    .filter((g) => g.innerText.includes(t2)).map((g) => g.dataset.listDate).sort(), title);
  const storeDates = (p, title, from, to) => p.evaluate(async ([t2, a, b]) => (await window.Store.events(a, b)).filter((e) => e.title === t2).map((e) => e.date), [title, from, to]);
  const dow = (p, n) => p.locator(`.dow-btn[data-dow="${n}"]`);
  const preview = (p) => p.locator('.repeat-summary-preview').innerText();

  await t('1.0.11 繰り返し: 毎日・毎週（1つ・複数・平日）・隔週・毎月（日・第N・最後）・毎年・終了日ありを画面から作ると、月とリストに正しい日が出る', async () => {
    const p = await freshPage();
    const july = (...d) => d.map((n) => `2027-07-${String(n).padStart(2, '0')}`);
    const make = async ({ title, start, freq, until, setup, summary }) => {
      await gotoDay(p, start);
      await openNew(p);
      await titleInput(p).fill(title);
      await startDateInput(p).fill(start);
      await p.locator('select[aria-label="繰り返し"]').selectOption(freq);
      if (setup) await setup();
      if (until) await p.locator('.form-stack label.form-field:has(> .kit-row-sub:text-is("終了日（任意）")) input').fill(until);
      if (summary) assert.equal(await preview(p), summary, title);
      await save(p);
      await p.waitForSelector('.detail-title', { timeout: 8000 });
    };
    const check = async (title, month, inMonth, inList) => {
      await gotoDay(p, month);
      assert.deepEqual((await monthDates(p, title)).filter((d) => d.slice(0, 7) === month.slice(0, 7)), inMonth, `${title} の月表示`);
      await gotoDay(p, inMonth[0], 'リスト');
      await p.waitForSelector(`[data-list-date="${inMonth[0]}"]`, { timeout: 8000 });
      const shown = await listDates(p, title);
      for (const d of inList) assert.ok(shown.includes(d), `${title} のリストに ${d} が無い ${shown}`);
      await p.evaluate(async (t2) => {
        for (const e of await window.Store.events('2027-01-01', '2030-12-31')) if (e.title === t2) await window.Store.deleteEvent(e.id);
      }, title);
    };

    await make({ title: '毎日の体操', start: '2027-07-01', freq: 'daily', until: '2027-07-05' });
    await check('毎日の体操', '2027-07-01', july(1, 2, 3, 4, 5), july(1, 2, 3));

    await make({ title: '週1の習い事', start: '2027-07-01', freq: 'weekly', until: '2027-07-31', summary: '毎週木曜日・7月31日まで' });
    await check('週1の習い事', '2027-07-01', july(1, 8, 15, 22, 29), july(1));

    await make({ title: '週2の習い事', start: '2027-07-01', freq: 'weekly', until: '2027-07-17', setup: () => dow(p, 6).click(), summary: '毎週 木・土曜日・7月17日まで' });
    await check('週2の習い事', '2027-07-01', july(1, 3, 8, 10, 15, 17), july(1, 3));

    await make({
      title: '平日の仕事', start: '2027-07-01', freq: 'weekly', until: '2027-07-12', summary: '毎週 平日（月〜金）・7月12日まで',
      setup: async () => {
        const all = p.locator('button', { hasText: '平日（月〜金）' });
        assert.ok((await all.boundingBox()).height >= 44);
        await all.click();
        assert.equal(await all.getAttribute('aria-pressed'), 'true');
        assert.deepEqual(await p.locator('.dow-btn.on').allInnerTexts(), ['月', '火', '水', '木', '金']);
      },
    });
    await check('平日の仕事', '2027-07-01', july(1, 2, 5, 6, 7, 8, 9, 12), july(1, 2));

    // 土曜を開始日にして平日を選ぶと、次の月曜から
    await make({ title: '土曜から平日', start: '2027-07-03', freq: 'weekly', until: '2027-07-07', setup: () => p.locator('button', { hasText: '平日（月〜金）' }).click() });
    await check('土曜から平日', '2027-07-05', july(5, 6, 7), july(5, 6));

    await make({
      title: '隔週の当番', start: '2027-07-01', freq: 'weekly', until: '2027-07-31', summary: '2週ごと（隔週） 月・木曜日・7月31日まで',
      setup: async () => { await dow(p, 1).click(); await p.locator('select[aria-label="間隔"]').selectOption('2'); },
    });
    await check('隔週の当番', '2027-07-01', july(1, 12, 15, 26, 29), july(1));

    await make({ title: '月末の締め', start: '2027-07-31', freq: 'monthly', until: '2027-10-31' });
    assert.deepEqual(await storeDates(p, '月末の締め', '2027-07-01', '2027-12-31'), ['2027-07-31', '2027-08-31', '2027-09-30', '2027-10-31']);
    await check('月末の締め', '2027-09-01', ['2027-09-30'], ['2027-09-30']);

    await make({ title: '第2木曜の会', start: '2027-07-08', freq: 'monthly', until: '2027-09-30', setup: () => p.locator('select[aria-label="毎月の繰り返し方"]').selectOption('nth'), summary: '毎月 第2木曜日・9月30日まで' });
    assert.deepEqual(await storeDates(p, '第2木曜の会', '2027-07-01', '2027-12-31'), ['2027-07-08', '2027-08-12', '2027-09-09']);
    await check('第2木曜の会', '2027-08-01', ['2027-08-12'], ['2027-08-12']);

    await make({ title: '最後の木曜の会', start: '2027-07-29', freq: 'monthly', until: '2027-09-30', setup: () => p.locator('select[aria-label="毎月の繰り返し方"]').selectOption('last'), summary: '毎月 最後の木曜日・9月30日まで' });
    assert.deepEqual(await storeDates(p, '最後の木曜の会', '2027-07-01', '2027-12-31'), ['2027-07-29', '2027-08-26', '2027-09-30']);
    await check('最後の木曜の会', '2027-08-01', ['2027-08-26'], ['2027-08-26']);

    // 月の最後でない木曜から「最後の木曜日」を選んだら、その月の最後の木曜から（詳細の日時も同じ日）
    await make({ title: '途中から最後の木曜', start: '2027-07-01', freq: 'monthly', until: '2027-08-31', setup: () => p.locator('select[aria-label="毎月の繰り返し方"]').selectOption('last') });
    assert.match(await p.locator('.detail-dl').innerText(), /7月29日/);
    await check('途中から最後の木曜', '2027-07-01', july(29), july(29));

    await make({ title: '毎年の記念日', start: '2027-07-01', freq: 'yearly', until: '2029-12-31', summary: '毎年7月1日・2029年12月31日まで' });
    assert.deepEqual(await storeDates(p, '毎年の記念日', '2027-01-01', '2030-12-31'), ['2027-07-01', '2028-07-01', '2029-07-01']);
    await check('毎年の記念日', '2028-07-01', ['2028-07-01'], ['2028-07-01']);
  });

  await t('1.0.11 繰り返し: 開始日より前の終了日は保存させない（1件も出ない予定ができない）', async () => {
    const p = await freshPage();
    await openNew(p);
    await titleInput(p).fill('終わりが先');
    await p.locator('select[aria-label="繰り返し"]').selectOption('daily');
    await p.locator('.form-stack label.form-field:has(> .kit-row-sub:text-is("終了日（任意）")) input').fill('2027-06-01');
    await save(p);
    await p.waitForSelector('.form-err:visible', { timeout: 5000 });
    assert.match(await p.locator('.form-err').innerText(), /終了日は開始日以降/);
    assert.deepEqual(await p.evaluate(() => window.Store.events('2027-01-01', '2027-12-31')), []);
  });

  await t('1.0.11 繰り返し: この日だけ別の曜日へ直した回から「すべての日」で題を直しても、前の回は消えず曜日も変わらない', async () => {
    const p = await freshPage();
    for (const [title, repeat] of [['曜日あり', { freq: 'weekly', interval: 1, until: '2027-07-31', weekdays: [4] }], ['曜日なし', { freq: 'weekly', interval: 1, until: '2027-07-31' }]]) {
      await p.evaluate(async ([t2, rep]) => {
        const ev = await window.Store.saveEvent({ title: t2, allDay: false, start: '2027-07-01T10:00', end: '2027-07-01T11:00', members: [], reminders: [], repeat: rep });
        await window.Store.saveEvent({ id: ev.id, start: '2027-07-09T10:00', end: '2027-07-09T11:00' }, { occurrence: '2027-07-08' });
      }, [title, repeat]);
      await openEditOf(p, title, '2027-07-09');
      await p.locator('.scope-seg button', { hasText: 'すべての日' }).click();
      await titleInput(p).fill(title + '改');
      await save(p);
      await p.waitForSelector('.detail-title', { timeout: 8000 });
      assert.deepEqual(await storeDates(p, title + '改', '2027-07-01', '2027-07-31'), ['2027-07-01', '2027-07-09', '2027-07-15', '2027-07-22', '2027-07-29'], title);
    }
  });

  // ---- カメラの許可・グループの作り直しの注意 ----
  /** カメラと QR の読み取りをまねる。__cam.mode があればその名前の失敗、空なら映像が出る。__cam.code があれば読み取れる */
  const fakeCamera = () => {
    window.__cam = { mode: 'NotAllowedError', calls: 0, code: '' };
    window.BarcodeDetector = class { async detect() { return window.__cam.code ? [{ rawValue: window.__cam.code }] : []; } };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        window.__cam.calls++;
        if (window.__cam.mode) throw new DOMException('test', window.__cam.mode);
        const cv = document.createElement('canvas');
        cv.width = cv.height = 16;
        setInterval(() => cv.getContext('2d').fillRect(0, 0, 16, 16), 50);
        return cv.captureStream(10);
      },
    });
  };
  const cameraPage = async () => {
    const c = await browser.newContext({ viewport: { width: 375, height: 740 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    await c.addInitScript(fakeCamera);
    const p = await c.newPage();
    p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
    await p.goto(srv.url);
    await p.waitForSelector('.setup-shell', { timeout: 10000 });
    return p;
  };
  const press = (p, text) => p.locator(`button:has-text("${text}")`).first().click({ timeout: 8000 });
  const countOf = (p, text) => p.locator(`button:has-text("${text}")`).count();

  await t('カメラ 加わる側: 許可を断ると許可のし方と「もう一度試す」が出る。申し込みが済むまで「次へ進む」は出ず「戻って選び直す」が出る', async () => {
    const p = await cameraPage();
    await press(p, 'はじめる');
    await p.fill('input.kit-input', 'こども');
    await press(p, '次へ');
    await press(p, '予定表に加わる');
    await p.waitForSelector('button:has-text("カメラを起動する")', { timeout: 5000 });
    assert.equal(await countOf(p, '次へ進む'), 0, '読み取る前は先へ進めない');
    assert.equal(await countOf(p, '戻って選び直す'), 1);
    await press(p, 'カメラを起動する');
    await p.waitForSelector('text=カメラの使用を許可してください', { timeout: 5000 });
    const body = await p.locator('.setup-shell').innerText();
    assert.match(body, /ブラウザー[\s\S]*アプリ[\s\S]*設定/);
    assert.doesNotMatch(body, /読み取れません/, '許可すれば直るので「読み取れない端末」とは言わない');
    const retry = p.locator('button', { hasText: 'もう一度試す' });
    assert.ok((await retry.boundingBox()).height >= 44);
    assert.equal(await countOf(p, '次へ進む'), 0);
    assert.equal(await countOf(p, '戻って選び直す'), 1);
    await retry.click();
    await p.waitForFunction(() => window.__cam.calls === 2, null, { timeout: 5000 });
    // カメラが無いなど、許可のほかの失敗は「使えません」
    await p.evaluate(() => { window.__cam.mode = 'NotFoundError'; });
    await press(p, 'もう一度試す');
    await p.waitForSelector('text=この端末ではカメラ読み取りが使えません', { timeout: 5000 });
    assert.equal(await p.locator('text=カメラの使用を許可してください').count(), 0);
    assert.equal(await countOf(p, '次へ進む'), 0);
    // 許可して読み取れたら確認の数字が出る（カメラと貼り付けの欄は消える・加わり終わるまで先へは進めない）
    await p.evaluate(() => {
      window.__joining = null;
      window.Store.joinWithQr = async () => { window.__joining = 'code'; return { code: '' }; };
      window.Store.syncStatus = async () => ({ state: 'ok', pendingCount: 0, joining: window.__joining, joinCode: window.__joining === 'code' ? '123 456' : null });
      window.Store.cancelJoin = async () => { window.__joining = 'rejected'; return true; };
      window.__cam.mode = '';
      window.__cam.code = 'test-qr';
    });
    await press(p, 'カメラを起動する');
    await p.waitForFunction(() => /123\s*456/.test(document.body.innerText), null, { timeout: 8000 });
    for (const text of ['戻って選び直す', '次へ進む', 'カメラを']) assert.equal(await countOf(p, text), 0, text);
    assert.equal(await p.locator('.camera-frame:visible, input[placeholder="招待コードを貼り付け"]:visible').count(), 0);
    // やめたら、また読み取れる
    await press(p, 'やめる');
    await p.waitForSelector('button:has-text("戻って選び直す")', { timeout: 5000 });
    assert.equal(await countOf(p, '次へ進む'), 0);
    await press(p, '戻って選び直す');
    await p.waitForSelector('button:has-text("新しく作る")', { timeout: 5000 });
  });

  await t('カメラ 入り直し: 許可を断ると許可のし方と「もう一度試す」が出る', async () => {
    const p = await cameraPage();
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await p.locator('button[aria-label="設定"]').first().click();
    await p.locator('button.kit-row', { hasText: 'グループに入り直す' }).first().click();
    await press(p, 'QR を読む');
    await press(p, 'カメラを起動する');
    await p.waitForSelector('text=カメラの使用を許可してください', { timeout: 5000 });
    assert.equal(await countOf(p, 'もう一度試す'), 1);
    await press(p, 'もう一度試す');
    await p.waitForFunction(() => window.__cam.calls === 2, null, { timeout: 5000 });
    await p.waitForSelector('text=カメラの使用を許可してください', { timeout: 5000 });
  });

  await t('グループを作り直す前: ほかのパソコンがある時は、入り直せないので「そのパソコンで作り直して」の注意が出る（なくした端末に選ぶと消える・スマホだけなら出ない）', async () => {
    const p = await freshPage();
    const open = async (others) => {
      await p.evaluate(async (list) => {
        const now = new Date().toISOString();
        const me = (await window.Store.members()).find((m) => m.isMe);
        window.Store.devices = async () => [{ id: 'd0', name: 'パパのパソコン', memberId: me.id, kind: 'pc', isThis: true, lastSeen: now, invitedBy: null, invitedAt: null },
          ...list.map((d, i) => ({ id: 'd' + (i + 1), memberId: me.id, isThis: false, lastSeen: now, invitedBy: null, invitedAt: null, ...d }))];
        await window.Store.saveMember({ ...me }); // 画面に端末の一覧を読み直させる
      }, others);
      await p.waitForTimeout(400);
      await p.locator('button[aria-label="設定"]').first().click();
      await p.locator('button.kit-row', { hasText: 'グループを作り直す' }).first().click();
      await p.waitForSelector('button:has-text("作り直す")', { timeout: 5000 });
    };
    await open([{ name: 'ママのスマホ', kind: 'android' }]);
    assert.equal(await p.locator('.recreate-pc-warning:visible').count(), 0, 'ほかがスマホだけなら出さない');
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    await open([{ name: 'ママのスマホ', kind: 'android' }, { name: '居間のパソコン', kind: 'pc' }]);
    const warn = p.locator('.recreate-pc-warning:visible');
    assert.match(await warn.innerText(), /居間のパソコン[\s\S]*招待コードを貼り付けて入り直します/);
    await p.locator('label.kit-row', { hasText: '居間のパソコン' }).click();
    assert.equal(await p.locator('.recreate-pc-warning:visible').count(), 0, 'なくした端末に選んだパソコンは数えない');
  });

  // ---- 版5への足し（安全の直し）の画面の側 ----
  /** 通知の購読をまねる（本物の中身で招待を使い回すには、宛先が要る） */
  const fakePush = () => {
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
    let sub = null;
    PushManager.prototype.getSubscription = async () => sub;
    PushManager.prototype.subscribe = async (o) => {
      const key = new Uint8Array(o.applicationServerKey).slice().buffer;
      sub = {
        options: { applicationServerKey: key },
        unsubscribe: async () => { sub = null; return true; },
        toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/e2e', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } }),
      };
      return sub;
    };
  };
  const qrOf = async (p) => {
    await p.waitForSelector('.qr-box', { state: 'attached', timeout: 8000 });
    return p.locator('.qr-box').first().getAttribute('data-qr-text');
  };
  const openSettingsRow = async (p, name) => {
    await p.locator('button[aria-label="設定"]').first().click();
    await p.locator('button.kit-row', { hasText: name }).first().click();
  };

  await t('招待の使い回し: 画面を閉じて開き直しても同じ QR（最初の設定・設定の招待）。［QR コードを作り直す］は新しい QR', async () => {
    const c = await browser.newContext({ viewport: { width: 1180, height: 900 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    await c.addInitScript(fakePush);
    const p = await c.newPage();
    p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
    const toCreate = async () => {
      await p.goto(srv.url);
      await p.waitForSelector('.setup-shell', { timeout: 10000 });
      await press(p, 'はじめる');
      await p.fill('input.kit-input', 'パパ');
      await press(p, '次へ');
      await press(p, '新しく作る');
    };
    await toCreate();
    const first = await qrOf(p);
    await toCreate(); // 頁を開き直す
    assert.equal(await qrOf(p), first, '最初の設定は同じ QR');
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await openSettingsRow(p, 'メンバーを招待');
    const a = await qrOf(p);
    assert.equal(a, first, '設定の招待も、申し込みの無い間は同じ QR');
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    await openSettingsRow(p, 'メンバーを招待');
    assert.equal(await qrOf(p), a, '閉じて開き直しても同じ');
    await press(p, 'QR コードを作り直す');
    await p.waitForFunction((old) => { const q = document.querySelector('.qr-box'); return q && q.dataset.qrText !== old; }, a, { timeout: 8000 });
    const b = await qrOf(p);
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    await openSettingsRow(p, 'メンバーを招待');
    assert.equal(await qrOf(p), b, '作り直した後は、新しい方を使い回す');
    // グループを作り直した後の QR の画面も、自分で出す時は使い回しを頼む
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    await p.evaluate(() => {
      window.__inv = [];
      const orig = window.Store.createInvite;
      window.Store.createInvite = (...args) => { window.__inv.push(args); return orig(...args); };
    });
    await openSettingsRow(p, 'グループを作り直す');
    await press(p, '作り直す');
    await p.waitForTimeout(500);
    await press(p, 'もう一度押すと作り直す');
    await qrOf(p);
    assert.deepEqual(await p.evaluate(() => window.__inv), [[{ reuse: true }]]);
  });

  await t('月の選んだ日の枠: 予定の帯・縦線・日付と重ならない（スマホとパソコンの幅・またぐ予定は除く）', async () => {
    const p = await freshPage();
    await p.evaluate(async () => {
      await window.Store.saveEvent({ title: '終日の予定', allDay: true, start: '2027-06-16', end: '2027-06-16', members: [], reminders: [] });
      for (const h of ['09', '19']) await window.Store.saveEvent({ title: '時刻のある予定', allDay: false, start: `2027-06-16T${h}:00`, end: `2027-06-16T${h}:30`, members: [], reminders: [] });
    });
    for (const [width, height] of [[393, 851], [360, 740], [1180, 1000]]) {
      await p.setViewportSize({ width, height });
      await p.goto(srv.url + '?d=2027-06-16');
      await p.waitForSelector('.cal-pane:nth-child(2) .mcell.sel', { timeout: 10000 });
      await p.waitForTimeout(400);
      const r = await p.evaluate(() => {
        const pane = document.querySelectorAll('.cal-pane')[1];
        const c = pane.querySelector('.mcell.sel').getBoundingClientRect();
        const inCell = (x) => { const b = x.getBoundingClientRect(); return b.width > 0 && b.left + b.width / 2 > c.left && b.left + b.width / 2 < c.right && b.top + b.height / 2 > c.top && b.top + b.height / 2 < c.bottom ? b : null; };
        const chips = [...pane.querySelectorAll('.mchip')].map(inCell).filter(Boolean), num = [...pane.querySelectorAll('.day-num')].map(inCell).filter(Boolean);
        return { chips: chips.length, side: Math.min(...[...chips, ...num].flatMap((b) => [b.left - c.left, c.right - b.right])), end: Math.min(...[...chips, ...num].flatMap((b) => [b.top - c.top, c.bottom - b.bottom])) };
      });
      assert.ok(r.chips >= 1, JSON.stringify(r));
      assert.ok(r.side >= 2.5 && r.end >= 1.9, `${width}: 枠は 2px ${JSON.stringify(r)}`);
      await p.screenshot({ path: join(SHOTS, `month-sel-${width}.png`) });
    }
  });

  await t('折り返し: 同期の小窓は F7 の幅で1行に収まる。狭い時と設定の説明は、言葉の途中で折れない・最後の行に数文字だけ残らない', async () => {
    const p = await freshPage();
    const lines = (loc) => loc.evaluate((x) => {
      const out = [], r = document.createRange(), w = document.createTreeWalker(x, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) for (let i = 0; i < n.data.length; i++) { r.setStart(n, i); r.setEnd(n, i + 1); const q = r.getClientRects()[0]; if (!q || !q.width) continue; const l = out.at(-1); if (l && Math.abs(l.y - q.top) < 8) l.t += n.data[i]; else out.push({ y: q.top, t: n.data[i] }); }
      return out.map((l) => l.t.replace(/\u00a0/g, ' ').trim());
    });
    await p.addInitScript(() => { // 本物の状態の代わりに「つながっている・たった今受けた」を返す
      let store;
      Object.defineProperty(window, 'Store', { configurable: true, get: () => store, set: (v) => {
        const on = v.on;
        v.syncStatus = async () => ({ state: 'ok', pendingCount: 0, joining: null, lastReceivedAt: new Date().toISOString() });
        v.on = (type, cb) => (type === 'sync' ? () => {} : on(type, cb));
        store = v;
      } });
    });
    await p.setViewportSize({ width: 393, height: 851 });
    await p.reload();
    await p.waitForSelector('.sync-lamp-btn', { timeout: 10000 });
    await p.locator('.sync-lamp-btn').click();
    await p.waitForFunction(() => /たった今/.test(document.querySelector('.sync-pop-msg')?.innerText || ''), null, { timeout: 6000 });
    assert.deepEqual(await lines(p.locator('.sync-pop-msg')), ['メンバーとつながっています（最終受信 たった今）']);
    const b = await p.locator('.sync-popover').boundingBox();
    assert.ok(b.x >= 8 && b.x + b.width <= 385, JSON.stringify(b));
    await p.setViewportSize({ width: 320, height: 700 });
    await p.waitForTimeout(200);
    assert.deepEqual(await lines(p.locator('.sync-pop-msg')), ['メンバーとつながっています', '（最終受信 たった今）']);
    await p.keyboard.press('Escape');
    await p.setViewportSize({ width: 393, height: 851 });
    await p.locator('button[aria-label="設定"]').first().click();
    await p.waitForSelector('.kit-row-sub', { timeout: 5000 });
    for (const x of await p.locator('.kit-row-sub:visible').all()) { const l = await lines(x); if (l.length > 1) assert.ok(l.at(-1).length > 3, l.join(' / ')); }
  });

  await t('接続のランプ: 送る・受けるが続く間は黄色のまま動かず、落ち着いてから結果の色になる。注意（赤）はすぐ出る', async () => {
    const c = await browser.newContext({ viewport: { width: 1180, height: 820 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    await c.addInitScript(() => { // 同期の知らせ（sync）を手で起こせるように、受け口を控える
      let store;
      const cbs = [];
      window.__emitSync = (x) => cbs.forEach((cb) => cb(x));
      Object.defineProperty(window, 'Store', { configurable: true, get: () => store, set: (v) => {
        const on = v.on;
        v.on = (type, cb) => { if (type === 'sync') { cbs.push(cb); return () => {}; } return on(type, cb); };
        store = v;
      } });
    });
    const p = await c.newPage();
    p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
    await p.goto(srv.url);
    await p.waitForSelector('.setup-shell', { timeout: 10000 });
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await p.evaluate(() => {
      window.__tones = [];
      const btn = document.querySelector('.sync-lamp-btn');
      new MutationObserver(() => { const v = btn.dataset.syncTone; if (window.__tones.at(-1) !== v) window.__tones.push(v); }).observe(btn, { attributes: true });
      window.__st = { state: 'ok', pendingCount: 0, joining: null, lastReceivedAt: new Date().toISOString() };
      window.Store.syncStatus = async () => window.__st;
    });
    const set = (patch) => p.evaluate(async (x) => { Object.assign(window.__st, x); window.__emitSync(window.__st); }, patch);
    for (let i = 0; i < 6; i++) { await set({ state: 'sending' }); await p.waitForTimeout(150); await set({ state: i % 2 ? 'offline' : 'ok' }); await p.waitForTimeout(250); }
    await set({ state: 'ok' });
    assert.equal((await p.evaluate(() => window.__tones)).filter((x) => x !== 'sending').length <= 1, true, '途中で色が替わらない');
    assert.equal(await p.evaluate(() => document.querySelector('.sync-lamp-btn').dataset.syncTone), 'sending');
    await p.waitForFunction(() => document.querySelector('.sync-lamp-btn').dataset.syncTone === 'ok', null, { timeout: 5000 });
    await set({ state: 'sending' });
    await set({ state: 'ok', familyClosed: { byName: 'ママ', at: new Date().toISOString() } });
    await p.waitForFunction(() => document.querySelector('.sync-lamp-btn').dataset.syncTone === 'warn', null, { timeout: 1000 });
    // 外された・入り直しをやめた（期限切れ）端末にも、同じ帯で［入り直す］を出す
    for (const [patch, re] of [[{ familyClosed: null, removedSelf: true }, /グループから外されました/], [{ removedSelf: false, joining: 'expired' }, /グループに入っていません/], [{ joining: 'rejected' }, /グループに入っていません/]]) {
      await set(patch);
      await p.waitForFunction((r) => new RegExp(r).test(document.querySelector('.closed-banner:not([hidden])')?.innerText || ''), re.source, { timeout: 3000 });
    }
    await set({ joining: null });
    await p.waitForSelector('.closed-banner', { state: 'hidden', timeout: 3000 });
  });

  await t('断りの文（加わる側）: 訳ごとに分かれる。QR が作り直された・外した端末の時は「招いた人が断った」と言わない', async () => {
    const want = [
      [null, /招いた人が参加を断りました/],
      ['code', /確認の数字が3回合わなかった/],
      ['cancel', /参加をやめました/],
      ['commit', /正しい招待ではないかもしれません/],
      ['replaced', /この QR コードは使えなくなりました。新しい QR コードを読み取ってください/],
      ['removed', /前にグループから外されています。QR コードをもう一度読み取ると加われます/],
    ];
    const stub = (p, reason) => p.evaluate((r) => {
      window.Store.syncStatus = async () => ({ state: 'ok', pendingCount: 0, joining: 'rejected', joinReason: r });
    }, reason);
    const p = await cameraPage();
    await press(p, 'はじめる');
    await p.fill('input.kit-input', 'こども');
    await press(p, '次へ');
    for (const [reason, re] of want) {
      await stub(p, reason);
      await press(p, '予定表に加わる');
      await p.waitForSelector('.join-status-host .join-warn-card', { timeout: 5000 });
      const text = await p.locator('.join-status-host').innerText();
      assert.match(text, re, String(reason));
      if (reason) assert.doesNotMatch(text, /断/);
      await press(p, '戻って選び直す');
    }
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await stub(p, 'replaced');
    await openSettingsRow(p, 'グループに入り直す');
    await p.waitForSelector('.join-status-host .join-warn-card', { timeout: 5000 });
    assert.match(await p.locator('.join-status-host').innerText(), want.find(([r]) => r === 'replaced')[1]);
  });

  await t('受け付けなかった申し込み（招く側）: 短い案内と次にする事が出る（設定の招待・最初の設定）。無ければ出ない', async () => {
    const stub = (p, why) => p.evaluate((w) => {
      window.__why = w;
      if (window.__stubbed) return;
      window.__stubbed = true;
      const orig = window.Store.syncStatus;
      window.Store.syncStatus = async () => ({ ...(await orig()), joinRefused: window.__why });
    }, why);
    const next = /「?［?QR コードを作り直す］?」?を押して、相手の端末でもう一度読み取ってもらってください/;
    const p = await freshPage();
    for (const [why, re] of [[null, null], ['removed', /前にグループから外した端末のため、参加の申し込みを受け付けませんでした/], ['clash', /^参加の申し込みを受け付けませんでした/]]) {
      await stub(p, why);
      await openSettingsRow(p, 'メンバーを招待');
      await qrOf(p);
      await p.waitForTimeout(200);
      const card = p.locator('.join-refused-card');
      if (!why) assert.equal(await card.count(), 0);
      else {
        assert.match((await card.innerText()).trim(), re);
        assert.match(await card.innerText(), next);
        assert.doesNotMatch(await card.innerText(), /ID|鍵|署名/);
      }
      await p.keyboard.press('Escape');
      await p.keyboard.press('Escape');
    }
    const q = await cameraPage();
    await press(q, 'はじめる');
    await q.fill('input.kit-input', 'パパ');
    await press(q, '次へ');
    await stub(q, 'clash');
    await press(q, '新しく作る');
    await q.waitForSelector('.join-refused-card', { timeout: 8000 });
    assert.match(await q.locator('.join-refused-card').innerText(), next);
  });

  await t('読み込み: 長すぎる題かメモを短くした予定があれば件数を出す。無ければ出さない（見本の Store も同じ戻り値）', async () => {
    const p = await freshPage();
    const file = (title) => ({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ members: [], events: [
      { id: 'pi5-' + title.length, title, allDay: true, start: '2027-06-01', end: '2027-06-01', members: [], reminders: [] }] })) });
    const importOnce = async (title) => {
      await openSettingsRow(p, 'ファイルから読み込む');
      await p.locator('input[type="file"]').setInputFiles(file(title));
      await p.locator('.import-confirm button', { hasText: '上書きする' }).click();
      await p.waitForSelector('text=予定を読み込みました', { timeout: 8000 });
      await p.waitForTimeout(300);
      const n = await p.locator('.import-clipped:visible').allInnerTexts();
      await p.keyboard.press('Escape');
      return n;
    };
    assert.deepEqual(await importOnce('短い題'), []);
    assert.deepEqual(await importOnce('長'.repeat(10001)), ['長すぎる文字を短くした予定が 1 件あります']);
    if (!existsSync(join(HERE, '..', 'web', 'mock.html'))) return;   // 見本の頁は公開の写しには載らない
    await p.goto(srv.url + 'mock.html');
    await p.waitForFunction(() => window.Store && window.Store.__isMock, null, { timeout: 8000 });
    const res = await p.evaluate(() => Promise.all(['短い', '長'.repeat(10001)].map((title) => window.Store.importFile(new Blob([JSON.stringify({ events: [
      { id: 'a', title, allDay: true, start: '2027-06-01', end: '2027-06-01', members: [], reminders: [] }] })])))));
    assert.deepEqual(res, [{ clipped: 0 }, { clipped: 1 }]);
  });

  await t('読み込み: 確認が出るまで何も変えない。キャンセルなら読み込まず、「上書きする」で読み込む', async () => {
    const p = await freshPage();
    const file = { name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ members: [], events: [
      { id: 'pi5-confirm', title: '読み込む予定', allDay: true, start: '2027-06-01', end: '2027-06-01', members: [], reminders: [] }] })) };
    const count = () => p.evaluate(async () => (await window.Store.events('2027-06-01', '2027-06-01')).length);
    const pick = () => p.locator('input[type="file"]').setInputFiles(file);
    await openSettingsRow(p, 'ファイルから読み込む');
    await pick();
    await p.waitForSelector('.import-confirm', { timeout: 5000 });
    assert.match(await p.locator('.import-confirm').innerText(), /このファイルの内容で予定を上書きします。家族があとから変えた予定も、ファイルの内容に戻ります。/);
    await p.screenshot({ path: join(SHOTS, 'import-confirm.png') });
    await p.waitForTimeout(300);
    assert.equal(await count(), 0, '確認の前は読み込まない');
    await p.locator('.import-confirm button', { hasText: 'キャンセル' }).click();
    await p.waitForSelector('.import-confirm', { state: 'hidden', timeout: 5000 });
    await p.waitForTimeout(300);
    assert.equal(await count(), 0, 'やめたら読み込まない');
    await pick(); // 同じファイルを選び直しても確認が出る
    await p.locator('.import-confirm button', { hasText: '上書きする' }).click();
    await p.waitForSelector('text=予定を読み込みました', { timeout: 8000 });
    assert.equal(await count(), 1);
    assert.equal(await p.locator('.import-confirm:visible').count(), 0);
  });

  /** 「＋ 予定を追加」で開く入力の、始めの開始日（開いて閉じる） */
  const addDate = async (p) => {
    await p.locator('button', { hasText: '予定を追加' }).first().click();
    await p.waitForSelector('.form-stack', { timeout: 8000 });
    const v = await startDateInput(p).inputValue();
    await p.keyboard.press('Escape');
    await p.waitForSelector('.form-stack', { state: 'hidden', timeout: 5000 });
    return v;
  };

  await t('日をまたぐ: 画面に戻った時、選んだ日が前の「今日」なら新しい今日へ移す。自分で選んだ日は動かさない', async () => {
    const p = await freshPage('2027-06-30T23:50:00+09:00');
    const wake = async (at) => {
      await p.context().clock.setFixedTime(new Date(at));
      await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await p.waitForTimeout(500);
    };
    assert.equal(await addDate(p), '2027-06-30');
    await wake('2027-07-01T06:00:00+09:00');
    assert.equal(await addDate(p), '2027-07-01');
    assert.equal(await p.locator('.cal-pane').nth(1).locator('.mcell.sel[data-date="2027-07-01"]').count(), 1, '表示している月も新しい今日の月');
    await gotoDay(p, '2027-07-10');
    await wake('2027-07-02T06:00:00+09:00');
    assert.equal(await addDate(p), '2027-07-10');
  });

  await t('日をまたぐ: 開いたままでも、1分ごとの確かめで新しい今日へ移す', async () => {
    const c = await browser.newContext({ viewport: { width: 1180, height: 1000 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    await c.clock.install({ time: new Date('2027-06-15T23:58:00+09:00') });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    await p.goto(srv.url);
    await p.waitForSelector('.setup-shell', { timeout: 10000 });
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    assert.equal(await addDate(p), '2027-06-15');
    await p.clock.runFor(3 * 60 * 1000);
    await p.waitForTimeout(500);
    assert.equal(await addDate(p), '2027-06-16');
  });

  await t('書きかけの控え: 開き直すと続きから書ける・保存か破棄で消える・別の予定を開いて閉じただけでは消えない', async () => {
    const p = await freshPage();
    const has = () => p.evaluate(() => !!localStorage.getItem('tsunagu.draft'));
    const banner = p.locator('.draft-banner');
    const reopen = async () => { await p.reload(); await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 }); };
    await openNew(p);
    await p.waitForTimeout(400);
    assert.equal(await has(), false, '何も書いていなければ控えない');
    await titleInput(p).fill('歯医者');
    await p.locator('.form-stack textarea').fill('診察券');
    await startDateInput(p).fill('2027-06-20');
    await p.waitForTimeout(500);
    await reopen();
    await banner.waitFor({ timeout: 5000 });
    assert.match(await banner.innerText(), /書きかけの予定があります: 歯医者/);
    await p.screenshot({ path: join(SHOTS, 'draft-banner.png') });
    await openNew(p); // 別の予定を開いて、何も書かずに閉じる
    await p.keyboard.press('Escape');
    assert.equal(await has(), true);
    await banner.locator('button', { hasText: '続きを書く' }).click();
    await p.waitForSelector('.form-stack', { timeout: 5000 });
    assert.equal(await titleInput(p).inputValue(), '歯医者');
    assert.equal(await p.locator('.form-stack textarea').inputValue(), '診察券');
    assert.equal(await startDateInput(p).inputValue(), '2027-06-20');
    assert.equal(await banner.isVisible(), false);
    await save(p);
    await p.waitForSelector('.detail-title', { timeout: 8000 });
    await p.waitForTimeout(500);
    assert.equal(await has(), false, '保存したら消える');
    assert.deepEqual(await p.evaluate(async () => (await window.Store.events('2027-06-20', '2027-06-20')).map((e) => [e.title, e.memo])), [['歯医者', '診察券']]);

    // 直しかけ: 同じ予定の直しとして続く（2件にならない）
    await p.locator('.side-panel button', { hasText: '編集' }).first().click();
    await titleInput(p).fill('歯医者（午後）');
    await p.waitForTimeout(500);
    // その間に、ほかの人が別の日へ動かした
    await p.evaluate(async () => { const e = (await window.Store.events('2027-06-20', '2027-06-20'))[0]; await window.Store.saveEvent({ ...e, start: e.start.replace('06-20', '07-15'), end: e.end.replace(/2027-06-2\d/, '2027-07-15') }); });
    await reopen();
    // 予定を読めない時は、控えも帯も残る
    await p.evaluate(() => { window.__ev = window.Store.events; window.Store.events = async () => { throw new Error('x'); }; });
    await banner.locator('button', { hasText: '続きを書く' }).click();
    await p.waitForSelector('text=予定を読み込めませんでした', { timeout: 5000 });
    assert.equal(await banner.isVisible(), true);
    assert.equal(await has(), true);
    await p.evaluate(() => { window.Store.events = window.__ev; });
    await banner.locator('button', { hasText: '続きを書く' }).click();
    await p.waitForSelector('.form-stack', { timeout: 5000 });
    assert.equal(await p.locator('.side-panel .panel-title').innerText(), '予定を編集');
    await save(p);
    await p.waitForSelector('.detail-title', { timeout: 8000 });
    assert.deepEqual(await p.evaluate(async () => (await window.Store.events('2027-06-01', '2027-07-31')).map((e) => [e.date, e.title])), [['2027-06-20', '歯医者（午後）']], '1件のまま・書いた方の日付');

    // 破棄: 確認の「破棄する」・上の帯の「破棄する」
    await openNew(p);
    await titleInput(p).fill('やめる');
    await p.waitForTimeout(500);
    assert.equal(await has(), true);
    await p.keyboard.press('Escape');
    await p.locator('.discard-confirm button', { hasText: '破棄する' }).click();
    await p.waitForTimeout(500);
    assert.equal(await has(), false);
    await openNew(p);
    await titleInput(p).fill('やめる2');
    await p.waitForTimeout(500);
    await reopen();
    await banner.locator('button', { hasText: '破棄する' }).click();
    assert.equal(await has(), false);
    assert.equal(await banner.isVisible(), false);
    // 7 日より古い控えは出さない
    await p.evaluate(() => localStorage.setItem('tsunagu.draft', JSON.stringify({ v: 1, at: Date.now() - 8 * 86400000, event: null, form: { title: '古い' } })));
    await reopen();
    assert.equal(await banner.isVisible(), false);
  });

  await t('戻る: 書いた内容がある予定の入力は、端末の戻る・✕・Esc で確認を出す。履歴の段はずれない', async () => {
    const p = await freshPage();
    const layer = () => p.evaluate(() => (history.state && history.state.tsunaguLayer) || 0);
    const card = p.locator('.discard-confirm');
    const form = p.locator('.form-stack');
    const openNew = async () => { await p.locator('button', { hasText: '予定を追加' }).first().click(); await form.waitFor({ timeout: 8000 }); };
    const back = async () => { await p.goBack(); await p.waitForTimeout(250); };
    const closed = async () => { await form.waitFor({ state: 'hidden', timeout: 5000 }); await p.waitForTimeout(250); assert.equal(await layer(), 0, '履歴は元の段'); };

    await openNew();
    await back();
    await closed(); // 何も書いていなければすぐ閉じる

    await openNew();
    await titleInput(p).fill('歯医者');
    assert.equal(await layer(), 2, '書き始めたら、確認を出すための戻る1回分を先に積む');
    // Chrome は触らずに積んだ段を「戻る」で飛ばす（アプリごと閉じる）＝戻った時には積まない
    await p.evaluate(() => { window.__pushes = 0; const o = history.pushState.bind(history); history.pushState = (...x) => { window.__pushes++; return o(...x); }; });
    await back();
    await card.waitFor({ timeout: 5000 });
    assert.match(await card.innerText(), /保存していない内容があります/);
    assert.equal(await titleInput(p).inputValue(), '歯医者');
    assert.equal(await layer(), 1);
    await p.screenshot({ path: join(SHOTS, 'discard-confirm.png') });
    await back(); // 確認が出ている時の戻るは、確認を消すだけ
    assert.equal(await card.count(), 0);
    assert.equal(await form.isVisible(), true);
    assert.equal(await titleInput(p).inputValue(), '歯医者');
    assert.equal(await p.evaluate(() => window.__pushes), 0, '触っていない間は段を積まない');
    await p.locator('.side-panel .panel-title').click();
    assert.equal(await layer(), 1, '触ったら積み直す');
    for (const press of [() => p.locator('.panel-close').click(), () => p.keyboard.press('Escape'), back]) {
      await press();
      await card.waitFor({ timeout: 5000 });
      await p.keyboard.press('Escape'); // 確認が出ている時の Esc も、確認を消すだけ
      await card.waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await titleInput(p).inputValue(), '歯医者');
      await p.locator('.side-panel .panel-title').click();
      await press();
      await card.waitFor({ timeout: 5000 });
      await p.locator('.panel-close').click(); // ✕ も同じ
      await card.waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await form.isVisible(), true);
      await p.locator('.side-panel .panel-title').click();
      await press();
      await card.waitFor({ timeout: 5000 });
      await card.locator('button', { hasText: '編集に戻る' }).click();
      assert.equal(await card.count(), 0);
      assert.ok(await layer() >= 1, '次の戻るでも確認が出る');
    }
    await back();
    await card.locator('button', { hasText: '破棄する' }).click();
    await closed();
    assert.equal(await p.evaluate(async () => (await window.Store.events('2027-06-15', '2027-06-15')).length), 0);

    await openNew(); // 捨てた後も、戻る1回で閉じる
    await back();
    await closed();

    await openNew(); // 保存した後の詳細は、戻る1回で閉じる
    await titleInput(p).fill('面談');
    await save(p);
    await p.waitForSelector('.detail-title', { timeout: 8000 });
    await back();
    await p.waitForSelector('.detail-title', { state: 'hidden', timeout: 5000 });
    assert.equal(await card.count(), 0);
    await p.waitForTimeout(250);
    assert.equal(await layer(), 0);
    assert.equal(p.url().startsWith(srv.url), true, '頁から出ていない');
  });

  /** maxLength を越えた名前を欄へ入れる（受け取った長い名前などで越える時のまね） */
  const setLong = (locator) => locator.evaluate((x) => { x.value = '名'.repeat(101); x.dispatchEvent(new Event('input', { bubbles: true })); });

  await t('名前の欄: 加わる時に新しい人として入る欄も 100 字まで', async () => {
    const p = await cameraPage();
    await press(p, 'はじめる');
    await p.fill('input.kit-input', 'こども');
    await press(p, '次へ');
    await p.evaluate(() => {
      window.__cam.mode = '';
      window.__cam.code = 'test-qr';
      window.Store.joinWithQr = async () => ({ code: '123 456' });
      window.Store.syncStatus = async () => ({ state: 'ok', pendingCount: 0, joining: null });
      window.Store.members = async () => [{ id: 'm1', name: 'こども', color: '#2f6db5', isMe: true }, { id: 'm2', name: 'ママ', color: '#b4472f', isMe: false }];
    });
    await press(p, '予定表に加わる');
    await press(p, 'カメラを起動する');
    await p.locator('button.owner-option', { hasText: '新しい人として入る' }).click();
    assert.equal(await p.locator('.pick-self-stack input[type="text"]').getAttribute('maxlength'), '100');
  });

  await t('断った後: 使えなくなった QR は消えて「この QR コードは使えなくなりました」と作り直しが出る（設定の招待・最初の設定・作り直した後の画面）', async () => {
    const stub = (p) => p.evaluate(() => {
      window.__req = [];
      window.Store.pendingJoins = async () => window.__req;
      window.Store.rejectJoin = async () => { window.__req = []; return true; };
    });
    // 申し込みの知らせ（join）を手で起こせるように、受け口を控える
    const hook = () => {
      let store;
      Object.defineProperty(window, 'Store', {
        configurable: true,
        get: () => store,
        set: (v) => {
          const on = v.on;
          window.__joinCbs = [];
          v.on = (type, cb) => { if (type === 'join') window.__joinCbs.push(cb); return on(type, cb); };
          store = v;
        },
      });
    };
    const open = async () => {
      const c = await browser.newContext({ viewport: { width: 1180, height: 900 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
      contexts.push(c);
      await c.addInitScript(hook);
      const p = await c.newPage();
      p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
      await p.goto(srv.url);
      await p.waitForSelector('.setup-shell', { timeout: 10000 });
      return p;
    };
    const p = await open();
    await stub(p);
    const arrive = (pg) => pg.evaluate(() => {
      window.__req = [{ id: 'r1', deviceName: 'スマホ', left: 3, at: new Date().toISOString() }];
      window.__joinCbs.forEach((cb) => cb({}));
    });
    const reject = async (pg, where) => {
      await qrOf(pg);
      await arrive(pg);
      await press(pg, '断る');
      await pg.waitForSelector('text=この QR コードは使えなくなりました', { timeout: 8000 });
      assert.equal(await pg.locator('.qr-box').count(), 0, where + ': QR が残っている');
      assert.equal(await countOf(pg, 'QR コードを作り直す'), 1, where);
      assert.equal(await pg.locator('text=メンバーの読み取りを待っています').count(), 0, where);
      await press(pg, 'QR コードを作り直す');
      await qrOf(pg);
      assert.equal(await pg.locator('text=この QR コードは使えなくなりました').count(), 0, where);
    };
    await press(p, 'はじめる');
    await p.fill('input.kit-input', 'パパ');
    await press(p, '次へ');
    await press(p, '新しく作る');
    await reject(p, '最初の設定');
    const q = await open();
    await q.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await q.reload();
    await q.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await stub(q);
    await openSettingsRow(q, 'メンバーを招待');
    await reject(q, '設定の招待');
    await q.keyboard.press('Escape');
    await q.keyboard.press('Escape');
    await openSettingsRow(q, 'グループを作り直す');
    await press(q, '作り直す');
    await q.waitForTimeout(500);
    await press(q, 'もう一度押すと作り直す');
    await reject(q, '作り直した後の画面');
  });

  await t('長すぎる保存: タイトル・メモ・繰り返しの1回の長さ・メンバーの名前は、理由がそのまま画面に出る', async () => {
    const p = await freshPage();
    const failWith = async (re) => {
      await save(p);
      await p.waitForSelector('.form-err:visible', { timeout: 5000 });
      assert.match(await p.locator('.form-err:visible').first().innerText(), re);
    };
    await openNew(p);
    await titleInput(p).fill('あ'.repeat(1001));
    await failWith(/^タイトルは1000文字までです$/);
    await titleInput(p).fill('題');
    await p.locator('.form-stack textarea').fill('め'.repeat(20001));
    await failWith(/^メモは20000文字までです$/);
    await p.locator('.form-stack textarea').fill('');
    await field(p, '終了').locator('input[type="date"]').fill('2027-06-25');
    await p.locator('select[aria-label="繰り返し"]').selectOption('daily');
    await failWith(/^この繰り返しでは、1回の予定の長さは7日までです$/);
    await p.keyboard.press('Escape');
    await p.locator('.discard-confirm button', { hasText: '破棄する' }).click();
    assert.deepEqual(await p.evaluate(() => window.Store.events('2027-06-01', '2027-07-31')), []);

    await openSettingsRow(p, 'メンバーと端末');
    await p.locator('button.kit-row', { hasText: 'メンバーを追加' }).click();
    const nameInput = p.locator('.kit-set-wrap input[type="text"]');
    assert.equal(await nameInput.getAttribute('maxlength'), '100');
    await setLong(nameInput);
    await p.locator('.kit-set-wrap button', { hasText: '保存' }).click();
    await p.waitForSelector('.form-err:visible', { timeout: 5000 });
    assert.equal((await p.locator('.form-err:visible').first().innerText()).trim(), '名前は100文字までです');
    assert.equal((await p.evaluate(() => window.Store.members())).length, 1);

    const q = await cameraPage();
    await press(q, 'はじめる');
    assert.equal(await q.locator('input.kit-input').getAttribute('maxlength'), '100');
    await setLong(q.locator('input.kit-input'));
    await press(q, '次へ');
    await q.waitForSelector('.form-err:visible', { timeout: 5000 });
    assert.equal((await q.locator('.form-err:visible').innerText()).trim(), '名前は100文字までです');
  });

  // ---- 起動の絵（アイコンの次に予定の画面が見えるまで、頁の空の地を見せない） ----
  const splashPage = async ({ block, delay, viewport = { width: 375, height: 740 }, reducedMotion, setup = false } = {}) => {
    const c = await browser.newContext({
      viewport, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', reducedMotion: reducedMotion ? 'reduce' : 'no-preference', hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
    });
    contexts.push(c);
    const p = await c.newPage();
    p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
    if (setup) {
      await p.goto(srv.url);
      await p.waitForSelector('.setup-shell', { timeout: 10000 });
      await p.evaluate(async () => { await window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }); await window.Store.setSettings({ theme: 'sumi' }); });
    }
    if (block) await p.route(block, (route) => route.abort());
    let release = null;
    if (delay) {
      const gate = new Promise((r) => { release = r; });
      await p.route(delay, async (route) => { await gate; await route.continue().catch(() => {}); });
    }
    await p.goto(srv.url, { waitUntil: 'commit' });
    return { p, release };
  };
  const splashState = (p) => p.evaluate(() => {
    const s = document.getElementById('splash');
    if (!s) return null;
    const cs = getComputedStyle(s), svg = s.querySelector('svg').getBoundingClientRect();
    return {
      shown: cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0,
      bg: cs.backgroundColor, events: cs.pointerEvents, hidden: s.getAttribute('aria-hidden'), inApp: !!s.closest('#app'), transition: cs.transitionDuration,
      w: svg.width, h: svg.height, dx: svg.left + svg.width / 2 - window.innerWidth / 2, dy: svg.top + svg.height / 2 - window.innerHeight / 2,
      full: s.getBoundingClientRect().width === window.innerWidth && s.getBoundingClientRect().height === window.innerHeight,
    };
  });
  const gone = (p, timeout) => p.waitForFunction(() => !document.getElementById('splash'), null, { timeout });

  await t('起動の絵: 画面が描けるまで和紙色の地の真ん中（13px 上）に 288px のアイコン。暗いテーマでも同じ色で、描き終えたら消える。押すのは塞がない', async () => {
    const { p, release } = await splashPage({ delay: '**/sync/page.js', setup: true });
    await p.waitForSelector('#splash svg', { state: 'attached', timeout: 8000 });
    await p.waitForTimeout(300);
    const s = await splashState(p);
    assert.equal(s.shown, true);
    assert.equal(s.bg, 'rgb(243, 239, 231)');
    assert.deepEqual([s.w, s.h, Math.round(s.dx), Math.round(s.dy), s.full], [288, 288, 0, -13, true]);
    assert.deepEqual([s.events, s.hidden, s.inApp], ['none', 'true', false]);
    release();
    await p.waitForSelector('.add-fab', { timeout: 8000 });
    await gone(p, 2000);
    assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'sumi');
    await p.locator('.add-fab').click();
    await p.waitForSelector('.form-stack', { timeout: 5000 });
  });

  await t('起動の絵: 最初の設定の画面でも消える。動きを減らす設定の時はフェードしない', async () => {
    const { p } = await splashPage();
    await p.waitForSelector('.setup-shell', { timeout: 8000 });
    await gone(p, 2000);
    await p.locator('button:has-text("はじめる")').click();
    const slow = await splashPage({ delay: '**/sync/page.js', reducedMotion: true });
    await slow.p.waitForSelector('#splash svg', { state: 'attached', timeout: 8000 });
    await slow.p.waitForTimeout(200);
    assert.equal((await splashState(slow.p)).transition, '0s');
    slow.release();
    await gone(slow.p, 8000);
  });

  await t('起動の絵: 読み込みに失敗した時はすぐ消える（中身の読み込み口が無い）', async () => {
    const { p } = await splashPage({ block: '**/store.js' });
    await p.waitForSelector('.boot-error-shell', { timeout: 8000 });
    await gone(p, 2000);
  });

  await t('起動の絵: 画面の台本が読めない・中身が返って来ない時も、長くて5秒で見えなくなる', async () => {
    for (const opt of [{ block: '**/ui/app.js' }, { delay: '**/sync/page.js' }]) {
      const { p, release } = await splashPage(opt);
      await p.waitForSelector('#splash svg', { state: 'attached', timeout: 8000 });
      await p.waitForTimeout(3000);
      assert.equal((await splashState(p)).shown, true, '3秒ではまだ出ている');
      await p.waitForTimeout(2600);
      const s = await splashState(p);
      assert.equal(!s || !s.shown, true, JSON.stringify(opt));
      if (release) release();
    }
  });

  // ---- 1.0.17 自動バックアップ（Android アプリの橋） ----
  const attachBackupBridge = (p, { oldApp = false, state = null } = {}) => p.evaluate(({ oldApp: old, state: init }) => {
    const ch = new MessageChannel();
    const b = {
      ch,
      state: init ? { on: false, name: '', at: 0, failedAt: 0, busy: false, ...init } : null,
      chunks: [],
      completed: [],
      cur: null,
      msgs: [],
      keySeq: 0,
    };
    window.__bk = b;
    ch.port1.onmessage = (e) => {
      const m = JSON.parse(e.data);
      b.msgs.push(m);
      if (m.type === 'widget' || m.type === 'alarms') {
        ch.port1.postMessage(JSON.stringify({ type: m.type + '-ok' }));
        return;
      }
      if (old) return; // 古いアプリは backup 系を知らない（何も返さない）
      if (m.type === 'backup-state' && b.state) {
        ch.port1.postMessage(JSON.stringify({ type: 'backup-state', ...b.state }));
      } else if (m.type === 'backup-key') {
        const key = String(++b.keySeq).padStart(32, 'a');
        ch.port1.postMessage(JSON.stringify({ type: 'backup-key', key }));
      } else if (m.type === 'backup-off') {
        b.state = { on: false, name: '', at: 0, failedAt: 0, busy: false };
        ch.port1.postMessage(JSON.stringify({ type: 'backup-state', ...b.state }));
      } else if (m.type === 'backup') {
        b.chunks.push({ id: m.id, i: m.i, n: m.n, len: m.data.length, auto: m.auto, hash: m.hash });
        if (m.i === 0) b.cur = { id: m.id, n: m.n, parts: [] };
        if (b.cur && b.cur.id === m.id && b.cur.parts.length === m.i) {
          b.cur.parts.push(m.data);
          ch.port1.postMessage(JSON.stringify({ type: 'backup-next', id: m.id, i: m.i }));
          if (b.cur.parts.length === b.cur.n) {
            b.completed.push(b.cur.parts.join(''));
            b.cur = null;
            b.state = b.fail ? { ...b.state, failedAt: Date.now(), busy: false } : { ...b.state, at: Date.now(), failedAt: 0, busy: false }; // fail: アプリの書き込みが失敗する
            ch.port1.postMessage(JSON.stringify({ type: 'backup-state', ...b.state }));
          }
        }
      }
    };
    window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://' + location.hostname + '/io.github.kobaaiapps.musubi', ports: [ch.port2] }));
  }, { oldApp, state });

  await t('自動バックアップ: 古いアプリ（backup-state を返さない橋）では設定に出ない', async () => {
    const p = await freshPage();
    await attachBackupBridge(p, { oldApp: true });
    await p.waitForFunction(() => window.__bk.msgs.some((m) => m.type === 'widget'), null, { timeout: 5000 });
    await p.waitForTimeout(300);
    assert.equal(await p.evaluate(() => window.Store.backupStatus()), null);
    await p.locator('button[aria-label="設定"]').first().click();
    await p.locator('button.kit-row', { hasText: 'ファイルに書き出す' }).first().waitFor({ timeout: 5000 });
    assert.equal(await p.locator('.auto-backup-row').count(), 0);
    await p.keyboard.press('Escape');
  });

  await t('自動バックアップ: 10万字を超える書き出しは分けて順に届き元の JSON に戻る・20時間たたない間と中身が同じ時は送らない', async () => {
    const fixedAt = '2027-06-15T14:37:00+09:00';
    const fixedMs = Date.parse(fixedAt);
    const p = await freshPage(fixedAt);
    // 10万字を超えるように 7 件（各約 19,000 字）の予定を入れる
    await p.evaluate(async () => {
      for (let k = 0; k < 7; k++) {
        await window.Store.saveEvent({
          title: '長い予定' + k, allDay: true, start: '2027-06-15', end: '2027-06-15',
          members: [], reminders: [], memo: String(k).repeat(19000),
        });
      }
    });
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: 0 } });
    await p.waitForFunction(() => window.__bk.completed.length === 1 && !!localStorage.getItem('tsunagu.backup'), null, { timeout: 8000 });
    const first = await p.evaluate(async () => {
      const exp = await window.Store.exportFile();
      const expObj = JSON.parse(await exp.blob.text());
      const gotObj = JSON.parse(window.__bk.completed[0]);
      return {
        chunks: window.__bk.chunks,
        gotApp: gotObj.app,
        gotEvents: gotObj.events,
        expEvents: expObj.events,
        meta: JSON.parse(localStorage.getItem('tsunagu.backup') || 'null'),
        pickUrl: await window.Store.backupPickUrl(),
      };
    });
    assert.ok(first.chunks.length >= 2, `分割数 ${first.chunks.length}`);
    assert.deepEqual(first.chunks.map((c) => c.i), first.chunks.map((_, idx) => idx), '0 から順番どおり');
    assert.ok(first.chunks.every((c) => c.len <= 100000), '1 回 10 万字まで');
    assert.equal(first.gotApp, 'tsunagu-cal');
    assert.deepEqual(first.gotEvents, first.expEvents, '結合すると元の JSON に戻る');
    assert.equal(first.meta.count, 7);
    assert.match(first.pickUrl, /^intent:\/\/pick\?k=[0-9a-f]+#Intent;scheme=musubi-backup;end$/i);

    // 設定画面にファイル名・最終時刻・戻し方と注意が出る
    await p.locator('button[aria-label="設定"]').first().click();
    await p.waitForSelector('.auto-backup-row', { timeout: 5000 });
    const rowText = await p.locator('.auto-backup-row').innerText();
    assert.match(rowText, /musubi-backup\.json/);
    assert.match(rowText, /最後のバックアップ: 6月15日 14:37/);
    assert.match(rowText, /戻す時は『ファイルから読み込む』で、このファイルを選びます/);
    assert.match(rowText, /「自分だけ」の予定も入り/);
    await p.keyboard.press('Escape');

    // 20時間たたない間は、予定を増やしても自動で送らない
    await p.evaluate(async () => {
      await window.Store.saveEvent({ title: '追加分', allDay: true, start: '2027-06-16', end: '2027-06-16', members: [], reminders: [] });
    });
    const recentAt = fixedMs - 19 * 3600 * 1000;
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: recentAt } });
    await p.waitForFunction((want) => window.Store.backupStatus().then((s) => !!s && s.at === want), recentAt, { timeout: 5000 });
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(() => window.__bk.completed.length), 0, '20時間以内は自動で送らない');

    // 今すぐバックアップで最新の 8 件を反映させた後、20時間超えても中身が同じなら自動で送らない
    await p.evaluate(() => window.Store.backupNow());
    await p.waitForFunction((want) => window.__bk.completed.length === 1
      && JSON.parse(localStorage.getItem('tsunagu.backup') || '{}').count === want, 8, { timeout: 8000 });
    const oldAt = fixedMs - 25 * 3600 * 1000;
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: oldAt } });
    await p.waitForFunction((want) => window.Store.backupStatus().then((s) => !!s && s.at === want), oldAt, { timeout: 5000 });
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(() => window.__bk.completed.length), 0, '中身が同じなら自動で送らない');
  });

  await t('自動バックアップ: 保存先を選んだ直後に最初の1回を保存する・失敗した後は繰り返さない', async () => {
    const p = await freshPage();
    await p.evaluate(() => window.Store.saveEvent({ title: '最初の予定', allDay: true, start: '2027-06-15', end: '2027-06-15', members: [], reminders: [] }));
    await attachBackupBridge(p, { state: { on: false } });
    await p.waitForFunction(() => window.Store.backupStatus().then((s) => !!s && !s.on), null, { timeout: 5000 });
    const tell = (patch) => p.evaluate((x) => { const b = window.__bk; b.state = { ...b.state, ...x }; b.ch.port1.postMessage(JSON.stringify({ type: 'backup-state', ...b.state })); }, patch);
    await tell({ on: true, name: 'musubi-backup.json' });
    await p.waitForFunction(() => window.__bk.completed.length === 1, null, { timeout: 5000 });
    await tell({ name: 'other.json', at: 0 });
    await p.waitForFunction(() => window.__bk.completed.length === 2, null, { timeout: 5000 });
    await tell({ at: 0, failedAt: 5 });
    await tell({ at: 0, failedAt: 6 });
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(() => window.__bk.completed.length), 2);
  });

  await t('自動バックアップ: 0件と半分より減った時は自動で送らない・［今すぐバックアップ］は送る・stale 表示とやめる2回押し', async () => {
    const fixedAt = '2027-06-15T14:37:00+09:00';
    const fixedMs = Date.parse(fixedAt);
    const p = await freshPage(fixedAt);

    // 0 件の時は自動で送らず、backupNow は Error
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: 0 } });
    await p.waitForFunction(() => window.Store.backupStatus().then((s) => !!s && s.on), null, { timeout: 5000 });
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(() => window.__bk.completed.length), 0, '0件は自動で送らない');
    const zeroErr = await p.evaluate(async () => {
      try { await window.Store.backupNow(); return ''; } catch (e) { return e.message; }
    });
    assert.equal(zeroErr, '予定がないため、バックアップしませんでした');

    // 4 件をバックアップしたあと 1 件に減らす（前の半分 2 件より少ない）→ 自動では送らず shrunk: true、［今すぐ］は送る
    const ids = await p.evaluate(async () => {
      const out = [];
      for (let k = 0; k < 4; k++) {
        const ev = await window.Store.saveEvent({ title: '件数試験' + k, allDay: true, start: '2027-06-15', end: '2027-06-15', members: [], reminders: [] });
        out.push(ev.id);
      }
      await window.Store.backupNow();
      return out;
    });
    await p.waitForFunction(() => window.__bk.completed.length === 1
      && JSON.parse(localStorage.getItem('tsunagu.backup') || '{}').count === 4, null, { timeout: 8000 });
    await p.evaluate(async (delIds) => {
      for (const id of delIds) await window.Store.deleteEvent(id);
    }, ids.slice(0, 3));
    const oldAt = fixedMs - 25 * 3600 * 1000;
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: oldAt } });
    await p.waitForFunction((want) => window.Store.backupStatus().then((s) => !!s && s.at === want), oldAt, { timeout: 5000 });
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(() => window.__bk.completed.length), 0, '半分より減った時は自動で送らない');
    assert.equal((await p.evaluate(() => window.Store.backupStatus())).shrunk, true);

    await p.locator('button[aria-label="設定"]').first().click();
    await p.waitForSelector('.auto-backup-warn', { timeout: 5000 });
    assert.match(await p.locator('.auto-backup-warn').first().innerText(), /半分未満/);
    await p.locator('.auto-backup-row button', { hasText: '今すぐバックアップ' }).click();
    await p.waitForFunction(() => window.__bk.completed.length === 1
      && JSON.parse(localStorage.getItem('tsunagu.backup') || '{}').count === 1, null, { timeout: 8000 });
    assert.equal((await p.evaluate(() => window.Store.backupStatus())).shrunk, false);
    await p.keyboard.press('Escape');

    // 3日超＋未保存の変更で stale: true、やめる2回押しで off に戻る
    const staleAt = fixedMs - 4 * 86400 * 1000;
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: staleAt } });
    await p.waitForFunction((want) => window.Store.backupStatus().then((s) => !!s && s.at === want), staleAt, { timeout: 5000 });
    assert.equal((await p.evaluate(() => window.Store.backupStatus())).stale, false, '変更が無ければ stale でない');
    await p.evaluate(() => window.Store.saveEvent({ title: '未保存の変更', allDay: true, start: '2027-06-18', end: '2027-06-18', members: [], reminders: [] }));
    assert.equal((await p.evaluate(() => window.Store.backupStatus())).stale, true, '3日超＋未保存の変更で stale');

    await p.locator('button[aria-label="設定"]').first().click();
    await p.waitForSelector('.auto-backup-warn', { timeout: 5000 });
    assert.match(await p.locator('.auto-backup-warn').first().innerText(), /3日以上/);
    const offBtn = p.locator('.auto-backup-row button', { hasText: 'やめる' });
    await offBtn.click();
    await p.waitForSelector('.auto-backup-row button:has-text("もう一度押すとやめる")', { timeout: 5000 });
    await p.evaluate(() => { const t0 = Date.now(); Date.now = () => t0 + 1000; }); // 止めた時計を、二度押しの見分け（0.4秒）の後へ進める
    await p.locator('.auto-backup-row button', { hasText: 'もう一度押すとやめる' }).click();
    await p.waitForSelector('.auto-backup-row button:has-text("保存先を選ぶ")', { timeout: 5000 });
    assert.equal((await p.evaluate(() => window.Store.backupStatus())).on, false);
    await p.keyboard.press('Escape');
  });

  // 予定を1件入れた頁と、橋の操作（状態を知らせる・前に出し直す・時計を進める）
  const backupPage = async () => {
    const fixedMs = Date.parse('2027-06-15T14:37:00+09:00');
    const p = await freshPage();
    await p.evaluate(() => window.Store.saveEvent({ title: '控えの試験', allDay: true, start: '2027-06-15', end: '2027-06-15', members: [], reminders: [] }));
    const tell = (patch) => p.evaluate((x) => { const b = window.__bk; b.state = { ...b.state, ...x }; b.ch.port1.postMessage(JSON.stringify({ type: 'backup-state', ...b.state })); }, patch);
    const resume = async () => { await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(500); };
    const later = (ms) => p.context().clock.setFixedTime(new Date(fixedMs + ms));
    const sent = () => p.evaluate(() => window.__bk.completed.length);
    return { p, fixedMs, tell, resume, later, sent };
  };
  const HOUR = 3600 * 1000;
  const NAME = 'musubi-backup.json';

  await t('自動バックアップ: アプリが覚えている件数の半分未満なら、頁の控えが無くても自動で送らない・［今すぐ］は auto を付けずに送る', async () => {
    const { p, fixedMs, tell, resume, sent } = await backupPage();
    await attachBackupBridge(p, { state: { on: true, name: NAME, at: fixedMs - 25 * HOUR, count: 10, hash: 'x' } });
    await p.waitForTimeout(700);
    assert.equal(await p.evaluate(() => localStorage.getItem('tsunagu.backup')), null, '頁の控えは無い');
    assert.equal(await sent(), 0, '10件 → 1件は自動で送らない');
    assert.equal((await p.evaluate(() => window.Store.backupStatus())).shrunk, true);
    await p.evaluate(() => window.Store.backupNow());
    await p.waitForFunction(() => window.__bk.completed.length === 1);
    assert.equal(await p.evaluate(() => window.__bk.chunks[0].auto), undefined, '［今すぐ］');
    // 件数が足りる時の自動は、auto と中身のハッシュを付けて送る
    await tell({ count: 1, hash: 'y', at: fixedMs - 25 * HOUR });
    await resume();
    assert.equal(await sent(), 2);
    const c = await p.evaluate(() => window.__bk.chunks[window.__bk.chunks.length - 1]);
    assert.equal(c.auto, true);
    assert.match(c.hash, /^[0-9a-f]{64}$/);
  });

  await t('自動バックアップ: 前に出した時にも判定する（20時間たったら書く）・書き込み中は終わるのを待つ', async () => {
    const { p, fixedMs, tell, resume, later, sent } = await backupPage();
    await attachBackupBridge(p, { state: { on: true, name: NAME, at: fixedMs - HOUR } });
    await p.waitForTimeout(700);
    await resume();
    assert.equal(await sent(), 0, '20時間以内');
    await later(20 * HOUR);
    await tell({ busy: true });
    await resume();
    assert.equal(await sent(), 0, '書き込み中は送らない');
    await tell({ busy: false });
    await p.waitForFunction(() => window.__bk.completed.length === 1, null, { timeout: 5000 });
    await resume();
    assert.equal(await sent(), 1, '書けた後は送らない');
  });

  await t('自動バックアップ: 書き込み中に保存先を替えても、終わったら新しい保存先へ最初の1回を書く', async () => {
    const { p, fixedMs, tell, sent } = await backupPage();
    await attachBackupBridge(p, { state: { on: true, name: NAME, at: fixedMs - HOUR } });
    await p.waitForTimeout(700);
    await tell({ busy: true });
    await tell({ name: 'other.json', at: 0 });
    await p.waitForTimeout(300);
    assert.equal(await sent(), 0, '書き込み中は送らない');
    await tell({ busy: false });
    await p.waitForFunction(() => window.__bk.completed.length === 1, null, { timeout: 5000 });
  });

  await t('自動バックアップ: 失敗の後は、前に出すたびには送り直さない（30分あける）・最後が失敗なら中身が同じでも書き直す', async () => {
    const { p, fixedMs, tell, resume, later, sent } = await backupPage();
    await attachBackupBridge(p, { state: { on: false } });
    await p.evaluate(() => { window.__bk.fail = true; });
    await tell({ on: true, name: NAME, at: fixedMs - 25 * HOUR });
    await resume();
    await resume();
    await resume();
    assert.equal(await sent(), 1, '続けて前に出しても1回');
    await p.evaluate(() => { window.__bk.fail = false; });
    await later(31 * 60 * 1000);
    await resume();
    await p.waitForFunction(() => window.__bk.completed.length === 2, null, { timeout: 5000 });
    // 前に書けた中身と同じでも、最後が失敗（保存先のファイルが壊れているかもしれない）なら書き直す
    await later(22 * HOUR);
    await resume();
    assert.equal(await sent(), 2, '中身が同じなら送らない');
    await tell({ failedAt: fixedMs + 22 * HOUR });
    await resume();
    await p.waitForFunction(() => window.__bk.completed.length === 3, null, { timeout: 5000 });
  });

  await t('自動バックアップ: 前に一度書けていても、最後が失敗なら予定の画面で知らせる', async () => {
    const fixedMs = Date.parse('2027-06-15T14:37:00+09:00');
    const p = await freshPage();
    // 頁を開いて 15 秒後の知らせを、試験では早める
    await p.addInitScript(() => { const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => st(f, ms === 15000 ? 2500 : ms, ...a); });
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    await attachBackupBridge(p, { state: { on: true, name: 'musubi-backup.json', at: fixedMs - 3600 * 1000, failedAt: fixedMs - 60 * 1000 } });
    await p.waitForSelector('text=自動バックアップができていません', { timeout: 8000 });
  });

  await t('リマインダー: 繰り返しが多くても、アプリへはアプリが持てる件数まで渡す（100件で打ち切らない）・1通が大きくなりすぎない', async () => {
    const javaDir = fileURLToPath(new URL('../android/app/src/main/java/', import.meta.url)); // 公開の写しではパッケージの置き場が違う
    const alarmsJava = readdirSync(javaDir, { recursive: true }).map(String).find((x) => /[\\/]Alarms\.java$/.test(x));
    const max = Number(/MAX_ITEMS = (\d+)/.exec(readFileSync(join(javaDir, alarmsJava), 'utf8'))[1]);
    const p = await freshPage();
    // 毎日の予定 17 件（30 日で約 510 件）。1件は長い題（絵文字の並び）
    await p.evaluate(async () => {
      for (let k = 0; k < 17; k++) {
        await window.Store.saveEvent({
          title: k ? '毎日の予定' + k : '😀'.repeat(500), allDay: false, start: '2027-06-16T09:' + (10 + k), end: '2027-06-16T10:00',
          members: [], reminders: [30], repeat: { freq: 'daily' },
        });
      }
    });
    await attachBackupBridge(p, { oldApp: true });
    await p.waitForFunction((n) => { const l = window.__bk.msgs.filter((m) => m.type === 'alarms').pop(); return !!l && l.items.length === n; }, max, { timeout: 8000 });
    const last = await p.evaluate(() => window.__bk.msgs.filter((m) => m.type === 'alarms').pop());
    const long = last.items.find((a) => a.title.startsWith('😀'));
    assert.equal(long.title, '😀'.repeat(100), '題は 100 字まで（絵文字を割らない）');
    assert.ok(JSON.stringify(last).length < 100000, `1通の大きさ ${JSON.stringify(last).length}`);
    assert.ok(last.items[last.items.length - 1].at - Date.parse('2027-06-15T14:37:00+09:00') > 27 * 86400000, '4週間より先まで入る');
  });

  for (const c of contexts) await c.close();


  // 別の頁で確かめる（断った知らせが上の画面のエラーに混ざらないように）
  await t('CSP: 外の絵・外への通信・inline の script と style を断り、自分の置き場・blob と data の絵・PC ヘルパーは通す', async () => {
    const p = await ctx.newPage();
    try {
      await p.goto(srv.url);
      await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
      const r = await p.evaluate(async () => {
        const blocked = [];
        document.addEventListener('securitypolicyviolation', (e) => blocked.push(e.effectiveDirective + ' ' + e.blockedURI));
        const load = (src) => new Promise((res) => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = src; });
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        const blob = await new Promise((res) => c.toBlob(res));
        const own = [await load('icons/badge-96.png'), await load(c.toDataURL()), await load(URL.createObjectURL(blob))];
        await fetch('http://127.0.0.1:8793/hello').catch(() => {});
        await fetch('manifest.webmanifest');
        await new Promise((res) => setTimeout(res, 300));
        const ownBlocked = blocked.splice(0);
        const s = document.createElement('script');
        s.textContent = 'window.__inline = 1';
        document.body.appendChild(s);
        const d = document.createElement('div');
        d.setAttribute('style', 'color: red');
        document.body.appendChild(d);
        await load('https://example.invalid/x.png');
        await fetch('https://example.invalid/').catch(() => {});
        await new Promise((res) => setTimeout(res, 300));
        return { own, ownBlocked, inline: window.__inline || 0, blocked, font: await document.fonts.load('16px "BIZ UDPGothic"').then((f) => f.length) };
      });
      assert.deepEqual(r.own, [true, true, true]);
      assert.deepEqual(r.ownBlocked, [], '自分の置き場と PC ヘルパーは断らない');
      assert.ok(r.font > 0, '書体が読める');
      assert.equal(r.inline, 0, 'inline の script は動かない');
      for (const want of [/^script-src/, /^style-src/, /^img-src https:\/\/example\.invalid/, /^connect-src https:\/\/example\.invalid/]) {
        assert.ok(r.blocked.some((x) => want.test(x)), `${want} を断る: ${r.blocked.join(' | ')}`);
      }
    } finally { await p.close(); }
  });

  await t('新しい版: 置いてあった画面へ戻ると自動で入れ替わる（繰り返さない）・予定の入力中は案内だけ・設定からも確かめられる・取れない時は「最新」と言わない', async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    const p = await c.newPage();
    p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
    let ver = '', down = false, loads = 0;
    p.on('load', () => { loads++; });
    await p.route('**/sync/engine.js', async (r) => {
      if (down) return r.fulfill({ status: 503, body: '' });
      if (!ver) return r.continue();
      const res = await r.fetch();
      return r.fulfill({ response: res, body: (await res.text()).replace(/APP_VERSION = '[\d.]+'/, `APP_VERSION = '${ver}'`) });
    });
    const at = (ms) => p.context().clock.setFixedTime(new Date(Date.UTC(2027, 5, 15, 3) + ms));
    const back = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const version = () => p.evaluate(async () => (await window.Store.appInfo()).version);
    const MIN = 60 * 1000;
    await at(0);
    await p.goto(srv.url);
    await p.waitForSelector('.setup-shell', { timeout: 10000 });
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    const now0 = await version();
    // 同じ版なら読み込み直さない
    loads = 0;
    await at(20 * MIN); await back(); await p.waitForTimeout(800);
    assert.equal(loads, 0, '同じ版では何もしない');
    // 取れない時
    down = true;
    assert.equal(await p.evaluate(() => window.Store.checkUpdate().then(() => 'ok', () => 'err')), 'err');
    await at(40 * MIN); await back(); await p.waitForTimeout(500);
    assert.equal(loads, 0, '取れない時は読み込み直さない');
    down = false;
    // 入力中: 案内だけ
    ver = '9.0.1';
    await p.click('text=＋ 予定を追加');
    await p.waitForSelector('.side-panel.open', { timeout: 5000 });
    await at(60 * MIN); await back();
    await p.waitForFunction(() => !document.querySelector('.update-banner').hidden, null, { timeout: 5000 });
    assert.match(await p.textContent('.update-banner'), /9\.0\.1/);
    assert.equal(loads, 0, '入力中は読み込み直さない');
    await p.screenshot({ path: join(SHOTS, 'update-banner.png') });
    // 閉じて置いておき、戻ると入れ替わる
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('.side-panel').classList.contains('open'), null, { timeout: 5000 });
    await at(80 * MIN);
    await Promise.all([p.waitForEvent('load', { timeout: 10000 }), back()]);
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    assert.equal(await version(), '9.0.1');
    assert.notEqual(now0, '9.0.1');
    // 次の版も入れ替わる。入れ替えたのに古いままなら、繰り返さず案内を出す
    ver = '9.0.2'; loads = 0;
    await p.evaluate(() => sessionStorage.setItem('tsunagu.updatedTo', '9.0.2'));
    await at(120 * MIN); await back();
    await p.waitForFunction(() => !document.querySelector('.update-banner').hidden, null, { timeout: 5000 });
    await p.waitForTimeout(500);
    assert.equal(loads, 0, '同じ版で自動の読み込み直しは1回だけ');
    await Promise.all([p.waitForEvent('load', { timeout: 10000 }), p.click('.update-banner button')]);
    await p.waitForSelector('text=＋ 予定を追加', { timeout: 10000 });
    assert.equal(await version(), '9.0.2');
  });

  await t('アプリとの橋: 一度も開かない時も案内と［開き直す］が出る・閉じても戻った時にまた出る・橋が開けば消える', async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    contexts.push(c);
    await c.addInitScript(() => {
      localStorage.setItem('tsunagu-twa', '1');
      const st = window.setTimeout.bind(window);
      window.setTimeout = (f, ms, ...a) => st(f, ms === 40000 ? 500 : ms, ...a);
    });
    const p = await c.newPage();
    p.on('pageerror', (x) => errors.push('pageerror: ' + x.message));
    await p.route('**/.well-known/assetlinks.json', (r) => r.fulfill({ json: [{ target: { package_name: 'io.example.musubi' } }] }));
    await p.goto(srv.url);
    await p.waitForSelector('.setup-shell', { timeout: 10000 });
    await p.evaluate(() => window.Store.completeSetup({ name: 'パパ', color: '#2f6db5' }));
    await p.reload();
    await p.waitForSelector('.bridge-banner:not([hidden])', { timeout: 10000 });
    assert.equal(await p.evaluate(() => window.Store.appOpenUrl()), `intent://${new URL(srv.url).host}/#Intent;scheme=https;package=io.example.musubi;end`);
    await p.screenshot({ path: join(SHOTS, 'bridge-banner.png') });
    await p.click('.bridge-banner .stranded-banner-msg');
    assert.equal(await p.isVisible('.bridge-banner'), false);
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(await p.isVisible('.bridge-banner'), true);
    await p.evaluate(() => {
      const ch = new MessageChannel();
      window.dispatchEvent(new MessageEvent('message', { origin: 'android-app://' + location.hostname, ports: [ch.port2] }));
    });
    await p.waitForFunction(() => document.querySelector('.bridge-banner').hidden, null, { timeout: 3000 });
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
