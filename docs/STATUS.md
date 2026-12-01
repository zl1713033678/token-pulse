# Token Pulse 当前工程状态快照 (Single Source of Truth)

> **最后更新**：`2026-12-01` ｜ **当前基线**：`v1.2.0` ｜ **版本库**：`main (已同步 origin/main · zl1713033678/token-pulse)` ｜ **自动化测试**：`npm run verify (ALL PASS) + GetAllPlugins (hooks: true) PASS`
> **维护规则**：本文件采用**覆写式更新**（上限 80 行），始终真实反映当下代码库的成熟度边界与下一步焦点。

---

## 1. 模块成熟度真伪矩阵 (Truth Matrix)

> **成熟度定义**：`L1 [Demo模拟]` ｜ `L1.5 [混合原型]` ｜ `L2 [真实逻辑闭环]` ｜ `L3 [自动化测试与并发锁加固]` ｜ `L4 [生产就绪]`

| 模块 | 等级 | 已真实落地并验证的能力 (Real & Verified) | 仍属演示模拟或待补齐缺口 (Mock / Gap) |
| :--- | :---: | :--- | :--- |
| `scripts/sqlite-reader.mjs` | **L3** | 只读 `node:sqlite` + Protobuf；支持 `tok/s`、短间隔掉缓存异常检测、报错提取与工具统计、本周/本月趋势、周一风格自然年热力图与按日稀疏 `hourlyByDay` | 无 Mock；官方云端配额剩余百分比仍未落盘至 SQLite，本模块严格只展示本地真实账本 |
| `scripts/sync-store.mjs` | **L3** | 自动探测 Windows OneDrive（`D:\Onedrive\TokenPulseSync`），60s 节流原子读写 90 天纯数字指标并合并多设备 7d/30d 统计，严测零隐私文本外泄 | 依赖系统 OneDrive 客户端或用户共享目录同步文件到云端；本机暂无第二台联网设备实机联调 |
| `hooks.json` & `hook-runner.mjs` | **L3** | 实测宿主 `GetAllPlugins` 识别 `hooks: true`；`PostInvocation` 单库快速检查与去重零 Token `user_markdown` 提醒；`PostToolUse` 静默记录工具流水 | 隔离合成库子进程全流程已验证，待用户在下一轮真实高水位对话中实测体感 |
| `scripts/server.mjs` & `src/ui/` | **L3** | 6 工具权限分层；3 视图（`实时`/`审计`/`趋势`）、速度折线、`本周`/`本月`与自然年热力图（周五/周六加宽间隔、局部无跳动点击联动每日 24h 分布）及文件预览 | 已覆盖静态门禁与 `node:vm` 交互回归，暂缺真实宿主像素级截图回归 |

---

## 2. 质量、底座与孵化池状态

- **数据与运行底座**：`Node.js v24.19.0`，单文件 `dist/ui/dashboard.html` 远低于 10 MiB 限制；实测扫描本机 85 个会话库无报错。
- **活跃缺陷单**：`S0 = 0`、`S1 = 0`、`S2 = 0`、`S3 = 0`（详见 [`docs/BUGS.md`](./BUGS.md)）。
- **特性孵化池**：`SPEC-001`（`2026-11-26`）与 `SPEC-002`（`2026-12-01`）均已落地，当前 `0` 项待命（详见 [`docs/specs/README.md`](./specs/README.md)）。

---

## 3. 下一步高优行动清单 (Next 3 Priorities)

1. **[P1 真机交互验收]**：重载或重开 **Token Pulse** 侧边栏，实测 3 标签页（「实时」「审计」「趋势」`本周`/`本月`、自然年热力图与每日 24h 联动）。
2. **[按需特性孵化]**：在第二台安装 OneDrive 的 Windows 电脑安装本插件，观察 `TokenPulseSync` 多设备合并卡片自动聚合效果。
