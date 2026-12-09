# Misskey for Dopame OS

> 状态：核心功能已在目标 Dopame OS VM 验证；后端使用真实 cluster（master + 1 worker）；PostgreSQL/Valkey 已随包，系统未安装这两个包时仍可运行；全新 clone 可直接 `acdev build`。
> 本 README 只写已实测的内容；未完成项在“已知问题/待办”里明确列出。

## 原项目

- 地址：<https://github.com/misskey-dev/misskey>
- 版本：`2026.11.1`（tag，commit `f14aeee1bd`）
- 许可证：AGPL-3.0（保留原项目 `LICENSE` 和署名）

## 这个适配层做了什么

- `src/server.ts`：薄 Bun 后端，在 import Misskey 之前：
  - 选择持久数据目录（`storage/app-misskey`，见下）；
  - 在应用沙箱内启动随包的 PostgreSQL 和 Valkey，使用持久目录下的共享 Unix socket；
  - 首次启动 `initdb`，自动跑 TypeORM 迁移（351 条；后续 0 条）；
  - 生成 Misskey 配置（`url: http://acde.local/`、`db`/`redis` 指向共享 socket）；
  - 把上传目录指向持久数据目录的 `files/`；
  - 用 `cluster.setupPrimary({ exec: entry })` 让 worker 直接运行 Misskey 的 `entry.js`（`workerMain`），不再重跑适配层；没有 `MK_DISABLE_CLUSTERING`；
  - 最后动态 import `upstream-linux`（开发树）或 `runtime/upstream`（最终仓库）里的 `packages/backend/built/entry.js`。
- `runtime/`（提交进仓库）：Arch/CachyOS 的 PostgreSQL 18.7、Valkey 9.2.2 二进制、PG 的 `share/`/`lib/postgresql`、`libpq`、`libjemalloc` 和许可证。PostgreSQL 以相对 `bin/../share/postgresql`、`bin/../lib/postgresql` 的方式找到自己的文件，不依赖系统安装。
- `patches/`（对 upstream 的改动，构建时打上）：
  - `0001-re2-pure-js-shim.patch`：`re2`（NAN/V8）换成纯 JS `RegExp` shim；
  - `0002-dopame-actions.patch`：在页面注入 `dopame-actions.js`，用 `acde:actions` 注册 actions；
  - `0003-files-dir.patch`：`InternalStorageService` 支持 `MISSKEY_FILES_DIR`。
- `patches/dopame-actions.js`：页面侧 action 实现，从 `localStorage.account.token` 取登录态，调同源 `/api/...`。

## 构建（最终仓库）

最终仓库把构建产物放在 `runtime/upstream/`，所以评测端不需要 Node/pnpm，也不需要联网：

```bash
acdev check --platform linux
acdev build
```

- `runtime/` 已包含前端产物、后端 `built`/`migrations`/`assets`、生产 `node_modules`、PG/Valkey 二进制和依赖库。
- 如果需要从源码重建，使用 `upstream/` 子模块 + `patches/`，在目标 Arch/CachyOS 环境安装 Node/pnpm 后重新 `pnpm install && pnpm build`，再把产物放回 `runtime/upstream/`；这台构建机只用于生成产物，不参与验收运行。
- 开发树（未提交）用 `upstream-linux/` 存放 Linux 构建；`src/server.ts` 会优先找 `runtime/upstream`，找不到才回退 `upstream-linux`。

## 运行

- 应用 id：`misskey`；入口 `/`；后端端口 3000（acdev 改写为 socket）。
- 首次启动：打开应用 → 设置页创建第一个账号（自动成为管理员）→ 进入时间线。首帧可能需要几秒，等页面自己加载，不要连续重开。
- 数据：
  - 数据库/上传/localStorage：`$HOME/.local/share/acde/storage/app-misskey/`；
  - PG/Valkey socket：同目录 `services/pgsocket`、`services/valkey.sock`；
  - PG/Valkey 数据：`services/postgres`、`services/valkey`；
  - 完全退出应用再打开，数据和登录态都在。
