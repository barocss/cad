import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, starterDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { withParameters } from '@barocss/cad-model/engine/parameters';
import {
  defaultAiRuntimeSettings,
  negotiateAiRuntime,
  readAiRuntimeSettings,
  recordTrialTurnUsed,
  readTrialUsedTurns,
  writeAiRuntimeSettings,
  type StorageLike,
} from '../src/chat/aiRuntime';
import { runBrowserByokTurn } from '../src/chat/browserAiRunner';
import type { TurnEvent } from '../src/chat/client';
import {
  diffCreatedParameters,
  isInitialStarterWorkspace,
  nema17BracketDoc,
  QUICKSTART_CARDS,
  sensorEnclosureDoc,
  sliderBoundsForParameter,
} from '../src/app/quickstartTemplates';
import { AiRuntimePopover } from '../src/ui/AiRuntimePopover';
import { QuickstartOverlay } from '../src/ui/QuickstartOverlay';
import { QuickParameterSliders } from '../src/ui/QuickParameterSliders';

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: key => { map.delete(key); },
  };
}

test('negotiateAiRuntime handles full auto-negotiation fallback chain: Local MCP -> BYOK -> Trial -> Offline', () => {
  const base = defaultAiRuntimeSettings();

  // 1. Local MCP running takes top priority in auto mode (preserves power-user local workflow).
  const local = negotiateAiRuntime({
    settings: { ...base, byok: { provider: 'anthropic', apiKey: 'sk-ant-test' }, trialUrl: 'https://trial.example/api/chat' },
    localStatus: { enabled: true, model: 'claude-opus-5-5', via: '2.1.0 (Claude Code)' },
  });
  assert.equal(local.mode, 'local-mcp');
  assert.equal(local.enabled, true);
  assert.equal(local.label, 'Local MCP Connected');
  assert.equal(local.badgeTone, 'ok');

  // 2. Local MCP offline -> falls back to configured BYOK key.
  const byok = negotiateAiRuntime({
    settings: { ...base, byok: { provider: 'google', apiKey: 'AIza-demo' }, trialUrl: 'https://trial.example/api/chat' },
    localStatus: { enabled: false },
  });
  assert.equal(byok.mode, 'byok');
  assert.equal(byok.enabled, true);
  assert.equal(byok.provider, 'google');
  assert.equal(byok.label, 'BYOK · Google Gemini');
  assert.equal(byok.badgeTone, 'info');

  // 3. No local MCP and no BYOK key -> falls back to Instant Cloud Trial when hosted proxy configured.
  const trial = negotiateAiRuntime({
    settings: base,
    localStatus: { enabled: false },
    defaultTrialUrl: 'https://trial.barocss.dev/api/chat',
    trialUsedTurns: 2,
    trialMaxTurns: 10,
  });
  assert.equal(trial.mode, 'trial');
  assert.equal(trial.enabled, true);
  assert.equal(trial.trialRemaining, 8);
  assert.equal(trial.badgeTone, 'accent');

  // 4. Trial turns exhausted and no BYOK/Local -> falls back cleanly to Offline manual CAD.
  const exhausted = negotiateAiRuntime({
    settings: base,
    localStatus: { enabled: false },
    defaultTrialUrl: 'https://trial.barocss.dev/api/chat',
    trialUsedTurns: 10,
    trialMaxTurns: 10,
  });
  assert.equal(exhausted.mode, 'offline');
  assert.equal(exhausted.enabled, false);
  assert.equal(exhausted.label, 'Offline CAD');

  // 5. Explicit preference overrides auto-negotiation cleanly.
  const forcedOffline = negotiateAiRuntime({
    settings: { ...base, preference: 'offline', byok: { provider: 'openai', apiKey: 'sk-test' } },
    localStatus: { enabled: true, model: 'claude-opus-5-5' },
  });
  assert.equal(forcedOffline.mode, 'offline');
  assert.equal(forcedOffline.enabled, false);

  const forcedByokNoKey = negotiateAiRuntime({
    settings: { ...base, preference: 'byok' },
    localStatus: { enabled: true, model: 'claude-opus-5-5' },
  });
  assert.equal(forcedByokNoKey.mode, 'byok');
  assert.equal(forcedByokNoKey.enabled, false);
  assert.match(forcedByokNoKey.reason ?? '', /API key/);
});

test('AI runtime settings and trial turn counters persist cleanly in StorageLike', () => {
  const store = memoryStorage();
  assert.deepEqual(readAiRuntimeSettings(store), defaultAiRuntimeSettings());

  const custom = {
    preference: 'byok' as const,
    byok: { provider: 'openai' as const, apiKey: 'sk-123', model: 'gpt-4.1-mini' },
    trialUrl: 'https://trial.barocss.dev/api/chat',
  };
  assert.equal(writeAiRuntimeSettings(custom, store), true);
  assert.deepEqual(readAiRuntimeSettings(store), custom);

  assert.equal(readTrialUsedTurns(store), 0);
  assert.equal(recordTrialTurnUsed(store), 1);
  assert.equal(recordTrialTurnUsed(store), 2);
  assert.equal(readTrialUsedTurns(store), 2);
});

