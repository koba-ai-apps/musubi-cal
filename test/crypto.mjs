// crypto.mjs - node test/crypto.mjs で全部通ること（試作2の test_crypto.mjs の写し＋組の鍵の往復）
// web/push-crypto.js（ブラウザの WebCrypto 版）を Node の webcrypto で動かし、
// send.mjs（Node の crypto 版・試作1と同じ）と RFC 8291 付録A の結果が一致すること、VAPID の JWT が検証できることを確かめる。
import assert from 'node:assert/strict';
import { createECDH, generateKeyPairSync, webcrypto } from 'node:crypto';

// Node 18 など globalThis.crypto が無い版でも動かす（push-crypto.js は import した時に globalThis.crypto を見る）
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const pc = await import('../web/sync/push-crypto.js');
const sm = await import('./send.mjs');

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

// ---- RFC 8291 付録A の値 ----
const A = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  ecdhSecret: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
};

await t('b64u / unb64u: send.mjs と同じ変換（往復・パディングなし）', () => {
  for (const n of [0, 1, 2, 3, 16, 65]) {
    const buf = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
    assert.equal(pc.b64u(buf), sm.b64u(buf));
    assert.deepEqual(Buffer.from(pc.unb64u(pc.b64u(buf))), Buffer.from(buf));
  }
});

await t('RFC 8291 付録A: WebCrypto 版の暗号化の結果（途中の値と本文全体）が一致', async () => {
  const { body, parts } = await pc.encryptPayload({
    plaintext: A.plaintext, uaPublic: pc.unb64u(A.uaPublic), authSecret: pc.unb64u(A.auth),
    asPrivate: pc.unb64u(A.asPrivate), asPublic: pc.unb64u(A.asPublic), salt: pc.unb64u(A.salt),
  });
  assert.equal(pc.b64u(parts.ecdhSecret), A.ecdhSecret, 'ecdh_secret');
  assert.equal(pc.b64u(parts.cek), A.cek, 'CEK');
  assert.equal(pc.b64u(parts.nonce), A.nonce, 'NONCE');
  assert.equal(pc.b64u(body), A.body, '本文');
});

await t('試作1の send.mjs と同じ入力で同じ本文になる（日本語・同じ鍵と salt）', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = Buffer.from(Array.from({ length: 16 }, (_, i) => i * 5 + 3));
  const as = createECDH('prime256v1'); as.generateKeys();
  const salt = Buffer.alloc(16, 7);
  const msg = JSON.stringify({ id: 'x1', title: '歯医者 🦷', start: '2026-12-20T10:00:00Z', end: '2026-12-20T11:00:00Z', by: 'パパ', rev: 2 });
  const mine = await pc.encryptPayload({
    plaintext: msg, uaPublic: new Uint8Array(ua.getPublicKey()), authSecret: new Uint8Array(auth),
    asPrivate: new Uint8Array(as.getPrivateKey()), asPublic: new Uint8Array(as.getPublicKey()), salt: new Uint8Array(salt),
  });
  const theirs = sm.encryptPayload({
    plaintext: msg, uaPublic: ua.getPublicKey(), authSecret: auth, asPrivate: as.getPrivateKey(), salt,
  });
  assert.equal(pc.b64u(mine.body), sm.b64u(theirs.body));
});

await t('往復: WebCrypto 版で暗号化 → send.mjs の復号で戻る（毎回違う salt と鍵）', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = Buffer.from(Array.from({ length: 16 }, (_, i) => i * 7 + 1));
  const msg = JSON.stringify({ id: 'a1', title: '運動会 🏃', by: 'ママ', rev: 3 });
  const bodies = [];
  for (let i = 0; i < 2; i++) {
    const { body } = await pc.encryptPayload({ plaintext: msg, uaPublic: new Uint8Array(ua.getPublicKey()), authSecret: new Uint8Array(auth) });
    bodies.push(pc.b64u(body));
    const out = sm.decryptPayload({ body: Buffer.from(body), uaPrivate: ua.getPrivateKey(), uaPublic: ua.getPublicKey(), authSecret: auth });
    assert.equal(out.toString('utf8'), msg);
  }
  assert.notEqual(bodies[0], bodies[1]);
});

