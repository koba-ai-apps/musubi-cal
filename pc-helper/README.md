# つなぐ予定表 PC の送る係

PC の Chrome / Edge で開く予定表の頁（PWA）は、ブラウザの決まり（CORS）で FCM などへ直接送れない。そこで頁が暗号化と署名まで済ませた Web Push を、PC の中の小さな係が受け取って POST するだけ中継する。

## 何をする係か

```
頁（https の PWA）── fetch POST http://127.0.0.1:8793/send ─→ 送る係（Node）── https POST ─→ 配達先
                     {endpoint, headers, bodyBase64}             origin と送り先を確かめる        状態コードと本文の頭 200 字を頁へ返す
```

- **自分の PC の中だけで待つ**（`127.0.0.1:8793`・外のネットワークからは見えない）。`Host` が `127.0.0.1`／`localhost` の自分の port でない要求は断る（DNS リバインディング対策）。
- **許した頁（origin）だけ受ける**。許した origin にだけ CORS（`Access-Control-Allow-Origin`・`-Private-Network` など）を返す。Origin が許可外・無しは 403。
- **送り先は4つの配達だけ**: https の `fcm.googleapis.com`・`updates.push.services.mozilla.com`・`web.push.apple.com`（完全一致）と `*.notify.windows.com`。それ以外（http・似せた名前・ユーザー名付き・443 以外のポート・IP）は断る。リダイレクトは追わない。
- **中身を見ない・保存しない**。頁が暗号化した本文をそのまま送り、本文・Authorization は記録にも出さない。記録（標準出力）は「送り先のホスト・状態コード・時間」だけ。通るヘッダは Web Push の6つ（`authorization`・`content-encoding`・`content-type`・`ttl`・`urgency`・`topic`）、本文は 4096 バイトまで。
- 外へ出る通信は、頁が頼んだ配達先への POST だけ。作り手のサーバーへは何も送らない。

Node 標準だけ（npm の部品なし）。**Node.js 18 以上**が要る。

## 設定ファイル

`%APPDATA%\tsunagu\helper.json`（Windows。他の OS は `$XDG_CONFIG_HOME` か `~/.config` の `tsunagu/helper.json`）。**無ければ初回の起動で作る**（`origins` は空）。**`origins` を書くまで送る係は起きない**（空のままだと「設定してください」と出して止まる）。

```json
{
  "port": 8793,
  "origins": ["https://example.invalid"]
}
```

- `origins` … 受ける頁の origin（`https://ホスト名`）。**既定は無い**（住所は決め打ちしない）。アプリの起動の住所（`-Ptsunagu.url`）と同じ origin をここに書く（上の `https://example.invalid` は例）。https だけ（path は無視され origin に直る）。
- `port` … 待つ port（1〜65535）。頁側の接続先（`http://127.0.0.1:8793`）と合わせる。
- 書き換えたら送る係を起こし直す（読むのは起動の時だけ）。壊れた・不正な設定では、理由を出して起動しない（ファイルは書き換えない）。
- 手で試す時の引数: `node sender.mjs [--config 別のファイル] [--port 8793] [--origin https://...]`。`--port`・`--origin` はその回だけ設定より優先する（`--origin` を付ければ、設定が空でもその回は起こせる）。

## 入れ方（Windows・ダウンロードしてダブルクリックするだけ）

