import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const DEPLOY_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'token-pulse');
const MAX_HTML_BYTES = 10 * 1024 * 1024;
const MAX_TOOL_RESULT_BYTES = 1024 * 1024;

function assertNoCostFields(obj, label) {
  const json = JSON.stringify(obj);
  assert.equal(
    /"(costUsd|totalCost|equivalentCost|apiCost|usd)"/i.test(json),
    false,
    `${label} must not include cost estimation fields`
  );
}

async function verifySqliteReader() {
  const readerUrl = pathToFileURL(path.join(DEPLOY_DIR, 'scripts/sqlite-reader.mjs')).href;
  const {
    getSnapshot,
    getAudit,
    getAnalytics,
    inspectSingleConversation,
    getDiagnostics,
  } = await import(readerUrl);

  const diag = getDiagnostics();
  assert.ok(diag.parsedCount > 0, `Expected parsedCount > 0, got ${diag.parsedCount}`);
  assert.equal(diag.errorCount, 0, `Expected 0 parse errors, got ${JSON.stringify(diag.errors)}`);
  assert.equal(diag.hooksConfigured, true, 'Expected hooksConfigured=true');

  const snapAll = getSnapshot({ surface: 'all' });
  assert.ok(snapAll.activeSession, 'Expected an activeSession in snapshot');
  assert.ok(snapAll.activeSession.contextLimit > 0, 'Expected contextLimit > 0');
  assert.ok(
    snapAll.activeSession.stepCount >= snapAll.activeSession.turnsCount,
    `Expected stepCount (${snapAll.activeSession.stepCount}) >= turnsCount (${snapAll.activeSession.turnsCount})`
  );
  assert.equal(typeof snapAll.activeSession.lastTps, 'number', 'Expected numeric lastTps');
  assert.equal(typeof snapAll.activeSession.avgTps, 'number', 'Expected numeric avgTps');
  assert.ok(Array.isArray(snapAll.speedSeries), 'Expected speedSeries array');

  assert.ok(snapAll.calendarWeek, 'Expected calendarWeek summary');
  assert.ok(
    snapAll.calendarWeek.startMs <= snapAll.syncedAt &&
      snapAll.calendarWeek.resetAtMs > snapAll.syncedAt,
    'Expected valid Monday-to-Monday calendarWeek window bounds'
  );
  assert.ok(Array.isArray(snapAll.quotaPools) && snapAll.quotaPools.length >= 3, 'Expected quotaPools array');
  assert.ok(snapAll.rolling5h.rolloff, 'Expected rolling5h.rolloff object');

  assert.ok(
    snapAll.today.cacheHitRate >= 0 && snapAll.today.cacheHitRate <= 100,
    `Invalid cacheHitRate: ${snapAll.today.cacheHitRate}`
  );
  if (snapAll.today.avgTtftSec > 0 && snapAll.today.avgLatencySec > 0) {
    assert.ok(
      snapAll.today.avgLatencySec >= snapAll.today.avgTtftSec,
      `avgLatencySec (${snapAll.today.avgLatencySec}) must be >= avgTtftSec (${snapAll.today.avgTtftSec})`
    );
  }
  assertNoCostFields(snapAll, 'snapshot');

  const snapDesktop = getSnapshot({ surface: 'desktop' });
  const snapCli = getSnapshot({ surface: 'cli' });
  assert.ok(snapDesktop.surfaceCounts.desktop >= 1, 'Expected desktop sessions');
  assert.ok(snapCli.surfaceCounts.cli >= 0, 'Expected valid cli count');

  const auditAll = getAudit({ surface: 'all', onlyAnomalies: false });
  assert.ok(auditAll.totalRequests > 0, 'Expected audit totalRequests > 0');
  assert.ok(auditAll.recentRequests.length > 0, 'Expected recentRequests');
  assert.ok(auditAll.toolStats.length > 0, 'Expected toolStats');
  assertNoCostFields(auditAll, 'audit');

  const analyticsWeek = getAnalytics({ surface: 'all', period: 'week' });
  const analyticsMonth = getAnalytics({ surface: 'all', period: 'month' });
  assert.equal(analyticsWeek.period, 'week');
  assert.equal(analyticsMonth.period, 'month');
  assert.equal(analyticsWeek.daily.length, 7, 'Calendar week must have 7 buckets (Mon-Sun)');
  assert.ok(
    analyticsMonth.daily.length >= 28 && analyticsMonth.daily.length <= 31,
    `Calendar month must have 28-31 buckets, got ${analyticsMonth.daily.length}`
  );
  assert.ok(analyticsWeek.daily.some((d) => d.isToday), 'Calendar week must mark today');
  assert.ok(analyticsMonth.daily.some((d) => d.isToday), 'Calendar month must mark today');

  const hy = analyticsWeek.heatmapYear;
  assert.ok(hy && Array.isArray(hy.cells), 'Expected heatmapYear object');
  assert.equal(hy.cells.length % 7, 0, 'heatmapYear cells must be complete 7-row columns');
  assert.ok(hy.cells.every((c, idx) => c.row === idx % 7 && c.col === Math.floor(idx / 7)), 'Every cell row/col must align Monday-first');
  const expectedLead = (new Date(hy.year, 0, 1).getDay() + 6) % 7;
  assert.equal(hy.leadingPads, expectedLead, 'leadingPads must match Monday-first Jan 1 offset');
  const realCells = hy.cells.filter((c) => !c.pad);
  assert.equal(realCells.length, hy.daysInYear, 'Real day count must equal daysInYear');
  assert.equal(realCells[0].d, `${hy.year}-01-01`, 'First real cell must be Jan 1');
  assert.equal(realCells[realCells.length - 1].d, `${hy.year}-12-31`, 'Last real cell must be Dec 31');
  assert.equal(realCells.filter((c) => c.isToday).length, 1, 'Exactly one cell must have isToday=true');
  assert.equal(analyticsWeek.hourly24.length, 24, 'Expected 24-hour distribution buckets');
  assert.ok(analyticsWeek.hourlyByDay && typeof analyticsWeek.hourlyByDay === 'object', 'Expected sparse hourlyByDay map');
  assertNoCostFields(analyticsWeek, 'analyticsWeek');

  const single = inspectSingleConversation(snapAll.activeSession.id);
  assert.ok(single && single.contextLimit > 0, 'Expected inspectSingleConversation to return active session');

  console.log(
    `[PASS] sqlite-reader: ${diag.parsedCount} DBs, audit=${auditAll.totalRequests} (${auditAll.anomalyCount} anomalies), heatmap=${hy.year}(${hy.daysInYear}d)`
  );
}

