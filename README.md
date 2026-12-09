# Misskey for Dopame OS

> 状态：适配层施工中。未在 Dopame OS 上跑通前，不要把下面的验证项当成已通过。

## 原项目

- 地址：<https://github.com/misskey-dev/misskey>
- 版本：`2026.11.1`（tag，commit `f14aeee1bd`）
- 许可证：AGPL-3.0

## 改了什么

- `src/server.ts`：薄 Bun 后端，设置 `ACDE_APP_DATA` 下的配置路径、`MK_DISABLE_CLUSTERING=1`，动态加载 upstream 的 `packages/backend/built/entry.js`。
- 配置模板：`config/default.yml`，站点地址 `http://acde.local/`，数据库/Redis 指向随包服务。
- 待补丁（见 `patches/README.md`）：
  - `re2` → `re2js` / 原生 `RegExp`；
  - 如果 `config.rootDir` 在包内解析失败，patch 配置路径；
  - 如果视频处理需要，配置随包 ffmpeg 路径。

## 服务

- **随包带的**：
  - PostgreSQL（版本待定，随包初始化，socket 放 `$ACDE_APP_SOCKETS` 或 127.0.0.1 动态端口）；
  - Redis 或 Valkey（队列/缓存/pub-sub，socket 优先）；
  - 可选 ffmpeg/ffprobe（视频处理，核心清单只要求图片时可不开）。
- **现场安装的**：无；许可证允许随包。

## 核心功能怎么验

1. **第一个账号成为管理员**：干净数据目录启动 → 打开 `http://acde.local` → 注册第一个账号 → 管理面板可见。
2. **发帖、带图、回复、表情回应**：发一条文字帖 → 带一张图片发帖 → 回复 → 加表情回应 → 刷新后仍在。
3. **两个窗口时间线实时更新**：开两个窗口登录同一账号 → 窗口 A 发帖 → 窗口 B 时间线无需刷新出现。
4. **关注另一个账号，对方收到通知**：注册第二个账号 → A 关注 B → B 发帖 → A 收到通知。

## 新功能

- 待定。只做原项目没有、可验证、有用的功能；纯样式/文案不算。

## 总管

- **总管能操作**：核心流程的按钮/输入框/列表/对话框要有可读名字；用 `acdev inspect` 审计后补 `aria-label`。
- **总管能调用**：待声明，至少 3 个 actions 覆盖 3 条核心功能：
  - `create_note`：发帖；
  - `reply_note`：回复；
  - `react_note`：表情回应；
  - `follow_user`：关注；
  - `get_timeline`：读时间线。

## AI 工具

- OpenCode / DeepSeek（代码分析、适配层、文档）；
- `acdev` skill（v1.2.3 文档与命令）；
- 上游 Misskey 文档和源码。
