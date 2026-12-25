# むす日（musubi-cal）

人と人をむすぶ予定表。作り手のサーバーを通さず、メンバーの端末どうしで予定をそろえる Web アプリ（PWA）と、それを包む Android アプリ（TWA）です。

- Web 版: https://koba-ai-apps.github.io/musubi-cal/
- ライセンス: MIT（[LICENSE](LICENSE)）。書体 BIZ UDPGothic は SIL Open Font License（[web/fonts/OFL.txt](web/fonts/OFL.txt)）

<img src="docs/screenshot-month.png" width="300" alt="むす日の月の画面。メンバーそれぞれの予定が色分けで並び、日付の下に六曜が出ている。">

月の画面（見本の予定で撮影。メンバーと予定は架空です）

### 名前の由来
「むす日（むすび）」は、人と人をつなぐ「結び（むすび）」と、暦の「日」を重ねた名前です。メンバーそれぞれの予定の日を、ひとつに結んで分かち合う予定表、という意味を込めました。「結日」と書く案もありましたが、誰でも読めるように「むす日」にしました。
アイコンは「ひとつ屋根の暦窓」です。藍の三角の屋根の下に暦のマスを並べ、その一つを朱の「日」にしました。同じ屋根の下で、みんなが予定を分かち合う様子を表しています。地は和紙の色です。

### About the name
"Musubi" (むす日) combines *musubi* (結び), "to tie together" — as in bonds between people — with *hi* (日), "day". It is a calendar that ties each family member's days together into one shared schedule. The icon, "a calendar window under one roof", places calendar cells beneath an indigo gable roof, with one cell marked as the vermilion "day": a family sharing its plans under the same roof, on a washi-paper background.

## 特徴

- **サーバー無し**: 作り手のサーバーはありません。予定は、ブラウザの通知の仕組み（Web Push）を使って、メンバーの端末から端末へ直接送ります。届けるのはブラウザ各社の通知の配達（Google の FCM など）だけです。相手の端末につながらない間は、暗号化した中身を配達の会社が最長 28 日預かります（会社には、宛先・送った時刻・大きさは見えますが、予定の中身は読めません）。
- **無料・広告なし**: 使うのにお金はかかりません。広告も、利用状況の収集もありません。
- **暗号化**: 予定はグループのメンバーだけが持つ鍵で暗号化し、送った端末の署名を付けて送ります（通知の中身は RFC 8291 の暗号化）。通知の配達の会社にも中身は読めません。
- **メンバーを QR コードか招待コードで招く**: QR コードは目の前で読み取り、離れた人へは招待コードを送る。加わる端末に出る「確認の数字」を、電話か目の前で聞いて招く側が入れ、最後に加わる側が［はい］を押すと加わります。
- **暦**: 祝日・六曜・誕生日の表示。リスト・メンバー・週・月・年の5つの表示。
- **Android アプリ**: ホーム画面のウィジェット4つ（予定の一覧・今日の予定・次の予定・月のカレンダー。透明度・文字サイズ・表示するメンバーなどを設定できます・Android 11 以上）と、予定のリマインダー（通知）。ウィジェットは通信せず、端末の中の予定だけで描きます。押した日をアプリで開けます。
- **バックアップ**: 予定を JSON のファイルに書き出し・読み込みできます。

## 使い方

