# SPEC-002 · Token Pulse v1.2 非侵入式能力升级（审计、趋势热力图、OneDrive 同步与 Hooks）

- **状态**：`✅ COMPLETED`
- **提出时间**：`2026-12-01 21:35:03+08:00`
- **开发完成时间**：`2026-12-01 22:25:00+08:00`
- **需求收敛说明**：
  > 不侵入式修改（不改启动参数、不挂 CDP、不注入主窗口），扩展 `tok/s` 速度曲线、单次请求与短间隔掉缓存异常审计、报错汇总与文件预览、`本周`/`本月`趋势、周一风格自然年热力图与按日联动 24h 分布、Windows OneDrive 多设备纯指标同步，以及高水位/掉缓存零 Token `hooks.json` 提醒与工具耗时画像。（原计划的“历史对话搜索”因与宿主原生 `Search Conversations (Ctrl+K)` 功能重叠，按用户确认裁剪保留 3 标签页。）

---

## 1. 业务痛点与核心场景拆解
1. **性能与缓存异常不可见**：需在「实时」页呈现近期 `tok/s` 速度曲线，并在「审计」页集中标出短间隔（≤3 分钟）异常掉缓存的触发原因（模型切换 / 上下文压缩 / 缓存失效）。
2. **排查报错链路长**：`steps.error_details` 与关联文件路径分散在库中，需集中展示、复制报错并支持侧边栏原生打开对应文件（`com.google.antigravity/toggle-aux-pane`）。
3. **趋势与热力图易用性**：按自然周（`本周`）/ 自然月（`本月`）展示趋势，并提供当年周一风格自然年热力图（周五/周六加宽间距、缺格自适应底色空白占位、局部刷新不弹回滚动条并联动每日 24h 分布）。
4. **跨电脑统计割裂**：利用 Windows 自带 OneDrive（`%OneDrive%\TokenPulseSync`）仅同步每日纯数字 JSON，零聊天正文、零代码泄露。
5. **不盯侧边栏也能防爆窗**：通过官方 `PostInvocation` Hook 在上下文 ≥ 75% 或异常掉缓存时，用零模型 Token 的 `user_markdown` 静默提示。

## 2. 架构与算法设计（严守 AGENTS.md 与 v1.1.0 回归红线）
- **保留全部 `v1.1.0` 核心体验**：延续 `实时` 页的 DSH 状态条、`.compact-notice`、5h/自然周独立模型池台账及 `BUG-001`/`BUG-002` 点击与折叠防回归约束，将导航组织为 3 标签页（`实时 | 审计 | 趋势`）。
- **单库快速钩子**：`PostInvocation` Hook 仅打开当前 `conversationId` 的单库（< 10 ms），按百分比阶跃/异常索引去重防刷屏；所有异常兜底退出码 `0` 输出 `{}`。
- **纯数字多设备同步**：`scripts/sync-store.mjs` 仅落盘最近 90 天每日汇总数字与设备 ID，原子写文件且 60 秒节流；支持开关与自定义目录。

## 3. 数据模型与接口扩展规划
- `scripts/sync-store.mjs`：`syncLocalMetrics()`、`resolveSyncDir()`、`updateSyncConfig()`
- `scripts/sqlite-reader.mjs`：新增 `cacheAnomaly`、`errorSteps`、`toolCalls`、`speedSeries`、`heatmapYear`（自然年周一优先、缺格 `hm-pad` 占位、未来日 `hm-future`）、按日稀疏 `hourlyByDay` + `hourly24`、自然周/自然月 `buildCalendarRangeBuckets()`、`inspectSingleConversation()`、`getAudit()`、`runMultiDeviceSync()`
- `scripts/hook-runner.mjs` & `hooks.json`：处理 `PostInvocation` 与 `PostToolUse`
- `scripts/server.mjs`：新增 app-only 工具 `telemetry_audit`、`telemetry_sync`（共 6 个工具）

## 4. 分阶段实施路线图与验收打卡表 (Implementation Checklist)

- [x] **Phase 1：OneDrive 多设备纯指标同步模块 (`scripts/sync-store.mjs`)**
  - *完成状态与时间戳*：`2026-12-01 21:44:09+08:00`（已验证自动探测 `D:\Onedrive\TokenPulseSync` 且仅写纯数字 JSON）
- [x] **Phase 2：SQLite 读取与审计/日历趋势增强 (`scripts/sqlite-reader.mjs`)**
  - *完成状态与时间戳*：`2026-12-01 22:13:04+08:00`（`本周`/`本月`与当年自然年热力图+按日 24h 数据实测通过）
- [x] **Phase 3：官方生命周期 Hooks (`hooks.json` + `scripts/hook-runner.mjs`)**
  - *完成状态与时间戳*：`2026-12-01 21:44:38+08:00`
- [x] **Phase 4：MCP Server 扩展与 3 标签页原生主题 UI (`server.mjs` + `src/ui/*`)**
  - *完成状态与时间戳*：`2026-12-01 22:25:00+08:00`（`npm run verify` 6 工具 3 视图全量通过）