await t('形: 本文の先頭（rs=4096・idlen=65・非圧縮の鍵）と長さ（1文字なら 86+1+1+16）', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const { body } = await pc.encryptPayload({ plaintext: 'x', uaPublic: new Uint8Array(ua.getPublicKey()), authSecret: new Uint8Array(16) });
  assert.equal(body.length, 86 + 1 + 1 + 16);
  assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096, 'rs');
  assert.equal(body[20], 65, 'idlen');
  assert.equal(body[21], 4, '非圧縮の公開鍵');
});

await t('大きさ: 上限ちょうどは暗号化でき本文 4096 バイト以内。超えると断る', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const uaPublic = new Uint8Array(ua.getPublicKey()), authSecret = new Uint8Array(16).fill(1);
  const { body } = await pc.encryptPayload({ plaintext: new Uint8Array(pc.MAX_PLAINTEXT).fill(0x61), uaPublic, authSecret });
  assert.ok(body.length <= 4096, `本文 ${body.length} バイト`);
  await assert.rejects(pc.encryptPayload({ plaintext: new Uint8Array(pc.MAX_PLAINTEXT + 1).fill(0x61), uaPublic, authSecret }), /大きすぎ/);
});

// ---- VAPID ----
function makeKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), sm.unb64u(jwk.x), sm.unb64u(jwk.y)]);
  return { pub, d: sm.unb64u(jwk.d) };
}

await t('VAPID: WebCrypto 版が作った JWT を send.mjs の検証（公開鍵）で通せ、aud・exp・sub・ヘッダが正しい', async () => {
  const { pub, d } = makeKeys();
  const now = Math.floor(Date.now() / 1000);
  const jwt = await pc.makeVapidJwt({
    audience: 'https://fcm.googleapis.com', subject: 'https://example.invalid/x',
    vapidPublicKey: pc.b64u(pub), vapidPrivateKey: pc.b64u(d),
  });
  const claims = sm.verifyVapidJwt(jwt, pub);
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://example.invalid/x');
  assert.ok(claims.exp > now && claims.exp <= now + 12 * 3600, 'exp は12時間以内');
  assert.deepEqual(JSON.parse(sm.unb64u(jwt.split('.')[0]).toString()), { typ: 'JWT', alg: 'ES256' });
  assert.equal(sm.unb64u(jwt.split('.')[2]).length, 64, '署名は r||s の64バイト');
});

await t('VAPID: 別の鍵・改ざんした JWT は検証に通らない', async () => {
  const a = makeKeys(), b = makeKeys();
  const jwt = await pc.makeVapidJwt({
    audience: 'https://x.example', subject: 'https://example.invalid/x',
    vapidPublicKey: pc.b64u(a.pub), vapidPrivateKey: pc.b64u(a.d),
  });
  assert.throws(() => sm.verifyVapidJwt(jwt, b.pub));
  const [h, c, s] = jwt.split('.');
  const c2 = sm.b64u(JSON.stringify({ ...JSON.parse(sm.unb64u(c).toString()), aud: 'https://evil.example' }));
  assert.throws(() => sm.verifyVapidJwt(`${h}.${c2}.${s}`, a.pub));
});

