#!/usr/bin/env bash
# つなぐ予定表の apk を組む（release＝debuggable でない版。署名は下の「署名」）。apk の名前は前からの tsunagu-debug.apk のまま。
#   bash android/build.sh                       ... この台で組む（JDK・Android SDK・Gradle がある台）
#   BUILD_HOST=<ssh の名前> bash android/build.sh --remote
#                                                           ... 道具のある台（ssh で入れる所）へ写して組み、apk を持ち帰る
# 起動の住所（頁の origin）を替える: TSUNAGU_URL=https://example.com/ bash android/build.sh
#   （Gradle の -Ptsunagu.url になる。Manifest の intent-filter の host と asset_statements も同じ値から作る）
# アプリの更新の道（GitHub の Releases）: UPDATE_RELEASE_REPO=owner/repo UPDATE_RELEASE_APP=<apk の名前の頭>（無ければ gradle.properties・空＝切）
# 道具: JAVA_HOME（既定 ~/opt/jdk・JDK 17 以上）・ANDROID_SDK（既定 ~/android-sdk・platforms/android-35）・
#       GRADLE（既定 ~/opt/gradle-8.9/bin/gradle）。初回は部品を Google と Maven Central から取る（通信が要る）。
# 署名は Android の標準の debug 鍵（DEBUG_KEYSTORE・既定 ~/.android/debug.keystore・無ければ Gradle が初回に作る）。
#       この鍵が変わると指紋も変わる（サーバーの /.well-known/assetlinks.json を入れ直す）。
# できる物: android/build/tsunagu-debug.apk と android/build/fingerprint.txt（debug の鍵の SHA-256・assetlinks.json へ）
# --remote の写し先: 組む台の ~/tmp/tsunagu-app/（REMOTE_DIR で替えられる）。写す物は android/ の中身だけ（build/ は除く）。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

if [ "${1:-}" = "--remote" ]; then
    host="${BUILD_HOST:?BUILD_HOST に ssh の名前を入れてください}"
    rdir="${REMOTE_DIR:-tmp/tsunagu-app}"   # 組む台のホームからの相対
    ssh "$host" "rm -rf '$rdir' && mkdir -p '$rdir/build'"
    tar -C "$here" --exclude=./build --exclude=./.gradle --exclude=./app/build --exclude=./local.properties -cf - . \
        | ssh "$host" "tar -C '$rdir' -xf -"
    # 更新の部品（app/build.gradle が update-src を先に見る）。写しには update-src がある・リポジトリでは android-common から写す
    if [ ! -d "$here/update-src" ]; then
        common="$here/../../android-common/update/src"
        [ -d "$common" ] || { echo "見つからない: $common（更新の部品）" >&2; exit 1; }
        tar -C "$common" -cf - . | ssh "$host" "mkdir -p '$rdir/update-src' && tar -C '$rdir/update-src' -xf -"
    fi
    # 字と色の部品（app/build.gradle が style-src・style-res を先に見る）。同じく写しにはあり・リポジトリでは android-common から写す
    if [ ! -d "$here/style-src" ]; then
        common="$here/../../android-common/style"
        [ -d "$common/src" ] && [ -d "$common/res" ] || { echo "見つからない: $common（字と色の部品）" >&2; exit 1; }
        tar -C "$common/src" -cf - . | ssh "$host" "mkdir -p '$rdir/style-src' && tar -C '$rdir/style-src' -xf -"
        tar -C "$common/res" -cf - . | ssh "$host" "mkdir -p '$rdir/style-res' && tar -C '$rdir/style-res' -xf -"
    fi
    ssh "$host" "UPDATE_RELEASE_REPO='${UPDATE_RELEASE_REPO:-}' UPDATE_RELEASE_APP='${UPDATE_RELEASE_APP:-}' TSUNAGU_URL='${TSUNAGU_URL:-}' SIGN_KEYSTORE='${SIGN_KEYSTORE:-}' SIGN_ALIAS='${SIGN_ALIAS:-}' SIGN_PASS_FILE='${SIGN_PASS_FILE:-}' bash '$rdir/build.sh'"
    mkdir -p "$here/build"
    scp -q "$host:$rdir/build/tsunagu-debug.apk" "$host:$rdir/build/fingerprint.txt" "$here/build/"
    echo "持ち帰り: $here/build/tsunagu-debug.apk"
    exit 0
fi

