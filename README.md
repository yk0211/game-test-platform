# Game Multi-Device Testing Platform (MVP)

[简体中文](./README_CN.md) · **English**

A minimal platform for running the same test case simultaneously on multiple mobile device profiles. A single **Nuxt 4** process hosts the UI, REST API, in-memory queue and WebSocket hub. Browser compatibility comes from **Browserless** (Chrome) and artifacts are stored in **RustFS** (S3-compatible). No Redis, no PostgreSQL, no Caddy.

Container runtime is **Podman** (rootless preferred). The application code itself does not depend on Docker.

## Features

- Run one case across multiple device profiles, or open **multiple independent windows** from a single profile (each window is a separate browser process and context — isolated cookies, storage and lifecycle).
- **Live device wall**: watch each window's screencast in real time; tap, swipe or type into the running game for manual takeover.
- **Manual test steps** with no timeout — you decide when a test ends, with a one-click "End all windows" button.
- **On-demand capture**: take screenshots or recordings from the device wall when you want them, not from the DSL.
- Mixed-engine cases: H5 lobby → Cocos 2.x/3.x game, with DOM and engine readiness checks in one script.

## Screenshot

Four independent windows from one `iPhone 17 Pro Max` profile, running side by side. Each window has its own live view, capture buttons and manual takeover controls.

![Device wall with four independent windows](./docs/screenshot-device-wall.png)

## Architecture

```
Browser ──HTTP/WS──> Nuxt 4 (single process)
                       │  UI + API + p-queue + WebSocket hub + JSON store
                       ├─ CDP ─> browserless-1  (warm Chrome, up to 6 contexts)
                       ├─ CDP ─> browserless-2  (warm Chrome, up to 6 contexts)
                       ├─ CDP ─> browserless-3  (warm Chrome, up to 6 contexts)
                       └─ S3  ─> rustfs         (screenshots / recordings)
```

Three warm Chrome instances form a context pool; each holds up to 6 isolated contexts. Tasks are assigned to the least-loaded instance, with a global cap of 18 active instances and per-user cap of 6. The only live frame source is `Page.startScreencast`; it is never mixed with `captureScreenshot`.

## Tech stack

- Nuxt 4 / Nitro (single process: UI + API + WebSocket)
- playwright-core (`connectOverCDP`)
- p-queue (in-memory queue, concurrency limit 10)
- yaml (DSL parser)
- @aws-sdk/client-s3 (RustFS)
- ffmpeg (screencast → mp4; disabled by default)
- Podman Compose (deployment; daemonless, rootless)

## Quick start

```bash
npm install
npm run dev
# open http://localhost:3000
```

Local development needs a reachable Browserless and S3 endpoint. The easiest way is to start the dependencies with Podman Compose first (below).

## Podman deployment

Prerequisite: Podman 4.7+ (`podman --version`). `podman compose` needs a backend — install `podman-compose` (pip) or ensure `docker-compose` is available.

```bash
cd deploy
cp .env.example .env
# edit .env: set BROWSERLESS_TOKEN, RUSTFS keys
podman compose up -d --build
# open http://<host>:3000
```

Notes:

- Containers run **rootless** with no daemon. `web` listens directly on `:3000` — no reverse proxy, no TLS, intended for internal networks. Add a gateway yourself for public exposure.
- The host `../data` directory is mounted into the container at `/app/data` with `:Z` (SELinux relabel). It must be owned by the current user.
- All images use fully-qualified names to avoid Podman short-name ambiguity.
- Resource limits use top-level Compose `cpus` / `mem_limit`, not the Swarm-only `deploy.resources.limits`.
- **Browserless v1** uses `CONNECTION_TIMEOUT` (default 60s). It is set to `-1` in `compose.yaml` to disable it — otherwise long sessions get SIGKILLed after 60 seconds and the live view freezes.

Optional auto-start at boot: rootless `restart: unless-stopped` does not survive a host reboot. Install `deploy/gametest-compose.service` as a systemd user unit per the comments at the top of that file; run `loginctl enable-linger $USER` first if needed.

Common operations:

```bash
podman compose ps                 # status
podman compose logs -f web        # follow web logs
podman compose restart web        # restart application
podman compose down               # stop and remove containers (keeps named volumes)
podman compose down -v            # also delete rustfs_data volume (destroys artifacts)
podman compose exec web sh        # shell into web container
```

> Rebuilding with `podman compose up -d --build web` restarts the Browserless containers too, which disconnects active CDP sessions. Finish or stop any running test before rebuilding.

## Migrate to another Linux host (image export/import)

Move the three pre-built container images to another machine without copying source or building/pulling images there. **Both steps use the same archive** — replace the file name with the one actually generated.

