import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let lastAutoWriteMs = 0;

/**
 * Resolve persistent plugin data directory used to store local configuration and hook metrics.
 */
export function resolvePluginDataDir(customDataDir = null) {
  if (customDataDir) return customDataDir;
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || path.join(os.homedir(), '.gemini');
  return path.join(geminiDir, 'antigravity', 'plugin_data', 'token-pulse');
}

function getConfigPath(pluginDataDir) {
  return path.join(pluginDataDir, 'sync-config.json');
}

/**
 * Atomically write UTF-8 JSON to disk via temp file + rename.
 */
export function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Read sync configuration from `${PLUGIN_DATA}/sync-config.json`.
 */
export function readSyncConfig(customDataDir = null) {
  const pluginDataDir = resolvePluginDataDir(customDataDir);
  const cfgPath = getConfigPath(pluginDataDir);
  const defaults = { enabled: true, syncDir: null };
  try {
    if (!fs.existsSync(cfgPath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return {
      enabled: raw?.enabled !== false,
      syncDir: typeof raw?.syncDir === 'string' && raw.syncDir.trim() ? raw.syncDir.trim() : null,
    };
  } catch {
    return defaults;
  }
}

/**
 * Update and persist sync configuration.
 */
export function updateSyncConfig({ enabled, syncDir } = {}, customDataDir = null) {
  const pluginDataDir = resolvePluginDataDir(customDataDir);
  const prev = readSyncConfig(pluginDataDir);
  const next = {
    enabled: typeof enabled === 'boolean' ? enabled : prev.enabled,
    syncDir:
      syncDir === ''
        ? null
        : typeof syncDir === 'string'
          ? syncDir.trim()
          : prev.syncDir,
  };
  atomicWriteJson(getConfigPath(pluginDataDir), next);
  return next;
}

/**
 * Resolve the effective multi-device sync directory, auto-detecting Windows OneDrive when unconfigured.
 */
export function resolveSyncDir({ customDataDir = null, overrideSyncDir = null } = {}) {
  const cfg = readSyncConfig(customDataDir);
  if (!cfg.enabled && !overrideSyncDir) {
    return { enabled: false, syncDir: null, source: 'disabled' };
  }
  if (overrideSyncDir) {
    return { enabled: true, syncDir: overrideSyncDir, source: 'override' };
  }
  if (cfg.syncDir) {
    return { enabled: true, syncDir: cfg.syncDir, source: 'custom' };
  }
  if (process.env.TOKEN_PULSE_SYNC_DIR && process.env.TOKEN_PULSE_SYNC_DIR.trim()) {
    return { enabled: true, syncDir: process.env.TOKEN_PULSE_SYNC_DIR.trim(), source: 'env' };
  }
  const oneDriveRoot = process.env.OneDrive || process.env.OneDriveConsumer;
  if (oneDriveRoot && fs.existsSync(oneDriveRoot)) {
    return {
      enabled: true,
      syncDir: path.join(oneDriveRoot, 'TokenPulseSync'),
      source: 'onedrive',
    };
  }
  return { enabled: false, syncDir: null, source: 'unavailable' };
}

export function getSanitizedDeviceId() {
  return os.hostname().replace(/[^a-zA-Z0-9._-]/g, '_') || 'local';
}

function localDayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Build pure numeric 90-day daily summary payload (strictly zero text, titles, or file paths).
 */
export function buildPureDevicePayload(conversations, nowMs = Date.now(), deviceId = getSanitizedDeviceId()) {
  const todayMidnight = new Date(nowMs);
  todayMidnight.setHours(0, 0, 0, 0);
  const cutoffMs = todayMidnight.getTime() - 89 * 86_400_000;

  const dailyMap = new Map();
  for (const conv of conversations || []) {
    for (const t of conv.turns || []) {
      if (!Number.isFinite(t.timestampMs) || t.timestampMs < cutoffMs) continue;
      const dayKey = localDayKey(t.timestampMs);
      const entry = dailyMap.get(dayKey) || {
        dayKey,
        totalTokens: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        turnsCount: 0,
        families: { gemini4: 0, flash: 0, claude: 0, other: 0 },
      };
      entry.totalTokens += t.totalTokens || 0;
      entry.inputTokens += t.inputTokens || 0;
      entry.cacheReadTokens += t.cacheReadTokens || 0;
      entry.outputTokens += t.outputTokens || 0;
      entry.thinkingTokens += t.thinkingTokens || 0;
      entry.turnsCount += 1;
      const fam = entry.families[t.family] !== undefined ? t.family : 'other';
      entry.families[fam] += t.totalTokens || 0;
      dailyMap.set(dayKey, entry);
    }
  }

  const days = Array.from(dailyMap.values()).sort((a, b) => a.dayKey.localeCompare(b.dayKey));
  return {
    schemaVersion: 1,
    deviceId,
    platform: process.platform,
    updatedAtMs: nowMs,
    days,
  };
}

function sumDeviceWindow(days, minDayKey) {
  let totalTokens = 0;
  let cacheReadTokens = 0;
  let inputTokens = 0;
  let turnsCount = 0;
  for (const d of days) {
    if (!d || typeof d.dayKey !== 'string' || d.dayKey < minDayKey) continue;
    totalTokens += Number(d.totalTokens) || 0;
    cacheReadTokens += Number(d.cacheReadTokens) || 0;
    inputTokens += Number(d.inputTokens) || 0;
    turnsCount += Number(d.turnsCount) || 0;
  }
  const denom = inputTokens + cacheReadTokens;
  const cacheHitRate = denom > 0 ? Math.round((cacheReadTokens / denom) * 1000) / 10 : 0;
  return { totalTokens, cacheReadTokens, inputTokens, turnsCount, cacheHitRate };
}

/**
 * Sync current device daily metrics to the configured sync folder and merge all device snapshots.
 */
export function syncLocalMetrics(
  conversations,
  { force = false, customDataDir = null, overrideSyncDir = null, deviceId = null } = {}
) {
  const nowMs = Date.now();
  const activeDeviceId = deviceId || getSanitizedDeviceId();
  const resolved = resolveSyncDir({ customDataDir, overrideSyncDir });

  if (!resolved.enabled || !resolved.syncDir) {
    return {
      enabled: false,
      source: resolved.source,
      syncDir: resolved.syncDir,
      currentDeviceId: activeDeviceId,
      lastSyncedAt: null,
      devices: [],
      combined7dTotal: 0,
      combined30dTotal: 0,
      error: null,
    };
  }

  let syncError = null;
  const targetFile = path.join(resolved.syncDir, `device-${activeDeviceId}.json`);
  try {
    const shouldWrite =
      force || !fs.existsSync(targetFile) || nowMs - lastAutoWriteMs >= 60_000;
    if (shouldWrite) {
      const payload = buildPureDevicePayload(conversations, nowMs, activeDeviceId);
      atomicWriteJson(targetFile, payload);
      lastAutoWriteMs = nowMs;
    }
  } catch (err) {
    syncError = err instanceof Error ? err.message : String(err);
  }

  const todayMidnight = new Date(nowMs);
  todayMidnight.setHours(0, 0, 0, 0);
  const key7d = localDayKey(todayMidnight.getTime() - 6 * 86_400_000);
  const key30d = localDayKey(todayMidnight.getTime() - 29 * 86_400_000);

  const devices = [];
  let combined7dTotal = 0;
  let combined30dTotal = 0;
  let latestWriteMs = 0;

  try {
    if (fs.existsSync(resolved.syncDir)) {
      const files = fs
        .readdirSync(resolved.syncDir)
        .filter((name) => name.startsWith('device-') && name.endsWith('.json'));

      for (const file of files) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(resolved.syncDir, file), 'utf8'));
          if (!parsed || typeof parsed.deviceId !== 'string' || !Array.isArray(parsed.days)) continue;
          const w7 = sumDeviceWindow(parsed.days, key7d);
          const w30 = sumDeviceWindow(parsed.days, key30d);
          combined7dTotal += w7.totalTokens;
          combined30dTotal += w30.totalTokens;
          if (Number(parsed.updatedAtMs) > latestWriteMs) {
            latestWriteMs = Number(parsed.updatedAtMs);
          }
          devices.push({
            deviceId: parsed.deviceId,
            platform: String(parsed.platform || 'unknown'),
            updatedAtMs: Number(parsed.updatedAtMs) || 0,
            isCurrent: parsed.deviceId === activeDeviceId,
            tokens7d: w7.totalTokens,
            turns7d: w7.turnsCount,
            cacheHit7d: w7.cacheHitRate,
            tokens30d: w30.totalTokens,
            turns30d: w30.turnsCount,
          });
        } catch {
          // Ignore unreadable or partially-synced cloud placeholder files
        }
      }
    }
  } catch (err) {
    if (!syncError) syncError = err instanceof Error ? err.message : String(err);
  }

  devices.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return b.tokens7d - a.tokens7d;
  });

  return {
    enabled: true,
    source: resolved.source,
    syncDir: resolved.syncDir,
    currentDeviceId: activeDeviceId,
    lastSyncedAt: latestWriteMs || null,
    devices,
    combined7dTotal,
    combined30dTotal,
    error: syncError,
  };
}
