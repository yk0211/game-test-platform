#!/bin/sh
# 源机执行：构建并导出完整的容器镜像迁移包。
# 目标机用 deploy/import-images.sh 导入，无需在目标机编译、无需联网拉镜像。
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DEPLOY="$ROOT/deploy"
TMPDIR=${TMPDIR:-/tmp}

usage() {
  cat <<'EOF'
用法: sh deploy/export-images.sh [输出包路径]

不传路径时输出到项目根目录：gametest-migration-<时间戳>.tar.gz

包内含：
  - web / browserless / rustfs 三个服务的镜像（一个 images.tar）
  - compose.yaml、.env.example、import-images.sh（导入脚本，目标机无需另传）
  - 业务数据 data/ 默认不打包，需要时用 INCLUDE_DATA=1 打开

包外不含（需在目标机单独处理）：
  - deploy/.env：含密钥，请在目标机从 .env.example 重新生成并填写
  - data/ 业务数据：默认不随包迁移，请自行拷贝（含账号/游戏/用例/运行记录）
  - rustfs_data 卷：历史录屏对象存储，不在镜像内；如需保留请单独迁移该卷

构建策略（修复“打包进旧代码”问题）：
  - 构建前 untag 所有旧 web 镜像名，并用 --no-cache 强制重建；
  - 构建后校验镜像内 .output 产物时间戳，早于本次构建则直接报错退出，
    避免 podman 层缓存把几天前的旧代码打进迁移包。

可选环境变量：
  INCLUDE_DATA=1   打包 data/ 业务数据（默认关闭）
  VERIFY_TOKEN=串  新代码标志（如 signalStart），构建后在镜像 .output 内校验，缺则报错退出
  TMPDIR           临时目录（Windows Git Bash 下建议设为 /tmp）
EOF
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

# 修正 XDG_RUNTIME_DIR：su/sudo 切换用户后该变量常残留为别人的目录，导致
#   XDG_RUNTIME_DIR directory "/run/user/0" is not owned by the current user
# podman-compose 会把 podman --version 的失败误判成「未安装 podman」。
fix_podman_runtime() {
  command -v podman >/dev/null 2>&1 || return 0
  podman --version >/dev/null 2>&1 && return 0
  if [ "$(id -u)" = 0 ]; then
    # root 模式无需 rootless 的 XDG_RUNTIME_DIR，清掉残留值
    unset XDG_RUNTIME_DIR
  else
    want="/run/user/$(id -u)"
    if [ ! -d "$want" ]; then
      mkdir -p "$want" 2>/dev/null && chmod 700 "$want" 2>/dev/null || true
    fi
    [ -d "$want" ] && XDG_RUNTIME_DIR="$want"
  fi
  if podman --version >/dev/null 2>&1; then
    echo "已修正 XDG_RUNTIME_DIR，podman 可用（$(podman --version 2>/dev/null)）"
  fi
}

detect_engine() {
  fix_podman_runtime
  if command -v podman >/dev/null 2>&1; then
    ENGINE=podman
    if podman compose version >/dev/null 2>&1; then
      COMPOSE="podman compose"
    elif command -v podman-compose >/dev/null 2>&1; then
      COMPOSE="podman-compose"
    else
      echo "错误：podman 存在但没有 compose 插件，也没有 podman-compose" >&2
      exit 1
    fi
  elif command -v docker >/dev/null 2>&1; then
    if docker compose version >/dev/null 2>&1; then
      ENGINE=docker
      COMPOSE="docker compose"
    else
      echo "错误：docker 存在但没有 compose 插件" >&2
      exit 1
    fi
  else
    echo "错误：未找到 podman 或 docker" >&2
    exit 1
  fi
  echo "容器引擎：$ENGINE ($COMPOSE)"
}

# 从 .env 读单个值，不 source 整个文件（密钥里可能含 = 或特殊字符）
env_value() {
  key=$1
  file=$2
  [ -f "$file" ] || return 0
  sed -n "s/^${key}=//p" "$file" | tail -n 1 | tr -d '\r'
}

has_image() {
  if [ "$ENGINE" = podman ]; then
    podman image exists "$1" >/dev/null 2>&1
  else
    docker image inspect "$1" >/dev/null 2>&1
  fi
}

detect_engine

ENV_FILE="$DEPLOY/.env"
[ -f "$ENV_FILE" ] || ENV_FILE="$DEPLOY/.env.example"

WEB_IMAGE=$(env_value WEB_IMAGE "$ENV_FILE")
BROWSERLESS_IMAGE=$(env_value BROWSERLESS_IMAGE "$ENV_FILE")
RUSTFS_VERSION=$(env_value RUSTFS_VERSION "$ENV_FILE")
[ -n "$WEB_IMAGE" ] || WEB_IMAGE=gametest-web:latest
[ -n "$BROWSERLESS_IMAGE" ] || BROWSERLESS_IMAGE=ghcr.io/browserless/chromium:4.3.0
[ -n "$RUSTFS_VERSION" ] || RUSTFS_VERSION=1.0.0
RUSTFS_IMAGE="docker.io/rustfs/rustfs:$RUSTFS_VERSION"

compose() { $COMPOSE -f "$DEPLOY/compose.yaml" "$@"; }

# ---- 修复打包 bug：强制无缓存重建 web 镜像 ----
# 现象：源码已更新，但导出的 web.tar 里 .output 是几天前的旧构建（新功能不生效）。
# 根因：podman/buildah 的 layer cache 命中了旧层，compose build 没有真正重新构建。
# 对策：先 untag 所有可能的旧 web 镜像名，再 --no-cache 构建；构建后校验产物时间戳。
PROJECT=$(sed -n 's/^name:[[:space:]]*//p' "$DEPLOY/compose.yaml" | head -n 1 | tr -d '\r')
[ -n "$PROJECT" ] || PROJECT=$(basename "$ROOT")

echo "清理旧 web 镜像 tag（避免 build 缓存复用旧代码）"
for old in \
  "$PROJECT-web:latest" \
  "localhost/$PROJECT-web:latest" \
  "docker.io/library/$PROJECT-web:latest" \
  "$PROJECT-web" \
  "$WEB_IMAGE" \
  "localhost/$WEB_IMAGE"
do
  if has_image "$old"; then
    echo "  rmi: $old"
    $ENGINE image rm -f "$old" >/dev/null 2>&1 || true
  fi
done

echo "无缓存重建 web 镜像（compose build --no-cache web）"
BUILD_STARTED=$(date +%s 2>/dev/null || echo 0)
compose build --no-cache web

# 校验：镜像内 .output/server/index.mjs 的 mtime 必须 >= 构建开始时间，
# 否则说明 build 仍在复用旧产物，直接报错，避免又打出一个“旧代码包”。
verify_web_fresh() {
  probe=$($ENGINE run --rm --entrypoint node "$1" \
    -e "const fs=require('fs');const p='.output/server/index.mjs';if(!fs.existsSync(p))process.exit(3);process.stdout.write(String(Math.floor(fs.statSync(p).mtimeMs/1000)))" \
    2>/dev/null || true)
  case "$probe" in
    ''|*[!0-9]*|0)
      echo "  提示：无法读取镜像内产物时间戳，跳过新鲜度校验（人工确认 .output 时间）" >&2
      return 0 ;;
  esac
  if [ "$BUILD_STARTED" != 0 ] && [ "$probe" -lt "$BUILD_STARTED" ]; then
    echo "错误：web 镜像内产物是旧代码（产物时间 $probe < 构建开始 $BUILD_STARTED）。" >&2
    echo "  请确认源码已更新到本机、podman 无残留缓存后重试。" >&2
    return 1
  fi
  echo "  web 产物新鲜度校验通过（mtime=$probe）"

  # 可选：VERIFY_TOKEN=某段只在新版本出现的字符串（如 signalStart），
  # 在镜像 .output 内 grep，确认期望的新代码确实打进了包。
  if [ -n "${VERIFY_TOKEN:-}" ]; then
    echo "  校验新代码标志：$VERIFY_TOKEN"
    if ! $ENGINE run --rm --entrypoint node -e "VERIFY_TOKEN=$VERIFY_TOKEN" "$1" -e \
      "const fs=require('fs'),path=require('path');const tok=process.env.VERIFY_TOKEN;let hit=false;const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else if(e.isFile()&&/\.(mjs|js|cjs|json)$/.test(e.name)){try{if(fs.readFileSync(p,'utf8').includes(tok)){hit=true;return}}catch(_){}}}};walk('.output/server');process.exit(hit?0:1)" \
      >/dev/null 2>&1; then
      echo "错误：镜像内未找到新代码标志 $VERIFY_TOKEN，疑似打包了旧代码。" >&2
      return 1
    fi
    echo "  新代码标志校验通过"
  fi
}

