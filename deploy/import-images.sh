#!/bin/sh
# 目标机执行：导入迁移包中的镜像与配置，直接启动服务（不编译、不拉镜像）。
set -eu

TMPDIR=${TMPDIR:-/tmp}

usage() {
  cat <<'EOF'
用法: sh deploy/import-images.sh <迁移包.tar.gz>

导入内容：镜像、compose.yaml、.env.example；迁移包若含 data/ 则一并恢复
默认在「迁移包所在目录」下创建 deploy/ 和 data/，无需预先建好项目目录
导入后自动移除 compose 中的 build 段（目标机没有源码/Dockerfile，只用已导入镜像）
导入后固定 web 镜像名（podman-compose 对 ${VAR:-default} 插值支持不完整）
启动前强制删除旧容器并重建（避免 podman-compose 复用配置错误的旧容器）
迁移包内含 import-images.sh；若当前用的是旧脚本，会自动切换到包内版本执行
目标机只需这一个包 + 任意一份脚本，无需再单独更新脚本文件
已有的 compose.yaml 会先备份为 compose.yaml.bak.<时间戳>

密钥处理（无需手动编辑任何文件）：
  .env 中仍为 change-me 占位值的项会自动生成随机值写回
  自动生成的 admin 密码会打印在屏幕，并保存到 deploy/.generated-admin-password
  已有真实值的项不会被覆盖

可选环境变量：
  KEEP_COMPOSE=1   保留目标机现有 compose.yaml，不覆盖
  TARGET_DIR=路径  显式指定部署根目录，默认取迁移包所在目录；其下创建 deploy/ 和 data/
  TMPDIR           临时目录（Windows Git Bash 下建议设为 /tmp）
EOF
}

case "${1:-}" in
  -h|--help|"") usage; exit 0 ;;
esac

PKG=$1
if [ ! -f "$PKG" ]; then
  echo "错误：迁移包不存在：$PKG" >&2
  exit 1
fi

# 部署根目录以迁移包所在目录为准（与包同级），可用 TARGET_DIR 显式覆盖。
# 注意 compose.yaml 里 data 卷写的是 ../data，必须保持 deploy/ 与 data/ 同级。
if [ -n "${TARGET_DIR:-}" ]; then
  mkdir -p "$TARGET_DIR"
  ROOT=$(CDPATH= cd -- "$TARGET_DIR" && pwd)
else
  ROOT=$(CDPATH= cd -- "$(dirname -- "$PKG")" && pwd)
fi
DEPLOY="$ROOT/deploy"
echo "部署目录：$DEPLOY"

# 自更新：迁移包里带了当前版本的导入脚本。若目标机用的是旧脚本，这里自动切换到包内版本，
# 避免旧脚本缺少新逻辑（如固定镜像名、打别名）导致部署失败。GAMETEST_IMPORT_SELFUPDATED 防循环。
if [ "${GAMETEST_IMPORT_SELFUPDATED:-0}" != "1" ]; then
  SELF_TMP=$(mktemp -d "${TMPDIR}/gametest-selfupdate.XXXXXX")
  # 包内路径可能是 ./import-images.sh 或 import-images.sh，两种都试
  tar xzf "$PKG" -C "$SELF_TMP" ./import-images.sh 2>/dev/null \
    || tar xzf "$PKG" -C "$SELF_TMP" import-images.sh 2>/dev/null \
    || true
  if [ -f "$SELF_TMP/import-images.sh" ]; then
    if [ ! -f "$0" ] || ! cmp -s "$0" "$SELF_TMP/import-images.sh" 2>/dev/null; then
      echo "检测到迁移包内含更新的导入脚本，自动切换后继续…"
      mkdir -p "$DEPLOY"
      cp "$SELF_TMP/import-images.sh" "$DEPLOY/import-images.sh"
      chmod +x "$DEPLOY/import-images.sh" 2>/dev/null || true
      rm -rf "$SELF_TMP" || true
      GAMETEST_IMPORT_SELFUPDATED=1 exec sh "$DEPLOY/import-images.sh" "$@"
    fi
  fi
  rm -rf "$SELF_TMP" || true
