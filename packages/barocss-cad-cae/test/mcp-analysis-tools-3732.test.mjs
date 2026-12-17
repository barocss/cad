import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CAE_MCP_REFUSAL_CODES,
  CAE_MCP_REPORT_SCHEMA,
  CAE_MCP_REPORT_VERSION,
  CAE_MCP_TOOLS,
  CAE_MCP_TOOL_NAMES,
  handleCaeAnalysisMcpTool,
} from '../src/mcpAnalysisTools.ts';
import { evaluateVariableAmplitudeFatigue } from '../src/structural/fracture-fatigue.ts';

describe('mcpAnalysisTools (#3732)', () => {
  it('exposes schemas for analyze_fatigue, analyze_modal, and analyze_buckling with usage guidance', () => {
    assert.deepEqual([...CAE_MCP_TOOL_NAMES], ['analyze_fatigue', 'analyze_modal', 'analyze_buckling']);
    assert.equal(CAE_MCP_TOOLS.length, 3);
    for (const tool of CAE_MCP_TOOLS) {
      assert.ok(tool.description.length > 0);
      assert.ok(tool.whenToUse.length > 0);
      assert.equal(tool.inputSchema.type, 'object');
      assert.ok(tool.inputSchema.required.length > 0);
    }
  });

  it('matches direct evaluateVariableAmplitudeFatigue output 1:1 through analyze_fatigue', () => {
    const spec = {
      stressHistoryMPa: [0, 180, -60, 140, 20, 0],
      ultimateStrengthMPa: 600,
      basquinStrengthCoeffMPa: 950,
      basquinExponentB: -0.09,
      enduranceLimitMPa: 100,
      meanStressCorrection: 'goodman',
    };
    const direct = evaluateVariableAmplitudeFatigue(spec);
    const mcp = handleCaeAnalysisMcpTool('analyze_fatigue', spec);
    assert.equal(mcp.schema, CAE_MCP_REPORT_SCHEMA);
    assert.equal(mcp.version, CAE_MCP_REPORT_VERSION);
    assert.equal(mcp.ok, true);
    if (mcp.ok) {
      assert.equal(mcp.tool, 'analyze_fatigue');
      assert.deepEqual(mcp.result, direct);
    }
  });

  it('returns structured refusal codes for invalid fatigue, modal, buckling, and unknown tool inputs', () => {
    const cases = [
      ['unknown_cae_tool', {}, CAE_MCP_REFUSAL_CODES.UNKNOWN_TOOL],
      [
        'analyze_fatigue',
        { stressHistoryMPa: [], ultimateStrengthMPa: 500, basquinStrengthCoeffMPa: 900, basquinExponentB: -0.09 },
        CAE_MCP_REFUSAL_CODES.EMPTY_STRESS_HISTORY,
      ],
      [
        'analyze_fatigue',
        { stressHistoryMPa: [0, Number.NaN, 100], ultimateStrengthMPa: 500, basquinStrengthCoeffMPa: 900, basquinExponentB: -0.09 },
        CAE_MCP_REFUSAL_CODES.INVALID_STRESS_HISTORY,
      ],
      [
        'analyze_fatigue',
        { stressHistoryMPa: [0, 100, 0], ultimateStrengthMPa: -10, basquinStrengthCoeffMPa: 900, basquinExponentB: -0.09 },
        CAE_MCP_REFUSAL_CODES.INVALID_FATIGUE_PARAMS,
      ],
      [
        'analyze_modal',
        { material: 'steel', fixedConstraints: [{ node: 0 }] },
        CAE_MCP_REFUSAL_CODES.INVALID_MODAL_INPUT,
      ],
      [
        'analyze_modal',
        { mesh: {}, material: 'steel', fixedConstraints: [{ node: 0 }], modeCount: -2 },
        CAE_MCP_REFUSAL_CODES.INVALID_MODAL_INPUT,
      ],
      [
        'analyze_buckling',
        { mesh: {}, material: 'steel', fixedConstraints: [{ node: 0 }], referenceLoads: [] },
        CAE_MCP_REFUSAL_CODES.INVALID_BUCKLING_INPUT,
      ],
    ];

    for (const [tool, args, expectedCode] of cases) {
      const report = handleCaeAnalysisMcpTool(tool, args);
      assert.equal(report.ok, false);
      assert.equal(report.schema, CAE_MCP_REPORT_SCHEMA);
      assert.equal(report.version, CAE_MCP_REPORT_VERSION);
      if (!report.ok) {
        assert.equal(report.refusal.code, expectedCode);
        assert.ok(report.refusal.message.length > 0);
      }
    }
  });
});