On the source host (has the built images) — export:

```bash
sh deploy/export-images.sh
# writes gametest-migration-<timestamp>.tar.gz to the project root
```

On the target host (only the archive is needed — the import script is bundled inside) — import:

```bash
# 1) extract the import script from the archive
tar -xzf gametest-migration-20261204-171434.tar.gz ./import-images.sh
# 2) run it (it auto-switches to the bundled latest script)
sh import-images.sh gametest-migration-20261204-171434.tar.gz
```

Notes:

- Archive includes: web / browserless / rustfs images, `compose.yaml`, `.env.example`, the actual image names used, and `import-images.sh`. No source tree needed on the target.
- `deploy/` and `data/` are created **next to the archive**; set `TARGET_DIR=path` to place them elsewhere.
- Secrets are generated on the target (the admin password is printed and saved to `deploy/.generated-admin-password`). An existing `.env` is never overwritten.
- Business data `data/` is excluded by default; use `INCLUDE_DATA=1 sh deploy/export-images.sh` to include it.
- Historical recordings live in the `rustfs_data` named volume — not in the archive; migrate it separately.
- The import script strips the `build` section and pins the web image name for `podman-compose 1.0.6` compatibility, and removes old containers before recreating them (this compose version otherwise reuses stale, misconfigured containers).
- Each image is exported to its own tar (`web.tar` / `browserless.tar` / `rustfs.tar`) — never combined into one `images.tar`. An early version bundled all three into one archive; after `podman load` every tag pointed at the same image, so browserless/rustfs containers actually ran the web app (symptom: CDP handshake timeout, RustFS port 9000 connection refused). Import verifies that the three image IDs differ and refuses a tainted package.
- If `sudo`/`su` leaves a stale `XDG_RUNTIME_DIR` (`... is not owned by the current user`), the script fixes it automatically; as a fallback use `sudo env -u XDG_RUNTIME_DIR sh deploy/export-images.sh`.

## Usage flow