fi

# 修正 XDG_RUNTIME_DIR：su/sudo 切换用户后该变量常残留为别人的目录，导致
#   XDG_RUNTIME_DIR directory "/run/user/0" is not owned by the current user
# podman-compose 会把 podman --version 的失败误判成「未安装 podman」。
fix_podman_runtime() {
  command -v podman >/dev/null 2>&1 || return 0
  podman --version >/dev/null 2>&1 && return 0
  if [ "$(id -u)" = 0 ]; then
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

# 生成随机密钥：优先 openssl，其次 /dev/urandom，最后用 时间+PID 兜底
gen_secret() {
  if command -v openssl >/dev/null 2>&1; then
    v=$(openssl rand -hex 24 2>/dev/null || true)
    [ -n "$v" ] && { printf '%s' "$v"; return; }
  fi
  if [ -r /dev/urandom ]; then
    v=$(od -An -N24 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n')
    [ -n "$v" ] && { printf '%s' "$v"; return; }
  fi
  printf '%s%s%s' "$(date +%s)" "$$" "$(date +%N 2>/dev/null || echo rand)"
}

# 就地替换 .env 中某个 key 的值（不用 sed -i，兼容 macOS/BusyBox）
set_env_value() {
  key=$1
  val=$2
  file=$3
  tmp="${file}.tmp.$$"
  awk -v k="$key" -v v="$val" '
    index($0, k "=") == 1 { print k "=" v; next }
    { print }
  ' "$file" > "$tmp"
  cat "$tmp" > "$file"
  rm -f "$tmp"
}

detect_engine

# 目标机可能只拷了本脚本、没有项目目录，先建好再写文件
mkdir -p "$DEPLOY"
mkdir -p "$ROOT/data"
chown "$(id -u):$(id -g)" "$DEPLOY" "$ROOT/data" 2>/dev/null || true

TMP=$(mktemp -d "${TMPDIR}/gametest-import.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

echo "解包迁移包 …"
tar xzf "$PKG" -C "$TMP"
# 新包：三个镜像各自一个 tar；旧包：单个 images.tar（兼容，但需事后校验 ID）
NEW_LAYOUT=1
if [ -f "$TMP/web.tar" ] && [ -f "$TMP/browserless.tar" ] && [ -f "$TMP/rustfs.tar" ]; then
  NEW_LAYOUT=1
elif [ -f "$TMP/images.tar" ]; then
  NEW_LAYOUT=0
fi
for f in compose.yaml .env.example; do
  [ -f "$TMP/$f" ] || { echo "错误：迁移包缺少 $f" >&2; exit 1; }
done
if [ "$NEW_LAYOUT" = 1 ]; then
  echo "迁移包布局：每个镜像独立 tar（推荐）"
else
  echo "迁移包布局：单 images.tar（旧版，load 后需校验镜像 ID）"
fi
# 旧包可能没有 runtime-images.env，用空文件兜底
[ -f "$TMP/runtime-images.env" ] || : > "$TMP/runtime-images.env"
[ -f "$TMP/MANIFEST.txt" ] && cat "$TMP/MANIFEST.txt"

echo "导入镜像 …"
if [ "$NEW_LAYOUT" = 1 ]; then
  # 捕获 load 输出，解析本次导入的 web 镜像真实 tag/ID。
  # 关键：绝不能用目标机 .env 里的 WEB_IMAGE 去探测——那是上次部署残留的旧值，
  # 会命中旧镜像（表现为"部署了但代码没变"）。镜像来源只认本次 load 的结果。
  WEB_LOAD_OUT=$($ENGINE load -i "$TMP/web.tar" 2>&1)
  printf '%s\n' "$WEB_LOAD_OUT"
  NEW_WEB_REF=$(printf '%s\n' "$WEB_LOAD_OUT" | sed -n 's/.*Loaded image: //p' | head -n 1 | tr -d '\r')
  if [ -z "$NEW_WEB_REF" ]; then
    NEW_WEB_REF=$(printf '%s\n' "$WEB_LOAD_OUT" | sed -n 's/.*Loaded image ID: //p' | head -n 1 | tr -d '\r')
  fi
  $ENGINE load -i "$TMP/browserless.tar"
  $ENGINE load -i "$TMP/rustfs.tar"
else
  $ENGINE load -i "$TMP/images.tar"
  NEW_WEB_REF=""
fi

# 解析本次导入的 web 镜像 ID：优先用 load 输出的名字，其次用包内 runtime-images.env。
image_id() { $ENGINE image inspect --format '{{.Id}}' "$1" 2>/dev/null || true; }
PKG_WEB_IMAGE=$(grep '^WEB_IMAGE=' "$TMP/runtime-images.env" | head -n 1 | cut -d= -f2- || true)
NEW_WEB_ID=""
if [ -n "$NEW_WEB_REF" ]; then
  NEW_WEB_ID=$(image_id "$NEW_WEB_REF")
fi
if [ -z "$NEW_WEB_ID" ] && [ -n "$PKG_WEB_IMAGE" ]; then
  # 短名 gametest-web:latest 在 podman 下规范化为 docker.io/library/...，先查这个
  for c in "docker.io/library/$PKG_WEB_IMAGE" "localhost/$PKG_WEB_IMAGE" "$PKG_WEB_IMAGE"; do
    NEW_WEB_ID=$(image_id "$c")
    [ -n "$NEW_WEB_ID" ] && break
  done
fi
echo "本次导入的 web 镜像 ID：${NEW_WEB_ID:-未解析到}"

if [ -f "$DEPLOY/compose.yaml" ] && [ "${KEEP_COMPOSE:-0}" != "1" ]; then
  BAK="$DEPLOY/compose.yaml.bak.$(date +%Y%m%d-%H%M%S)"
  cp "$DEPLOY/compose.yaml" "$BAK"
  echo "已备份原 compose.yaml → $BAK"
fi
if [ "${KEEP_COMPOSE:-0}" != "1" ]; then
  cp "$TMP/compose.yaml" "$DEPLOY/compose.yaml"
fi

# 目标机只有镜像、没有源码和 Dockerfile。podman-compose（classic builder）在 up 时
# 只要 compose 里还有 build: 就会无条件重新构建，报 "Dockerfile not found"。
# 导入场景下去掉 build 段，只保留 image:，确保使用已导入的镜像启动。
strip_build() {
  # 只删除比 build: 缩进更深的子行；同缩进的 image:/restart:/ports: 等必须保留，
  # 否则整个服务变成空值，podman-compose 解析时会报 "NoneType is not a container"。
  awk '
    /^[[:space:]]*build:/ {
      match($0, /^[[:space:]]*/)
      build_indent = RLENGTH
      in_build = 1
      next
    }
    in_build {
      match($0, /^[[:space:]]*/)
      if (RLENGTH > build_indent) next
      in_build = 0
    }
    { print }
  ' "$1"
}
if grep -q '^[[:space:]]*build:' "$DEPLOY/compose.yaml"; then
  if [ "${KEEP_COMPOSE:-0}" = "1" ]; then
    BAK="$DEPLOY/compose.yaml.bak.$(date +%Y%m%d-%H%M%S)"
    cp "$DEPLOY/compose.yaml" "$BAK"
    echo "已备份原 compose.yaml → $BAK"
  fi
  STRIPPED="$DEPLOY/compose.yaml.stripped.$$"
  strip_build "$DEPLOY/compose.yaml" > "$STRIPPED"
  cat "$STRIPPED" > "$DEPLOY/compose.yaml"
  rm -f "$STRIPPED"
  echo "已移除 compose 中的 build 段（目标机无源码/Dockerfile，改用已导入镜像）"
fi
cp "$TMP/.env.example" "$DEPLOY/.env.example"

ENV_FILE="$DEPLOY/.env"
NEW_ENV=0
if [ -f "$ENV_FILE" ]; then
  echo "保留已有 deploy/.env（已有值不覆盖，仅自动补全 change-me 占位项）"
else
  cp "$TMP/.env.example" "$ENV_FILE"
  NEW_ENV=1
  echo "已从模板生成 deploy/.env"
fi

# 用导出时记录的实际镜像名覆盖模板默认值（避免 compose 去拉包里没有的镜像）
# 仅在新生成 .env 时覆盖，不改动目标机已有的 .env
if [ "$NEW_ENV" = 1 ]; then
  for key in BROWSERLESS_IMAGE RUSTFS_VERSION WEB_IMAGE; do
    val=$(grep "^${key}=" "$TMP/runtime-images.env" | head -n 1 | cut -d= -f2- || true)
    if [ -n "$val" ] && grep -q "^${key}=" "$ENV_FILE"; then
      set_env_value "$key" "$val" "$ENV_FILE"
    fi
  done
fi

# 兼容旧模板：缺这两项就补入占位值，随后统一自动生成
for key in ADMIN_PASSWORD SESSION_SECRET; do
  if ! grep -q "^${key}=" "$ENV_FILE"; then
    echo "${key}=change-me-${key}" >> "$ENV_FILE"
  fi
done

# 自动生成占位密钥：admin 密码 / 会话密钥 / browserless token / rustfs 与 s3 密钥
# 只处理 change-me 占位，已有真实值原样保留
AUTO_ADMIN=""
if grep -q '^ADMIN_PASSWORD=change-me' "$ENV_FILE"; then
  AUTO_ADMIN="Aa1!$(gen_secret)"
  set_env_value ADMIN_PASSWORD "$AUTO_ADMIN" "$ENV_FILE"
fi
if grep -q '^SESSION_SECRET=change-me' "$ENV_FILE"; then
  set_env_value SESSION_SECRET "$(gen_secret)" "$ENV_FILE"
fi
if grep -q '^BROWSERLESS_TOKEN=change-me' "$ENV_FILE"; then
  set_env_value BROWSERLESS_TOKEN "$(gen_secret)" "$ENV_FILE"
fi

# rustfs 与 s3 的密钥必须一致：任一为占位值时，按已有真实值或新生成值统一写入
if grep -q '^RUSTFS_SECRET_KEY=change-me' "$ENV_FILE" || grep -q '^S3_SECRET_KEY=change-me' "$ENV_FILE"; then
  rs=$(grep '^RUSTFS_SECRET_KEY=' "$ENV_FILE" | head -n 1 | cut -d= -f2-)
  s3=$(grep '^S3_SECRET_KEY=' "$ENV_FILE" | head -n 1 | cut -d= -f2-)
  case "$rs" in
    change-me*|"") case "$s3" in change-me*|"") shared=$(gen_secret) ;; *) shared=$s3 ;; esac ;;
    *) shared=$rs ;;
  esac
  set_env_value RUSTFS_SECRET_KEY "$shared" "$ENV_FILE"
  set_env_value S3_SECRET_KEY "$shared" "$ENV_FILE"
