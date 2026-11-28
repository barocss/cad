import assert from 'node:assert/strict';
import test from 'node:test';
import { installStudioOriginRoutes } from './flow-network.mjs';

test('Studio-origin routing handles local requests, the font stub and other origins separately', async () => {
  let receive;
  const context = { async route(pattern, handle) {
    assert.equal(pattern, '**/*');
    receive = handle;
  } };
  const origin = 'http://127.0.0.1:62889';
  const counts = await installStudioOriginRoutes(context, origin + '/');
  function request(url) {
    return receive({
      request: () => ({ url: () => url }),
      continue: () => 'allowed',
      fulfill: options => options,
      abort: () => 'blocked',
    });
  }
  assert.deepEqual(counts, { stubbedFonts: 0, blockedRequests: 0 });
  assert.equal(request(origin + '/fixture.bcad'), 'allowed');
  assert.deepEqual(request('https://fonts.googleapis.com/css2?family=Inter'), { contentType: 'text/css', body: '' });
  assert.equal(request('http://127.0.0.1:62890/other'), 'blocked');
  assert.equal(request('https://fonts.googleapis.com.example.test/css2'), 'blocked');
  assert.equal(request('https://example.test/'), 'blocked');
  assert.deepEqual(counts, { stubbedFonts: 1, blockedRequests: 3 });
});

test('a failed route install stays a failure', async () => {
  const error = Error('Context already closed');
  await assert.rejects(installStudioOriginRoutes({ route: async () => { throw error; } }, 'http://127.0.0.1:62889'), error);
});