1. [Releases の最新版](https://github.com/koba-ai-apps/musubi-cal/releases/latest/download/musubi-helper-windows-x64.exe) から `musubi-helper-windows-x64.exe` をダウンロードする（むす日の頁の案内の［ダウンロード］と同じ）。
2. ダブルクリックする。「Windows によって PC が保護されました」と出たら、［詳細情報］→［実行］（作り手の署名がまだ無いため出る）。
3. 「むす日 PC ヘルパーを入れました。むす日の画面に戻ってください」と出たら［OK］。

- **Node.js は要らない**（exe の中に入っている）。**管理者の権限も要らない**（今の利用者の場所とタスクだけ）。黒い窓（ターミナル）は一度も出ない（exe は窓を持たない形・知らせはメッセージの窓だけ）。
- 入れる物: `%LOCALAPPDATA%\musubi\musubi-helper.exe`（自分を写す）・ログオン時と 10 分おきに隠れて起こすタスク `MusubiHelper`（`--run`・設定ファイルを名指し・動いていれば重ねて起こさない＝落ちても 10 分以内に戻る）・「インストールされているアプリ」の『むす日 PC ヘルパー』。
- 設定ファイル（下の節）に頁の origin `https://koba-ai-apps.github.io` を足す（無ければ作る・ほかの origin と port はそのまま・変える前に `helper.json.bak` に控え・壊れていたら `helper.json.broken-<時刻>` に残して作り直す）。
- もう一度ダブルクリックすると: 同じ版なら「もう入っています」（タスクが消えていれば作り直す）・新しい版なら置き換えて起こし直す・入っている方が新しければ何もしない。
- **前の形**（下の `install.ps1` で node と `sender.mjs` を登録したタスク `TsunaguHelper`）が入っていれば、止めて外してから入れる（同じ port を取り合わない）。
- 記録は `%LOCALAPPDATA%\musubi\helper.log`（送り先のホスト・状態コード・時間だけ・256KB を超えたら `.old` に回す）。
- **外し方**: Windows の［設定］→［アプリ］→［インストールされているアプリ］で『むす日 PC ヘルパー』を削除（中では `musubi-helper.exe --uninstall`＝止めてタスクと登録と exe を消す。設定ファイルは残す）。

### exe の組み方（作り手向け）

```
node pc-helper/build-exe.mjs          # → pc-helper/dist/musubi-helper-windows-x64.exe（Windows の台で・Node 22 以上）
```

- `sender.mjs` と `installer.mjs`（入れる・外す係）を1つの CommonJS にまとめ、Node の single executable application（`--experimental-sea-config`＋`postject`・npx で版を固定して取る）で、組む台の `node.exe` の写しに入れる。窓を出さない形（PE の Subsystem を GUI）に替え、`--version` で確かめて、大きさと sha256 を出す。
- 組むのは Windows の台だけ（中に入れる `node.exe` を動かして下ごしらえの塊を作る）。`--node <node.exe>` で入れる node を替えられる。ほかの台では `--bundle-only`（まとめるだけ）。
- `dist/` はリポジトリに入れない。配る時は版ごとに Releases へ同じ名前で置く。
- 大きさは約 89MB（中の Node が大半）。

## 手で入れる（開発者向け・Node.js を入れてある PC）

ログオンした時に隠れて起こす形で、タスク スケジューラに登録する。**今ログオンしている利用者のタスク**になる。**先に設定ファイルの `origins` を書いておく**（空だと係は起きず、すぐ止まる。一度 `node sender.mjs` を打つと設定ファイルの雛形ができる）。

```
powershell -ExecutionPolicy Bypass -File pc-helper\install.ps1
```

- 登録して、すぐ起こす（登録だけなら `-NoStart`・次のログオンから動く）。タスク名は `TsunaguHelper`。
- node は PATH から探し（18 未満・無ければ断る）、台本は `install.ps1` と同じフォルダの `sender.mjs`。**置き場所を替えた・Node を入れ直した時は打ち直す**（何度打っても同じ）。
- 隠れて起こすため、**ログオンの時に黒い窓が一瞬だけ見えることがある**。記録は画面に出ない（見たい時は手で `node sender.mjs` を打つ）。
- 動いているかは、頁を開いて接続の表示を見るか、PowerShell で `Get-ScheduledTask -TaskName TsunaguHelper`。

## 外し方

```
powershell -ExecutionPolicy Bypass -File pc-helper\uninstall.ps1
```

止めて、タスクを外す。設定ファイルは残す（消す時は `-RemoveConfig`）。登録が無くても何もしないで終わる。

## Linux（systemd の user の service・管理者は要らない）

```
sh pc-helper/install-linux.sh --origin https://頁のホスト
```

- `~/.config/systemd/user/tsunagu-helper.service` を作り、起こす（`--no-start` で入れるだけ）。node は PATH から探す（18 以上）。**置き場所を替えた・Node を入れ直した時は打ち直す**（何度打っても同じ）。
- `--origin` は、設定ファイル（`~/.config/tsunagu/helper.json`）が**無い時だけ**その origin で作る（ある時は書き換えない＝直す時は手で）。
- ログインしていない間も動かすには、1回だけ `sudo loginctl enable-linger <利用者>`。
- 動いているか: `systemctl --user status tsunagu-helper.service`。記録は `journalctl --user -u tsunagu-helper.service`。
- 外す: `systemctl --user disable --now tsunagu-helper.service` の後、`~/.config/systemd/user/tsunagu-helper.service` を消して `systemctl --user daemon-reload`（設定ファイルは残る）。

## 試験

```
node pc-helper/test_helper.mjs
```

22件。origin・CORS・送り先の許可・ヘッダ・本文の上限・https 以外の拒否・記録に秘密を出さない・設定ファイルの読み書き（一時フォルダの中だけ・本物の設定は触らない）。本物の FCM へは送らない。

```
node pc-helper/test_installer.mjs                      # 入れる係の中身（どの OS でも・15件。Windows は +1件＝外した後の片付けを一時フォルダで）
node pc-helper/test_installer.mjs --exe pc-helper/dist/musubi-helper-windows-x64.exe   # 組んだ exe を本当に動かす（Windows・+4件）
```

- 中身: 版の比べ・設定の足し方・古い形の見つけ方・タスクと「インストールされているアプリ」の中身・入れる流れ（偽の Windows で）・1つにまとめる変換。
- `--exe`: 一時の利用者の場所（環境変数 `LOCALAPPDATA`・`APPDATA` を一時フォルダに）と一時の名前（`MUSUBI_HELPER_ID`・`MUSUBI_HELPER_LEGACY_TASK`・知らせの窓を出さない `MUSUBI_HELPER_QUIET=1`）で、古い形の偽物を置き換えて入れる → `/hello` が 200 → 同じ版 → 新しい版 → 入れた exe の `--uninstall` で外す。本物のタスク（`MusubiHelper`・`TsunaguHelper`）と本物の設定は触らない。

## 確かめていない事

- exe をブラウザからダウンロードした時の SmartScreen の画面の実際（署名が無いので「PC が保護されました」が出る見込み）と、ダブルクリックの知らせの窓の見え方。ログオンの時の自動の起動（試験はタスクを今起こすまで）

- `install.ps1`・`uninstall.ps1` の実機での実行（書き方の検査＝構文の読み込みだけ通した）。登録・ログオン時の起動・黒い窓の見え方・外した後に係が残らないか
- 頁（https）から `127.0.0.1` への fetch に出るブラウザの許可の画面（Local Network Access）の実機の動き（`../proto3/README.md` に調べた決まりがある）