test('Quickstart NEMA-17 bracket and Sensor Board Enclosure evaluate to valid parametric B-Rep solids', async () => {
  assert.equal(QUICKSTART_CARDS.length, 4);
  assert.equal(isInitialStarterWorkspace(starterDoc()), true);
  assert.equal(isInitialStarterWorkspace(emptyDoc()), true);

  const nema = nema17BracketDoc();
  assert.equal(isInitialStarterWorkspace(nema), false);
  const nemaEval = await evaluateDoc(nema, 1, 8, false);
  assert.equal(nemaEval.ok, true, 'NEMA-17 bracket should evaluate cleanly');
  if (nemaEval.ok) {
    assert.equal(nemaEval.bodies.length, 1);
    assert.ok((nemaEval.bodies[0].volume ?? 0) > 0);
  }
  const nemaResized = { ...nema, parameters: withParameters(nema, { thickness: 8, pilot_radius: 10 }).parameters };
  const nemaResizedEval = await evaluateDoc(nemaResized, 2, 8, false);
  assert.equal(nemaResizedEval.ok, true, 'Resized NEMA-17 parameters should re-evaluate cleanly');
  if (nemaEval.ok && nemaResizedEval.ok) {
    assert.ok((nemaResizedEval.bodies[0].volume ?? 0) > (nemaEval.bodies[0].volume ?? 0));
  }

  const enclosure = sensorEnclosureDoc();
  const encEval = await evaluateDoc(enclosure, 3, 8, false);
  assert.equal(encEval.ok, true, 'Sensor Board Enclosure should evaluate cleanly');
  if (encEval.ok) {
    assert.equal(encEval.bodies.length, 1);
    assert.ok((encEval.bodies[0].volume ?? 0) > 0);
  }
  const encResized = { ...enclosure, parameters: withParameters(enclosure, { width: 80, wall: 3 }).parameters };
  const encResizedEval = await evaluateDoc(encResized, 4, 8, false);
  assert.equal(encResizedEval.ok, true, 'Resized enclosure parameters should re-evaluate cleanly');
  if (encEval.ok && encResizedEval.ok) {
    assert.ok((encResizedEval.bodies[0].volume ?? 0) > (encEval.bodies[0].volume ?? 0));
  }

  assert.deepEqual(diffCreatedParameters({ width: 50 }, { width: 50, wall: 2.5, height: 20 }), ['wall', 'height']);
  const wallBounds = sliderBoundsForParameter('wall', 2.5);
  assert.ok(wallBounds.min < 2.5 && wallBounds.max > 2.5 && wallBounds.step > 0);
});

