import fs from 'node:fs';
import path from 'node:path';
import { inspectSingleConversation } from './sqlite-reader.mjs';
import { atomicWriteJson, resolvePluginDataDir } from './sync-store.mjs';

const MAX_TOOL_LOG_BYTES = 512 * 1024;
const MAX_STATE_ENTRIES = 60;

function readStdinUtf8() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
    });
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', () => resolve(buf));
  });
}

function fmtCompact(n) {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(Math.round(n));
}

function handlePostToolUse(payload, dataDir) {
  const toolName = String(payload?.toolCall?.name || '').trim();
  if (!toolName) return {};

  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, 'tool-metrics.jsonl');
  const entry = {
    ts: Date.now(),
    convId: typeof payload?.conversationId === 'string' ? payload.conversationId : '',
    tool: toolName,
    ok: !payload?.error,
    error: typeof payload?.error === 'string' ? payload.error.slice(0, 160) : '',
  };

  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_TOOL_LOG_BYTES) {
      const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
      fs.writeFileSync(logPath, `${lines.slice(-600).join('\n')}\n`, 'utf8');
    }
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Never block agent loop on logging failure
  }
  return {};
}

function loadHookState(statePath) {
  try {
    if (!fs.existsSync(statePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function pruneHookState(stateMap) {
  const entries = Object.entries(stateMap);
  if (entries.length <= MAX_STATE_ENTRIES) return stateMap;
  entries.sort((a, b) => (b[1]?.updatedAtMs || 0) - (a[1]?.updatedAtMs || 0));
  return Object.fromEntries(entries.slice(0, MAX_STATE_ENTRIES));
}

function handlePostInvocation(payload, dataDir) {
  const convId = typeof payload?.conversationId === 'string' ? payload.conversationId : '';
  if (!convId) return {};

  const info = inspectSingleConversation(convId);
  if (!info || info.contextLimit <= 0) return {};

  const statePath = path.join(dataDir, 'hook-state.json');
  const allState = loadHookState(statePath);
  const prev = allState[convId] || {
    lastAlertedPct: 0,
    lastAnomalyIdx: -1,
    updatedAtMs: 0,
  };

  const alerts = [];
  let nextAlertPct = prev.lastAlertedPct || 0;
  let nextAnomalyIdx = prev.lastAnomalyIdx ?? -1;

  // Deduplicate context warnings: fire at >=75% and again on every +5% step or crossing 90%
  if (info.contextPct >= 75) {
    const crossedDanger = info.contextPct >= 90 && prev.lastAlertedPct < 90;
    const steppedUp = prev.lastAlertedPct === 0 || info.contextPct >= prev.lastAlertedPct + 5;
    if (crossedDanger || steppedUp) {
      const icon = info.contextPct >= 90 ? '🔴' : '⚠️';
      alerts.push(
        `${icon} **Token Pulse**：当前上下文已达 **${info.contextPct}%**（${fmtCompact(info.contextUsed)} / ${fmtCompact(info.contextLimit)} · ${info.modelLabel}），建议输入 \`/compact\` 释放空间。`
      );
      nextAlertPct = Math.floor(info.contextPct);
    }
  } else if (prev.lastAlertedPct > 0 && info.contextPct < 60) {
    // Reset threshold latch after user actually compacted the conversation
    nextAlertPct = 0;
  }

  // Deduplicate short-interval cache-drop warning per turn index
  if (info.cacheAnomaly && info.latestTurnIdx !== prev.lastAnomalyIdx) {
    const prevHit = info.prevCacheHitRate !== null ? `${info.prevCacheHitRate}% → ` : '';
    alerts.push(
      `⚡ **Token Pulse 掉缓存提醒**：本轮缓存命中骤降（${prevHit}${info.cacheHitRate}% · ${info.cacheAnomalyReason}），可在侧边栏「审计」中查看详情。`
    );
    nextAnomalyIdx = info.latestTurnIdx;
  }

  if (nextAlertPct !== (prev.lastAlertedPct || 0) || nextAnomalyIdx !== (prev.lastAnomalyIdx ?? -1)) {
    allState[convId] = {
      lastAlertedPct: nextAlertPct,
      lastAnomalyIdx: nextAnomalyIdx,
      updatedAtMs: Date.now(),
    };
    try {
      atomicWriteJson(statePath, pruneHookState(allState));
    } catch {
      // Ignore state write error
    }
  }

  if (alerts.length === 0) {
    return {};
  }

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: '',
          metadata: {
            user_markdown: alerts.join('\n\n'),
          },
        },
      },
    ],
  };
}

async function main() {
  let output = {};
  try {
    const raw = await readStdinUtf8();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const eventName = payload?.hookEventName || '';
    const dataDir = resolvePluginDataDir();

    if (eventName === 'PostToolUse') {
      output = handlePostToolUse(payload, dataDir);
    } else if (eventName === 'PostInvocation') {
      output = handlePostInvocation(payload, dataDir);
    }
  } catch {
    output = {};
  }
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

void main();