1. **Add a game** on the home page: paste the URL of the game under test (Cocos 2.x/3.x or plain H5; must be anonymously reachable).
2. **Select devices** in the search box (iPhone models sorted newest-first). Set **windows per device** (default 1, range 1–6). Each user can create at most 6 instances per run and have at most 6 active; the global cap is 18 — e.g. 1 device × 1 window = 1 instance; 2 × 3 = 6 reaches the per-user limit.
3. Pick a **test case** (create one under the game's "Manage" page if needed) and click **Start run**.
4. On the run page, the **Device wall** tab shows every window. Click/tap the picture, swipe to scroll, or use the text input at the bottom to type into the game — all forwarded live to that browser session.
5. Use **Screenshot** / **Record** buttons under each window to capture on demand. Results appear in the **Report** tab.
6. When finished, click **End all windows** at the top (or each window's "End test" button). Cases with a `manual` step have no timeout and wait for you.
7. The **Report** tab shows results, events and all captured screenshots.

## Multi-window isolation

Selecting one device profile with N windows creates N independent browser sessions:

| Layer | Isolation |
|---|---|
| Process | Three warm Chrome instances, up to 6 contexts each — a crash affects only that instance |
| Data | Each window has its own browser context — cookies / localStorage / login state are separate |
| Container | Windows are assigned to the least-loaded of three Browserless containers |
| Control | Frame streams, tap/swipe/key and finish signals are all routed by `deviceIdx` |

The only shared component is the Node web process, which merely forwards messages and holds no browser state.

## DSL examples

### Mixed engine (recommended: H5 lobby → Cocos game)

A game often has an H5 landing page and enters Cocos only after clicking into a title. Express it as multiple stages:

```yaml
name: Mixed-engine smoke
timeout: 240s
steps:
  # Stage 1: H5 landing page
  - waitReady: { mode: dom }
  - waitSelector: { selector: ".game-list", timeout: 180s }
  # Stage 2: click into the game (elements inside iframe use `frame`)
  - clickSelector: { selector: "text=Start", timeout: 30s }
  - wait: 2s
  # Stage 3: Cocos3 is now loaded; wait for the engine (auto-scans all iframes)
  - waitReady: { mode: cocos, timeout: 180s }
  # Capture screenshots / recordings from the device wall buttons, not from the DSL
```

### Pure Cocos game

```yaml
name: Onboarding smoke
timeout: 180s
steps:
  - waitReady: { mode: cocos, timeout: 60s }
  - clickNode: Canvas/Splash/btn_start
  - clickPoint: { x: 0.5, y: 0.82, unit: ratio }
  - wait: 1500ms
```

### Supported steps

| Step | Parameters | Description |
|---|---|---|
| `waitReady` | `mode: dom\|cocos\|expression`, `expression`, `timeout` | Readiness check. Defaults to game engine inference; `cocos` uses `__GAME_TEST__.ready()`, `dom` checks for rendered content; scans all iframes |
| `waitSelector` | `selector`, `frame`, `state`, `timeout` | Wait for an H5 element |
| `clickSelector` | `selector`, `frame`, `timeout` | Click an H5 element (e.g. lobby entry) |
| `navigate` | `url`, `timeout` | Navigate to a URL (relative paths supported) |
| `clickNode` | `path` (string or `{path}`) | Click a Cocos node, auto-adds iframe offset |
| `clickPoint` | `{x, y, unit: ratio\|px}` | Click by ratio or pixel coordinates |
| `wait` | `1500ms` / `2s` | Wait |
| `manual` | prompt string or `{prompt}` | Manual takeover: run pauses here until you end it. **No timeout** — fully user-controlled |
| `assert` | `nodeVisible` / `noPageError` | Assertions |

Notes:

- A case can contain multiple `waitReady` steps with different modes to express "H5 first, then Cocos".
- A game's `readyCondition` (JS expression) takes precedence over engine inference; a step's `mode` / `expression` takes highest precedence.
- The case-level `timeout` is the default for each step; steps can override it. **`manual` is exempt from both step timeout and the queue's hard timeout** — it waits until you click End.
- Cases containing `manual` skip the 5-minute per-device hard timeout, suitable for tests with unpredictable duration.
- `ai` is Phase 1b and raises an error in this version.

## Directory structure

```
app/                    Frontend (pages / components / composables)
server/api/             REST APIs
server/routes/_ws/      WebSocket frame broadcast and takeover
server/utils/           store / bus / queue / runner / recorder / s3 / cocos-bridge
server/plugins/         startup: ensure bucket + reset interrupted runs
shared/types.ts         Types shared between frontend and backend
data/                   JSON state and artifacts (mounted into container at runtime)
deploy/
  compose.yaml          Podman Compose (also understood by docker compose)
  .env.example          Environment variable template
  gametest-compose.service  Optional: rootless auto-start systemd unit
```

## Configuration

All configuration lives in `runtimeConfig` in `nuxt.config.ts` and is overridden by environment variables. At runtime Nuxt only recognizes the `NUXT_` prefix, so `compose.yaml` sets `NUXT_*` variables explicitly.

| Variable | Description |
|---|---|
| `DATA_DIR` / `NUXT_DATA_DIR` | JSON data directory (`/app/data` in container) |
| `BROWSERLESS_ENDPOINT` / `NUXT_BROWSERLESS_ENDPOINT` | Primary Browserless CDP endpoint |
| `BROWSERLESS_ENDPOINTS` / `NUXT_BROWSERLESS_ENDPOINTS` | Comma-separated endpoints, round-robin by device index |
| `BROWSERLESS_TOKEN` | Browserless token (commented out in compose — auth disabled inside the internal network) |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | RustFS connection |
| `NUXT_RECORDING_ENABLED` | Enable mp4 recording (default `false`) |

## Known limitations (MVP trade-offs)

- Process restarts lose running tasks (marked `interrupted` on startup; rerun manually).
- Single process only — EventEmitter and the in-memory queue do not cross processes.
- No user authentication, no visual regression, no automatic retry.
- The Node process is a single point of failure for the control plane (message forwarding), though browser sessions themselves are isolated.
- When many artifacts accumulate, add a database / external object storage lifecycle policy.

## FAQ (Podman)

| Symptom | Cause | Fix |
|---|---|---|
| `data/` not writable, permission denied | SELinux blocks the bind mount, or directory not owned by current user | Keep `:Z` in `../data:/app/data:Z`; `chown -R $USER data/` |
| `podman compose: command not found` | Compose needs an external backend | Install `podman-compose` (pip) or `docker-compose` |
| Short name ambiguity | Image without registry prefix | Use fully-qualified image names (already done here) |
| Port 3000 bind fails | Port in use | Check with `ss -ltnp \| grep 3000` |
| Chrome crashes in Browserless, `/dev/shm` too small | rootless `/dev/shm` bounded by host | `shm_size: 2gb` is set; lower concurrency or raise host `/dev/shm` |
| Live view freezes after ~60s | Browserless v1 `CONNECTION_TIMEOUT` | `CONNECTION_TIMEOUT: -1` is set in `compose.yaml` |
| Services not up after host reboot | rootless `restart` does not survive reboot | Install `gametest-compose.service` (systemd user unit) |