fi

if [ -n "$AUTO_ADMIN" ]; then
  echo "$AUTO_ADMIN" > "$DEPLOY/.generated-admin-password"
  chmod 600 "$DEPLOY/.generated-admin-password" 2>/dev/null || true
  echo "============================================================"
  echo "已自动生成 admin 密码：$AUTO_ADMIN"
  echo "也已保存到 deploy/.generated-admin-password（权限 600）"
  echo "请妥善保管；登录账号 admin，密码即上面这串。"
  echo "============================================================"
fi

# 兜底检查：若仍有占位值则停止，避免弱口令启动
if grep -q 'change-me' "$ENV_FILE"; then
  echo "错误：deploy/.env 仍有 change-me 占位值，请手动处理后重试。" >&2
  exit 1
fi

if [ -d "$TMP/data" ]; then
  echo "恢复业务数据 data/ …"
  mkdir -p "$ROOT/data"
  cp -R "$TMP/data/." "$ROOT/data/"
fi
# rootless Podman 下容器内 root 映射为宿主机当前用户，data/ 属主必须是当前用户
if [ -d "$ROOT/data" ]; then
  chown -R "$(id -u):$(id -g)" "$ROOT/data" 2>/dev/null || true
fi

# ---- 修复"部署了但代码没变"根因 ----
# 旧逻辑从目标机 .env 读 WEB_IMAGE 再探测 tag，若用户保留了旧 .env，
# 会命中上次部署残留的旧镜像（tag 名相同但 ID 不同），compose 就被写死指向旧代码。
# 新逻辑：只认本次 load 进来的 NEW_WEB_ID，把自己的 tag 覆盖到所有别名，
# 这样无论 podman-compose 按 image 还是 <project>_web 找，都指向新镜像。
PROJECT=$(sed -n 's/^name:[[:space:]]*//p' "$DEPLOY/compose.yaml" | head -n 1 | tr -d '\r')
[ -n "$PROJECT" ] || PROJECT=$(basename "$ROOT")

