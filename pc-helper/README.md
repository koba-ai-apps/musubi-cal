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

## 入れ方（Windows・管理者は要らない）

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

## 確かめていない事

- `install.ps1`・`uninstall.ps1` の実機での実行（書き方の検査＝構文の読み込みだけ通した）。登録・ログオン時の起動・黒い窓の見え方・外した後に係が残らないか
- 頁（https）から `127.0.0.1` への fetch に出るブラウザの許可の画面（Local Network Access）の実機の動き（`../proto3/README.md` に調べた決まりがある）
