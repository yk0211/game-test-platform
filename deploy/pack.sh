#!/bin/sh
# 游戏多设备测试平台：在源机器生成迁移包
# 用法：sh deploy/pack.sh [输出 tar.gz 路径]
#   - 默认输出到项目上级目录，文件名带时间戳
#   - 默认不打包 deploy/.env（含密码/密钥）；确需原样迁移时：KEEP_ENV=1 sh deploy/pack.sh
# 说明：打包源码 + deploy 配置 + data 运行时数据；依赖与构建产物由目标机重新生成。
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
OUT=${1:-"$(dirname "$ROOT")/gametest-migrate-$(date +%Y%m%d-%H%M%S).tar.gz"}
KEEP_ENV=${KEEP_ENV:-0}

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT HUP INT TERM
APP=game-test-platform
mkdir -p "$STAGE/$APP"

echo "[1/3] 复制源码（排除 node_modules / 构建产物 / 数据）"
tar -C "$ROOT" -cf - \
  --exclude='./node_modules' --exclude='./.output' --exclude='./.nuxt' \
  --exclude='./.data' --exclude='./data' --exclude='./.git' \
  --exclude='*.log' \
  . | tar -C "$STAGE/$APP" -xf -

echo "[2/3] 处理敏感配置"
if [ "$KEEP_ENV" != "1" ]; then
  rm -f "$STAGE/$APP/deploy/.env"
  echo "  deploy/.env 未打包（目标机需重新生成密钥）"
else
  echo "  deploy/.env 已打包（含密码/密钥，请走安全通道传输）"
fi

echo "[3/3] 复制运行时数据"
cp -a "$ROOT/data" "$STAGE/$APP/data"

tar -C "$STAGE" -czf "$OUT" "$APP"

echo ""
echo "迁移包已生成: $OUT"
echo "大小: $(du -h "$OUT" | cut -f1)"
echo ""
echo "传输到目标机后："
echo "  tar -xzf $(basename "$OUT") && cd $APP && sh deploy/setup.sh"