async function verifySyncStore() {
  const syncUrl = pathToFileURL(path.join(DEPLOY_DIR, 'scripts/sync-store.mjs')).href;
  const { syncLocalMetrics } = await import(syncUrl);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-sync-'));
  const dataDir = path.join(tmpRoot, 'pdata');
  const syncDir = path.join(tmpRoot, 'onedrive-sync');
  fs.mkdirSync(syncDir, { recursive: true });

  try {
    const now = Date.now();
    const todayKey = new Date(now).toISOString().slice(0, 10);
    // Fake peer device JSON
    fs.writeFileSync(
      path.join(syncDir, 'device-laptop-peer.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'laptop-peer',
        platform: 'win32',
        updatedAtMs: now - 5000,
        days: [
          {
            dayKey: todayKey,
            totalTokens: 120_000,
            inputTokens: 20_000,
            cacheReadTokens: 90_000,
            outputTokens: 10_000,
            thinkingTokens: 4_000,
            turnsCount: 5,
            families: { gemini4: 120_000, flash: 0, claude: 0, other: 0 },
          },
        ],
      }),
      'utf8'
    );

    const syntheticConvs = [
      {
        id: 'secret-conv-id',
        title: 'Secret Title Should Never Sync',
        project: 'SecretProject',
        turns: [
          {
            timestampMs: now,
            totalTokens: 50_000,
            inputTokens: 10_000,
            cacheReadTokens: 35_000,
            outputTokens: 5_000,
            thinkingTokens: 1_000,
            family: 'gemini4',
          },
        ],
      },
    ];

    const res = syncLocalMetrics(syntheticConvs, {
      force: true,
      customDataDir: dataDir,
      overrideSyncDir: syncDir,
      deviceId: 'desktop-main',
    });

    assert.equal(res.enabled, true);
    assert.equal(res.devices.length, 2, 'Expected 2 merged devices');
    assert.equal(res.combined7dTotal, 170_000, 'Expected combined 7d tokens across 2 devices');

    const writtenJson = fs.readFileSync(path.join(syncDir, 'device-desktop-main.json'), 'utf8');
    assert.equal(/Secret|title|project|prompt|path|content/i.test(writtenJson), false, 'Sync payload must contain zero text/titles');
    console.log('[PASS] sync-store: multi-device merge & strict pure-numeric privacy verified');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function encodeVarint(n) {
  let v = BigInt(n);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function pbVarintField(fn, val) {
  return Buffer.concat([encodeVarint((fn << 3) | 0), encodeVarint(val)]);
}

function pbBytesField(fn, buf) {
  return Buffer.concat([encodeVarint((fn << 3) | 2), encodeVarint(buf.length), buf]);
}

function buildSyntheticGenBlob({ inputTokens, cacheReadTokens, outputTokens, contextUsed, contextLimit }) {
  const tokenInfo = Buffer.concat([
    pbVarintField(2, inputTokens),
    pbVarintField(3, outputTokens),
    pbVarintField(5, cacheReadTokens),
  ]);
  const ctxInner = Buffer.concat([pbVarintField(1, contextUsed), pbVarintField(4, contextLimit)]);
  const ctxOuter = pbBytesField(10, ctxInner);
  const genInfo = Buffer.concat([
    pbVarintField(3, 1532),
    pbBytesField(4, tokenInfo),
    pbBytesField(9, ctxOuter),
    pbBytesField(21, Buffer.from('Gemini 4 Test', 'utf8')),
  ]);
  return pbBytesField(1, genInfo);
}

function verifyHookRunner() {
  const hookScript = path.join(DEPLOY_DIR, 'scripts/hook-runner.mjs');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-hook-'));
  const geminiDir = path.join(tmpRoot, 'gemini');
  const convsDir = path.join(geminiDir, 'antigravity', 'conversations');
  const dataDir = path.join(tmpRoot, 'pdata');
  fs.mkdirSync(convsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const env = {
    ...process.env,
    ANTIGRAVITY_GEMINI_DIR: geminiDir,
    PLUGIN_DATA: dataDir,
  };

  try {
    // 1. PostToolUse logging
    const toolOut = execFileSync(process.execPath, [hookScript], {
      input: JSON.stringify({
        hookEventName: 'PostToolUse',
        conversationId: 'conv-hook-test',
        toolCall: { id: 'c1', name: 'run_command', args: {} },
      }),
      env,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(toolOut.trim()), {});
    assert.ok(fs.existsSync(path.join(dataDir, 'tool-metrics.jsonl')), 'PostToolUse must write tool-metrics.jsonl');

    // 2. Malformed JSON must never crash hook
    const badOut = execFileSync(process.execPath, [hookScript], {
      input: '{bad json',
      env,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(badOut.trim()), {});

    // 3. Synthetic DB at 80% context + cache drop anomaly
    const dbPath = path.join(convsDir, 'conv-hook-test.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER DEFAULT 0)');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, error_details BLOB)');
    const b0 = buildSyntheticGenBlob({
      inputTokens: 1_000,
      cacheReadTokens: 19_000, // 95% hit
      outputTokens: 300,
      contextUsed: 20_000,
      contextLimit: 512_000,
    });
    const b1 = buildSyntheticGenBlob({
      inputTokens: 40_000,
      cacheReadTokens: 2_000, // 4.8% hit -> cache drop anomaly!
      outputTokens: 500,
      contextUsed: 409_600, // 80.0% -> warn!
      contextLimit: 512_000,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, 0)').run(0, b0);
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, 0)').run(1, b1);
    db.close();

    const postInvOut1 = JSON.parse(
      execFileSync(process.execPath, [hookScript], {
        input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'conv-hook-test' }),
        env,
        encoding: 'utf8',
      }).trim()
    );
    const md = postInvOut1?.injectSteps?.[0]?.systemMessage?.metadata?.user_markdown || '';
    assert.equal(postInvOut1?.injectSteps?.[0]?.systemMessage?.systemMessage, '', 'Alert must use 0-token empty systemMessage');
    assert.ok(md.includes('80%'), `Expected 80% context warning in user_markdown, got: ${md}`);
    assert.ok(md.includes('掉缓存'), `Expected cache-drop warning in user_markdown, got: ${md}`);

    // Immediate repeat must be deduplicated to {}
    const postInvOut2 = JSON.parse(
      execFileSync(process.execPath, [hookScript], {
        input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'conv-hook-test' }),
        env,
        encoding: 'utf8',
      }).trim()
    );
    assert.deepEqual(postInvOut2, {}, 'Repeat PostInvocation at same context% and turnIdx must deduplicate');

    console.log('[PASS] hook-runner: PostToolUse logging, safe error fallback, 0-token user_markdown alerts & deduplication verified');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function verifyManifestAndHtml() {
  const allowedPluginKeys = new Set([
    'name',
    'displayName',
    'description',
    'version',
    'author',
    'homepage',
    'repository',
    'logo',
    'suggestedPrompts',
    'disabled',
  ]);
  const manifest = JSON.parse(fs.readFileSync(path.join(DEPLOY_DIR, 'plugin.json'), 'utf8'));
  for (const key of Object.keys(manifest)) {
    assert.ok(allowedPluginKeys.has(key), `Unexpected plugin.json top-level field: ${key}`);
  }
  assert.equal(manifest.name, 'token-pulse');
  assert.equal(manifest.version, '1.2.0');
  assert.ok(fs.existsSync(path.join(DEPLOY_DIR, manifest.logo)), 'logo.svg must exist');
  assert.ok(fs.existsSync(path.join(DEPLOY_DIR, 'skills/telemetry/SKILL.md')), 'SKILL.md must exist');
  assert.ok(fs.existsSync(path.join(DEPLOY_DIR, 'mcp_config.json')), 'mcp_config.json must exist');
  assert.ok(fs.existsSync(path.join(DEPLOY_DIR, 'hooks.json')), 'hooks.json must exist');
  assert.ok(fs.existsSync(path.join(DEPLOY_DIR, 'scripts/sync-store.mjs')), 'sync-store.mjs must exist');
  assert.ok(fs.existsSync(path.join(DEPLOY_DIR, 'scripts/hook-runner.mjs')), 'hook-runner.mjs must exist');

  const hooksCfg = JSON.parse(fs.readFileSync(path.join(DEPLOY_DIR, 'hooks.json'), 'utf8'));
  const hookGroup = hooksCfg['token-pulse-telemetry'];
  assert.ok(hookGroup && Array.isArray(hookGroup.PostInvocation) && Array.isArray(hookGroup.PostToolUse), 'hooks.json must declare PostInvocation and PostToolUse');

  const html = fs.readFileSync(path.join(DEPLOY_DIR, 'ui/dashboard.html'), 'utf8');
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  assert.ok(htmlBytes > 1024 && htmlBytes < MAX_HTML_BYTES, `Invalid HTML byte size: ${htmlBytes}`);
  assert.ok(html.includes('<meta name="color-scheme" content="light dark"'), 'Missing color-scheme meta');
  assert.equal(html.includes('id="tab-search"') || html.includes('id="panel-search"'), false, 'Search tab/panel must be removed');

  // BUG-001 Regression Guard: Never use hidden="until-found" or grid-area: 1 / 1 panel stacking
  // because content-visibility: hidden creates a stacking context that intercepts clicks over the active panel!
  assert.equal(
    html.includes('until-found'),
    false,
    'Tab panels must NOT use hidden="until-found" (creates click-intercepting stacking context)'
  );

  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'Missing inline <style> block');
  const css = styleMatch[1];
  assert.ok(css.includes('color-scheme: light dark'), 'Missing :root color-scheme');
  assert.ok(css.includes('container-type: inline-size'), 'Missing CSS container query container-type');
  assert.ok(css.includes('@container pulse'), 'Missing @container pulse responsive rules');
  assert.equal(
    /\.panels-root\s*>\s*\[role=['"]tabpanel['"]\][^{]*\{[^}]*grid-area\s*:\s*1\s*\/\s*1/i.test(css),
    false,
    'Tab panels must NOT overlap in grid-area: 1 / 1'
  );
  assert.ok(
    /\[hidden\]\s*\{\s*display\s*:\s*none\s*!important/i.test(css),
    'CSS must enforce [hidden] { display: none !important } so hidden panels never intercept pointer events'
  );
  assert.equal(/color-mix\(\s*in\s+oklch\b/i.test(css), false, 'Must not use in oklch in color-mix');
  assert.equal(
    /background(?:-color)?\s*:\s*(?:#fff(?:fff)?\b|rgba?\(\s*255\s*,\s*255\s*,\s*255)/i.test(css),
    false,
    'Must not hardcode white background colors'
  );
  assert.equal(/transition[^;]*scrollbar-color/i.test(css), false, 'Must not transition scrollbar-color');
  assert.ok(css.includes('scrollbar-color:'), 'Heatmap scroll container must configure scrollbar-color');
  assert.ok(css.includes('repeat(5, 10px) 14px 10px'), 'Heatmap grid must widen Friday-Saturday gap');
  assert.ok(css.includes('.hm-cell.hm-sat') && css.includes('.hm-cell.hm-pad'), 'Heatmap CSS must include Saturday alignment and out-of-year blank padding styles');
  assert.ok(css.includes('forced-colors: active'), 'Must support Windows High Contrast forced-colors');

  // Guard against single-line ellipsis truncation on numeric/telemetry summaries
  for (const selector of ['\\.metric-sub', '\\.strip-sub', '\\.kpi-sub', '\\.pool-cell-sub']) {
    const ruleRe = new RegExp(`${selector}\\s*\\{([^}]*)\\}`, 'g');
    let match;
    let foundRule = false;
    while ((match = ruleRe.exec(css)) !== null) {
      foundRule = true;
      const body = match[1];
      assert.equal(
        /text-overflow\s*:\s*ellipsis/i.test(body),
        false,
        `${selector} must not truncate telemetry text with ellipsis`
      );
      assert.equal(
        /white-space\s*:\s*nowrap/i.test(body),
        false,
        `${selector} must allow line wrapping instead of nowrap`
      );
    }
    assert.ok(foundRule, `Expected CSS rule for ${selector}`);
  }

  console.log(`[PASS] manifest & UI CSS/hit-test invariants verified (${(htmlBytes / 1024).toFixed(1)} KB)`);
}

/**
 * Minimal deterministic DOM implementation for executing bundled dashboard.html
 * and verifying every interactive button, dropdown, disclosure, and race condition.
 */
function createMiniDom(bodyHtml) {
  const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

  function toCamel(kebab) {
    return kebab.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
  }

  function decodeEntities(str) {
    return String(str)
      .replace(/&nbsp;/g, ' ')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  class MiniEvent {
    constructor(type, { bubbles = true, target = null, key = '', isComposing = false, keyCode = 0 } = {}) {
      this.type = type;
      this.bubbles = bubbles;
      this.target = target;
      this.currentTarget = null;
      this.key = key;
      this.isComposing = isComposing;
      this.keyCode = keyCode;
      this.defaultPrevented = false;
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
  }

  class MiniElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this._listeners = [];
      this._text = '';
      this._value = undefined;
      this.disabled = false;
      this.scrollLeft = 0;
      const self = this;
      this.style = {
        colorScheme: '',
        height: '',
        setProperty(k, v) {
          this[k] = v;
        },
      };
      this.classList = {
        add(...tokens) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          tokens.forEach((t) => set.add(t));
          self.className = [...set].join(' ');
        },
        remove(...tokens) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          tokens.forEach((t) => set.delete(t));
          self.className = [...set].join(' ');
        },
        contains(token) {
          return self.className.split(/\s+/).filter(Boolean).includes(token);
        },
        toggle(token, force) {
          const has = this.contains(token);
          const shouldHave = force !== undefined ? Boolean(force) : !has;
          if (shouldHave) this.add(token);
          else this.remove(token);
          return shouldHave;
        },
      };
      this.dataset = new Proxy(
        {},
        {
          get(_, prop) {
            if (typeof prop !== 'string') return undefined;
            const attrName = `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
            return self.attributes.has(attrName) ? self.attributes.get(attrName) : undefined;
          },
          set(_, prop, val) {
            const attrName = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
            self.setAttribute(attrName, String(val));
            return true;
          },
        }
      );
    }

    get id() {
      return this.attributes.get('id') || '';
    }
    set id(v) {
      this.setAttribute('id', String(v));
    }

    get className() {
      return this.attributes.get('class') || '';
    }
    set className(v) {
      this.setAttribute('class', String(v));
    }

    get hidden() {
      return this.attributes.has('hidden');
    }
    set hidden(v) {
      if (v) this.attributes.set('hidden', v === 'until-found' ? 'until-found' : '');
      else this.attributes.delete('hidden');
    }

    get title() {
      return this.attributes.get('title') || '';
    }
    set title(v) {
      this.setAttribute('title', String(v));
    }

    get scrollWidth() {
      if (this.id === 'heatmap-scroll') {
        const panel = this.closest('[role="tabpanel"]');
        return panel && panel.hidden ? 0 : 660;
      }
      return 0;
    }

    get clientWidth() {
      if (this.id === 'heatmap-scroll') {
        const panel = this.closest('[role="tabpanel"]');
        return panel && panel.hidden ? 0 : 320;
      }
      return 520;
    }

    get value() {
      if (this._value !== undefined) return this._value;
      if (this.tagName === 'SELECT') {
        const selOpt = this.children.find((c) => c.tagName === 'OPTION' && c.attributes.has('selected')) || this.children.find((c) => c.tagName === 'OPTION');
        return selOpt ? selOpt.attributes.get('value') ?? '' : '';
      }
      return this.attributes.get('value') ?? '';
    }
    set value(v) {
      this._value = String(v);
    }

    setAttribute(name, val) {
      this.attributes.set(String(name).toLowerCase(), String(val));
    }
    getAttribute(name) {
      const k = String(name).toLowerCase();
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(String(name).toLowerCase());
    }
    removeAttribute(name) {
      this.attributes.delete(String(name).toLowerCase());
    }

    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? '');
    }

    get innerHTML() {
      return this.textContent;
    }
    set innerHTML(htmlStr) {
      this.children = [];
      this._text = '';
      parseFragmentInto(this, String(htmlStr ?? ''), this.ownerDocument);
    }

    scrollIntoView() {}
    focus() {
      this.ownerDocument.activeElement = this;
    }
    requestSubmit() {
      this.dispatchEvent(new MiniEvent('submit', { bubbles: true, target: this }));
    }
    getBoundingClientRect() {
      return { width: 520, height: 640, top: 0, left: 0, right: 520, bottom: 640 };
    }

    matches(selector) {
      return selector
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .some((sel) => matchesCompound(this, sel));
    }

    closest(selector) {
      let cur = this;
      while (cur && cur instanceof MiniElement) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const visit = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      this._listeners.push({ type, fn, capture });
    }
    removeEventListener(type, fn) {
      this._listeners = this._listeners.filter((l) => !(l.type === type && l.fn === fn));
    }

    dispatchEvent(evt) {
      evt.target = this;
      const chain = [];
      let p = this.parentElement;
      while (p) {
        chain.push(p);
        p = p.parentElement;
      }
      chain.push(this.ownerDocument);
      const captureChain = [...chain].reverse();

      for (const ancestor of captureChain) {
        evt.currentTarget = ancestor;
        for (const l of ancestor._listeners) {
          if (l.type === evt.type && l.capture) l.fn(evt);
        }
      }
      evt.currentTarget = this;
      for (const l of this._listeners) {
        if (l.type === evt.type) l.fn(evt);
      }
      if (evt.bubbles) {
        for (const ancestor of chain) {
          evt.currentTarget = ancestor;
          for (const l of ancestor._listeners) {
            if (l.type === evt.type && !l.capture) l.fn(evt);
          }
        }
      }
      return !evt.defaultPrevented;
    }

    /**
     * Simulate a real user pointer click: verifies no ancestor tabpanel is hidden
     * AND no sibling tabpanel is using non-display:none `until-found` overlay!
     */
    click() {
      // Hit-test check: ensure target is inside a visible panel (or outside panels-root)
      const panel = this.closest('[role="tabpanel"]');
      if (panel) {
        assert.equal(panel.hidden, false, `Cannot click element inside hidden panel #${panel.id}`);
        const root = panel.parentElement;
        if (root) {
          for (const sib of root.children) {
            if (sib !== panel && sib.getAttribute('role') === 'tabpanel') {
              assert.equal(sib.hidden, true, `Sibling panel #${sib.id} is also visible`);
              assert.notEqual(
                sib.getAttribute('hidden'),
                'until-found',
                `Sibling panel #${sib.id} uses hidden="until-found" which intercepts clicks!`
              );
            }
          }
        }
      }

      if (this.tagName === 'SUMMARY' && this.parentElement instanceof MiniDetailsElement) {
        const det = this.parentElement;
        det.open = !det.open;
        det.dispatchEvent(new MiniEvent('toggle', { bubbles: false, target: det }));
        return;
      }

      this.dispatchEvent(new MiniEvent('click', { bubbles: true, target: this }));
    }
  }

  class MiniDetailsElement extends MiniElement {
    get open() {
      return this.attributes.has('open');
    }
    set open(v) {
      if (v) this.attributes.set('open', '');
      else this.attributes.delete('open');
    }
  }

  function matchesSimple(el, simple) {
    let rem = simple.trim();
    if (!rem) return false;
    const tagMatch = rem.match(/^[a-zA-Z0-9-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rem = rem.slice(tagMatch[0].length);
    }
    const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
    let m;
    let consumed = 0;
    while ((m = tokenRe.exec(rem)) !== null) {
      consumed += m[0].length;
      if (m[1]) {
        if (el.id !== m[1]) return false;
      } else if (m[2]) {
        if (!el.classList.contains(m[2])) return false;
      } else if (m[3]) {
        const attr = m[3].toLowerCase();
        if (!el.hasAttribute(attr)) return false;
        if (m[4] !== undefined && el.getAttribute(attr) !== m[4]) return false;
      }
    }
    return consumed === rem.length;
  }

  function matchesCompound(el, sel) {
    const parts = sel.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/);
    let cur = el;
    let idx = parts.length - 1;
    if (!matchesSimple(cur, parts[idx])) return false;
    idx -= 1;
    while (idx >= 0) {
      if (parts[idx] === '>') {
        idx -= 1;
        cur = cur.parentElement;
        if (!cur || !(cur instanceof MiniElement) || !matchesSimple(cur, parts[idx])) return false;
        idx -= 1;
      } else {
        const targetPart = parts[idx];
        cur = cur.parentElement;
        while (cur && cur instanceof MiniElement && !matchesSimple(cur, targetPart)) {
          cur = cur.parentElement;
        }
        if (!cur || !(cur instanceof MiniElement)) return false;
        idx -= 1;
      }
    }
    return true;
  }

  function parseAttrs(el, rawAttrs) {
    const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let m;
    while ((m = attrRe.exec(rawAttrs)) !== null) {
      const name = m[1].toLowerCase();
      const val = m[2] ?? m[3] ?? m[4] ?? '';
      el.setAttribute(name, decodeEntities(val));
    }
  }

  function parseFragmentInto(rootEl, htmlStr, doc) {
    const stack = [rootEl];
    const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g;
    let lastIdx = 0;
    let m;
    while ((m = tagRe.exec(htmlStr)) !== null) {
      if (m.index > lastIdx) {
        const txt = decodeEntities(htmlStr.slice(lastIdx, m.index));
        if (txt) stack[stack.length - 1]._text += txt;
      }
      lastIdx = tagRe.lastIndex;
      if (m[0].startsWith('<!--')) continue;
      if (m[1]) {
        const closeTag = m[1].toUpperCase();
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tagName === closeTag) {
            stack.length = i;
            break;
          }
        }
      } else if (m[2]) {
        const tag = m[2].toUpperCase();
        const el = tag === 'DETAILS' ? new MiniDetailsElement(tag, doc) : new MiniElement(tag, doc);
        parseAttrs(el, m[3] || '');
        stack[stack.length - 1].appendChild(el);
        const selfClose = Boolean(m[4]) || VOID_TAGS.has(tag.toLowerCase());
        if (!selfClose) stack.push(el);
      }
    }
    if (lastIdx < htmlStr.length) {
      const rem = decodeEntities(htmlStr.slice(lastIdx));
      if (rem) stack[stack.length - 1]._text += rem;
    }
  }

  const doc = {
    visibilityState: 'visible',
    activeElement: null,
    _listeners: [],
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) {
      const up = String(tag).toUpperCase();
      return up === 'DETAILS' ? new MiniDetailsElement(up, doc) : new MiniElement(up, doc);
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      this._listeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn) {
      this._listeners = this._listeners.filter((l) => !(l.type === type && l.fn === fn));
    },
  };

  doc.documentElement = new MiniElement('HTML', doc);
  doc.head = new MiniElement('HEAD', doc);
  doc.body = new MiniElement('BODY', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.body.innerHTML = bodyHtml;

  return { doc, MiniElement, MiniDetailsElement, MiniEvent, toCamel };
}

async function verifyMcpServerAndUiInteractions() {
  const serverPath = path.join(DEPLOY_DIR, 'scripts/server.mjs');
  const child = spawn(process.execPath, [serverPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderrOut = '';
  child.stderr.on('data', (chunk) => {
    stderrOut += chunk.toString('utf8');
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  let nextId = 1;
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout for ${method}`));
      }, 8000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const notify = (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  const intervals = [];

  try {
    const initRes = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'verify-client', version: '1.1.0' },
    });
    assert.ok(initRes.result?.capabilities?.resources, 'Server must declare resources capability');
    assert.ok(initRes.result?.capabilities?.tools, 'Server must declare tools capability');
    notify('notifications/initialized', {});

    const resList = await rpc('resources/list', {});
    assert.equal(resList.result.resources.length, 1);
    assert.equal(resList.result.resources[0].uri, 'ui://token-pulse/dashboard');
    assert.equal(resList.result.resources[0].mimeType, 'text/html;profile=mcp-app');

    const resRead = await rpc('resources/read', { uri: 'ui://token-pulse/dashboard' });
    const fullHtml = resRead.result.contents[0].text;
    assert.ok(fullHtml.includes('Token Pulse'));

    const toolsList = await rpc('tools/list', {});
    const toolMap = new Map(toolsList.result.tools.map((t) => [t.name, t]));
    const openTool = toolMap.get('open_telemetry_panel');
    assert.ok(openTool, 'open_telemetry_panel missing');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://token-pulse/dashboard');
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.deepEqual(
      entrypoints.map((e) => e.type),
      ['aux_pane', 'global']
    );

    for (const appOnlyName of [
      'telemetry_snapshot',
      'telemetry_audit',
      'telemetry_analytics',
      'telemetry_sync',
      'telemetry_diagnostics',
    ]) {
      const t = toolMap.get(appOnlyName);
      assert.ok(t, `${appOnlyName} missing`);
      assert.deepEqual(t._meta?.ui?.visibility, ['app'], `${appOnlyName} must be app-only`);
    }
    assert.equal(toolMap.has('telemetry_search'), false, 'telemetry_search must be removed');

    const toolCalls = [
      ['open_telemetry_panel', {}],
      ['open_telemetry_panel', { tab: 'context' }],
      ['open_telemetry_panel', { tab: 'audit' }],
      ['open_telemetry_panel', { tab: 'trends' }],
      ['telemetry_snapshot', { surface: 'all' }],
      ['telemetry_audit', { surface: 'all', onlyAnomalies: false }],
      ['telemetry_analytics', { surface: 'all', period: 'week', family: 'all' }],
      ['telemetry_analytics', { surface: 'all', period: 'month', family: 'all' }],
      ['telemetry_sync', { action: 'status' }],
      ['telemetry_diagnostics', {}],
    ];

    for (const [name, args] of toolCalls) {
      const callRes = await rpc('tools/call', { name, arguments: args });
      assert.ok(!callRes.error, `Tool ${name} returned RPC error: ${JSON.stringify(callRes.error)}`);
      assert.ok(!callRes.result?.isError, `Tool ${name} returned isError=true`);
      if (name === 'open_telemetry_panel' && args.tab === 'context') {
        assert.equal(callRes.result.structuredContent?.initialTab, 'live');
      }
      if (name === 'open_telemetry_panel' && ['audit', 'trends'].includes(args.tab)) {
        assert.equal(callRes.result.structuredContent?.initialTab, args.tab);
      }
      const bytes = Buffer.byteLength(JSON.stringify(callRes.result), 'utf8');
      assert.ok(bytes < MAX_TOOL_RESULT_BYTES, `${name} result exceeds 1 MiB: ${bytes}`);
      assertNoCostFields(callRes.result, `tool ${name}`);
    }

    console.log('[PASS] stdio MCP server: handshake, resources, entrypoints, visibility, and all 6 tools verified (<1 MiB)');

    // --- Interactive Runtime Verification of Bundled UI ---
    const bodyMatch = fullHtml.match(/<body>([\s\S]*?)<script>/i);
    const scriptMatch = fullHtml.match(/<script>([\s\S]*?)<\/script>/i);
    assert.ok(bodyMatch && scriptMatch, 'Expected <body> and <script> in dashboard.html');

    const { doc, MiniElement, MiniDetailsElement, MiniEvent } = createMiniDom(bodyMatch[1]);
    const windowListeners = [];
    const sentMessages = [];
    const auxPaneRequests = [];
    const toolCallLog = [];

    const win = {
      innerWidth: 520,
      innerHeight: 740,
      document: doc,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLDetailsElement: MiniDetailsElement,
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (cb) => setTimeout(cb, 0),
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => {
        const t = setInterval(fn, ms);
        intervals.push(t);
        return t;
      },
      clearInterval,
      navigator: {
        userAgent: 'AntigravityTest/1.2',
        clipboard: {
          async writeText() {},
        },
      },
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      crypto: globalThis.crypto,
      performance: globalThis.performance,
      AbortController,
      AbortSignal,
      structuredClone,
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      console,
      addEventListener(type, fn) {
        windowListeners.push({ type, fn });
      },
      removeEventListener(type, fn) {
        const idx = windowListeners.findIndex((l) => l.type === type && l.fn === fn);
        if (idx >= 0) windowListeners.splice(idx, 1);
      },
      parent: {
        postMessage(payload) {
          setImmediate(async () => {
            if (!payload || typeof payload !== 'object') return;
            const replyToApp = (msg) => {
              for (const l of [...windowListeners]) {
                if (l.type === 'message') {
                  l.fn({ data: msg, source: win.parent });
                }
              }
            };

            if (payload.method === 'ui/initialize') {
              replyToApp({
                jsonrpc: '2.0',
                id: payload.id,
                result: {
                  protocolVersion: payload.params?.protocolVersion || '2025-11-21',
                  hostInfo: { name: 'Antigravity', version: '2.35.0' },
                  hostCapabilities: {
                    serverTools: {},
                    message: { text: {} },
                    updateModelContext: { text: {} },
                  },
                  hostContext: { theme: 'dark', styles: { variables: {} } },
                },
              });
              return;
            }

            if (payload.method === 'tools/call') {
              toolCallLog.push({ name: payload.params?.name, arguments: { ...payload.params?.arguments } });
              if (
                payload.params?.name === 'telemetry_analytics' &&
                payload.params?.arguments?.period === 'month' &&
                toolCallLog.filter((c) => c.arguments?.period === 'month').length === 1
              ) {
                await new Promise((r) => setTimeout(r, 40));
              }
              const srvRes = await rpc('tools/call', payload.params);
              replyToApp({
                jsonrpc: '2.0',
                id: payload.id,
                result: srvRes.result,
              });
              return;
            }

            if (payload.method === 'ui/message') {
              sentMessages.push(payload.params);
              replyToApp({
                jsonrpc: '2.0',
                id: payload.id,
                result: { isError: false },
              });
              return;
            }

            if (payload.method === 'com.google.antigravity/toggle-aux-pane') {
              auxPaneRequests.push(payload.params);
              replyToApp({
                jsonrpc: '2.0',
                id: payload.id,
                result: { isError: false },
              });
            }
          });
        },
      },
    };
    win.window = win;
    win.globalThis = win;

    const flushUi = (ms = 60) => new Promise((r) => setTimeout(r, ms));
    vm.runInNewContext(scriptMatch[1], win);
    await flushUi(120);

    // 1. Live view initial state & hit-testing
    const panelLive = doc.getElementById('panel-live');
    const panelTrends = doc.getElementById('panel-trends');
    assert.equal(panelLive.hidden, false, '#panel-live should be visible initially');
    assert.equal(panelTrends.hidden, true, '#panel-trends should be hidden initially');
    assert.ok(doc.getElementById('body-live').textContent.includes('当前上下文'), 'Live context card must render inline');
    assert.ok(doc.getElementById('body-live').textContent.includes('额度与窗口消耗'), 'Quota ledger card must render inline');

    // 2. Live view <details> (`最近生成轮次明细`) toggle & persistence across refresh
    const turnsSummary = doc.querySelector('details[data-fold-id="turns"] > summary');
    assert.ok(turnsSummary, 'Expected 最近生成轮次明细 summary');
    turnsSummary.click();
    assert.equal(doc.querySelector('details[data-fold-id="turns"]').open, true, 'Clicking turns summary must open details');

    doc.getElementById('btn-refresh').click();
    await flushUi(80);
    assert.equal(
      doc.querySelector('details[data-fold-id="turns"]').open,
      true,
      'Turns <details> must remain open after refresh'
    );

    // Close turns <details> and verify it stays closed after refresh
    doc.querySelector('details[data-fold-id="turns"] > summary').click();
    doc.getElementById('btn-refresh').click();
    await flushUi(80);
    assert.equal(
      doc.querySelector('details[data-fold-id="turns"]').open,
      false,
      'Turns <details> must stay closed after user closes it'
    );

    // 3. Non-interactive /compact command reminder (no fake ui/message button)
    assert.equal(doc.getElementById('btn-compact'), null, '#btn-compact must be removed');
    const compactNotice = doc.querySelector('.compact-notice');
    assert.ok(
      compactNotice && compactNotice.textContent.includes('/compact'),
      'Live view must render a non-interactive /compact command reminder'
    );
    assert.equal(sentMessages.length, 0, 'UI must not dispatch fake /compact messages via ui/message');

    // 4. Privacy toggle button
    doc.getElementById('btn-privacy').click();
    assert.equal(doc.getElementById('btn-privacy').getAttribute('aria-pressed'), 'true');
    doc.getElementById('btn-privacy').click();
    assert.equal(doc.getElementById('btn-privacy').getAttribute('aria-pressed'), 'false');

    // 5. Switch to Trends tab & test period switch (`本周 / 本月`), drill-downs, concurrent clicks, and calendar-year heatmap
    doc.getElementById('tab-trends').click();
    await flushUi(100);
    assert.equal(panelTrends.hidden, false, '#panel-trends must be visible');
    assert.equal(panelLive.hidden, true, '#panel-live must be hidden without until-found overlay');
    assert.ok(doc.getElementById('body-trends').textContent.includes('本周消耗趋势'), 'Weekly trends must render initially');
    assert.equal(doc.querySelector('button[data-days]'), null, '7/14/30d buttons must be replaced with 本周/本月');

    // Rapid back-to-back click race test: click 本月 then immediately click 本周 before 本月 finishes!
    const btnMonth = doc.querySelector('button[data-period="month"]');
    const btnWeek = doc.querySelector('button[data-period="week"]');
    assert.ok(btnMonth && btnWeek, 'Expected 本周 and 本月 buttons');
    btnMonth.click();
    doc.querySelector('button[data-period="week"]').click();
    await flushUi(140);
    assert.equal(
      doc.querySelector('button[data-period="week"]').getAttribute('aria-pressed'),
      'true',
      '本周 button must stay active after concurrent month -> week click'
    );
    assert.ok(
      doc.getElementById('body-trends').textContent.includes('本周消耗趋势'),
      `Expected 本周消耗趋势 after concurrent click, got: ${doc.getElementById('body-trends').textContent.slice(0, 80)}`
    );

    // Click 本月 normally
    doc.querySelector('button[data-period="month"]').click();
    await flushUi(100);
    assert.ok(doc.getElementById('body-trends').textContent.includes('本月消耗趋势'), '本月 button click must render monthly chart');

    // Family filter button click & toggle back
    doc.querySelector('button[data-family="gemini4"]').click();
    await flushUi(100);
    assert.equal(doc.querySelector('button[data-family="gemini4"]').getAttribute('aria-pressed'), 'true');
    doc.querySelector('button[data-family="gemini4"]').click();
    await flushUi(100);
    assert.equal(doc.querySelector('button[data-family="all"]').getAttribute('aria-pressed'), 'true');

    // Drill-down buttons (`按模型 / 按项目 / 按会话`)
    doc.querySelector('button[data-drill="project"]').click();
    assert.equal(doc.querySelector('button[data-drill="project"]').getAttribute('aria-pressed'), 'true');
    doc.querySelector('button[data-drill="session"]').click();
    assert.equal(doc.querySelector('button[data-drill="session"]').getAttribute('aria-pressed'), 'true');

    // Chart day bar selection & cache percentage display assertion
    const firstBar = doc.querySelector('#body-trends button[data-day-idx="0"]');
    assert.ok(firstBar, 'Expected clickable chart day bar');
    firstBar.click();
    assert.ok(doc.querySelector('#body-trends button[data-day-idx="0"]').classList.contains('selected'));
    assert.match(
      doc.getElementById('body-trends').textContent,
      /缓存\s+[0-9.]+[kMB]?\s*\(命中[0-9.]+%\)/,
      'Trends daily summary & drill-down must show both cache token count and hit rate percentage'
    );
    assert.match(
      doc.getElementById('body-live').textContent,
      /缓存\s+[0-9.]+[kMB]?\s*\(命中[0-9.]+%\)/,
      'Live turn rows must show both cache token count and hit rate percentage'
    );

    // Diagnostics <details> open -> load -> close -> stay closed on re-render (BUG-002)
    doc.querySelector('#diag-disclosure > summary').click();
    await flushUi(80);
    assert.equal(doc.getElementById('diag-disclosure').open, true, 'Diagnostics must open and load');
    assert.ok(doc.getElementById('diag-content').textContent.includes('Node.js'), 'Diagnostics payload must render');

    doc.querySelector('#diag-disclosure > summary').click();
    assert.equal(doc.getElementById('diag-disclosure').open, false, 'Diagnostics must close on second click');
    // Trigger re-render via drill switch and confirm diagnostics stays closed!
    doc.querySelector('button[data-drill="model"]').click();
    assert.equal(
      doc.getElementById('diag-disclosure').open,
      false,
      'Diagnostics <details> must NOT reopen on re-render after user closed it'
    );

    // Surface filter + session selector
    doc.querySelector('button[data-surface="desktop"]').click();
    await flushUi(100);
    assert.equal(doc.querySelector('button[data-surface="desktop"]').getAttribute('aria-pressed'), 'true');
    doc.querySelector('button[data-surface="all"]').click();
    await flushUi(100);

    // Calendar-year heatmap, padding/Saturday structure, BUG-003 zero-snap-back & daily 24h linkage
    const currentYear = new Date().getFullYear();
    const todayD = new Date();
    const todayKeyStr = `${todayD.getFullYear()}-${String(todayD.getMonth() + 1).padStart(2, '0')}-${String(todayD.getDate()).padStart(2, '0')}`;
    assert.ok(doc.getElementById('body-trends').textContent.includes(`${currentYear} 年活跃热力图`), 'Calendar-year heatmap must render');
    assert.ok(doc.getElementById('body-trends').textContent.includes('OneDrive'), 'OneDrive sync card must render');
    assert.ok(doc.querySelectorAll('#heatmap-grid span.hm-pad').length === (new Date(currentYear, 0, 1).getDay() + 6) % 7 + ((7 - ((((new Date(currentYear, 0, 1).getDay() + 6) % 7) + (((currentYear % 4 === 0 && currentYear % 100 !== 0) || currentYear % 400 === 0) ? 366 : 365)) % 7)) % 7), 'Out-of-year blank padding spans must match Monday-first calendar alignment');
    assert.ok(doc.querySelectorAll('#heatmap-grid .hm-sat').length >= 52, 'Saturday cells must carry .hm-sat for wider Fri-Sat gap');

    const scrollEl = doc.getElementById('heatmap-scroll');
    assert.ok(scrollEl, 'Expected #heatmap-scroll');
    assert.ok(scrollEl.scrollLeft > 0 || new Date().getMonth() === 0, 'Initial Trends view should scroll heatmap near today');
    assert.ok(
      doc.getElementById('hourly-section').textContent.includes(`24 小时活跃分布 · ${todayKeyStr}（今天）`),
      '24h distribution must default to today with explicit date'
    );

    // BUG-003 regression: scroll horizontally, click a non-today cell -> container & scrollLeft stay put, 24h updates!
    scrollEl.scrollLeft = 210;
    scrollEl.dispatchEvent(new MiniEvent('scroll', { bubbles: false, target: scrollEl }));
    const dayBtns = doc.querySelectorAll('#heatmap-grid button[data-heat-day]');
    const nonTodayBtn = dayBtns.find((b) => !b.classList.contains('is-today'));
    assert.ok(nonTodayBtn, 'Expected a selectable past day cell in heatmap');
    const pickedDay = nonTodayBtn.dataset.heatDay;
    nonTodayBtn.click();

    assert.equal(doc.getElementById('heatmap-scroll'), scrollEl, 'BUG-003: clicking heatmap day must NOT rebuild #heatmap-scroll');
    assert.equal(scrollEl.scrollLeft, 210, 'BUG-003: horizontal scrollLeft must remain 210 after day selection');
    assert.ok(nonTodayBtn.classList.contains('selected') && nonTodayBtn.getAttribute('aria-pressed') === 'true', 'Clicked day cell must show selected state');
    assert.ok(doc.getElementById('heatmap-readout').textContent.includes(pickedDay), 'Readout must reflect clicked date');
    assert.ok(
      doc.getElementById('hourly-section').textContent.includes(`24 小时活跃分布 · ${pickedDay}`) &&
        !doc.getElementById('hourly-section').textContent.includes('（今天）'),
      `24h section must switch cleanly to clicked date ${pickedDay}`
    );

    const backTodayBtn = doc.getElementById('btn-heat-today');
    assert.ok(backTodayBtn, 'Expected 回到今天 button when non-today cell is selected');
    backTodayBtn.click();
    assert.ok(
      doc.getElementById('hourly-section').textContent.includes(`24 小时活跃分布 · ${todayKeyStr}（今天）`),
      'Clicking 回到今天 must restore today 24h view'
    );

    // Full re-render scroll retention check (drill switch triggers renderTrends())
    const liveScrollEl = doc.getElementById('heatmap-scroll');
    liveScrollEl.scrollLeft = 180;
    liveScrollEl.dispatchEvent(new MiniEvent('scroll', { bubbles: false, target: liveScrollEl }));
    doc.querySelector('button[data-drill="project"]').click();
    assert.equal(doc.getElementById('heatmap-scroll').scrollLeft, 180, 'ScrollLeft must survive full renderTrends() re-render');

    // 6. Switch to Audit tab & verify request/anomaly + error/tool sub-tabs
    const panelAudit = doc.getElementById('panel-audit');
    assert.equal(doc.getElementById('tab-search'), null, '#tab-search must be removed');
    assert.equal(doc.getElementById('panel-search'), null, '#panel-search must be removed');
    doc.getElementById('tab-audit').click();
    await flushUi(120);
    assert.equal(panelAudit.hidden, false, '#panel-audit must be visible');
    assert.equal(panelTrends.hidden, true, '#panel-trends must be hidden');
    assert.ok(doc.getElementById('body-audit').textContent.includes('请求明细与掉缓存审计'), 'Audit requests must render');
    doc.getElementById('btn-only-anomalies').click();
    await flushUi(100);
    assert.equal(doc.getElementById('btn-only-anomalies').getAttribute('aria-pressed'), 'true');
    doc.querySelector('button[data-audit-sub="errors"]').click();
    assert.ok(doc.getElementById('body-audit').textContent.includes('工具调用频次与耗时'), 'Audit errors & tools must render');
    const previewBtn = doc.querySelector('#body-audit button[data-preview-path]');
    if (previewBtn) {
      previewBtn.click();
      await flushUi(60);
      assert.equal(auxPaneRequests.length, 1, 'Clicking 预览文件 must invoke toggle-aux-pane');
      assert.ok(auxPaneRequests[0].uri.startsWith('file:///'), 'toggle-aux-pane URI must start with file:///');
    }

    doc.getElementById('tab-live').click();
    assert.equal(panelLive.hidden, false);
    assert.equal(panelAudit.hidden, true);

    assert.equal(stderrOut.trim(), '', `Unexpected stderr from MCP server: ${stderrOut}`);
    console.log('[PASS] interactive UI runtime: 3 tabs (live, audit, trends+heatmap+sync), concurrent races & disclosures verified end-to-end');
  } finally {
    intervals.forEach((t) => clearInterval(t));
    rl.close();
    child.stdin.end();
    child.kill();
  }
}

async function main() {
  await verifySqliteReader();
  await verifySyncStore();
  verifyHookRunner();
  verifyManifestAndHtml();
  await verifyMcpServerAndUiInteractions();
  console.log('ALL VERIFICATION CHECKS PASSED');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
