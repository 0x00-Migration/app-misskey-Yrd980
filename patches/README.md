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
