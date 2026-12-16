# patches

对 upstream 的改动与构建期修正都放这里；`runtime/upstream` 是已构建产物，所有对它的修正由脚本幂等应用，可从干净仓库重放。

## 重建/重放顺序

```bash
python3 patches/apply-runtime-patches.py   # 应用已编译产物补丁
python3 patches/trim-runtime.py            # 裁剪 node_modules/静态资源/语言包
acdev check --platform linux
acdev build
```

或直接运行 `scripts/build-local.sh`。

## 文件说明

### `apply-runtime-patches.py`（已编译产物修正，幂等）

1. **`dopame-actions.js`**：把 `patches/dopame-actions.js` 复制到 `runtime/upstream/built/_frontend_vite_/dopame-actions.js`，并生成门控页副本 `public/gate-actions.js`（包装 handler：等待 `/__dopame_ready`、调用中置 `__dopameBusy` 阻止跳转）。
   - actions：6 个（`create_note` / `reply_note` / `react_note` / `follow_user` / `get_timeline` / `open_window`），带参数校验、统一错误码、输出对象。
   - 语义：上下文图标名（`ti-plus` 在管理面板用户页为 `添加用户`，时间线为 `添加回应`；`ti-search` 管理用户页区分 `搜索用户`/`查找用户`）；输入框上下文命名（不再用「输入框」兜底）；未知图标类名兜底；2 秒重扫。
   - Canvas/Chart：拦截 `fetch` 缓存 `/api/charts/*`、`/api/retention` 响应，给图表 `canvas` 设 `role="img"` 与含真实数值的 `aria-label`（活跃用户折线/热力图、留存率、AP 请求、联邦、队列）。
   - 外链：`openFiles` 能力下，点击外站链接/`window.open` 调 `acde:open` 的 `open-link` 交给系统浏览器，不导航应用窗口。
2. **`client-address.js`** → `packages/backend/built/dopame-client-address.js`，并在 `entry.js` 顶部 import。Unix socket 请求 `socket.remoteAddress` 记为 `127.0.0.1`、`remoteFamily=IPv4`，修复 `request.ip` 缺失导致 `signin-flow` 500 / 限流问题。
3. **`dopame-runtime-patch.js`** → `packages/backend/built/`，并在 `entry.js` 顶部 import。交接空窗期抑制 ioredis `Unhandled error event` 日志（有 error listener 的错误照常 emit；同时过滤 console 直出日志）。
4. **菜单防误触层 CSS**：给含 `.x9hZh{...}` 的 CSS（`assets/dopame-all.css`、`assets/rPC8JM0De-sMa63Hio.css`）追加 `.x9hZh{pointer-events:none !important}`。Dopame 运行时命中测试忽略 `clip-path`，否则菜单项被遮罩挡住。
5. **Chart.js 空数据保护**：为 15 个图表 chunk 副本（活跃用户/留存率/折线等，含 `dataset.data[e.dataIndex]` 访问）加空值保护，修复管理面板空数据时 `TypeError: Cannot read properties of undefined (reading 'v')`。
6. **软重载**：将所有 `rPC8JM0De-C4tg27DN.js` 与 `rPC8JM0De-DnKvCYGn.js` 副本（4 locale + scripts）里的整页 `window.location.reload()` / 同 URL `location.href='/'` 改为跳转 `/app/misskey/loading.html`；`reload` BroadcastChannel 的其他窗口也跳门控页。避免运行时整页 reload 回收后端造成 Failed to fetch/窗口重建；门控页等待 ready 后进入 `/`。

### `trim-runtime.py`（裁剪，幂等）

- 删除 `runtime/upstream` 下 `.map` / `.d.ts` / `.tsbuildinfo`（约 136 MB）。
- 将 `packages/backend/node_modules/.pnpm` 裁剪到构建产物实际外部 import + `src/server.ts` 所需模块的最小闭包：`@sentry/node`、`@sentry/profiling-node`、`@misskey-dev/emoji-assets`、`file-type`、`ioredis`、`ipaddr.js`、`pg`、`re2`、`reflect-metadata`、`sharp`（含 Linux sharp/libvips）、`js-yaml`、`slacc`（含 linux-x64-gnu）。419 MB → 约 100 MB。
- 删除构建期 `packages/i18n`、`packages/backend/scripts`、`README.md`、`lib`、游戏静态资源（`drop-and-fusion`、`reversi`）。
- 语言包只保留 `en-US` / `ja-JP` / `zh-CN` / `zh-TW`：`built/_frontend_dist_/locales`、`built/_frontend_embed_vite_/<locale>`。

### `0001-re2-pure-js-shim.patch`

- **改了什么**：`packages/backend/package.json` 的 `re2` 依赖改为 `file:../../../patches/re2-1.0.0-dopame.1.tgz`，tarball 内为纯 JS shim（`patches/re2-shim/`），用原生 `RegExp` 实现 `new RE2(pattern, flags)` + `.test(text)`。
- **为什么**：`re2` 走 `nan`/V8 原生接口，Bun 加载不了且被 `acdev check` 拦截；`re2` 在 rolldown 里 external，运行时从 `node_modules` 解析，换包即可。
- **代价**：失去 RE2 线性时间保证（仅用于用户关键词/正则，单用户桌面可接受）。
- **应用**：`cd upstream && git apply ../patches/0001-re2-pure-js-shim.patch && pnpm install --no-frozen-lockfile`。

### `0004-unison-reload-soft-nav.patch`

记录 upstream 源码层 `packages/frontend/src/utility/unison-reload.ts` 的等价改动（`window.location.reload()` → `window.location.href = '/app/misskey/loading.html'`）；实际交付包由 `apply-runtime-patches.py` 直接改写已编译 chunk。见文件内说明。

### `perf-css-merge.py`（打包期性能脚本）

- 把 `runtime/upstream/built/_frontend_vite_` 的 268 个 CSS 合并为 `assets/dopame-all.css`，改写 240 个 JS chunk 的 CSS 预加载数组与 manifest；原 CSS 保留兜底。运行：`python3 patches/perf-css-merge.py`（仓库根目录，幂等）。时间线样式表请求 32→1。

### `build-template-postgres.sh` + `runtime/template-postgres.tar.gz`

- 打包期用适配层对空数据目录跑一次完整首启（initdb + 351 条迁移），把生成的 PostgreSQL 数据目录与迁移 stamp 打成 `runtime/template-postgres.tar.gz`（11 MB）；运行时数据目录为空时解压代替 initdb+迁移，失败自动回退 initdb（`src/server.ts`）。用 tar 是因为 git 提交普通目录会丢空目录（`pg_notify` 等，见工作区 fix.md F-044）。
- 重建：`bash patches/build-template-postgres.sh misskey`（构建机内）。