# compose 实现差异：docker compose 按 image: 字段打 tag，
# podman-compose（classic builder）实际打成 <project>-web:latest。
# 两种名字都要识别，并给同一个镜像补上 WEB_IMAGE tag，目标机按哪个名字找都能命中。
WEB_TAGS=""
for cand in \
  "$PROJECT-web:latest" \
  "localhost/$PROJECT-web:latest" \
  "docker.io/library/$PROJECT-web:latest" \
  "$PROJECT-web" \
  "$WEB_IMAGE"
do
  if has_image "$cand"; then
    case " $WEB_TAGS " in
      *" $cand "*) ;;
      *) WEB_TAGS="$WEB_TAGS $cand" ;;
    esac
  fi
done
if [ -z "$WEB_TAGS" ]; then
  WEB_TAGS=$($ENGINE images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -- '-web' | head -n 5 | tr '\n' ' ')
fi
[ -n "$WEB_TAGS" ] || { echo "错误：构建后未找到 web 镜像（检查 compose build 日志）" >&2; exit 1; }

first_web=$(printf '%s' "$WEB_TAGS" | awk '{print $1}')
verify_web_fresh "$first_web" || exit 1
if ! has_image "$WEB_IMAGE"; then
  echo "补打 tag：$first_web -> $WEB_IMAGE"
  $ENGINE tag "$first_web" "$WEB_IMAGE"
  WEB_TAGS="$WEB_TAGS $WEB_IMAGE"
