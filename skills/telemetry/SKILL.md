---
name: telemetry
description: Open the Token Pulse side panel to inspect Antigravity context breakdown, tok/s speed sparkline, cache-drop & error audit, 5h/weekly model-pool consumption, calendar-year heatmap & daily 24h distribution, and OneDrive multi-device sync.
---

# Token Pulse Telemetry

Use this skill whenever the user asks to view Antigravity token usage, context window occupancy, generation speed (`tok/s`), cache-drop anomalies, tool/error audit, 5-hour/weekly pool consumption, or OneDrive multi-device summary.

## Procedure

1. Call `open_telemetry_panel` from the `token-pulse_telemetry` MCP server.
2. Map the user's intent to optional arguments (all arguments are optional):
   - `tab`: `"live"` (default — real-time context, speed sparkline, and 5h/weekly model-pool ledger), `"audit"` (single-request audit, cache anomalies, tool stats & error file preview), or `"trends"` (calendar-week/month trends, Monday-first calendar-year heatmap with per-day 24h distribution, and OneDrive multi-device sync).
   - `surface`: `"all"` (default), `"desktop"`, or `"cli"`.
3. Keep your chat response concise (1–2 sentences summarizing the active session or directing the user to the opened side pane), because the interactive MCP App UI displays the full dashboard.
