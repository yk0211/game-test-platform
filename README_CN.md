# 游戏多设备测试平台（MVP）

[English](./README.md) · **简体中文**

在同一脚本下对多个移动设备画像并行测试的最小平台。单个 **Nuxt 4** 进程承载 UI、REST API、内存队列和 WebSocket Hub。浏览器兼容由 **Browserless**（Chrome）提供，产物存到 **RustFS**（S3 兼容）。无 Redis、无 PostgreSQL、无 Caddy。

容器运行时用 **Podman**（rootless 优先），应用代码本身不依赖 Docker。

## 功能特性

- 一个用例可跨多个设备画像运行，也可从**单个画像开多个独立窗口**——每个窗口是独立浏览器进程与 Context，Cookie、存储、生命周期互不干扰。
- **实时设备墙**：观看每路 screencast，可点击、滑动、输入文本到正在运行的游戏，实现人工接管。
- **`manual` 人工步骤无超时**——测试何时结束由你决定，顶部「结束全部窗口」一键收尾。
- **按需截图/录屏**：在设备墙上想什么时候抓就什么时候抓，不由 DSL 自动触发。
- 混合引擎用例：H5 大厅 → Cocos 2.x/3.x 游戏，一个脚本里同时做 DOM 与引擎就绪检测。

## 效果图

从单个 `iPhone 17 Pro Max` 画像开出的 4 个独立窗口并行运行。每个窗口都有独立的实时画面、截图/录屏按钮和人工接管控件。

![四窗口设备墙效果图](./docs/screenshot-device-wall.png)

## 架构

```
浏览器 ──HTTP/WS──> Nuxt 4（单进程）
                      │  UI + API + p-queue + WebSocket Hub + JSON 存储
                      ├─ CDP ─> browserless-1  (常驻 Chrome，最多 6 Context)
                      ├─ CDP ─> browserless-2  (常驻 Chrome，最多 6 Context)
                      ├─ CDP ─> browserless-3  (常驻 Chrome，最多 6 Context)
                      └─ S3  ─> rustfs         (截图 / 录屏)
```

三个常驻 Chrome 实例组成浏览器池，每个实例承载最多 6 个隔离 Context。任务按负载分配到最空闲实例，全局最多 18 个活跃实例；单用户单次创建和累计活跃均为 6 个。画面帧源统一为 `Page.startScreencast`，不与 `captureScreenshot` 并发。

## 技术栈

- Nuxt 4 / Nitro（单进程：UI + API + WebSocket）
- playwright-core（`connectOverCDP`）
- p-queue（内存队列，并发上限 10）
- yaml（DSL 解析）
- @aws-sdk/client-s3（对接 RustFS）
- ffmpeg（screencast → mp4，默认关闭）
- Podman Compose（部署；无守护进程、rootless）

## 快速开始

```bash
npm install
npm run dev
# 打开 http://localhost:3000
```

本地开发需要可访问的 Browserless 和 S3 端点。最简单的方式是先用 Podman Compose 起依赖（见下）。

## Podman 部署

前置：Podman 4.7+（`podman --version`）。`podman compose` 需要后端——安装 `podman-compose`（pip）或确保有 `docker-compose`。

```bash
cd deploy
cp .env.example .env
# 编辑 .env：设置 BROWSERLESS_TOKEN、RUSTFS 密钥
podman compose up -d --build
# 打开 http://<host>:3000
```

说明：

- 容器 **rootless** 运行，无 daemon；`web` 直接监听 `:3000`，无反代、无 TLS，适合内网。公网访问请自行加网关。
- 宿主机 `../data` 挂到容器 `/app/data`，带 `:Z`（SELinux 重打标签）。目录需属于当前用户。
- 镜像均用全限定名，避免 Podman 短名歧义。
- 资源限制用 Compose 顶层 `cpus` / `mem_limit`，不用 Swarm 专属的 `deploy.resources.limits`。
- **Browserless v1** 用 `CONNECTION_TIMEOUT`（默认 60 秒）。`compose.yaml` 里已设为 `-1` 禁用——否则长会话跑满 60 秒会被 SIGKILL，实时画面定格。