if [ -n "$NEW_WEB_ID" ]; then
  # 用本次导入的镜像 ID 反查一个可用的规范名，后续统一用 NEW_WEB_ID 打 tag
  WEB_SRC="$NEW_WEB_REF"
  [ -n "$WEB_SRC" ] || WEB_SRC="docker.io/library/${PKG_WEB_IMAGE:-gametest-web:latest}"
  echo "强制使用本次导入的 web 镜像：$WEB_SRC（ID=$NEW_WEB_ID）"

  # 把所有可能被 podman-compose 命中的别名重新指向新镜像，覆盖旧 tag
  for alias in \
    "$PKG_WEB_IMAGE" "localhost/$PKG_WEB_IMAGE" "docker.io/library/$PKG_WEB_IMAGE" \
    "gametest-web:latest" "localhost/gametest-web:latest" \
    "${PROJECT}-web:latest" "localhost/${PROJECT}-web:latest" \
    "${PROJECT}_web:latest" "localhost/${PROJECT}_web:latest" "${PROJECT}_web"
  do
    [ -n "$alias" ] || continue
    $ENGINE tag "$NEW_WEB_ID" "$alias" >/dev/null 2>&1 || true
  done
else
  echo "警告：未能解析本次导入的 web 镜像 ID，回退到按 tag 探测（可能命中旧镜像）" >&2
  WEB_CAND=$(grep '^WEB_IMAGE=' "$ENV_FILE" | head -n 1 | cut -d= -f2- || true)
  WEB_SRC=""
  for cand in "$WEB_CAND" "${WEB_CAND#localhost/}" "docker.io/library/gametest-web:latest" \
              "localhost/gametest-web:latest" "gametest-web:latest"; do
    [ -n "$cand" ] || continue
    if $ENGINE image inspect "$cand" >/dev/null 2>&1; then WEB_SRC="$cand"; break; fi
  done
  [ -n "$WEB_SRC" ] || WEB_SRC="localhost/gametest-web:latest"
