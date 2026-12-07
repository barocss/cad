import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

describe('#1892 responsive 1440px Tree+Chat layout fixes', () => {
  it('positions .ai-preview-pill below --chrome-top and centered inside free 3D stage', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/quickstart.css'), 'utf8');
    const match = css.match(/\.ai-preview-pill\s*\{([^}]+)\}/);
    assert.ok(match, 'expected .ai-preview-pill rule');
    assert.match(match[1], /--chrome-top/, '.ai-preview-pill must sit below the 2-tier ribbon (--chrome-top)');
    assert.match(match[1], /--dock-strip-w/, '.ai-preview-pill must center inside free stage');
  });

  it('guarantees .corner-left minimum legible width and bounds .corner-right without collision', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
    const leftMatch = css.match(/\.studio\.ia-3panel\s+\.corner-left\s*\{([^}]+)\}/);
    assert.ok(leftMatch);
    assert.match(leftMatch[1], /max\(135px/, '.corner-left must preserve >=135px for Persp/solids readout');
    const rightMatch = css.match(/\.studio\.ia-3panel\s+\.corner-right\s*\{([^}]+)\}/);
    assert.ok(rightMatch);
    assert.match(rightMatch[1], /max-width:\s*calc\(100% - 224px/, '.corner-right must leave non-overlapping room for .corner-left');
  });

  it('uses compact runtime badge in narrow Chat header while preserving full Quickstart label', () => {
    const chatSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/ChatPanel.tsx'), 'utf8');
    const popSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/AiRuntimePopover.tsx'), 'utf8');
    assert.match(chatSrc, /<AiRuntimePopover[\s\S]*?\bcompact\b/);
    assert.match(popSrc, /!compact && resolved\.mode === 'local-mcp'/);
  });
});
