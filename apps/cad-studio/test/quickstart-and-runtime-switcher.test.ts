import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { emptyDoc, rectanglePart } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { withParameters } from '@barocss/cad-model/engine/parameters';
import { checkByokOverride, createChatServer } from '../server/chatServer';
import { eventParser, START_CHAT_COMMAND, type ChatStatus, type TurnEvent } from '../src/chat/client';
import {
  BYOK_KEY_STORAGE_KEY,
  clearByokApiKey,
  defaultRuntimePreference,
  isByokConfigReady,
  maskApiKey,
  readRuntimePreference,
  redactByokForLog,
  resolveAiRuntime,
  RUNTIME_PREF_STORAGE_KEY,
  toByokTurnPayload,
  writeRuntimePreference,
  type StorageLike,
} from '../src/chat/runtimeConfig';
import {
  createNema17BracketDoc,
  createSensorEnclosureDoc,
  isQuickstartDismissedOnStartup,
  QUICKSTART_CARDS,
  setQuickstartDismissedOnStartup,
} from '../src/app/quickstartPresets';
import { AiRuntimeSwitcher } from '../src/ui/AiRuntimeSwitcher';
import { QuickstartOverlay } from '../src/ui/QuickstartOverlay';
import {
  FloatingParamSliders,
  formatParameterLabel,
  sliderBoundsForParameter,
} from '../src/ui/FloatingParamSliders';

function memoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

const STUDIO_HEADERS = { origin: 'http://127.0.0.1:52020', 'content-type': 'application/json' };

