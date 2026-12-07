import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import {
  createLocalParametricTransport,
  type LocalCopilotMessage,
  type LocalCopilotTurnPayload,
} from '../src/chat/localParametricTransport.ts';
import { Message } from '../src/components/ai/message.tsx';
import { Reasoning } from '../src/components/ai/reasoning.tsx';
import { Tool } from '../src/components/ai/tool.tsx';

async function drainStream<T>(stream: ReadableStream<T>): Promise<T[]> {
  const reader = stream.getReader();
  const items: T[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    items.push(value);
  }
  return items;
}

test('#1847 createLocalParametricTransport streams AI SDK reasoning, dynamic tool calls, text, and cadTurn data across multi-turn EN/KO edits', async () => {
  const committed: LocalCopilotTurnPayload[] = [];
  const ctrl = createLocalParametricTransport({
    onTurnCommitted(payload) {
      committed.push(payload);
    },
  });

  // Turn 1: synthesize fresh parametric flange
  const user1: LocalCopilotMessage = {
    id: 'u1',
    role: 'user',
    metadata: { forceFresh: true },
    parts: [{ type: 'text', text: 'M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm CNC 알루미늄' }],
  };
  const stream1 = await ctrl.transport.sendMessages({
    trigger: 'submit-message',
    chatId: 'test-chat',
    messageId: undefined,
    messages: [user1],
    abortSignal: undefined,
  });
  const chunks1 = await drainStream(stream1);
  assert.ok(chunks1.some(c => c.type === 'reasoning-delta'), 'Turn 1 must stream reasoning');
  assert.ok(
    chunks1.some(c => c.type === 'tool-input-available' && c.toolName === 'cad.synthesize_part'),
    'Turn 1 must emit cad.synthesize_part tool call',
  );
  assert.ok(chunks1.some(c => c.type === 'text-delta'), 'Turn 1 must stream assistant text');
  assert.ok(chunks1.some(c => c.type === 'data-cadTurn'), 'Turn 1 must emit structured data-cadTurn payload');
  assert.equal(committed.length, 1);
  assert.equal(committed[0].mode, 'generate');

  // Turn 2: Korean incremental follow-up edit preserving BORE_DIA and HOLE_DIA
  const user2: LocalCopilotMessage = {
    id: 'u2',
    role: 'user',
    parts: [{ type: 'text', text: '높이 25mm, 외경 90mm로 수정해줘' }],
  };
  const stream2 = await ctrl.transport.sendMessages({
    trigger: 'submit-message',
    chatId: 'test-chat',
    messageId: undefined,
    messages: [user1, user2],
    abortSignal: undefined,
  });
  const chunks2 = await drainStream(stream2);
  assert.ok(
    chunks2.some(c => c.type === 'tool-input-available' && c.toolName === 'cad.update_parameters'),
    'Turn 2 must emit cad.update_parameters tool call',
  );
  assert.equal(committed.length, 2);
  assert.equal(committed[1].mode, 'follow-up');
  const map2 = Object.fromEntries(committed[1].graph.parameters.map(p => [p.name, p.valueMM]));
  assert.equal(map2.W, 90);
  assert.equal(map2.H, 25);
  assert.equal(map2.BORE_DIA, 22);
});

test('#1847 upgraded shadcn AI components render formatted markdown, status badges, and collapsible reasoning cleanly', () => {
  const msgHtml = renderToStaticMarkup(
    createElement(Message, { from: 'assistant' }, 'Updated `H` to **25 mm**\n- Watertight B-Rep'),
  );
  assert.match(msgHtml, /ai-inline-code">H</);
  assert.match(msgHtml, /ai-inline-strong">25 mm</);
  assert.match(msgHtml, /ai-md-bullet/);

  const toolDone = renderToStaticMarkup(
    createElement(
      Tool,
      { failed: false, label: 'cad.update_parameters', summary: 'H 15→25 mm', icon: null },
      createElement('code', null, '{"H":25}'),
    ),
  );
  assert.match(toolDone, /data-state="done"/);
  assert.match(toolDone, /chat-tool-badge done[^>]*>Done</);

  const toolErr = renderToStaticMarkup(
    createElement(Tool, { failed: true, label: 'cad.check_dfm', summary: 'thin wall', icon: null }),
  );
  assert.match(toolErr, /data-state="error"/);
  assert.match(toolErr, /chat-tool-badge error[^>]*>Error</);

  const reasoningHtml = renderToStaticMarkup(
    createElement(Reasoning, { text: 'Checking wall thickness constraints.' }),
  );
  assert.match(reasoningHtml, /data-slot="reasoning"/);
  assert.match(reasoningHtml, /Thinking…/);
  assert.match(reasoningHtml, /Checking wall thickness constraints\./);
});