fi
echo "web 镜像 tags:$WEB_TAGS"

for img in "$BROWSERLESS_IMAGE" "$RUSTFS_IMAGE"; do
  if has_image "$img"; then
    echo "镜像已存在：$img"
  else
    echo "拉取镜像：$img"
    $ENGINE pull "$img"
  fi
done

TMP=$(mktemp -d "${TMPDIR}/gametest-migration.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

echo "分别导出镜像（每个镜像一个 tar）…"
# 关键：绝不能把多个镜像 save 到同一个 tar。
# 实测 podman save -o images.tar <web tags> <browserless> <rustfs> 后，
# 目标机 load 会把所有 tag 串到同一个 image ID（都是 web 镜像），
# 导致 browserless/rustfs 容器实际跑 web 应用：CDP 握手超时、rustfs 9000 拒连。
# web 只导出一个 tag，其余别名在导入端用 podman tag 补齐。
$ENGINE save -o "$TMP/web.tar" "$first_web"
$ENGINE save -o "$TMP/browserless.tar" "$BROWSERLESS_IMAGE"
$ENGINE save -o "$TMP/rustfs.tar" "$RUSTFS_IMAGE"

cp "$DEPLOY/compose.yaml" "$TMP/compose.yaml"
cp "$DEPLOY/.env.example" "$TMP/.env.example"
# 把当前导入脚本一并打包：目标机即使只有旧脚本，也会自动切换到包内版本执行
cp "$DEPLOY/import-images.sh" "$TMP/import-images.sh"
chmod +x "$TMP/import-images.sh" 2>/dev/null || true
# 记录实际使用的镜像名：模板里的 BROWSERLESS_IMAGE 可能是默认值，
# 目标机若直接用模板会去拉一个包里根本没有的镜像
{
  echo "BROWSERLESS_IMAGE=$BROWSERLESS_IMAGE"
  echo "RUSTFS_VERSION=$RUSTFS_VERSION"
  echo "WEB_IMAGE=$WEB_IMAGE"
} > "$TMP/runtime-images.env"
if [ -d "$ROOT/data" ] && [ "${INCLUDE_DATA:-0}" = "1" ]; then
  echo "打包业务数据 data/ …"
  cp -R "$ROOT/data" "$TMP/data"
fi

{
  echo "Game Test Platform 镜像迁移包"
  echo "导出时间: $(date '+%Y-%m-%d %H:%M:%S %z')"
  echo "源主机: $(hostname 2>/dev/null || echo unknown)"
  echo "容器引擎: $ENGINE"
  echo
  echo "镜像清单:"
  echo "  web 镜像 tags:$WEB_TAGS"
  echo "  $BROWSERLESS_IMAGE      (browserless-1 / browserless-2 / browserless-3)"
  echo "  $RUSTFS_IMAGE           (rustfs)"
  echo
  echo "文件清单:"
  echo "  web.tar            web 镜像"
  echo "  browserless.tar    browserless 镜像"
  echo "  rustfs.tar         rustfs 镜像"
  echo "  compose.yaml       服务编排"
  echo "  .env.example         环境变量模板"
  echo "  runtime-images.env   实际镜像名（导入时会覆盖模板默认值）"
  echo "  import-images.sh     导入脚本（目标机自动切换到此版本，无需另传）"
  echo "  data/                业务数据（仅 INCLUDE_DATA=1 时包含）"
  echo
  echo "未包含:"
  echo "  deploy/.env   含密钥，不随包迁移"
  echo "  rustfs_data   历史录屏卷，需单独迁移"
  echo
  echo "导入: sh import-images.sh <本包路径>   （用包内脚本即可，会自动切换）"
} > "$TMP/MANIFEST.txt"

OUT=${1:-"$ROOT/gametest-migration-$(date +%Y%m%d-%H%M%S).tar.gz"}
mkdir -p "$(dirname "$OUT")"
tar czf "$OUT" -C "$TMP" .
echo "迁移包已生成：$OUT"
echo "重要：密钥请在目标机重新生成；历史录屏卷 rustfs_data 不在此包内。"