// ---- 送る POST の中身 ----
await t('buildPushRequest: 形（endpoint・headers の5つ・bodyBase64）・JWT の aud・復号で予定が戻る', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = Buffer.alloc(16, 5);
  const v = makeKeys();
  const ev = { id: 'e1', title: '歯医者', start: '2026-12-20T10:00:00.000Z', end: '2026-12-20T11:00:00.000Z', by: 'F7', rev: 4 };
  const r = await pc.buildPushRequest({
    sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc:def', p256dh: pc.b64u(ua.getPublicKey()), auth: pc.b64u(auth) },
    vapidPublicKey: pc.b64u(v.pub), vapidPrivateKey: pc.b64u(v.d),
    payload: ev, ttl: 60, urgency: 'high',
  });
  assert.deepEqual(Object.keys(r).sort(), ['bodyBase64', 'endpoint', 'headers']);
  assert.equal(r.endpoint, 'https://fcm.googleapis.com/fcm/send/abc:def');
  assert.deepEqual(Object.keys(r.headers).sort(), ['Authorization', 'Content-Encoding', 'Content-Type', 'TTL', 'Urgency']);
  assert.equal(r.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(r.headers['Content-Type'], 'application/octet-stream');
  assert.equal(r.headers.TTL, '60');
  assert.equal(r.headers.Urgency, 'high');
  const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(r.headers.Authorization);
  assert.ok(m, 'Authorization の形');
  assert.equal(m[2], pc.b64u(v.pub), 'k は相手の VAPID 公開鍵');
  const claims = sm.verifyVapidJwt(m[1], v.pub);
  assert.equal(claims.aud, 'https://fcm.googleapis.com', 'aud は endpoint の origin');
  const body = Buffer.from(r.bodyBase64, 'base64');
  assert.ok(body.length <= 4096);
  const plain = sm.decryptPayload({ body, uaPrivate: ua.getPrivateKey(), uaPublic: ua.getPublicKey(), authSecret: auth });
  assert.deepEqual(JSON.parse(plain.toString('utf8')), ev);
});

await t('buildPushRequest: 不正な入力（鍵なし・ttl・urgency）は断る', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const v = makeKeys();
  const base = {
    sub: { endpoint: 'https://fcm.googleapis.com/x', p256dh: pc.b64u(ua.getPublicKey()), auth: pc.b64u(Buffer.alloc(16)) },
    vapidPublicKey: pc.b64u(v.pub), vapidPrivateKey: pc.b64u(v.d), payload: { a: 1 },
  };
  await assert.rejects(pc.buildPushRequest({ ...base, vapidPrivateKey: undefined }), /VAPID/);
  await assert.rejects(pc.buildPushRequest({ ...base, ttl: -1 }), /ttl/);
  await assert.rejects(pc.buildPushRequest({ ...base, urgency: 'urgent' }), /urgency/);
  await assert.rejects(pc.buildPushRequest({ ...base, sub: { endpoint: 'https://x.example/' } }), /購読/);
});

// ---- 組の鍵（内側の暗号） ----
const gc = await import('../web/sync/group-crypto.js');
const hlc = await import('../web/sync/hlc.js');
const proto = await import('../web/sync/protocol.js');

