# AGENTS.md · 研发与 AI 编程协作宪章

> 任何开发者或 AI Agent 在修改本项目前，**必须先阅读本文档与 [`docs/STATUS.md`](./docs/STATUS.md)**，严守以下领域不变量与工程门禁。

## 1. 核心代码地图

```text
token-pulse/
├── plugin.json / mcp_config.json    # 原生插件清单与 stdio MCP 挂载
├── hooks.json                       # 必须位于插件根目录：PostInvocation + PostToolUse
├── assets/logo.svg                  # 128x128 透明背景矢量图标
├── skills/telemetry/SKILL.md        # /telemetry 快捷技能入口
├── scripts/
│   ├── sqlite-reader.mjs            # 只读 node:sqlite + Protobuf、审计与日历聚合
│   ├── sync-store.mjs               # OneDrive / 共享目录纯数字多设备同步
│   ├── hook-runner.mjs              # 零模型 Token user_markdown 提醒与工具日志采集
│   └── server.mjs                   # 零依赖 stdio MCP Server（6 工具权限分层）
├── src/ui/                          # template.html / styles.css / app.js（3 Tab 原生 UI）
├── build.mjs                        # esbuild 单文件打包并原位热部署至 ~/.gemini/config/plugins/
└── test/verify.mjs                  # SQLite / Sync / Hook / CSS合规 / MCP / 3-Tab UI 全链路校验
```

## 2. 不可违背的领域与工程红线（Hard Invariants）

1. **非侵入原生边界（禁止 CDP / 进程抓取 / 成本估算）**：严禁修改宿主启动参数、挂 CDP、抓 `language_server` 进程命令行/端口或新增虚拟费用（USD）估算；数据仅来自只读本地 SQLite 与官方 Hooks/MCP 能力。
2. **零运行时依赖与纯数字同步**：部署至 `~/.gemini/config/plugins/token-pulse/` 的产物不得含 `node_modules/`；`sync-store.mjs` 写入 OneDrive 的 JSON 严禁包含任何会话标题、聊天正文、项目名称或路径。
3. **原生主题与交互合规**：UI 严禁硬编码白色背景与 `color-mix(in oklch, ...)`，严禁使用 `hidden="until-found"` / `grid-area: 1 / 1` 叠放面板，严禁恢复发送纯文本 `/compact` 的假按钮；热力图点选须局部刷新并保持横向 `scrollLeft`。
4. **平台、Hooks 与 Proto 精确约束**：
   - `plugin.json` 严禁写入 `$schema` 或未定义字段；`hooks.json` 必须位于插件根目录；
   - `hook-runner.mjs` 的 `PostInvocation` 仅允许打开单会话库且必须退出码 `0` 输出合法 JSON（零 Token 提醒须保持 `systemMessage: ""`）；
   - `server.mjs` 的 `stdout` 仅用于 JSON-RPC 帧；`genInfo.11` 为 TTFT、`genInfo.12` 为流耗时。

## 3. 文档、排障与特性孵化流规

1. **特性孵化禁令（Spec Gate）**：新想法先写入 [`docs/specs/`](./docs/specs/README.md) 登记为 `PLANNED`，**未经用户明确指令严禁修改业务代码**；落地后回填精确时间戳与关联代码。
2. **科学排障闭环（Bug Fix Gate）**：新缺陷先记入 [`docs/BUGS.md`](./docs/BUGS.md) → 先写失败用例（Red）→ 最小修复（Green）→ 全量回归后移入 [`CHANGELOG.md`](./CHANGELOG.md)。
3. **状态覆写纪律**：[`docs/STATUS.md`](./docs/STATUS.md) 每次交付直接覆写刷新（≤ 80 行），严禁堆砌过期流水账。

## 4. 构建、回归与文档必跑命令

- **构建并部署插件**：`npm run build`
- **功能与协议回归**：`npm run verify`
- **文档体检门禁**：`python -X utf8 "<dev-docs-skill>/scripts/verify_docs.py" .`
