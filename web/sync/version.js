// version.js - 開いたままの頁が、公開されている新しい版に気づいて入れ替わるための部品（page.js が使う・いつ読み込み直すかは画面が決める）。
// 新しい版の番号は、配っている engine.js の APP_VERSION の行から読む（別のファイルを足すと、版を上げる時に替え忘れる）。
export const CHECK_GAP_MS = 10 * 60 * 1000;

/** a が b より新しい版か（'1.0.10' > '1.0.9'）。読めない形は false */
export function newerVersion(a, b) {
  const p = (s) => (/^\d+(\.\d+){1,3}$/.test(String(s)) ? String(s).split('.').map(Number) : null);
  const x = p(a), y = p(b);
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

/** 配っている engine.js の本文から版を読む（無ければ ''） */
export function versionIn(text) {
  const m = /APP_VERSION = '([\d.]+)'/.exec(String(text));
  return m ? m[1] : '';
}

/**
 * readText() → 配っている engine.js の本文（取れなければ例外）。
 * check({force}) → 新しい版があればその番号・無ければ ''。取れない時は例外。前に見てから CHECK_GAP_MS たたず、
 * 新しい版も見つけていなければ、聞きに行かずに ''（force は必ず聞く）。
 */
export function createVersionWatch({ current, readText, now = () => Date.now() }) {
  let checkedAt = 0, latest = '', running = null;
  async function run() {
    const v = versionIn(await readText());
    if (!v) throw new Error('公開されている版を読めません');
    checkedAt = now();
    latest = newerVersion(v, current) ? v : '';
    return latest;
  }
  return {
    check({ force = false } = {}) {
      if (!force && !latest && checkedAt && now() - checkedAt < CHECK_GAP_MS) return Promise.resolve('');
      if (!running) running = run().finally(() => { running = null; });
      return running;
    },
  };
}

/**
 * 読み込み直す前に、今の頁が使っている部品（js・css）を全部取り直して、ブラウザの控えを新しくする。
 * GitHub Pages は 10 分の間、控えをそのまま使わせる＝取り直さずに読み込み直すと、新しいファイルと古いファイルが混ざる。取れない物があれば例外
 * （404・410 は新しい版で無くなったファイル＝飛ばす。飛ばさないと、古い頁がずっと入れ替われない）。
 */
export async function refreshCache({ urls, fetchImpl }) {
  await Promise.all([...new Set(urls)].map(async (u) => {
    const r = await fetchImpl(u, { cache: 'reload' });
    if (r.status === 404 || r.status === 410) return;
    if (!r.ok) throw new Error(`取り直せません: ${u}`);
    await r.arrayBuffer();
  }));
}