test('runBrowserByokTurn executes real B-Rep tool edits offline via Anthropic, Gemini, and OpenAI protocols', async () => {
  // 1. Anthropic BYOK: create a parametric plate with a parameter + live state preview event.
  let anthropicCall = 0;
  const anthropicEvents: TurnEvent[] = [];
  const anthropicFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    anthropicCall++;
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(headers['x-api-key'], 'sk-ant-offline');
    if (anthropicCall === 1) {
      return new Response(JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'Creating a 50x30x10 mm block via features.add.' },
          {
            type: 'tool_use',
            id: 'tu-1',
            name: 'features',
            input: {
              action: 'add',
              features: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            },
          },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: 'Created a 50×30×10 mm solid block.' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const anthropicDone = await runBrowserByokTurn({
    byok: { provider: 'anthropic', apiKey: 'sk-ant-offline' },
    text: 'Make a 50x30x10 block',
    doc: emptyDoc(),
    fetch: anthropicFetch,
    onEvent: e => anthropicEvents.push(e),
  });
  assert.equal(anthropicDone.end, 'done');
  assert.ok(anthropicDone.doc && anthropicDone.doc.nodes.length === 2);
  assert.ok(anthropicEvents.some(e => e.type === 'reasoning'));
  assert.ok(anthropicEvents.some(e => e.type === 'tool' && !e.isError));
  assert.ok(anthropicEvents.some(e => e.type === 'state'));
  assert.ok(anthropicEvents.some(e => e.type === 'text' && e.delta.includes('50×30×10')));
  const builtEval = await evaluateDoc(anthropicDone.doc!, 10, 8, false);
  assert.equal(builtEval.ok, true);
  if (builtEval.ok) assert.ok(Math.abs((builtEval.bodies[0].volume ?? 0) - 15000) < 1);

  // 2. Google Gemini BYOK: update an existing parameter on the parametric NEMA-17 bracket (direct at L2).
  let geminiCall = 0;
  const geminiFetch = (async (url: string | URL | Request) => {
    geminiCall++;
    assert.match(String(url), /generateContent\?key=AIza-offline/);
    if (geminiCall === 1) {
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            role: 'model',
            parts: [{
              functionCall: {
                name: 'features',
                args: { action: 'parameters', set: { thickness: 8 } },
              },
            }],
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text: 'Updated thickness to 8 mm.' }] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const geminiDone = await runBrowserByokTurn({
    byok: { provider: 'google', apiKey: 'AIza-offline' },
    text: 'Increase bracket thickness to 8 mm',
    doc: nema17BracketDoc(),
    fetch: geminiFetch,
    onEvent: () => {},
  });
  assert.equal(geminiDone.end, 'done');
  assert.equal(geminiDone.doc?.parameters.thickness, 8);

  // 3. OpenAI BYOK: read summary & respond.
  let openaiCall = 0;
  const openaiFetch = (async () => {
    openaiCall++;
    if (openaiCall === 1) {
      return new Response(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: 'call-1',
              type: 'function',
              function: { name: 'query', arguments: JSON.stringify({ action: 'summary' }) },
            }],
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Starter plate has 1 solid body.' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const openaiEvents: TurnEvent[] = [];
  const openaiDone = await runBrowserByokTurn({
    byok: { provider: 'openai', apiKey: 'sk-openai-offline' },
    text: 'Summarize part',
    doc: starterDoc(),
    fetch: openaiFetch,
    onEvent: e => openaiEvents.push(e),
  });
  assert.equal(openaiDone.end, 'done');
  assert.ok(openaiEvents.some(e => e.type === 'tool' && e.name === 'query' && !e.isError));
  assert.ok(openaiEvents.some(e => e.type === 'text' && e.delta.includes('1 solid body')));

  // 4. Missing API key refuses cleanly without making network calls.
  const noKey = await runBrowserByokTurn({
    byok: { provider: 'anthropic', apiKey: '' },
    text: 'Build a box',
    doc: emptyDoc(),
    onEvent: () => {},
  });
  assert.equal(noKey.end, 'error');
  assert.match(noKey.error ?? '', /API key/);
});

test('QuickstartOverlay, AiRuntimePopover, and QuickParameterSliders render expected controls and badges', () => {
  const settings = defaultAiRuntimeSettings();
  const localResolved = negotiateAiRuntime({
    settings,
    localStatus: { enabled: true, model: 'claude-opus-5-5', via: '2.1.0' },
  });

  const overlayHtml = renderToStaticMarkup(createElement(QuickstartOverlay, {
    runtimeSettings: settings,
    resolvedRuntime: localResolved,
    onUpdateRuntime: () => {},
    onRefreshLocal: () => {},
    onSubmitPrompt: () => {},
    onSelectCard: () => {},
    onDropFiles: () => {},
    onDismiss: () => {},
  }));
  assert.match(overlayHtml, /NEMA-17 Motor Bracket/);
  assert.match(overlayHtml, /Sensor Board Enclosure/);
  assert.match(overlayHtml, /Import \.step \/ \.bcad \/ Photo/);
  assert.match(overlayHtml, /Blank Sketch/);
  assert.match(overlayHtml, /Local MCP Connected/);
  assert.match(overlayHtml, /<button[^>]*class="primary quickstart-submit"[^>]*disabled=""[^>]*>Generate<\/button>/);

  const offlineOverlayHtml = renderToStaticMarkup(createElement(QuickstartOverlay, {
    runtimeSettings: settings,
    resolvedRuntime: negotiateAiRuntime({ settings, localStatus: { enabled: false } }),
    onUpdateRuntime: () => {},
    onRefreshLocal: () => {},
    onSubmitPrompt: () => {},
    onSelectCard: () => {},
    onDropFiles: () => {},
    onDismiss: () => {},
  }));
  assert.match(offlineOverlayHtml, /<button[^>]*class="primary quickstart-submit"[^>]*>Connect AI<\/button>/);
  assert.doesNotMatch(offlineOverlayHtml, /<button[^>]*class="primary quickstart-submit"[^>]*disabled[^>]*>Connect AI<\/button>/);

  const popoverHtml = renderToStaticMarkup(createElement(AiRuntimePopover, {
    settings,
    resolved: negotiateAiRuntime({ settings, localStatus: { enabled: false } }),
    open: true,
    onUpdateSettings: () => {},
    onRefreshLocal: () => {},
  }));
  assert.match(popoverHtml, /Bring Your Own Key \(BYOK\)/);
  assert.match(popoverHtml, /Instant Cloud Trial/);
  assert.match(popoverHtml, /Local CLI \/ MCP/);
  assert.match(popoverHtml, /Google Gemini/);

  const slidersHtml = renderToStaticMarkup(createElement(QuickParameterSliders, {
    parameters: { width: 64, wall: 2.5 },
    surfacedNames: ['width', 'wall'],
    onChangeParameter: () => {},
    onOpenAllParameters: () => {},
    onDismiss: () => {},
  }));
  assert.match(slidersHtml, /Parameters \(2\)/);
  assert.match(slidersHtml, /64 mm/);
  assert.match(slidersHtml, /2\.5 mm/);
  assert.match(slidersHtml, /type="range"/);
});