- PostgreSQL/Valkey 是应用的子进程；窗口关闭时 watcher 会由存活窗口重新拉起（<1s 空窗，见已知问题）。

## 核心功能验证（2026-12-09，Dopame OS VM）

| 功能 | 验证方式 | 结果 |
|---|---|---|
| 第一个账号成为管理员 | 全新数据目录走设置页创建 `admin`，`/api/i` 校验 | 通过；`isAdmin: true`；服务器设置向导会弹一次 `Invalid param`，关闭后点“跳过设置”即可 |
| 发帖 | `/api/notes/create` + UI 时间线 | 通过 |
| 带图 | 系统 PNG + multipart（Bearer） | 通过；`uploadStatus 200`，帖子 `fileIds` |
| 回复 | `replyId` | 通过；`replyStatus 200`，`replyTo` 正确 |
| 表情回应 | `/api/notes/reactions/create` | 通过；`reactions: {"👍":1}` |
| 同窗口实时时间线 | 发帖后不刷新，DOM 出现新帖 | 通过 |
| 关注通知 | admin 关注 alice | 通过；alice 收到 `type: follow, user: admin` |
| 两个窗口实时 | `open(..., {newWindow:true})`；A 发帖，B 不刷新 | 通过；`misskey#1` + `misskey#2`，3 秒内两窗 DOM 都有新帖 |
| 真实 cluster | 日志 `disableClustering: false`、`Starting 1 worker`、`All workers started` | 通过；每窗口 master + worker 两个 Bun 进程 |
| 随包 PG/Valkey | 卸载系统 `postgresql`/`valkey`/`postgresql-libs`/`jemalloc` 后重启应用 | 通过；进程来自包内 `backend/runtime/bin`，帖子/图片仍可用 |
| 关掉 #1 后继续用 #2 | 关 #1，在 #2 每 250ms `POST /api/meta` | 通过；最新测试 60 次轮询全部 200（未观察到 500）；更早显式 `pg_ctl stop` 时约 0.8s 空窗 |
| 顶层 reload | 在时间线执行 `location.reload()` | 通过；10s 内重新加载时间线，不再 `Failed to fetch` |
| 完全退出重开 | `systemctl restart greetd` 后重开 | 通过；管理员、帖子、图片、登录态都在 |
| 全新 clone 构建 | `git clone` → `acdev check --platform linux` → `acdev build` | 通过；不需要 pnpm/网络 |
| 语义 UI | 页面侧 `acdev eval` 审计 | 145/145 个控件有可读名字，0 个无名字 |

## 总管（actions）

`acde.config.jsonc` 已声明 6 个 action，页面 `actions.handle` 已实现；`acdev action` 全部通过。

| action | 用途 | 测试数据 | 预期 |
|---|---|---|---|
| `get_timeline` | 读首页时间线 | `{"limit":3}` | 返回最近 3 条（只读，`toolRisk: readOnly`） |
| `create_note` | 发帖 | `{"text":"Action note from Dopame"}` | 返回 `{id, text, visibility}` |
| `reply_note` | 回复 | `{"noteId":"<id>","text":"Action reply from Dopame"}` | 返回 `replyId` 指向原帖 |
| `react_note` | 表情回应 | `{"noteId":"<id>","reaction":"🎉"}` | 返回 `{noteId, reaction}` |
| `follow_user` | 关注 | `{"username":"bob"}` | 返回被关注用户；对方收到 follow 通知 |
| `open_window` | 开第二个 Misskey 窗口 | `{}` | `acdev webs` 出现 `misskey#1` + `misskey#2`；两窗共享账号/数据/实时流 |

测试命令（JSON 用 stdin，避免 shell 引号问题）：

```bash
'{"limit":3}' | acdev action misskey get_timeline - --session vm
'{"text":"Action note from Dopame"}' | acdev action misskey create_note - --session vm
```

## 与原项目的差异