1. スマホ（Android）や PC の Chrome / Edge で https://koba-ai-apps.github.io/musubi-cal/ を開きます（ホーム画面に追加するとアプリのように使えます）。
2. グループで最初に使う人は「新しく作る」、もうグループが使っている時は「加わる」を選びます。
3. **通知を許可**します。予定の受け取りに通知の仕組みを使うので、許可しないとメンバーの予定が届きません。
4. メンバーを招く時は「設定 › メンバーと端末 › メンバーを招待」で QR コードを出し、加わる人の端末で読み取ります。離れた人や、カメラで読み取れない端末（Windows の PC など）へは、招待コードを送って貼り付けてもらいます。加わる端末に6桁の「確認の数字」が出るので、**電話か目の前で**聞いて招く側に入れます（招待と同じ LINE などでは送らないでください）。招く側に「一致しました」と出たら、加わる側が［はい、加わる］を押します。
5. PC（Windows）から予定を送る時は、PC の中だけで動く小さなプログラム「むす日 PC ヘルパー」を入れます（ブラウザの決まり＝CORS で、PC の頁から通知の配達へ直接送れないため。受け取りだけなら要りません）。
   1. [musubi-helper-windows-x64.exe](https://github.com/koba-ai-apps/musubi-cal/releases/latest/download/musubi-helper-windows-x64.exe) をダウンロードして、ダブルクリックします（頁の案内の［ダウンロード］と同じ）。
   2. 「Windows によって PC が保護されました」と出たら、［詳細情報］を押してから［実行］を押します（作り手の署名がまだ無いため出ます）。
   3. 「入れました。むす日の画面に戻ってください」と出たら［OK］を押して、むす日の画面に戻ります。

   Node.js も管理者の権限も要りません。PC を起動するたびに自動で動きます。外す時は Windows の［設定］→［アプリ］→［インストールされているアプリ］で『むす日 PC ヘルパー』を削除します。Linux・手で入れる方法・中のつくりは [pc-helper/README.md](pc-helper/README.md)。

予定は各端末の中（ブラウザの IndexedDB）にだけ保存されます。ブラウザのデータを消すと、その端末の予定も消えます（メンバーのほかの端末からまた届きます）。念のため、時々「設定」からバックアップを書き出してください。

### Android で困った時

**リマインダーや日付の更新が止まる（省電力の設定）**
機種によっては、省電力の機能が、アプリを閉じている間のリマインダー（予定の通知）やウィジェットの日付の更新を止めてしまいます（Xiaomi・POCO の HyperOS / MIUI、OPPO、vivo、Samsung など）。次のように設定してください。名前は機種で少し違います。

1. ［設定］→［アプリ］→ むす日 →［バッテリー］（機種によっては［省電力］［アプリのバッテリー使用量］）を開き、「制限なし」（「制限しない」）にします。電池の最適化の一覧に むす日 がある時は、対象から外します。
2. HyperOS / MIUI では、［設定］→［アプリ］→［アプリを管理］→ むす日 →［自動起動］もオンにします。
3. 最近使ったアプリの画面で むす日 のカードを長押しし、［ロック］（鍵のマーク）を付けると、「すべて閉じる」で終了されにくくなります。
4. Android 12 で「アラームとリマインダー」の許可を聞かれたら、許可します（Android 13 以上は自動で許可されます）。

**アプリ（apk）を入れる時の警告**
GitHub の Releases からダウンロードした apk は、Google Play を通さずに入れるため、次の確認が出ます。

- 「不明なアプリのインストール」: ダウンロードに使ったブラウザ（Chrome など）に［この提供元のアプリを許可］を出して、オンにしてから戻ります。入れ終わったら、その許可はオフに戻して構いません。
- 「Google Play プロテクト」の警告（「安全でない可能性があります」「このアプリは Play ストアで確認されていません」など）: Play ストア以外から入れるために出ます。［詳細］を押してから［このままインストール］（［インストールする］）を選びます。「アプリをスキャンしますか」と聞かれたら、［スキャン］を選んでも構いません。
- 心配な時は、ダウンロードした apk の SHA-256（ハッシュ値）が、Release の本文に載っている値と同じか確かめてください。

## 自分で組む方法

### 頁（Web）

`web/` は組み立て不要の静的なファイルです（npm の部品なし）。https で配れる所ならどこにでも置けます。

```sh
node test/serve.mjs 8080        # 手元で確かめる（http://127.0.0.1:8080/）
```

このリポジトリは、`main` に push すると GitHub Actions（`.github/workflows/pages.yml`）が試験を通してから `web/` を GitHub Pages へ出します。リポジトリの Settings › Pages で Source を「GitHub Actions」にしてください。

### 試験（Node.js 18 以上・Node 標準だけ）

```sh
node test/calendar.mjs           # 暦（祝日・六曜・繰り返し）
node test/crypto.mjs             # Web Push の暗号化と VAPID の署名
node test/sync_sim.mjs           # 端末3台の同期の約束
node pc-helper/test_helper.mjs   # PC の送る係
node pc-helper/test_installer.mjs   # PC ヘルパーの入れる係（Windows で --exe <組んだ exe> を付けると exe を本当に動かす）
node test/widget_text.mjs        # 通知の本文をウィジェットが読めるか（javac がある時だけ）
node test/widget_core.mjs        # ウィジェットの部品（予定の並べ方・月の升目・設定）と manifest の決まり（javac がある時だけ）
node test/widget_feed.mjs        # 頁が作るウィジェットの予定表の写しを、アプリの部品で読んで照らす（Java の照らしは javac がある時だけ）
node test/ui_logic.mjs           # 予定の入力・検索・最初の設定の動き（ブラウザーなしで動く）
node test/e2e.mjs                # 画面の結合（Playwright の Chromium が要る）
```

### Android アプリ（TWA）

道具: JDK 17 以上・Android SDK（platforms/android-35）・Gradle 8.9。初回は部品を Google と Maven Central から取ります。

```sh
TSUNAGU_URL=https://koba-ai-apps.github.io/musubi-cal/ bash android/build.sh
```

- 頁の住所（`TSUNAGU_URL`）は組む時に必ず渡します（既定の住所はありません）。自分の置き場で配る時は、その住所に替えてください。
- パッケージ名は `io.github.kobaaiapps.musubi`。debug の版だけを組み、Android の標準の debug 鍵で署名します（配っている apk は、公開用の鍵で署名し直した物です）。できる物は `android/build/tsunagu-debug.apk` と、鍵の指紋 `android/build/fingerprint.txt` です。
- アプリと頁をつなぐ（TWA の確かめ・頁とアプリの間の受け渡し・通知をアプリの名前で出す）には、**頁の origin の根**の `/.well-known/assetlinks.json` に、パッケージ名と指紋を書いた Digital Asset Links を置く必要があります。

```json
[{
  "relation": ["delegate_permission/common.handle_all_urls", "delegate_permission/common.use_as_origin"],
  "target": {"namespace": "android_app", "package_name": "io.github.kobaaiapps.musubi",
             "sha256_cert_fingerprints": ["<fingerprint.txt の値>"]}
}]
```

GitHub Pages のプロジェクトの頁（`https://<組織>.github.io/<リポジトリ>/`）では、origin の根（`https://<組織>.github.io/.well-known/`）に置けません。Android アプリを配る時は、独自ドメインを使うか、組織の `<組織>.github.io` リポジトリに assetlinks.json を置いてください。手元で試す時は `node dev-serve.mjs --package io.github.kobaaiapps.musubi --fingerprint-file android/build/fingerprint.txt` が、`web/` と assetlinks.json を一緒に配ります。

## 中のつくり

| 場所 | 中身 |
|---|---|
| `web/` | 頁。`sync/` が同期・暗号化・通知（engine.js・push-crypto.js・group-crypto.js・identity.js）、`ui/` が画面、`sw.js` が通知を受け取るサービスワーカー |
| `android/` | TWA のアプリ。頁から受け取った暗号化済みの送信を通知の配達へ送る橋・ウィジェット・リマインダー。字と色の部品 `style-src`・書体 `style-res`（BIZ UDPGothic・SIL Open Font License 1.1・本文は `android/style-res/raw/ofl_bizudpgothic.txt`、頁の書体の本文は `web/fonts/OFL.txt`） |
| `pc-helper/` | PC の送る係（127.0.0.1 だけで待ち、許した頁から来た暗号化済みの送信を通知の配達へ送るだけ）と、Windows の1つの exe に固める台本（`build-exe.mjs`・入れる係 `installer.mjs`） |
| `test/` | 試験。`send.mjs` は試験で使う Node 版の Web Push の送り手 |
| `design/icons/` | アイコンの元の絵（`node test/make-icons.mjs` で `web/icons/` を作り直す） |
