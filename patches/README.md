# patches

对 upstream 的改动都放这里，构建时打上去；不要直接改 `upstream/` 的源码。

## 已实现

### `0001-re2-pure-js-shim.patch`

- **改了什么**：把 `packages/backend/package.json` 的 `re2` 依赖从 `1.27.1` 改成 `file:../../../patches/re2-1.0.0-dopame.1.tgz`；tarball 内是一个纯 JS 的 `re2` 包（`patches/re2-shim/`），用原生 `RegExp` 实现 Misskey 用到的 `new RE2(pattern, flags)` + `.test(text)`。
- **为什么**：`re2@1.27.x` 走 `nan`/V8 原生接口，Bun 在 Linux 下也加载不了；`re2` 在 rolldown 配置里是 external，运行时从 `node_modules` 解析，所以换包即可，不用改调用点。
- **代价**：原生 `RegExp` 没有 RE2 的线性时间保证。Misskey 只用它跑用户自己设置的关键词/正则（单用户桌面应用，输入长度也有限制），可接受；README 的“与原项目差异”会写明。
- **应用方式**：
  ```bash
  cd upstream
  git apply ../patches/0001-re2-pure-js-shim.patch
  pnpm install --no-frozen-lockfile
  ```

## 待评估

1. `0002-config-path.patch`：如果 `MISSKEY_CONFIG_YML` + 保留目录结构仍不能解决 `config.rootDir`，再 patch `config.ts`。
2. `0003-ffmpeg-path.patch`：如果核心功能需要视频，配置/环境变量指向随包 ffmpeg；不需要就不加。

每个补丁只做一件事，提交信息写清“改了什么、为什么”。

### `perf-css-merge.py`（性能，2026-12-10，非 upstream 源码补丁）

- **改了什么**：打包期把 `runtime/upstream/built/_frontend_vite_` 的 268 个 CSS 合并为 `assets/dopame-all.css`，并改写 240 个 JS chunk 的 Vite 预加载依赖数组（首个 CSS 项换成合并文件、其余 CSS 项删除）；manifest 的 css 列表同步指向合并文件。原 CSS 文件保留作兜底。运行：`python3 patches/perf-css-merge.py`（仓库根目录，幂等）。
- **为什么**：时间线页冷载荷要发 32 个样式表，Dopame VM 实测每个约 80ms（与大小无关），而全部 CSS 解析只要约 60ms。合并后样式表请求 32→1。
- **验证**：改写后的 240 个 JS 全部通过 `node --check`；1209 镜像上时间线/设置页渲染正常、actions 全过、控制台错误为 0。FCP 未见显著变化（瓶颈在 JS chunk 波次），收益是请求数与冷态调度开销下降。测量见工作区 METRICS.md「六、性能评测」。

### `build-template-postgres.sh` + `runtime/template-postgres.tar.gz`（性能，2026-12-10）

- **改了什么**：打包期用适配层自身对空数据目录跑一次完整首启（initdb + 351 条迁移），把生成的 PostgreSQL 数据目录和迁移 stamp 打成 `runtime/template-postgres.tar.gz`（11MB）。运行时适配层在数据目录为空时解压它代替 initdb+迁移（`src/server.ts`），失败回退 initdb。用 tar 是因为 git 提交普通目录会丢空目录（`pg_notify` 等，见 F-044）。
- **为什么**：干净首启实测 initdb 1.9s + 迁移 5.4s；模板让首启与暖启动同路径（约 6s 到 listening）。
- **重建**：`bash patches/build-template-postgres.sh misskey`（1203 构建客户机内，脚本会以 tester 运行适配层并冒烟解压启动）。