开机自启（可选）：rootless 下 `restart: unless-stopped` 不跨宿主机重启。按 `deploy/gametest-compose.service` 顶部注释安装为 systemd user unit；必要时先 `loginctl enable-linger $USER`。

常用运维命令：

```bash
podman compose ps                 # 看状态
podman compose logs -f web        # 跟日志
podman compose restart web        # 重启应用
podman compose down               # 停止并移除容器（保留 named volume）
podman compose down -v            # 连 rustfs_data 卷一起删（会丢产物，慎用）
podman compose exec web sh        # 进容器排查
```

> 执行 `podman compose up -d --build web` 重建会连带重启 Browserless 容器，断开活跃 CDP 会话。重建前请先结束或停止正在跑的测试。

## 迁移到其它 Linux 服务器（镜像导出/导入）

不传源码、目标机不编译也不联网拉镜像，直接把已构建好的三个容器镜像搬过去。**两个步骤要用同一个压缩包**，把下面的文件名换成实际生成的即可。

源机（已部署、能构建镜像的机器）导出：

```bash
sh deploy/export-images.sh
# 输出到项目根目录：gametest-migration-<时间戳>.tar.gz
```

目标机（只需这一个压缩包，导入脚本已打进包里）导入：

```bash
# 1) 从包里取出导入脚本
tar -xzf gametest-migration-20261204-171434.tar.gz ./import-images.sh
# 2) 执行导入（会自动切换到包内最新脚本）
sh import-images.sh gametest-migration-20261204-171434.tar.gz
```

要点：

- 包内含：web / browserless / rustfs 三个镜像、`compose.yaml`、`.env.example`、实际镜像名记录和 `import-images.sh`。目标机没有项目源码也能跑。
- 部署目录在**迁移包所在目录**下创建 `deploy/` 和 `data/`；可用 `TARGET_DIR=路径` 指定别处。
- `.env` 密钥在目标机自动生成（admin 密码会打印到屏幕并存到 `deploy/.generated-admin-password`）；已有 `.env` 不会被覆盖。
- 业务数据 `data/` 默认不打包，需要时用 `INCLUDE_DATA=1 sh deploy/export-images.sh`。
- 历史录屏在 `rustfs_data` 命名卷里，不在包内，需单独迁移。
- 导入脚本会自动去掉 compose 的 `build` 段并固定 web 镜像名，以兼容 `podman-compose 1.0.6`（避免重新构建或短名解析失败）。
- 导入脚本会先删除旧容器再重建，避免 `podman-compose 1.0.6` 复用配置错误的旧容器。
- 三个镜像**各自单独存成一个 tar**（`web.tar` / `browserless.tar` / `rustfs.tar`），不要合并导出：早期版本把三个镜像存进一个 `images.tar`，`podman load` 后所有 tag 会串到同一镜像，导致 browserless/rustfs 容器实际跑 web 应用（表现为 CDP 握手超时、RustFS 9000 拒连）。导入时会自动校验三个镜像 ID 不同，串味则报错要求重新导出。
- 若用 `sudo`/`su` 切换用户遇到 `XDG_RUNTIME_DIR ... is not owned by the current user`，脚本会自动修正；仍失败时可用 `sudo env -u XDG_RUNTIME_DIR sh deploy/export-images.sh`。

## 使用流程

1. 在首页**新增游戏**：填被测游戏 URL（Cocos 2.x/3.x 或普通 H5 均可，需可匿名访问）。
2. 在搜索框**选择设备**（iPhone 按新型号置顶）。设置**每设备窗口数**（默认 1，范围 1–6）。单次最多创建 6 个实例，每个账号累计活跃最多 6 个，全局最多 18 个——例如 1 台 × 1 窗口 = 1 个实例；2 × 3 = 6，已达单用户上限。
3. 选**用例**（需要的话先在游戏「管理」页新建），点「启动运行」。
4. 运行详情页「设备墙」标签显示每个窗口。点击画面、滑动滚动、或用底部输入框打字——都会实时转发到对应浏览器会话。
5. 每个窗口下方的「截图 / 录屏」按钮按需抓取。结果在「报告」标签查看。
6. 完成后点顶部「**结束全部窗口**」（或每个窗口的「结束」按钮）。含 `manual` 步骤的用例无超时，会一直等你。
7. 「报告」标签显示结果、事件和所有截图。

