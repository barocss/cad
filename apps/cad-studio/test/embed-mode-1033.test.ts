import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMBED_CHANNEL,
  parseEmbedUrl,
  isAllowedEmbedOrigin,
  parseHostMessage,
  buildFullStudioUrl,
} from '../src/app/embedMode';

test('parseEmbedUrl parses ?embed=1 defaults and explicit options', () => {
  assert.deepEqual(parseEmbedUrl(''), {
    embed: false,
    chrome: 'none',
    demo: null,
    theme: 'dark',
    renderer: 'auto',
  });
  assert.deepEqual(parseEmbedUrl('?embed=1&chrome=minimal&demo=spatial-pin&theme=light&renderer=webgl2'), {
    embed: true,
    chrome: 'minimal',
    demo: 'spatial-pin',
    theme: 'light',
    renderer: 'webgl2',
  });
  assert.equal(parseEmbedUrl('?embed=true&demo=unknown').demo, null);
});

test('isAllowedEmbedOrigin enforces origin allowlist safely', () => {
  assert.equal(isAllowedEmbedOrigin('https://barocss.dev'), true);
  assert.equal(isAllowedEmbedOrigin('https://studio.barocss.dev'), true);
  assert.equal(isAllowedEmbedOrigin('https://cad.barocss.com'), true);
  assert.equal(isAllowedEmbedOrigin('http://cad.barocss.com'), false);
  assert.equal(isAllowedEmbedOrigin('https://barocss.com.evil.example'), false);
  assert.equal(isAllowedEmbedOrigin('https://preview.pages.dev'), true);
  assert.equal(isAllowedEmbedOrigin('http://127.0.0.1:4173'), true);
  assert.equal(isAllowedEmbedOrigin('http://localhost:5173'), true);
  assert.equal(isAllowedEmbedOrigin('http://barocss.dev'), false);
  assert.equal(isAllowedEmbedOrigin('https://evil.example.com'), false);
  assert.equal(isAllowedEmbedOrigin('null'), false);
  assert.equal(isAllowedEmbedOrigin('https://custom.local', 'https://custom.local'), true);
});

test('parseHostMessage validates channel, types, and numeric bounds', () => {
  assert.deepEqual(
    parseHostMessage({ channel: EMBED_CHANNEL, type: 'setParam', name: 'plate_width', value: 84 }),
    { channel: EMBED_CHANNEL, type: 'setParam', name: 'plate_width', value: 84 },
  );
  assert.equal(parseHostMessage({ channel: EMBED_CHANNEL, type: 'setParam', name: 'w', value: Number.NaN }), null);
  assert.deepEqual(
    parseHostMessage({ channel: EMBED_CHANNEL, type: 'setPreset', preset: 'nema17' }),
    { channel: EMBED_CHANNEL, type: 'setPreset', preset: 'nema17' },
  );
  assert.equal(parseHostMessage({ channel: EMBED_CHANNEL, type: 'setPreset', preset: 'invalid' }), null);
  assert.deepEqual(
    parseHostMessage({ channel: EMBED_CHANNEL, type: 'fitCamera' }),
    { channel: EMBED_CHANNEL, type: 'fitCamera' },
  );
  assert.equal(parseHostMessage({ channel: 'other', type: 'fitCamera' }), null);
});

test('buildFullStudioUrl strips embed flag and preserves preset + numeric parameters', () => {
  const url = buildFullStudioUrl('https://studio.barocss.dev/?embed=1&chrome=none', 'nema17', {
    plate_width: 72,
    thickness: 6.5,
  });
  assert.equal(url, 'https://studio.barocss.dev/?mode=quickfit&preset=nema17&p.plate_width=72&p.thickness=6.5');
});