- **真实 cluster**：master 提供 HTTP/WS，worker 跑 BullMQ 队列；`clusterLimit: 1`；没有 `MK_DISABLE_CLUSTERING`。
- **随包 PostgreSQL/Valkey**：应用自己启动，不依赖系统安装；数据在持久目录。
- **服务接管**：每个 primary 有 1s watchdog；关掉启动服务的窗口后，存活窗口会重新拉起 PG/Valkey。
- **快速退出**：`shutdown` 不再等待 `pg_ctl stop`，直接让 runtime 结束进程组；顶层 reload 后新后端能在 10s 内重新加载页面（实测）。
- **`re2` 换成纯 JS shim**：失去 RE2 的线性时间保证；Misskey 只用它跑用户自己设置的关键词/正则，单用户桌面应用可接受。
- **上传目录**：持久数据目录的 `files/`，不是包内 `rootDir/files`。
- **blurhash fallback**：Dopame 渲染器没有 WebGL 时，Misskey 的 blurhash 渲染失败会降为 `console.debug`，页面显示平均色；不再出现在错误控制台。
- **数据目录**：优先 `storage/app-<id>`（acdev 1.2.3 的 `ACDE_APP_DATA` 在沙箱 tmpfs，不持久）。
- **前端只打包 zh-CN / zh-TW / en-US / ja-JP 四个语言包**（原项目 28 个）；其他语言未随包。
- **站点地址固定** `http://acde.local/`。

## 体积

- 最终 `.acde`：**509 MB**；`tar.gz`：**124 MB**。
- 其中后端 runtime 约 **508 MB**（生产 `node_modules` 约 400 MB、前端约 55 MB、PG/Valkey + 库约 26 MB）。
- `backend.files` 只带 `config` + `runtime`；没有带源码、测试、构建工具。

## 已知问题 / 待办

1. **ffmpeg 未随包**：核心清单的“带图”走 `sharp`，不依赖 ffmpeg；视频上传/缩略图未验证。需要视频时再随包静态 ffmpeg 或明确禁用。
2. **关掉启动服务的窗口**：`misskey#1` 关闭后，`#2` 由 watchdog 接管。最新测试 250ms 轮询没有 500；更早显式 `pg_ctl stop` 时约 0.8s 空窗。根因是每窗口独立 PID namespace；要绝对零中断需要独立长生命周期 service window（未做）。
3. **同时冷启动**：`services/start.lock` 已加跨实例锁和心跳，但“两个窗口同时冷启动”还没做压力测试；单窗口冷启动和 reload 实测只跑一次 initdb。
4. **20261203 镜像的 `heapMb`**：该镜像仍给 1 GiB cgroup；实测两窗口峰值约 588 MB/510 MB，未 OOM。换 20261205 后复测 `memory.max`。
5. **+10 语义 UI**：`acdev inspect/query` 对已安装 app 会报 `page runs in another process`；改用 `acdev eval` 页面侧审计，并在 `dopame-actions.js` 里按 `ti-*` 图标补 `aria-label`。时间线页面 **145/145 个控件有可读名字，0 个无名字**；OS 总管的最终语义树仍需在验收镜像里复核。
6. **首次 setup UI**：已在全新数据目录走通设置页：创建 `admin`（`isAdmin: true`）→ 下一步 → 服务器设置向导（会弹一次 `Invalid param`，关闭后点“跳过设置”）→ 开始 → reload 后进入时间线。向导弹窗是 UI 小问题，不影响账号和管理员状态。
7. **第二窗口尺寸**：`open(..., {newWindow:true, size:[1100,720]})` 的 size 可能被 acdes 忽略；需要时在页面收到 request 后 `window.setBounds()` 兜底。
8. **语言**：只带 4 个语言包；其他语言会缺资源。
9. **静态/emoji 404**：本轮 `acdev network --failed` 为空；裁剪语言包后仍需复查 emoji/静态资源。

## 许可证与署名

- 原项目 AGPL-3.0；保留 `LICENSE` 和 `patches/` 中的 SPDX 头。
- 随包 PostgreSQL（PostgreSQL License）、Valkey（BSD）的许可证文本在 `runtime/licenses/`。
- 本适配层的补丁和脚本同样按 AGPL-3.0 发布。
