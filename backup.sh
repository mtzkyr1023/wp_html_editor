#!/bin/sh
# 記事 (data フォルダ) の自動バックアップ
#   - 前回のバックアップから INTERVAL_HOURS 時間たっていたら、tar.gz を1つ作る
#     (PCが夜間に止まっていても、起動後に取りこぼし分を取る)
#   - KEEP_DAYS 日より古いバックアップは削除する
#   - 引数 now を付けると、すぐに1回だけバックアップする
set -u
KEEP_DAYS=${KEEP_DAYS:-30}
INTERVAL_HOURS=${INTERVAL_HOURS:-24}
SRC=/data
DEST=/backups

backup() {
  ts=$(date +%Y%m%d-%H%M%S)
  tmp="$DEST/.tmp-$ts.tar.gz"
  out="$DEST/articles-$ts.tar.gz"
  count=$(ls "$SRC/articles" 2>/dev/null | grep -c '\.json$')
  # 書きかけのファイルを残さないよう、一時ファイルに作ってから名前を変える
  if tar -czf "$tmp" -C "$SRC" articles trash && mv "$tmp" "$out"; then
    size=$(wc -c < "$out" | awk '{ printf ($1 < 1048576) ? "%.0fKB" : "%.1fMB", ($1 < 1048576) ? ($1 / 1024 + 0.5) : ($1 / 1048576) }')
    echo "$(date '+%Y-%m-%d %H:%M') バックアップ完了: $(basename "$out") (記事 $count 件, $size)"
  else
    rm -f "$tmp"
    echo "$(date '+%Y-%m-%d %H:%M') バックアップ失敗 (保存先: $DEST)" >&2
    return 1
  fi
  find "$DEST" -maxdepth 1 -name 'articles-*.tar.gz' -mtime +"$KEEP_DAYS" -print -delete |
    sed 's#^.*/#  古いバックアップを削除: #'
}

mkdir -p "$DEST"
if [ "${1:-}" = "now" ]; then
  backup
  exit $?
fi

echo "自動バックアップ開始: ${INTERVAL_HOURS}時間ごと, ${KEEP_DAYS}日分を保存"
while true; do
  latest=$(ls -1t "$DEST"/articles-*.tar.gz 2>/dev/null | head -1)
  if [ -z "$latest" ] || [ -n "$(find "$latest" -mmin +$((INTERVAL_HOURS * 60)))" ]; then
    backup
  fi
  sleep 3600
done
