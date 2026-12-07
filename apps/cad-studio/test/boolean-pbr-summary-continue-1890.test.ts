import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { defaultRender } from '@barocss/cad-model/doc';
import { resolveBaseBodyRenderAppearance } from '../src/viewport/renderAppearanceResolve';
import { isToolResultErrorText, MAX_TURNS, resolveConfiguredMaxTurns } from '../server/cliRunner';

describe('#1890 studio Render PBR lookKey fallback, tool error detection, and Continue CTA', () => {
  it('resolves base body Render PBR via lineage-stable bodyLookKey after Boolean key churn', () => {
    const base = defaultRender();
    const render = {
      ...base,
      appearances: {
        b1: { ...base.defaultAppearance, color: '#0b5ed7' as const, metallic: 0.45, roughness: 0.06, clearcoat: 1 },
      },
    };
    const resolved = resolveBaseBodyRenderAppearance(render, 'b767', null, null, 'b1');
    assert.equal(resolved.color, '#0b5ed7');
    assert.equal(resolved.metallic, 0.45);
    assert.equal(resolved.clearcoat, 1);

    // Direct bodyKey still takes precedence if present (backward compatibility)
    const renderBoth = {
      ...render,
      appearances: {
        ...render.appearances,
        b767: { ...base.defaultAppearance, color: '#d91b24' as const, roughness: 0.12 },
      },
    };
    assert.equal(resolveBaseBodyRenderAppearance(renderBoth, 'b767', null, null, 'b1').color, '#d91b24');
  });

  it('flags MCP token-overflow and protocol error text as tool errors', () => {
    assert.equal(isToolResultErrorText('{"ok":false,"error":"bad"}'), true);
    assert.equal(isToolResultErrorText('Error: result (72941 characters) exceeds maximum allowed tokens.'), true);
    assert.equal(isToolResultErrorText('[REFUSED] No face, edge or body named "b758"'), true);
    assert.equal(isToolResultErrorText('[SYNTAX] line 1: use let/const'), true);
    assert.equal(isToolResultErrorText('{"ok":true,"bodies":["b1"]}'), false);
  });

  it('supports CAD_MAX_TURNS env override with safe bounds while preserving MAX_TURNS default', () => {
    assert.equal(resolveConfiguredMaxTurns({}), MAX_TURNS);
    assert.equal(resolveConfiguredMaxTurns({ CAD_MAX_TURNS: '36' }), 36);
    assert.equal(resolveConfiguredMaxTurns({ CAD_MAX_TURNS: '0' }), MAX_TURNS);
    assert.equal(resolveConfiguredMaxTurns({ CAD_MAX_TURNS: '999' }), MAX_TURNS);
  });

  it('renders a 1-click Continue button in ChatPanel on Stopped after N steps notices', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/ChatPanel.tsx'), 'utf8');
    assert.match(src, /STEP_CAP_NOTICE_RE\s*=\s*\/\^Stopped after \\d\+ steps\\\.\//);
    assert.match(src, /data-chat-continue="true"/);
  });
});
