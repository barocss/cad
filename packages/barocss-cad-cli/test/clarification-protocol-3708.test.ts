import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLARIFICATION_MCP_TOOLS,
  CLARIFICATION_PROTOCOL_RULES,
  CLARIFICATION_REFUSAL_CODES,
  createClarificationState,
  handleClarificationTool,
} from '../src/clarificationProtocol.ts';

describe('clarificationProtocol (#3708)', () => {
  it('exposes protocol rules, source hierarchy, and matching MCP tool descriptors', () => {
    assert.equal(CLARIFICATION_MCP_TOOLS.length, 6);
    assert.equal(CLARIFICATION_PROTOCOL_RULES.sourceHierarchy[0], 'user_stated');
    assert.equal(CLARIFICATION_PROTOCOL_RULES.neverInferDimensionsFromPhotos, true);
    assert.equal(CLARIFICATION_PROTOCOL_RULES.escalateConflictsInsteadOfDropping, true);
  });

  it('blocks export while blocking questions are open and unblocks once answered', () => {
    const state = createClarificationState();
    const ask = handleClarificationTool(
      'clarification_ask',
      { id: 'q1', question: 'Confirm mounting hole diameter?', parameter: 'hole_d', defaultValue: '5.5mm' },
      state,
    );
    assert.equal(ask.ok, true);

    const blocked = handleClarificationTool('clarification_check_gate', { action: 'export' }, state);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.refusal.code, CLARIFICATION_REFUSAL_CODES.GATE_BLOCKED_OPEN_QUESTIONS);
    }

    const answer = handleClarificationTool('clarification_answer', { id: 'q1', answer: '5.5mm' }, state);
    assert.equal(answer.ok, true);

    const allowed = handleClarificationTool('clarification_check_gate', { action: 'export' }, state);
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.equal(allowed.data.allowed, true);
    }
  });

  it('tracks assumed/ambiguous dimensions and blocks gate on conflicting values', () => {
    const state = createClarificationState();
    assert.equal(
      handleClarificationTool(
        'provenance_record',
        { parameter: 'wall_mm', value: 3, basis: 'assumed', source: 'DFM default' },
        state,
      ).ok,
      true,
    );
    assert.equal(
      handleClarificationTool(
        'provenance_record',
        { parameter: 'length_mm', value: 120, basis: 'stated', source: 'user message' },
        state,
      ).ok,
      true,
    );

    const list = handleClarificationTool('provenance_list_assumed', {}, state);
    assert.equal(list.ok, true);
    if (list.ok) {
      assert.equal(list.data.count, 1);
      const params = list.data.parameters as Array<{ parameter: string }>;
      assert.equal(params[0].parameter, 'wall_mm');
    }

    const conflictRec = handleClarificationTool(
      'provenance_record',
      { parameter: 'length_mm', value: 125, basis: 'ambiguous', source: 'distributor datasheet' },
      state,
    );
    assert.equal(conflictRec.ok, true);
    if (conflictRec.ok) {
      assert.equal(conflictRec.data.conflictDetected, true);
    }

    const gate = handleClarificationTool('clarification_check_gate', { action: 'quote' }, state);
    assert.equal(gate.ok, false);
    if (!gate.ok) {
      assert.equal(gate.refusal.code, CLARIFICATION_REFUSAL_CODES.GATE_BLOCKED_CONFLICT);
    }
  });

  it('enforces batch limit and returns standardized refusal codes for invalid inputs', () => {
    const state = createClarificationState();
    for (let i = 0; i < CLARIFICATION_PROTOCOL_RULES.maxBlockingQuestionsPerBatch; i++) {
      assert.equal(
        handleClarificationTool('clarification_ask', { id: `q${i}`, question: `Q${i}?` }, state).ok,
        true,
      );
    }
    const overflow = handleClarificationTool('clarification_ask', { id: 'q_extra', question: 'Too many?' }, state);
    assert.equal(overflow.ok, false);
    if (!overflow.ok) {
      assert.equal(overflow.refusal.code, CLARIFICATION_REFUSAL_CODES.BATCH_LIMIT_EXCEEDED);
    }

    const badBasis = handleClarificationTool(
      'provenance_record',
      { parameter: 'p', value: 1, basis: 'guessed', source: 'x' },
      state,
    );
    assert.equal(badBasis.ok, false);
    if (!badBasis.ok) {
      assert.equal(badBasis.refusal.code, CLARIFICATION_REFUSAL_CODES.INVALID_BASIS);
    }
  });
});