fi

# 校验三个镜像的 ID 必须互不相同。旧版单 tar 会把所有 tag 串到同一个 image，
# 导致 browserless/rustfs 容器跑成 web 应用（CDP 握手超时、rustfs 9000 拒连）。
BL_IMAGE=$(grep '^BROWSERLESS_IMAGE=' "$TMP/runtime-images.env" | head -n 1 | cut -d= -f2- || true)
RS_VER=$(grep '^RUSTFS_VERSION=' "$TMP/runtime-images.env" | head -n 1 | cut -d= -f2- || true)
[ -n "$BL_IMAGE" ] || BL_IMAGE=$(grep '^BROWSERLESS_IMAGE=' "$DEPLOY/.env.example" | head -n 1 | cut -d= -f2- || true)
[ -n "$RS_VER" ] || RS_VER=$(grep '^RUSTFS_VERSION=' "$DEPLOY/.env.example" | head -n 1 | cut -d= -f2- || true)
[ -n "$RS_VER" ] || RS_VER=1.0.0
RS_IMAGE="docker.io/rustfs/rustfs:$RS_VER"
WEB_ID=$(image_id "$WEB_SRC")
BL_ID=$(image_id "$BL_IMAGE")
RS_ID=$(image_id "$RS_IMAGE")
if { [ -n "$WEB_ID" ] && [ "$WEB_ID" = "$BL_ID" ]; } || { [ -n "$WEB_ID" ] && [ "$WEB_ID" = "$RS_ID" ]; }; then
  echo "错误：镜像 tag 串味！web / browserless / rustfs 指向同一个 image（$WEB_ID）。" >&2
  echo "  请改用新版 export-images.sh 重新导出（每个镜像单独存 tar）后重新导入。" >&2
  exit 1