## 多窗口隔离

选择单个设备画像开 N 个窗口，会创建 N 个独立浏览器会话：

| 层次 | 隔离方式 |
|---|---|
| 进程 | 三个常驻 Chrome，每个承载最多 6 个 Context，故障只影响该实例上的任务 |
| 数据 | 每窗口独立 Context，Cookie / localStorage / 登录态分开 |
| 容器 | 窗口按负载分配到三个 Browserless 容器之一 |
| 控制 | 帧流、点击/滑动/按键、结束信号全部按 `deviceIdx` 路由 |

唯一共享的是 Node Web 进程，它只转发消息，不持有浏览器状态。

## DSL 示例

### 混合引擎（推荐：H5 大厅 → Cocos 游戏）

游戏常有 H5 落地页，点进某个游戏后才进入 Cocos。用多阶段表达：

```yaml
name: 混合引擎冒烟
timeout: 240s
steps:
  # 阶段一：H5 主页面
  - waitReady: { mode: dom }
  - waitSelector: { selector: ".game-list", timeout: 180s }
  # 阶段二：点击进入游戏（iframe 内元素用 frame 指定）
  - clickSelector: { selector: "text=开始游戏", timeout: 30s }
  - wait: 2s
  # 阶段三：进入后是 Cocos3，等引擎就绪（自动遍历所有 iframe）
  - waitReady: { mode: cocos, timeout: 180s }
  # 截图 / 录屏请在设备墙点按钮，不由 DSL 自动截图
```

### 纯 Cocos 游戏

```yaml
name: 新手引导冒烟
timeout: 180s
steps:
  - waitReady: { mode: cocos, timeout: 60s }
  - clickNode: Canvas/Splash/btn_start
  - clickPoint: { x: 0.5, y: 0.82, unit: ratio }
  - wait: 1500ms
```

### 支持步骤

| 步骤 | 参数 | 说明 |
|---|---|---|
| `waitReady` | `mode: dom\|cocos\|expression`、`expression`、`timeout` | 就绪检测。省略 mode 时按游戏引擎推断；cocos 用 `__GAME_TEST__.ready()`，dom 用 DOM 有内容判定；遍历所有 iframe |
| `waitSelector` | `selector`、`frame`、`state`、`timeout` | 等 H5 元素出现 |
| `clickSelector` | `selector`、`frame`、`timeout` | 点击 H5 元素（如大厅入口） |
| `navigate` | `url`、`timeout` | 主动跳转到 URL（支持相对路径） |
| `clickNode` | `path`（字符串或 `{path}`） | 点 Cocos 节点，跨 iframe 自动加偏移 |
| `clickPoint` | `{x, y, unit: ratio\|px}` | 按比例或像素点坐标 |
| `wait` | `1500ms` / `2s` | 等待 |
| `action` | `{id, args}` | 执行外置业务动作（见下） |
| `manual` | 提示字符串或 `{prompt}` | 人工接管：运行在此暂停，直到你点结束。**无超时** |
| `assert` | `expression` / `nodeVisible` / `noPageError` | 断言；`expression` 为 JS 表达式，遍历 iframe 任一为真即通过 |

### 批量业务动作

业务动作是**全局通用**的，不绑定游戏。`config/business-actions/` 放镜像内置动作（当前内置 `login` 通用登录）；需要适配具体游戏的节点路径时，在 `data/business-actions/` 放同名文件覆盖，或新增自己的动作。改文件热加载，无需重启。

`script` 是 JS 函数体，形参 `args`，可 `await`，须返回 `{ ok, data?, error? }`；可用 `window.__GAME_TEST__` 访问 Cocos 节点。

用例里直接引用内置登录动作，参数用 `${name}` 读取批量变量：

```yaml
steps:
  - action:
      id: login
      args:
        account: "${account}"
        # 登录分两步：Login/Register → Email/Mobile + Continue → Verification code + Log In
        # 验证码默认 888888；按钮/输入框按 name、aria-label、placeholder、文本匹配
        # 文案不同时在 data/business-actions/login.yaml 覆盖内置动作
  - assert: { expression: '__GAME_TEST__.findNode("Main/Avatar").active' }
```

