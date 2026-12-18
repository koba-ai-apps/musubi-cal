#!/bin/sh
# install-linux.sh - 「PC の送る係」を、Linux の今の利用者の systemd の user の service（tsunagu-helper.service）として入れる。
#   sh install-linux.sh [--origin https://頁のホスト] [--no-start]
#   --origin: 設定ファイル（${XDG_CONFIG_HOME:-~/.config}/tsunagu/helper.json）が無い時だけ、その origin で作る（ある時は書き換えない）。
#   管理者は要らない。何度打っても同じ（unit を作り直す）。置き場所を替えた・node を入れ直した時は打ち直す。
#   外す: systemctl --user disable --now tsunagu-helper.service と、~/.config/systemd/user/tsunagu-helper.service を消す（README）。
set -eu
origin=""
start=1
while [ $# -gt 0 ]; do
    case "$1" in
        --origin) origin="${2:?}"; shift 2 ;;
        --no-start) start=0; shift ;;
        *) echo "使い方: sh install-linux.sh [--origin https://頁のホスト] [--no-start]" >&2; exit 2 ;;
    esac
done
dir="$(cd "$(dirname "$0")" && pwd)"
node="$(command -v node)" || { echo "止める: node がありません（Node.js 18 以上）" >&2; exit 1; }
major="$("$node" -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 18 ] || { echo "止める: Node.js が古い（今 $major・18 以上）" >&2; exit 1; }
[ -f "$dir/sender.mjs" ] || { echo "止める: sender.mjs がありません: $dir" >&2; exit 1; }

conf="${XDG_CONFIG_HOME:-$HOME/.config}/tsunagu/helper.json"
if [ -n "$origin" ]; then
    printf '%s' "$origin" | grep -qE '^https://[a-z0-9.-]+(:[0-9]{1,5})?$' || { echo "止める: --origin は https://ホスト の形（path なし）" >&2; exit 2; }
    if [ -e "$conf" ]; then
        echo "設定はもうある（書き換えない）: $conf"
    else
        mkdir -p "$(dirname "$conf")"
        printf '{\n  "port": 8793,\n  "origins": ["%s"]\n}\n' "$origin" > "$conf"
        echo "設定を作った: $conf（origins: $origin）"
    fi
fi

unitdir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unitdir"
cat > "$unitdir/tsunagu-helper.service.tmp" <<EOF
# むす日（家族の予定表）の PC の送る係（install-linux.sh が作った）
[Unit]
Description=むす日の送る係（127.0.0.1 だけで待ち、許した頁の頼みを4つの配達先へ中継する）
After=network-online.target

[Service]
ExecStart=$node $dir/sender.mjs
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF
mv "$unitdir/tsunagu-helper.service.tmp" "$unitdir/tsunagu-helper.service"
systemctl --user daemon-reload
echo "置いた: $unitdir/tsunagu-helper.service（node: $node）"
if [ "$start" = 1 ]; then
    systemctl --user enable --now tsunagu-helper.service
    sleep 1
    systemctl --user --no-pager --lines=5 status tsunagu-helper.service || true
else
    systemctl --user enable tsunagu-helper.service
fi