async function serve(handler: ReturnType<typeof createChatServer>) {
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/chat`,
    close: () => new Promise<void>(r => server.close(() => r())),
  };
}

test('runtimeConfig: resolves trial, local MCP, BYOK, and offline modes accurately', () => {
  const pref = defaultRuntimePreference();

  // 1. Server-managed Direct AI SDK -> auto-selects Instant Trial
  const directStatus: ChatStatus = {
    enabled: true,
    model: 'claude-sonnet-4-5',
    via: 'ai-sdk (anthropic, dynamic-schemas)',
    runtime: 'direct',
    provider: 'anthropic',
    reachable: true,
  };
  const trial = resolveAiRuntime(pref, directStatus);
  assert.equal(trial.mode, 'trial');
  assert.equal(trial.state, 'ready');
  assert.equal(trial.canSend, true);
  assert.equal(trial.trialAvailable, true);
  assert.equal(trial.badgeLabel, 'Instant Trial');

  // 2. Local CLI / MCP server -> auto-selects Local MCP Connected
  const localStatus: ChatStatus = {
    enabled: true,
    model: 'claude-opus-5-5',
    via: '2.1.283 (Claude Code)',
    reachable: true,
  };
  const local = resolveAiRuntime(pref, localStatus);
  assert.equal(local.mode, 'local');
  assert.equal(local.state, 'ready');
  assert.equal(local.canSend, true);
  assert.equal(local.localMcpConnected, true);
  assert.equal(local.badgeLabel, 'Local MCP Connected');

  // 3. Server running without CLI (enabled: false, reachable: true) + BYOK key -> BYOK ready!
  const cliUnavailableStatus: ChatStatus = {
    enabled: false,
    model: 'claude-opus-5-5',
    reason: 'Claude Code is unavailable. Sign in with claude auth login.',
    reachable: true,
  };
  const byokPref = {
    ...pref,
    mode: 'byok' as const,
    modeExplicit: true,
    byok: { ...pref.byok, provider: 'google' as const, model: 'gemini-2.5-pro', apiKey: 'AIzaSyTestSecretKey1234' },
  };
  const byokReady = resolveAiRuntime(byokPref, cliUnavailableStatus);
  assert.equal(byokReady.mode, 'byok');
  assert.equal(byokReady.state, 'ready');
  assert.equal(byokReady.canSend, true);
  assert.equal(byokReady.badgeLabel, 'BYOK · Gemini');
  assert.equal(byokReady.activeModel, 'gemini-2.5-pro');

  // 4. BYOK selected without API key -> needs-key
  const byokMissingKey = resolveAiRuntime(
    { ...byokPref, byok: { ...byokPref.byok, apiKey: '' } },
    cliUnavailableStatus,
  );
  assert.equal(byokMissingKey.state, 'needs-key');
  assert.equal(byokMissingKey.canSend, false);

  // 5. OpenAI-Compatible local endpoint works without an API key when baseUrl is valid
  const localCompat = resolveAiRuntime(
    {
      ...pref,
      mode: 'byok',
      modeExplicit: true,
      byok: { provider: 'openai-compatible', model: 'qwen2.5-coder:32b', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1', persistLocal: false },
    },
    cliUnavailableStatus,
  );
  assert.equal(localCompat.state, 'ready');
  assert.equal(localCompat.canSend, true);

  // 6. Server completely unreachable -> offline
  const offline = resolveAiRuntime(pref, { enabled: false, reachable: false });
  assert.equal(offline.state, 'offline');
  assert.equal(offline.canSend, false);
});

test('runtimeConfig: BYOK API key stays in sessionStorage by default, masks & redacts cleanly, and clears from both storages', () => {
  const session = memoryStorage();
  const local = memoryStorage();
  const secret = 'sk-ant-api03-very-secret-token-9876';

  // Default persistLocal=false: key only in sessionStorage, NEVER in localStorage
  const pref = {
    mode: 'byok' as const,
    modeExplicit: true,
    byok: {
      provider: 'anthropic' as const,
      model: 'claude-sonnet-4-5',
      apiKey: secret,
      persistLocal: false,
    },
  };
  writeRuntimePreference(pref, { session, local });
  assert.equal(session.getItem(BYOK_KEY_STORAGE_KEY), secret);
  assert.equal(local.getItem(BYOK_KEY_STORAGE_KEY), null);
  assert.equal(local.getItem(RUNTIME_PREF_STORAGE_KEY)?.includes(secret), false);

  const loadedSession = readRuntimePreference({ session, local });
  assert.equal(loadedSession.byok.apiKey, secret);
  assert.equal(isByokConfigReady(loadedSession.byok), true);
  assert.deepEqual(toByokTurnPayload(loadedSession.byok), {
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    apiKey: secret,
  });

  // Masking & redaction never leak full secret
  const masked = maskApiKey(secret);
  assert.equal(masked, 'sk-a••••9876');
  assert.equal(masked.includes('very-secret'), false);
  const redacted = redactByokForLog(loadedSession.byok);
  assert.equal(redacted.apiKey, '[REDACTED]');
  assert.equal(JSON.stringify(redacted).includes(secret), false);

  // Opt-in persistLocal=true stores key in localStorage too
  writeRuntimePreference({ ...pref, byok: { ...pref.byok, persistLocal: true } }, { session, local });
  assert.equal(local.getItem(BYOK_KEY_STORAGE_KEY), secret);

  // New tab (empty sessionStorage) recovers key only when persistLocal=true
  const freshSession = memoryStorage();
  assert.equal(readRuntimePreference({ session: freshSession, local }).byok.apiKey, secret);

  // Disabling persistLocal removes key from localStorage immediately
  writeRuntimePreference({ ...pref, byok: { ...pref.byok, persistLocal: false } }, { session, local });
  assert.equal(local.getItem(BYOK_KEY_STORAGE_KEY), null);
  assert.equal(session.getItem(BYOK_KEY_STORAGE_KEY), secret);

  // Clearing removes key from both storages
  const cleared = clearByokApiKey(pref, { session, local });
  assert.equal(cleared.byok.apiKey, '');
  assert.equal(session.getItem(BYOK_KEY_STORAGE_KEY), null);
  assert.equal(local.getItem(BYOK_KEY_STORAGE_KEY), null);
});

test('quickstartPresets: NEMA-17 Motor Bracket and Sensor Board Enclosure evaluate to valid non-empty B-Rep solids and respond to parameter edits', () => {
  // 1. NEMA-17 Motor Bracket
  const bracket = createNema17BracketDoc();
  assert.deepEqual(Object.keys(bracket.parameters), ['width', 'thickness', 'pilot_radius']);
  const bracketEval = evaluateDoc(bracket, 1);
  assert.equal(bracketEval.ok, true, bracketEval.ok ? '' : bracketEval.error.hint);
  if (!bracketEval.ok) return;
  assert.equal(bracketEval.bodies.length, 1);
  assert.ok(bracketEval.bodies[0].mesh.positions.length > 0, 'bracket has non-empty display mesh');
  const baseVol = bracketEval.bodies[0].volume ?? 0;
  assert.ok(baseVol > 5000, `expected positive bracket volume, got ${baseVol}`);

  // Edit thickness & width parameters -> valid solid with larger volume
  const thickerBracket = withParameters(bracket, { width: 72, thickness: 10, pilot_radius: 12 });
  const thickerEval = evaluateDoc(thickerBracket, 2);
  assert.equal(thickerEval.ok, true, thickerEval.ok ? '' : thickerEval.error.hint);
  if (!thickerEval.ok) return;
  assert.equal(thickerEval.bodies.length, 1);
  const thickerVol = thickerEval.bodies[0].volume ?? 0;
  assert.ok(thickerVol > baseVol, `expected thicker bracket volume (${thickerVol}) > base (${baseVol})`);

  // 2. Sensor Board Enclosure (Quick-Fit)
  const enclosure = createSensorEnclosureDoc();
  assert.deepEqual(Object.keys(enclosure.parameters), ['board_width', 'board_depth', 'enclosure_height', 'wall_thickness']);
  const enclosureEval = evaluateDoc(enclosure, 3);
  assert.equal(enclosureEval.ok, true, enclosureEval.ok ? '' : enclosureEval.error.hint);
  if (!enclosureEval.ok) return;
  assert.equal(enclosureEval.bodies.length, 1);
  assert.ok(enclosureEval.bodies[0].mesh.positions.length > 0, 'enclosure has non-empty display mesh');
  const encVol = enclosureEval.bodies[0].volume ?? 0;
  const solidBoxVol = 68 * 48 * 24;
  assert.ok(encVol > 1000 && encVol < solidBoxVol * 0.5, `expected hollow shell volume (${encVol}) < half solid box (${solidBoxVol})`);

  // Edit board dimensions & wall thickness -> valid hollow solid with updated volume
  const resizedEnclosure = withParameters(enclosure, { board_width: 90, board_depth: 60, wall_thickness: 3.5 });
  const resizedEval = evaluateDoc(resizedEnclosure, 4);
  assert.equal(resizedEval.ok, true, resizedEval.ok ? '' : resizedEval.error.hint);
  if (!resizedEval.ok) return;
  assert.equal(resizedEval.bodies.length, 1);
  const resizedVol = resizedEval.bodies[0].volume ?? 0;
  assert.ok(resizedVol > encVol, `expected larger enclosure volume (${resizedVol}) > base (${encVol})`);

  // Startup dismissal storage toggle
  const store = memoryStorage();
  assert.equal(isQuickstartDismissedOnStartup(store), false);
  setQuickstartDismissedOnStartup(true, store);
  assert.equal(isQuickstartDismissedOnStartup(store), true);
  setQuickstartDismissedOnStartup(false, store);
  assert.equal(isQuickstartDismissedOnStartup(store), false);
});

test('UI components: QuickstartOverlay, AiRuntimeSwitcher, and FloatingParamSliders render expected controls & ARIA', () => {
  // QuickstartOverlay renders 4 cards + inline prompt bar + Don't show on startup toggle
  const qsHtml = renderToStaticMarkup(createElement(QuickstartOverlay, {
    open: true,
    aiReady: false,
    runtimeLabel: 'AI setup',
    onDismiss: () => {},
    onSelectCard: () => {},
    onSubmitPrompt: () => {},
    onImportFile: () => {},
    onOpenRuntimeSetup: () => {},
  }));
  assert.match(qsHtml, /Start in 60 seconds/);
  assert.match(qsHtml, /Quickstart AI prompt/);
  for (const card of QUICKSTART_CARDS) {
    assert.ok(qsHtml.includes(`data-quickstart-card="${card.id}"`), `missing card ${card.id}`);
  }
  assert.match(qsHtml, /Don’t show on startup/);
  assert.equal(renderToStaticMarkup(createElement(QuickstartOverlay, {
    open: false,
    aiReady: false,
    runtimeLabel: 'AI setup',
    onDismiss: () => {},
    onSelectCard: () => {},
    onSubmitPrompt: () => {},
    onImportFile: () => {},
    onOpenRuntimeSetup: () => {},
  })), '');

  // AiRuntimeSwitcher card in Local offline mode shows diagnostic Chat is off + copyable command
  const pref = defaultRuntimePreference();
  const offlineStatus: ChatStatus = { enabled: false, reachable: false };
  const resolvedOffline = resolveAiRuntime(pref, offlineStatus);
  const cardHtml = renderToStaticMarkup(createElement(AiRuntimeSwitcher, {
    variant: 'card',
    status: offlineStatus,
    preference: pref,
    resolved: resolvedOffline,
    onSelectMode: () => {},
    onUpdateByok: () => {},
    onClearKey: () => {},
    onRefreshStatus: () => {},
  }));
  assert.match(cardHtml, /role="note"/);
  assert.match(cardHtml, /<b>Chat is off\.<\/b>/);
  assert.ok(cardHtml.includes(START_CHAT_COMMAND));
  assert.match(cardHtml, /data-runtime-tab="trial"/);
  assert.match(cardHtml, /data-runtime-tab="byok"/);
  assert.match(cardHtml, /data-runtime-tab="local"/);

  // AiRuntimeSwitcher pill + open popover in BYOK mode shows provider/model/masked key input & opt-in toggle
  const byokPref = {
    mode: 'byok' as const,
    modeExplicit: true,
    byok: { provider: 'openai' as const, model: 'gpt-4.1', apiKey: 'sk-test-1234567890', persistLocal: false },
  };
  const resolvedByok = resolveAiRuntime(byokPref, { enabled: false, reachable: true });
  const pillHtml = renderToStaticMarkup(createElement(AiRuntimeSwitcher, {
    variant: 'pill',
    defaultOpen: true,
    status: { enabled: false, reachable: true },
    preference: byokPref,
    resolved: resolvedByok,
    onSelectMode: () => {},
    onUpdateByok: () => {},
    onClearKey: () => {},
    onRefreshStatus: () => {},
  }));
  assert.match(pillHtml, /BYOK · OpenAI/);
  assert.match(pillHtml, /type="password"/);
  assert.match(pillHtml, /sk-t••••7890/);
  assert.match(pillHtml, /Remember key in this browser/);

  // FloatingParamSliders renders nothing on empty parameters, and renders tactile sliders on parametric docs
  assert.equal(renderToStaticMarkup(createElement(FloatingParamSliders, {
    doc: emptyDoc(),
    onChange: () => {},
  })), '');

  const bracket = createNema17BracketDoc();
  const sliderHtml = renderToStaticMarkup(createElement(FloatingParamSliders, {
    doc: bracket,
    onChange: () => {},
    onOpenPanel: () => {},
  }));
  assert.match(sliderHtml, /Quick parameter sliders/);
  assert.match(sliderHtml, /data-param-name="width"/);
  assert.match(sliderHtml, /data-param-name="thickness"/);
  assert.match(sliderHtml, /data-param-name="pilot_radius"/);
  assert.match(sliderHtml, /type="range"/);
  assert.equal(formatParameterLabel('board_width'), 'Board width');
  assert.equal(formatParameterLabel('customWallGap'), 'Custom Wall Gap');
  const customBounds = sliderBoundsForParameter('custom_height', 150);
  assert.ok(customBounds.min <= 150 && customBounds.max >= 150);
});

test('chatServer: checkByokOverride validates inputs safely without echoing keys, and BYOK turns run through Direct AI SDK even on a CLI server', async () => {
  // Validator checks
  assert.deepEqual(checkByokOverride(undefined), {});
  assert.match(checkByokOverride({ provider: 'unknown', apiKey: 'secret-123' }).error ?? '', /byok\.provider/);
  assert.equal((checkByokOverride({ provider: 'unknown', apiKey: 'secret-123' }).error ?? '').includes('secret-123'), false);
  assert.match(checkByokOverride({ provider: 'anthropic' }).error ?? '', /API key is required/);
  assert.match(checkByokOverride({ provider: 'openai-compatible', baseUrl: 'file:///etc/passwd' }).error ?? '', /http:\/\/ or https:\/\//);
  assert.deepEqual(checkByokOverride({
    provider: 'openai-compatible',
    model: 'qwen2.5-coder:32b',
    baseUrl: 'http://127.0.0.1:11434/v1/',
  }), {
    value: {
      provider: 'openai-compatible',
      model: 'qwen2.5-coder:32b',
      baseUrl: 'http://127.0.0.1:11434/v1',
    },
  });

  // End-to-end server test: server configured as runtime='cli' with missing claude binary,
  // yet a valid same-origin BYOK turn executes cleanly through the in-process Direct AI SDK runner!
  const work = mkdtempSync(join(tmpdir(), 'cad-byok-test-'));
  let seenRoute: { provider: string; modelId: string } | null = null;
  let step = 0;

  const mockModel = new MockLanguageModelV3({
    doStream: async () => {
      step++;
      if (step === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'tool-call', toolCallId: 'tc_byok_1', toolName: 'features__edit', input: JSON.stringify({ index: 1, values: { h: 14 } }) },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                usage: {
                  inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 25, text: 25, reasoning: 0 },
                },
              },
            ],
          }),
        };
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'Updated height to 14 mm via BYOK.' },
            { type: 'text-end', id: 't1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'end_turn' },
              usage: {
                inputTokens: { total: 250, noCache: 250, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 15, text: 15, reasoning: 0 },
              },
            },
          ],
        }),
      };
    },
  });

  const srv = await serve(createChatServer({
    claude: '/nonexistent/claude-cli',
    mcpScript: '/unused/cadMcp.mjs',
    workDir: work,
    runtime: 'cli',
    direct: {
      languageModel: route => {
        seenRoute = { provider: route.provider, modelId: route.modelId };
        return mockModel;
      },
    },
  }));

  try {
    // 1. /status still reports CLI unavailable (legacy shape untouched!)
    const statusRes = await fetch(`${srv.url}/status`, { headers: { origin: STUDIO_HEADERS.origin } });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json() as ChatStatus;
    assert.equal(statusJson.enabled, false);
    assert.match(statusJson.reason ?? '', /Claude Code is unavailable/);

    // 2. Invalid BYOK payload returns 400
    const badRes = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: STUDIO_HEADERS,
      body: JSON.stringify({ text: 'resize', doc: rectanglePart(64, 32, 8), byok: { provider: 'openai' } }),
    });
    assert.equal(badRes.status, 400);

    // 3. Valid BYOK turn succeeds via Direct AI SDK
    const turnRes = await fetch(`${srv.url}/turn`, {
      method: 'POST',
      headers: STUDIO_HEADERS,
      body: JSON.stringify({
        text: 'make the plate 14 mm thick',
        doc: rectanglePart(64, 32, 8),
        turns: ['make the plate 14 mm thick'],
        byok: {
          provider: 'google',
          model: 'gemini-2.5-flash',
          apiKey: 'AIzaSyFakeByokKeyForTest',
        },
      }),
    });
    assert.equal(turnRes.status, 200);
    const events: TurnEvent[] = [];
    const parse = eventParser(e => events.push(e));
    parse(await turnRes.text());
    parse('\n\n');

    assert.deepEqual(seenRoute, { provider: 'google', modelId: 'gemini-2.5-flash' });
    const done = events.find((e): e is Extract<TurnEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(done, 'expected done event');
    assert.equal(done.end, 'done');
    const extrude = done.doc?.nodes[1];
    assert.equal(extrude?.kind, 'extrude');
    assert.equal(extrude.height, 14);
  } finally {
    await srv.close();
    rmSync(work, { recursive: true, force: true });
  }
});