首页「批量变量」填 JSON 数组即可实现同一套动作 × 不同账号：`[{"account":"u001","password":"p1"},{"account":"u002","password":"p2"}]`。可填 1 组（共用）/ 设备数 组 / 窗口数 组。敏感值只写进服务端运行记录，动作 `script` 不会下发前端，前端只能拿到动作元数据。

说明：

- 一个用例里可以多次 `waitReady`，用不同 mode 实现「先 H5 后 Cocos」。
- 游戏配置的 `readyCondition`（JS 表达式）优先级高于引擎推断；步骤里的 `mode`/`expression` 优先级最高。
- 用例顶层 `timeout` 是各步骤默认值；步骤可覆盖。**但 `manual` 不受步骤 timeout 和队列硬超时限制**，会一直等你点结束。
- 含 `manual` 的用例跳过 5 分钟设备硬超时，适合时间不可控的手工测试。
- `ai` 属于 Phase 1b，本版会抛错。

## 目录结构

```
app/                    前端（pages / components / composables）
server/api/             REST API
server/routes/_ws/      WebSocket 帧广播与接管
server/utils/           store / bus / queue / runner / recorder / s3 / cocos-bridge
server/plugins/         startup：确保 bucket + 重置中断任务
shared/types.ts         前后端共享类型
data/                   JSON 状态与产物（运行时挂到容器）
deploy/
  compose.yaml          Podman Compose（同时被 docker compose 识别）
  .env.example          环境变量样例
  gametest-compose.service  可选：rootless 开机自启 unit
```

## 关键配置

所有配置在 `nuxt.config.ts` 的 `runtimeConfig`，由环境变量覆盖。运行时 Nuxt 只认 `NUXT_` 前缀，所以 `compose.yaml` 显式设置了 `NUXT_*` 变量。

| 变量 | 说明 |
|---|---|
| `DATA_DIR` / `NUXT_DATA_DIR` | JSON 数据目录（容器内 `/app/data`） |
| `BROWSERLESS_ENDPOINT` / `NUXT_BROWSERLESS_ENDPOINT` | 主 Browserless CDP 端点 |
| `BROWSERLESS_ENDPOINTS` / `NUXT_BROWSERLESS_ENDPOINTS` | 逗号分隔多端点，按设备序号轮询 |
| `BROWSERLESS_TOKEN` | Browserless Token（compose 里已注释——内网无鉴权） |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | RustFS 连接 |
| `NUXT_RECORDING_ENABLED` | 启用 mp4 录屏（默认 `false`） |

## 已知限制（MVP 取舍）

- 进程重启会丢失运行中的任务（启动时标记 `interrupted`，需手动重跑）。
- 只支持单进程，EventEmitter 和内存队列不跨进程。
- 无用户鉴权、无视觉回归、无失败重试。
- Node 进程是控制面（消息转发）的单点，但浏览器会话本身互相隔离。
- 产物积累很多时需引入数据库 / 外部对象存储生命周期策略。

## 常见问题（Podman 相关）

| 现象 | 原因 | 处理 |
|---|---|---|
| `data/` 写不进、报 permission denied | SELinux 阻止 bind mount，或目录不属于当前用户 | 保留 `../data:/app/data:Z` 的 `:Z`；`chown -R $USER data/` |
| `podman compose: command not found` | Compose 需要外部后端 | 安装 `podman-compose`（pip）或 `docker-compose` |
| 提示 short name 有歧义 | 镜像没写 registry 前缀 | 镜像写成全限定名（本仓库已处理） |
| 3000 端口监听失败 | 端口被占用 | 用 `ss -ltnp \| grep 3000` 检查 |
| Browserless 里 Chrome 崩、报 `/dev/shm` 太小 | rootless `/dev/shm` 受宿主机约束 | 已设 `shm_size: 2gb`；仍不够则降并发或调宿主机 `/dev/shm` |
| 运行约 60 秒后画面定格 | Browserless v1 `CONNECTION_TIMEOUT` | `compose.yaml` 已设 `CONNECTION_TIMEOUT: -1` |
| 宿主机重启后服务没起来 | rootless `restart` 不跨宿主机重启 | 安装 `gametest-compose.service`（systemd user unit） |