fi
# 兜底校验：compose 最终用的 web 镜像必须就是本次导入的那个，防止仍指向旧镜像
if [ -n "$NEW_WEB_ID" ] && [ "$WEB_ID" != "$NEW_WEB_ID" ]; then
  echo "错误：web 镜像仍指向旧镜像！compose 用 $WEB_ID，本次导入的是 $NEW_WEB_ID。" >&2
  exit 1
fi
echo "镜像 ID 校验通过：web=${WEB_ID:-?} browserless=${BL_ID:-?} rustfs=${RS_ID:-?}"

# ① 写死 web 服务的 image（避开 ${VAR:-default} 插值，也兼容上次导入已写死的旧 compose）
# 只改 web 服务段（services 下第一个二级 key 通常就是 web），绝不碰 browserless/rustfs。
FIXED_COMPOSE="$DEPLOY/compose.yaml.fixed.$$"
awk -v img="$WEB_SRC" '
  /^services:[[:space:]]*$/ { in_services=1; print; next }
  in_services && /^[^[:space:]#]/ { in_services=0 }
  # 服务定义行可能是 "  browserless-1: &bl" / "  browserless-2: { <<: *bl }" / "  browserless-3: { <<: *bl }"，
  # 冒号后带锚点/合并语法，不能用 :[[:space:]]*$ 收尾，否则匹配不上导致 in_web 残留、
  # 把后续服务的 image 也改成 web 镜像（browserless 跑成 web → CDP 握手超时）。
  in_services && /^  [A-Za-z0-9_-]+:/ {
    svc=$0; sub(/^  /,"",svc); sub(/:.*/,"",svc)
    in_web = (svc=="web")
    print; next
  }
  in_web && /^[[:space:]]*image:[[:space:]]*/ {
    match($0, /^[[:space:]]*/)
    printf "%simage: %s\n", substr($0, 1, RLENGTH), img
    next
  }
  { print }
' "$DEPLOY/compose.yaml" > "$FIXED_COMPOSE"
cat "$FIXED_COMPOSE" > "$DEPLOY/compose.yaml"
rm -f "$FIXED_COMPOSE"

# ② 打别名兜底：podman-compose 可能忽略 image 而按 <project>_web 找镜像
for alias in "${PROJECT}_web:latest" "localhost/${PROJECT}_web:latest" "${PROJECT}_web"; do
  $ENGINE tag "$WEB_SRC" "$alias" 2>/dev/null || true
done
echo "web 镜像：$WEB_SRC；已固定 image 并补充别名 ${PROJECT}_web"

echo "启动服务（使用已导入镜像，不重新构建）…"
# 关键：先删除旧容器再 up。
# podman-compose 1.0.6 在同名容器已存在时不会因配置变化而重建，会直接复用旧容器。
# 若旧容器是用损坏的 compose（如 strip_build 早期 bug）或旧脚本创建的，其 command/ports
# 会错误地固化成 web 的 "node .output/server/index.mjs" 与 3000/tcp，
# 表现为 browserless/rustfs 容器跑成 web 服务：CDP 握手超时、rustfs 9000 ECONNREFUSED。
# 只有 down + 强制清理残留后用当前 compose 重新 create，command/ports/network 才会正确。
$COMPOSE -f "$DEPLOY/compose.yaml" down 2>/dev/null || true
# 兜底：down 可能因容器状态异常漏删，强制清理仍存在的同 project 容器
for cid in $($ENGINE ps -aq --filter "name=${PROJECT}_" 2>/dev/null || true); do
  $ENGINE rm -f "$cid" >/dev/null 2>&1 || true
done
$COMPOSE -f "$DEPLOY/compose.yaml" up -d

echo "当前状态："
$COMPOSE -f "$DEPLOY/compose.yaml" ps
echo "完成。若需历史录屏，请另外迁移 rustfs_data 卷。"
