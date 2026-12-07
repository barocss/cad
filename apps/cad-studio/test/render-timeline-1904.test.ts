import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

describe('#1904 Render Timeline UX (single-row layout, collapse pill, auto-turntable)', () => {
  it('auto-enables turntable on Play when no body tracks are keyed, hides empty No body selected copy, and offers collapse/expand', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/Timeline.tsx'), 'utf8');
    assert.match(src, /if \(nextPlaying && animated === 0 && !animation\.turntable\)/);
    assert.match(src, /aria-label="Collapse timeline"/);
    assert.match(src, /aria-label="Expand timeline"/);
    assert.doesNotMatch(src, /No body selected\./);
  });

  it('positions .studio.ia-3panel .timeline cleanly above the bottom HUD bar and keeps compact timeline single-row', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
    assert.match(css, /\.studio\.ia-3panel \.timeline\s*\{[^}]*bottom:\s*calc\(var\(--corner-h,\s*36px\)\s*\+\s*18px/);
    assert.match(css, /\.studio\.ia-3panel \.timeline\.timeline-compact\s*\{[^}]*flex-wrap:\s*nowrap/);
  });
});