export JAVA_HOME="${JAVA_HOME:-$HOME/opt/jdk}"
export ANDROID_HOME="${ANDROID_SDK:-$HOME/android-sdk}"
GRADLE="${GRADLE:-$HOME/opt/gradle-8.9/bin/gradle}"
DEBUG_KEYSTORE="${DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}"
for f in "$JAVA_HOME/bin/java" "$GRADLE" "$ANDROID_HOME/platforms/android-35/android.jar"; do
    [ -e "$f" ] || { echo "見つからない: $f" >&2; exit 1; }
done
echo "sdk.dir=$ANDROID_HOME" > "$here/local.properties"

args=()
[ -n "${TSUNAGU_URL:-}" ] && args+=("-Ptsunagu.url=$TSUNAGU_URL")
if [ "${1:-}" = "--lock" ]; then   # 部品の版の固定（*gradle.lockfile）を作り直す＝build.gradle の版を上げた時だけ・道具のある台で
    (cd "$here" && nice "$GRADLE" --no-daemon -q ${args[@]+"${args[@]}"} :app:dependencies --write-locks > /dev/null && nice "$GRADLE" --no-daemon -q ${args[@]+"${args[@]}"} :buildEnvironment --write-locks > /dev/null)
    ls -l "$here/buildscript-gradle.lockfile" "$here/app/gradle.lockfile"; exit 0
fi
(cd "$here" && nice "$GRADLE" --no-daemon -q ${args[@]+"${args[@]}"} assembleRelease)
mkdir -p "$here/build"
trap 'rc=$?; [ $rc = 0 ] || rm -f "$here/build/tsunagu-debug.apk"' EXIT   # 途中で落ちたら、署名の済んでいない apk を残さない
cp "$here/app/build/outputs/apk/release/app-release.apk" "$here/build/tsunagu-debug.apk"

# USB デバッグで中の控えを読める版（debuggable）を出さない
aapt="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2"
if "$aapt" dump badging "$here/build/tsunagu-debug.apk" | grep -q "application-debuggable"; then echo "debuggable の apk になっています" >&2; exit 1; fi

if [ -n "${SIGN_KEYSTORE:-}" ]; then
    # 公開用の鍵で署名し直す（SIGN_KEYSTORE・SIGN_ALIAS・SIGN_PASS_FILE＝合言葉を1行で書いたファイル。どれも組む台の道・リポジトリの外に置く）
    [ -f "$SIGN_KEYSTORE" ] && [ -f "${SIGN_PASS_FILE:?SIGN_PASS_FILE を入れてください}" ] || { echo "署名の鍵か合言葉のファイルが見つかりません" >&2; exit 1; }
    bt="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
    export PATH="$JAVA_HOME/bin:$PATH"   # apksigner は PATH の java を使う
    "$bt/apksigner" sign --ks "$SIGN_KEYSTORE" --ks-key-alias "${SIGN_ALIAS:?SIGN_ALIAS を入れてください}" \
        --ks-pass "file:$SIGN_PASS_FILE" "$here/build/tsunagu-debug.apk"   # 鍵の合言葉は保管庫と同じ（--key-pass に同じファイルを渡すと2行目を読みに行って落ちる）
    "$bt/apksigner" verify "$here/build/tsunagu-debug.apk"
    "$JAVA_HOME/bin/keytool" -list -v -keystore "$SIGN_KEYSTORE" -storepass:file "$SIGN_PASS_FILE" -alias "$SIGN_ALIAS" \
        | sed -n 's/^.*SHA256: *//p' > "$here/build/fingerprint.txt"
else
# debug 鍵の指紋（標準の合言葉 android は Android の決まりの公開の値）。Gradle が鍵を作るのは初回の組みの時なので組んだ後に読む
[ -f "$DEBUG_KEYSTORE" ] || { echo "debug の鍵が見つかりません: $DEBUG_KEYSTORE" >&2; exit 1; }
"$JAVA_HOME/bin/keytool" -list -v -keystore "$DEBUG_KEYSTORE" -storepass android -alias androiddebugkey \
    | sed -n 's/^.*SHA256: *//p' > "$here/build/fingerprint.txt"
fi
[ -s "$here/build/fingerprint.txt" ] || { echo "指紋を読めませんでした" >&2; exit 1; }
echo "指紋（assetlinks.json へ）: $(cat "$here/build/fingerprint.txt")"
ls -l "$here/build/tsunagu-debug.apk"