await t('組の鍵: 封をして開くと元に戻る（日本語・絵文字）。毎回 iv が違う', async () => {
  const g = gc.generateGroup();
  const obj = { v: 1, kind: 'ev', body: { title: '歯医者 🦷', memo: 'あ'.repeat(500) } };
  const a = await gc.seal(g, obj), b = await gc.seal(g, obj);
  assert.deepEqual(Object.keys(a).sort(), ['ct', 'g', 'iv']);
  assert.equal(a.g, g.groupId);
  assert.notEqual(a.iv, b.iv);
  assert.deepEqual(await gc.open(g, a), obj);
});
await t('組の鍵: 別の鍵・別の組・改ざん・欠けた物は開かない', async () => {
  const g = gc.generateGroup(), other = gc.generateGroup();
  const w = await gc.seal(g, { x: 1 });
  await assert.rejects(gc.open({ groupId: g.groupId, groupKey: other.groupKey }, w));
  await assert.rejects(gc.open(other, w));
  const bad = { ...w, ct: w.ct.slice(0, -4) + (w.ct.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA') };
  await assert.rejects(gc.open(g, bad));
  await assert.rejects(gc.open(g, { g: g.groupId }));
  await assert.rejects(gc.open(g, null));
});
await t('二重の暗号: 組の鍵で包んだ中身を RFC 8291 で送り、send.mjs の復号と組の鍵の復号で戻る', async () => {
  const g = gc.generateGroup();
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = Buffer.alloc(16, 9);
  const v = makeKeys();
  const inner = { v: 1, kind: 'ev', body: { title: '運動会' } };
  const r = await pc.buildPushRequest({
    sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/z', p256dh: pc.b64u(ua.getPublicKey()), auth: pc.b64u(auth) },
    vapidPublicKey: pc.b64u(v.pub), vapidPrivateKey: pc.b64u(v.d), payload: await gc.seal(g, inner),
  });
  const plain = sm.decryptPayload({ body: Buffer.from(r.bodyBase64, 'base64'), uaPrivate: ua.getPrivateKey(), uaPublic: ua.getPublicKey(), authSecret: auth });
  assert.deepEqual(await gc.open(g, JSON.parse(plain.toString('utf8'))), inner);
});
// ---- 端末の署名・招待の一時の鍵・確認コード ----
const idn = await import('../web/sync/identity.js');

await t('署名: 署名した文字列だけが通る（1字違い・別の鍵・署名の欠け・壊れた鍵は false で例外にしない）', async () => {
  const k = await idn.generateSignKey(), other = await idn.generateSignKey();
  assert.equal(pc.unb64u(k.pub).length, 65);
  const text = JSON.stringify({ v: 1, kind: 'ev', body: { title: '歯医者 🦷' } });
  const sig = await idn.signText(k, text);
  assert.equal(pc.unb64u(sig).length, 64);
  assert.equal(await idn.verifyText(k.pub, text, sig), true);
  assert.equal(await idn.verifyText(k.pub, text + ' ', sig), false);
  assert.equal(await idn.verifyText(other.pub, text, sig), false);
  for (const bad of ['', 'AAAA', sig.slice(0, -4) + 'AAAA', null, undefined]) assert.equal(await idn.verifyText(k.pub, text, bad), false);
  for (const bad of ['', 'zz', null, undefined, k.pub.slice(0, 40)]) assert.equal(await idn.verifyText(bad, text, sig), false);
});
await t('一時の鍵交換: 両側が同じ鍵を作り、nonce・用途が違えば違う鍵。第三者（自分の鍵だけ）は同じ鍵を作れない', async () => {
  const a = await idn.generateEcdh(), b = await idn.generateEcdh(), m = await idn.generateEcdh();
  const ka = await idn.deriveKey(a.priv, a.pub, b.pub, 'n1', 'join');
  const kb = await idn.deriveKey(b.priv, b.pub, a.pub, 'n1', 'join');
  assert.equal(ka, kb);
  assert.equal(pc.unb64u(ka).length, 32);
  assert.notEqual(ka, await idn.deriveKey(a.priv, a.pub, b.pub, 'n2', 'join'));
  assert.notEqual(ka, await idn.deriveKey(a.priv, a.pub, b.pub, 'n1', 'welcome'));
  assert.notEqual(ka, await idn.deriveKey(m.priv, m.pub, a.pub, 'n1', 'join'), '公開鍵だけを知る第三者は同じ鍵にならない');
  // 組の鍵の代わりに包める
  const grp = { groupId: 'g1', groupKey: ka };
  assert.deepEqual(await gc.open({ groupId: 'g1', groupKey: kb }, await gc.seal(grp, { hello: 'あ' })), { hello: 'あ' });
});
await t('確認コード（SAS）: 6桁。招待の全文・一時の鍵・端末の id・署名の鍵・乱数 r が全部同じなら同じ・どれか1つ違えば違う。r の約束（hash）は r ごとに違う', async () => {
  const a = await idn.generateEcdh(), m = await idn.generateEcdh();
  const base = { qr: 'QRQR', joinPub: a.pub, devId: 'dev1', signPub: 'sp', r: 'rrrr' };
  const c1 = await idn.sasCode(base);
  assert.match(c1, /^\d{3} \d{3}$/);
  assert.equal(c1, await idn.sasCode({ ...base }));
  for (const [k, v] of Object.entries({ qr: 'QRQS', joinPub: m.pub, devId: 'dev2', signPub: 'sq', r: 'rrrs' })) {
    assert.notEqual(c1, await idn.sasCode({ ...base, [k]: v }), k);
    await assert.rejects(idn.sasCode({ ...base, [k]: undefined }), /そろっていません/, k + ' が無い時は数字を作らない');
  }
  assert.equal(await idn.commitOf('rrrr'), await idn.commitOf('rrrr'));
  assert.notEqual(await idn.commitOf('rrrr'), await idn.commitOf('rrrs'));
  assert.ok(!(await idn.commitOf('rrrr')).includes('rrrr'));
});
await t('署名つきの封筒: toWire で署名して包み、openSigned で取り出して署名を確かめられる。part に分けても1つ1つに署名が付く', async () => {
  const k = await idn.generateSignKey();
  const g = gc.generateGroup();
  const env = { v: 1, g: g.groupId, from: 'dev1', seq: 3, hlc: hlc.format(5000, 0, 'dev1'), kind: 'ev', vec: {}, body: { id: 'x', memo: 'あ'.repeat(300) } };
  const sign = (text) => idn.signText(k, text);
  const [w] = await proto.toWire(g, env, { sign });
  const o = await proto.openSigned(g, w);
  assert.deepEqual(o.envp, env);
  assert.equal(await idn.verifyText(k.pub, o.text, o.sig), true);
  assert.equal(await idn.verifyText(k.pub, o.text + ' ', o.sig), false);
  const [u] = await proto.toWire(g, env); // 署名なし
  assert.equal(await idn.verifyText(k.pub, (await proto.openSigned(g, u)).text, (await proto.openSigned(g, u)).sig), false);
  const big = { ...env, body: { id: 'y', memo: Array.from({ length: 2500 }, (_, i) => String.fromCodePoint(0x4e00 + ((i * 7919) % 3000))).join('') } };
  const wires = await proto.toWire(g, big, { sign, tag: { t: 'welcome', n: 'n1' } });
  assert.ok(wires.length >= 2);
  for (const x of wires) {
    assert.equal(x.t, 'welcome');
    const p = await proto.openSigned(g, x);
    assert.equal(p.envp.kind, 'part');
    assert.equal(await idn.verifyText(k.pub, p.text, p.sig), true);
  }
});

// ---- 時計（HLC） ----
await t('HLC: 文字列のまま新旧が比べられる・同じ時刻は deviceId で決まる・5分以上先の印はそのまま受け、自分の時計は今＋5分までしか進めない', () => {
  const a = hlc.tick(null, 1000, 'aaa');
  const b = hlc.tick(a.state, 1000, 'aaa');
  assert.ok(hlc.compare(a.hlc, b.hlc) < 0, '同じミリ秒でも回数で進む');
  assert.ok(hlc.compare(hlc.format(5, 0, 'a'), hlc.format(5, 0, 'b')) < 0);
  assert.ok(hlc.compare(hlc.format(1700000000000, 0, 'a'), hlc.format(999999999999, 0, 'z')) > 0, '桁が揃っているので数の大小どおり');
  const day = 86400000;
  const far = hlc.format(5000 + day, 3, 'dev');
  const r = hlc.receive(null, far, 5000);
  assert.equal(r.clamped, true);
  assert.equal(r.hlc, far, '受け取った印は書き換えない');
  assert.equal(r.state.p, 5000 + hlc.MAX_FUTURE_MS, '自分の時計は今＋5分まで');
  assert.equal(hlc.receive(r.state, far, 5000).state.p, 5000 + hlc.MAX_FUTURE_MS, '何度受けても1日先へは飛ばない');
  assert.ok(hlc.compare(hlc.after(far, 'me'), far) > 0, 'after は見た記録より後');
  const ok = hlc.receive(null, hlc.format(5000 + 60000, 3, 'dev'), 5000);
  assert.equal(ok.clamped, false);
  assert.equal(ok.state.p, 5000 + 60000);
  assert.ok(hlc.isValid(a.hlc));
  assert.ok(!hlc.isValid('abc'));
});

console.log(`\n${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
