# Token Pulse · Antigravity 原生侧边栏遥测插件

纯本地、非侵入式的 Antigravity 原生 MCP App 插件（**零启动参数篡改、零 CDP 注入、零额外模型 Token**）：在右侧边栏（`aux_pane`）或全局视图（`global`）提供 `实时`、`审计`、`趋势` 三大视图，涵盖上下文构成、`tok/s` 速度曲线、5h/自然周独立模型池台账、短间隔掉缓存异常标红、报错复制与文件预览、本周/本月趋势与自然年热力图（按日联动 24h 分布）、Windows OneDrive 多设备纯指标同步及零 Token 生命周期 Hooks 提醒。

## 1. 核心架构与模块速览

- **只读数据解析 ([`scripts/sqlite-reader.mjs`](./scripts/sqlite-reader.mjs))**：内置 `node:sqlite` + 64 位安全 Protobuf 解析，只读扫描会话库并提取速度、`cacheAnomaly`、报错步骤、工具耗时与自然年日历热力数据。
- **多设备纯指标同步 ([`scripts/sync-store.mjs`](./scripts/sync-store.mjs))**：自动探测 Windows OneDrive（`%OneDrive%\TokenPulseSync`），仅原子读写 90 天每日纯数字 JSON。
- **生命周期 Hooks ([`hooks.json`](./hooks.json), [`scripts/hook-runner.mjs`](./scripts/hook-runner.mjs))**：`PostInvocation` 在上下文 ≥ 75% 或掉缓存时输出零模型 Token 的 `user_markdown` 去重提醒；`PostToolUse` 静默记录工具调用流水。
- **Stdio MCP & 原生主题 UI ([`scripts/server.mjs`](./scripts/server.mjs), [`src/ui/`](./src/ui/app.js))**：6 个工具权限分层暴露，单文件 UI 基于 `@modelcontextprotocol/ext-apps` 随宿主明/暗/强调色自动切换，支持侧边栏原生 `toggle-aux-pane` 文件预览。

## 2. 技术栈与快速启动

- **运行时**：Antigravity 内置 Node.js（验证于 `v24.19.0` + `node:sqlite`），部署产物零 `node_modules`。
- **构建与UI**：`@modelcontextprotocol/ext-apps` + `esbuild` 单文件打包（远低于 `10 MiB` 限制）。

```bash
npm install --cache D:\Cache\npm-cache   # 安装构建依赖（缓存留在 D 盘）
npm run build                            # 打包单文件 UI 并热部署至 ~/.gemini/config/plugins/token-pulse/
npm run verify                           # 运行 SQLite / OneDrive / Hooks / MCP / 3-Tab UI 全链路校验
```

## 3. 环境变量配置速查

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `TOKEN_PULSE_UI_HTML` | `../ui/dashboard.html` | 开发调试时指向热更新 HTML 路径 |
| `TOKEN_PULSE_SYNC_DIR` | `%OneDrive%\TokenPulseSync` | 覆盖多设备纯数字指标共享同步目录 |
| `ANTIGRAVITY_GEMINI_DIR` | `~/.gemini` | 覆盖本地 Antigravity 会话库根目录 |
| `ANTIGRAVITY_CONVERSATION_ID` | *(宿主注入)* | 自动锁定当前活跃对话与快速单库钩子检测 |

## 4. 项目文档导航地图

| 文档路径 | 用途与目标读者 |
| :--- | :--- |
| [`AGENTS.md`](./AGENTS.md) | **研发与 AI 协作宪章**：硬红线、Hooks/同步/Proto 约束与验证门禁 |
| [`docs/STATUS.md`](./docs/STATUS.md) | **实时状态快照**：模块成熟度真伪矩阵（L1~L4）与下一步高优行动 |
| [`docs/BUGS.md`](./docs/BUGS.md) | **活跃缺陷台账**：当前未修复的 S0~S3 缺陷与精确代码坐标 |
| [`docs/adr/`](./docs/adr/0001-native-plugin-local-sqlite.md) | **架构决策记录 (ADR)**：纯本地只读采集与宿主原生主题适配决策 |
| [`docs/specs/`](./docs/specs/README.md) | **特性孵化器 (Specs)**：特性设计台账与落地回写记录 |
| [`CHANGELOG.md`](./CHANGELOG.md) | **版本演进归档**：已完成里程碑与已闭环修复记录 |
