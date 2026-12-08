import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TURNTABLE_UI_SYNC_INTERVAL_MS } from '../src/viewport/useRenderPlayback';

const STUDIO_SRC = path.resolve(process.cwd(), 'src');

describe('#1917 Render turntable 60 FPS playback optimization', () => {
  it('throttles pure-turntable React setTime commits and drives syncTurntable directly in rAF', () => {
    assert.ok(TURNTABLE_UI_SYNC_INTERVAL_MS >= 60 && TURNTABLE_UI_SYNC_INTERVAL_MS <= 150);
    const src = fs.readFileSync(path.join(STUDIO_SRC, 'viewport/useRenderPlayback.ts'), 'utf8');
    assert.match(src, /viewport\.current\?\.setAnimating\?\.\(true\)/);
    assert.match(src, /viewport\.current\?\.setAnimating\?\.\(false\)/);
    assert.match(src, /syncTurntable\(next\)/);
    assert.match(src, /hasTracks \|\| now - lastUiSync >= TURNTABLE_UI_SYNC_INTERVAL_MS/);
    assert.match(src, /Math\.abs\(timeRef\.current - lastUiSyncTimeRef\.current\) > 1e-9/);
    assert.match(src, /exportRenderVideo[\s\S]*setAnimating\?\.\(false\)/);
  });

  it('toggles renderer.interacting via Viewport.setAnimating and skips contactShadows + AO while interacting', () => {
    const vpSrc = fs.readFileSync(path.join(STUDIO_SRC, 'viewport/Viewport.tsx'), 'utf8');
    assert.match(vpSrc, /setAnimating\?\(active: boolean\): void/);
    assert.match(vpSrc, /setAnimating\(active\)\s*\{[\s\S]*r\.interacting = active;[\s\S]*if \(!active\) request\(\);/);
    assert.match(vpSrc, /renderer\.current\.interacting = animating\.current/);

    const gpuSrc = fs.readFileSync(path.join(STUDIO_SRC, 'viewport/gpuRenderer.ts'), 'utf8');
    assert.match(gpuSrc, /contactShadows:\s*!this\.interacting\s*\?\s*\{\s*strength:\s*0\.72\s*\}\s*:\s*false/);
    assert.match(gpuSrc, /ambientOcclusion:\s*e\.occlusion && !this\.interacting/);
  });
});
