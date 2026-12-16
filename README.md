# Misskey for Dopame OS

> 把 [Misskey](https://github.com/misskey-dev/misskey) **2026.11.1** 迁移到 Dopame OS（验收环境：acdev 1.2.3-ces.11 + 20261209 镜像）。
> 后端使用真实 cluster（master + 1 worker）；PostgreSQL / Valkey / 依赖库随包；仓库已包含构建好的 `runtime/upstream`，全新 clone 不需要 pnpm 或网络即可 `acdev build`。
>
> 状态（2026-12-16 复验）：干净数据安装后核心 4 项真实 UI 通过；6 个 actions + 坏参数通过；时间线/设置/控制面板语义控件 0 未命名；热力图等 Canvas 提供可读数据文本；启动与使用过程失败请求 0、控制台错误 0；关闭重开数据/登录态/通知保留。

## 原项目与许可

- 上游：<https://github.com/misskey-dev/misskey>
- 版本：`2026.11.1`（tag，commit `f14aeee1bd`）
- 许可证：AGPL-3.0（保留原项目 `LICENSE` 与署名；适配层补丁同许可证）
- 随包服务：PostgreSQL 18.7（PostgreSQL License）、Valkey 9.2.2（BSD）与完整依赖库；许可证在 `runtime/licenses/`

## 安装与运行

在安装了 acdev 1.2.3-ces.11 的 Dopame OS 上（仓库根目录）：

```bash
acdev check --platform linux
acdev build
acdev install
```

也可以只拷贝包：`acdev build` 生成的 `.acde/` 即完整应用包（`acdev install` 会安装到本机）。

首次打开：

1. 入口是静态门控页 `loading.html`：立即显示启动状态，轮询 `/__dopame_ready`；后端门就绪后自动进入 `/`（不再有固定 sleep）。
2. 首次进入设置页：`初始化密码` 留空（适配层未设置 `setupPassword`），填用户名 `admin`、密码（例如 `DopameAdmin1210!`）→「下一个」→ 管理员创建完成 →「下一个」→ 服务器向导点「跳过设置」→「开始」→ 时间线。
3. 数据目录：`$HOME/.local/share/acde/storage/app-misskey/`（数据库、上传文件 `files/`、Valkey AOF、配置、localStorage）。

## 核心功能验证

| 功能 | 操作 | 预期 |
|---|---|---|
| 第一个账号成为管理员 | 设置页创建 `admin` | `POST /api/i` 返回 `isAdmin: true`，直接进入时间线 |
| 发帖、带图、回复、回应 | 时间线发帖 / 回复 / 表情回应 / 上传图片 | 帖子出现；`drive/files/create` + `notes/create` 成功；图片可见 |
| 两窗口实时更新 | `open_window` action 或再开一个窗口 | `acdev webs` 出现 `misskey#1`、`misskey#2`；发帖后另一窗不刷新即可见（WS 流式） |
| 关注与通知 | 关注另一账号（如 `bob`） | 被关注用户收到 follow 通知；关应用重开后通知仍在（Valkey AOF） |

最近的本地回归脚本：`scripts/regression.ps1`（见下「本地回归」）覆盖以上操作、语义审计、actions 与重启持久化。

## 总管（actions）

`acde.config.jsonc` 已声明 6 个 action，全部带 `inputSchema`、`outputSchema`、`annotations`；页面 `patches/dopame-actions.js` 用 `acde:actions` 实现。参数不合法时返回 `{ "error": { "code", "message" } }`。

| action | 用途 | 测试数据 | 预期输出 / 错误 |
|---|---|---|---|
| `get_timeline` | 读首页时间线（只读） | `{"limit":3}` | `{notes:[{id,text,cw,createdAt,username,name,reactions}]}`；`limit` 非 1–50 整数 → `invalid_limit` |
| `create_note` | 发帖 | `{"text":"Action note from Dopame"}` | `{id,text,visibility,createdAt}`；空文本 → `invalid_text`；非法 visibility → `invalid_visibility` |
| `reply_note` | 回复 | `{"noteId":"<id>","text":"Action reply"}` | `{id,text,replyId,createdAt}`，`replyId` 指向原帖；缺 `noteId` → `invalid_note_id` |
| `react_note` | 表情回应 | `{"noteId":"<id>","reaction":"🎉"}` | `{noteId,reaction}`；空 reaction → `invalid_reaction` |
| `follow_user` | 关注 | `{"username":"bob"}` | `{id,username,host,name}`；非法 username → `invalid_username` |
| `open_window` | 开第二个窗口 | `{}` | `{opened:true,instance,window}`；`acdev webs` 出现 `misskey#2`，共享账号/数据/实时流 |

示例（JSON 用 stdin，避免 PowerShell 引号损坏）：

```bash
'{"limit":3}' | acdev action misskey get_timeline - --session vm
'{"text":"Action note from Dopame"}' | acdev action misskey create_note - --session vm
```

门控页上也注册同一组 handler（`public/gate-actions.js` 由 `patches/apply-runtime-patches.py` 从 `patches/dopame-actions.js` 生成）：应用没开着时调用 action，系统先打开门控页；handler 等待 `/__dopame_ready` 后再调用 API，调用中不跳转。

## 语义 UI 与外部链接

- `patches/dopame-actions.js` 为图标按钮补 `aria-label`（按上下文区分：时间线 `添加回应`、管理面板用户页 `添加用户/搜索用户/查找用户`、表情 `添加表情符号` 等）；未知图标按类名兜底；2 秒周期重扫兜底（运行时的 MutationObserver 不可靠）。
- 输入框/文本域按 label、placeholder、邻近文本、表单上下文命名，不再出现「输入框」兜底；设置页三个输入框读作「初始化密码」「用户名」「密码」。
- `labelCanvases()` 给管理面板统计图表（活跃用户折线/热力图、留存率、ActivityPub 请求、联邦、队列）设置 `role="img"` 与带真实数值的 `aria-label`；图表数据通过 `fetch` 响应缓存（`/api/charts/*`、`/api/retention`），语义树可直接读数据，例如「活跃用户热力图：7 天数据，最近一天 0，峰值 0，合计 0」。
- 外站链接：`openFiles: true` 能力已声明；`dopame-actions.js` 拦截外站 `http(s)`/`mailto:` 链接（左键/中键）与 `window.open`，调用 `acde:open` 的 `open-link` 交给系统默认浏览器；应用窗口不离开 `http://acde.local`（实测打开 Firefox 窗口，Misskey 仍在时间线）。

## 启动、导航与稳定性

- **早期前门（front door）**：`src/server.ts` 在启动 PostgreSQL/Valkey 与 Misskey 之前就监听公开端口 3000（acdev 改写为 AF_UNIX socket）。`/__dopame_ready` 始终返回 200 `{"ready":false/true}`；Misskey 真实监听内部端口 3100，就绪后在同进程内转发 HTTP 与 WebSocket（含 `socket.io`/Misskey streaming）。门控页不再等固定 7 秒，而是每 200ms 轮询就绪。
- **刷新/重载恢复**：后端重启或整页刷新期间，文档请求（`Accept: text/html`）返回 302 到静态门控页 `/app/misskey/loading.html`，门控页等到 ready 后回到 `/`，不会停在 503/Failed to fetch。设置完成/登录后的软重载改跳门控页（`patches/apply-runtime-patches.py` 修改编译 chunk 与 reload channel），不再触发后端回收和窗口重建黑屏。
- **免迁移快路径**：预迁移 PostgreSQL 模板（`runtime/template-postgres.tar.gz`）+ 迁移 stamp 校验，首启解压代替 initdb+351 条迁移；验证数据库 `migrations` 表后才跳过 TypeORM 迁移检查，不一致自动回退全量迁移。
- **服务接管**：每个 primary 有 watchdog；多窗口时关闭启动服务的窗口，存活窗口会重新拉起共享 PG/Valkey（并行启动，50ms 轮询）。`start.lock` 原子创建 + 500ms 心跳 + stale 判定；启动前清理陈旧 socket 锁文件（避免新沙箱 PID 复用导致 `Is another postmaster using socket file`）。`patches/dopame-runtime-patch.js` 过滤交接空窗期 ioredis 的 `Unhandled error event` 日志（不影响有监听器的真实错误）。
- **数据持久化**：Valkey 开启 AOF（`--appendonly yes --appendfsync everysec`）与快照；关掉所有窗口重开后帖子、登录态、通知流都在。

## 体积与性能（2026-12-16，1209 VM 实测）

| 指标 | 优化前 | 优化后 |
|---|---|---|
| `.acde` 体积 | 约 592 MB | **约 274 MB** |
| `tar.gz` 体积 | 161.5 MB（约 154 MiB） | **109.9 MB（约 105 MiB）** |
| `runtime/upstream` 体积 | 约 503 MB | **约 186 MB** |
| 干净首装到后端就绪 | 约 10.2 s（设置页，固定 sleep 7s） | front door 约 7.9 s，真实监听 10.5 s（含首次解压 PG 模板），门控页无固定等待、自动切换 |
| 暖重开（已有数据，关闭全部窗口后重开） | — | front door 约 3.7 s，真实监听 5.0 s；时间线约 4–5 s |
| 启动/使用过程 `network --failed` / `console errors` | 0 / 0 | **0 / 0** |

体积裁剪（全部由 `patches/trim-runtime.py` 可重复执行）：删除 `.map` / `.d.ts` / `.tsbuildinfo`（3367 个文件，约 136 MB）；pnpm 依赖裁剪到构建产物实际外部 import 的最小闭包（75 个包，去掉 386 个未使用包）；删除构建期 `packages/i18n`、游戏静态资源；前端静态 locale 只保留 `en-US` / `ja-JP` / `zh-CN` / `zh-TW` 四个语言包（含 `/assets/locales`）。

## 本地回归（不接 CI）

```powershell
# 宿主机已按工作区 env1209.ps1 设置好 PATH / ACDEV_VM_DIR 等，VM 正在运行
pwsh -NoProfile -File scripts/regression.ps1            # 使用当前数据
pwsh -NoProfile -File scripts/regression.ps1 -ResetData # 关闭窗口、清空 app-misskey 数据后从干净数据跑
```

脚本会：真实 UI 完成首次设置/登录、打开时间线；创建 fixture 用户；调用并校验全部 6 个 actions 与坏参数错误码；检查时间线/管理面板/用户页语义控件与 Canvas 文本；通过真实 UI 导航到管理面板；关闭全部窗口再打开验证登录态/帖子持久化；每次检查失败请求与控制台错误。测试数据只在 guest 临时/共享目录生成，不提交二进制。

## 与原项目的差异（及构建）

- **构建**：在 Linux（WSL 或构建机）执行 `scripts/build-local.sh`（依次运行 `python3 patches/apply-runtime-patches.py`、`python3 patches/trim-runtime.py`、`acdev check --platform linux`、`acdev build`）。`runtime/upstream` 是已构建产物；从 upstream 源码重建需要 pnpm 12 + Node（见 `patches/README.md`）。
- **薄适配层**：`src/server.ts` 在导入 `entry.js` 前启动随包 PG/Valkey、生成配置（`url: http://acde.local/`、Unix socket、`port: 3100` 内部监听、`clusterLimit: 1`、`enableIpRateLimit: false`）、把上传目录指向持久 `files/`、`cluster.setupPrimary({ exec: entry })` 跑真实 master+worker（不用 `MK_DISABLE_CLUSTERING`）。
- **re2**：`patches/0001-re2-pure-js-shim.patch` 用纯 JS `RegExp` shim 替换 nan/V8 原生 `re2`（失去 RE2 线性时间保证；仅用于用户设置的关键词/正则，单用户桌面可接受）。
- **客户端修正**：菜单防误触层 `.x9hZh { pointer-events: none !important }`；管理面板 Chart.js 空数据保护（3 个图表 chunk × 5 locale 副本）+ 可读文本标签；软重载跳转 `/app/misskey/loading.html`。
- **数据目录**：优先 `storage/app-misskey`（acdev 1.2.3 的 `ACDE_APP_DATA` 在随窗口销毁的 tmpfs 里）。
- **blurhash**：无 WebGL 时降级为平均色 + `console.debug`，不产生控制台错误。

## 已知问题

1. **ffmpeg 未随包**：图片上传/处理（sharp + slacc）正常；视频上传/缩略图需要额外 ffmpeg，当前核心清单不包含视频。
2. **多窗口交接仍有短暂空窗**：每个窗口在独立 PID namespace，关闭启动服务的窗口后由存活窗口 watchdog 重新拉起 PG/Valkey（约 1s 内恢复）；交接期间 ioredis 日志已抑制，功能与数据自动恢复。绝对零中断需要独立长生命周期 service window（未做）。
3. **外部 URL 预览**：离线/无外网环境下 Misskey 对含 URL 的帖子会请求 `/url` 并得到 422（会被记入该页面的 network 失败请求）；不影响链接点击，外站链接仍交给系统浏览器。
4. **语言**：只带 `en-US` / `ja-JP` / `zh-CN` / `zh-TW` 四个语言包；其他语言缺资源。
5. **安装包工作目录**：`runtime/upstream` 为只读包目录，运行时所有写入都在 `ACDE_APP_DATA` 对应的持久目录。

## 本地回归验证摘要（2026-12-16）

- `scripts/regression.ps1`：38 passed, 0 failed（干净数据：真实 UI 设置流程 + 6 actions + 坏参数 + 语义 + 管理面板图表 + 双窗实时 + 重启持久化）。
- 多窗口 handoff：关闭 `misskey#1` 后 `misskey#2` 继续可用，`create_note` 成功，交接后 25s 内 journal `Unhandled error event` 计数 0。
- 通知持久化：关闭重开后 `/api/i/notifications-grouped` 仍返回 `achievementEarned`、`followRequestAccepted`。
- 外链：点击外站链接打开系统 Firefox 窗口，Misskey 窗口 `location.href` 保持 `http://acde.local/`，控制台错误 0。
