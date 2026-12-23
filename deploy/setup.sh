#!/bin/sh
# 游戏多设备测试平台：在目标 Linux 服务器上部署
# 前置：已解包迁移包并进入项目目录；目标机需安装 Podman 4.7+ 或 Docker。
# 用法：sh deploy/setup.sh
#   - 首次运行会生成 .env 并提示填写密钥，填完后再执行一次本脚本即可拉起
#   - 已有 .env 时直接构建并启动
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT/deploy"

echo "[1/5] 检测容器引擎"
if command -v podman >/dev/null 2>&1; then
  ENGINE="podman"
elif command -v docker >/dev/null 2>&1; then
  ENGINE="docker"
else
  echo "错误：未找到 podman 或 docker，请先安装。" >&2
  exit 1
fi
# podman compose 需要后端插件；docker 用 compose 子命令
if [ "$ENGINE" = "podman" ]; then
  if podman compose version >/dev/null 2>&1; then
    COMPOSE="podman compose"
  elif command -v podman-compose >/dev/null 2>&1; then
    COMPOSE="podman-compose"
  else
    echo "错误：podman compose 无后端。请安装 podman-compose（pip install podman-compose）或 docker-compose。" >&2
    exit 1
  fi
else
  if docker compose version >/dev/null 2>&1; then
    COMPOSE="docker compose"
  elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE="docker-compose"
  else
    echo "错误：docker compose 不可用，请安装 compose 插件。" >&2
    exit 1
  fi
fi
echo "  使用: $COMPOSE"

echo "[2/5] 检查 .env"
if [ ! -f .env ]; then
  cp .env.example .env
  # 补上 example 里没有、但 compose 必需的两个键
  cat >> .env <<'EOF'

# 多用户：admin 密码（首次创建、后续启动校准；请改成强口令）
ADMIN_PASSWORD=change-me-to-a-strong-password
# 会话 Cookie 签名密钥（生产务必改成随机长串，可用 openssl rand -hex 32 生成）
SESSION_SECRET=change-me-to-a-random-secret
EOF
  echo "  已由 .env.example 生成 deploy/.env，请编辑以下项后重新运行本脚本："
  echo "    BROWSERLESS_TOKEN / BROWSERLESS_IMAGE"
  echo "    RUSTFS_SECRET_KEY / S3_SECRET_KEY / S3_ACCESS_KEY"
  echo "    ADMIN_PASSWORD / SESSION_SECRET"
  echo "  生成随机密钥示例：openssl rand -hex 32"
  exit 0
fi
echo "  已存在"

echo "[3/5] 校验运行时数据目录权限"
mkdir -p "$ROOT/data"
# rootless 下 bind mount 需要目录属于当前用户；root 运行也无妨
chown -R "$(id -u):$(id -g)" "$ROOT/data" 2>/dev/null || true
echo "  data/ 已就绪"

echo "[4/5] 构建并启动容器（首次会拉取 Browserless / RustFS / Node 镜像，耐心等待）"
$COMPOSE up -d --build

echo "[5/5] 状态"
$COMPOSE ps
HOST_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo ""
echo "部署完成。访问: http://${HOST_IP:-<服务器IP>}:3000"
echo "生产环境请在前面加 Nginx/Caddy 做 TLS 与域名访问（容器本身只监听 3000、无 TLS）。"
