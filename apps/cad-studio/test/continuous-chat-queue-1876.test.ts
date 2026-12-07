import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createQueuedTurn,
  enqueueTurn,
  formatQueueSummary,
  popNextQueuedTurn,
  prependSteerTurn,
  removeQueuedTurn,
} from '../src/chat/chatQueue';

test('#1876 chatQueue manages FIFO enqueue, Steer jump-to-front, remove, and pop cleanly', () => {
  const q1 = createQueuedTurn({ text: 'Add intake manifold', images: [], rowFiles: [], chips: [], includeViewport: false }, 'q1');
  const q2 = createQueuedTurn({ text: 'Paint valve cover red', images: [], rowFiles: [], chips: [], includeViewport: false }, 'q2');
  const q3 = createQueuedTurn({ text: 'Actually widen block by 20mm first', images: [], rowFiles: [], chips: [], includeViewport: true }, 'q3');

  let queue = enqueueTurn([], q1);
  queue = enqueueTurn(queue, q2);
  assert.deepEqual(queue.map(i => i.id), ['q1', 'q2']);

  // Steer moves a new instruction to the front
  queue = prependSteerTurn(queue, q3);
  assert.deepEqual(queue.map(i => i.id), ['q3', 'q1', 'q2']);

  // Steer on an existing queued item promotes it without duplicating
  queue = prependSteerTurn(queue, q2);
  assert.deepEqual(queue.map(i => i.id), ['q2', 'q3', 'q1']);

  // Pop returns front item and remaining items without mutating
  const first = popNextQueuedTurn(queue);
  assert.equal(first.next?.id, 'q2');
  assert.deepEqual(first.rest.map(i => i.id), ['q3', 'q1']);

  // Remove drops the selected item
  const afterRemove = removeQueuedTurn(first.rest, 'q3');
  assert.deepEqual(afterRemove.map(i => i.id), ['q1']);

  // Pop on empty returns null
  assert.deepEqual(popNextQueuedTurn([]), { next: null, rest: [] });
});

test('#1876 formatQueueSummary shows concise text plus attachment badges', () => {
  assert.equal(
    formatQueueSummary({ text: 'Make flange 12mm thick', images: [], rowFiles: [], includeViewport: false }),
    'Make flange 12mm thick',
  );
  assert.equal(
    formatQueueSummary({ text: 'Check alignment', images: [{ name: 'a.png', media_type: 'image/png', data: '', width: 10, height: 10 }], rowFiles: [], includeViewport: true }),
    'Check alignment (1 img, viewport)',
  );
  assert.equal(
    formatQueueSummary({ text: '   ', images: [], rowFiles: [], includeViewport: true }),
    '[viewport]',
  );
});
