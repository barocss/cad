import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseDxf } from '@barocss/cad';
import { runCli } from '../src/cli.ts';
import { createMcpDispatcher } from '../src/mcp.ts';
import { readDomainSkill, readMasterSkillIndex } from '../src/skills.ts';

async function callTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(res && 'result' in res);
  const result = res.result as { isError?: boolean; structuredContent: Record<string, unknown> };
  return { isError: Boolean(result.isError), data: result.structuredContent };
}

test('#162 MCP feature_add supports Wave 9 overflow="auto" on chamfer & fillet (feature + command modes)', async () => {
  const dispatch = await createMcpDispatcher();
  await callTool(dispatch, 1, 'doc_create', {});

  // 1. Box + 1.5 mm prior chamfer -> apply Wave 9 overflow='auto' fillet consuming the narrow bevel
  const base = await callTool(dispatch, 2, 'feature_add', {
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { kind: 'extrude', sketch: 0, height: 20 },
      { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 1.5 },
    ],
  });
  assert.equal(base.isError, false, JSON.stringify(base.data));

  // Query live edge names from the evaluated part
  const edgeName = 'n1.top|n2.face';
  const summary = await callTool(dispatch, 3, 'feature_add', {
    command: 'fillet',
    edges: [edgeName],
    values: { radius: 4, overflow: 'auto' },
  });
  assert.equal(summary.isError, false, JSON.stringify(summary.data));

  const checkRes = await callTool(dispatch, 5, 'check', {});
  assert.equal(checkRes.isError, false);
  assert.equal(checkRes.data.ok, true);

  // Also test raw feature node mode with ergonomic boolean overflow: true -> 'auto' on chamfer
  await callTool(dispatch, 6, 'doc_create', {});
  const rawOverflow = await callTool(dispatch, 7, 'feature_add', {
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { kind: 'extrude', sketch: 0, height: 20 },
      { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 1.5 },
      { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: [edgeName], distance: 4, overflow: true },
    ],
  });
  assert.equal(rawOverflow.isError, false, JSON.stringify(rawOverflow.data));
});

test('#162 MCP export_drawing + CLI export --break-* produce curved Break View SVG, Vector PDF, and Layered DXF', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-wave12-'));
  try {
    const bcadPath = join(dir, 'long-bar.bcad');
    const dispatch = await createMcpDispatcher();
    await callTool(dispatch, 1, 'doc_create', { path: bcadPath });
    const built = await callTool(dispatch, 2, 'feature_add', {
      features: [
        { kind: 'sketch', id: 'sk0', profile: 'rectangle', min: [0, 0], max: [300, 30] },
        { kind: 'extrude', id: 'bar', sketch: 'sk0', height: 24 },
      ],
    });
    assert.equal(built.isError, false, JSON.stringify(built.data));
    await callTool(dispatch, 3, 'doc_save', { path: bcadPath });

    // 1. MCP export_drawing (SVG + curved breakView)
    const svgOut = join(dir, 'bar-broken.svg');
    const mcpSvg = await callTool(dispatch, 4, 'export_drawing', {
      format: 'svg',
      out: svgOut,
      view: 'front',
      breakView: { orientation: 'vertical', start: 70, end: 230, gap: 12, style: 'curved' },
    });
    assert.equal(mcpSvg.isError, false, JSON.stringify(mcpSvg.data));
    const svgText = readFileSync(svgOut, 'utf8');
    assert.ok(svgText.includes('data-edge-kind="break-line"'));
    const svgMeta = mcpSvg.data.metadata as { breakView?: { totalCollapsedLength: number } };
    assert.equal(svgMeta.breakView?.totalCollapsedLength, 148);

    // 2. MCP export_drawing (Vector PDF 1.4 with A4 auto-scale)
    const pdfOut = join(dir, 'bar-broken.pdf');
    const mcpPdf = await callTool(dispatch, 5, 'export_drawing', {
      format: 'pdf',
      out: pdfOut,
      view: 'front',
      sheetSize: 'A4',
      orientation: 'landscape',
      breakView: { orientation: 'vertical', start: 70, end: 230, gap: 12, style: 'zigzag' },
    });
    assert.equal(mcpPdf.isError, false, JSON.stringify(mcpPdf.data));
    assert.ok(readFileSync(pdfOut).subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'));

    // 3. CLI barocss-cad export --format dxf --break-start/--break-end/--break-style zigzag
    const dxfOut = join(dir, 'bar-broken.dxf');
    let stdout = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    let code: number;
    try {
      code = await runCli([
        'export', bcadPath,
        '--format', 'dxf',
        '--out', dxfOut,
        '--view', 'front',
        '--break-start', '70',
        '--break-end', '230',
        '--break-gap', '12',
        '--break-style', 'zigzag',
      ]);
    } finally {
      process.stdout.write = origWrite;
    }
    assert.equal(code, 0, stdout);
    const cliJson = JSON.parse(stdout) as { ok: boolean; metadata?: { breakView?: { style: string } } };
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.metadata?.breakView?.style, 'zigzag');
    const parsed = parseDxf(readFileSync(dxfOut, 'utf8'), { strict: true });
    assert.equal(parsed.warnings.length, 0);
    assert.ok(parsed.document.entities.length > 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#162 bundled AI agent skills document Overflow, Selective Edge Extrude, Pipe Manifold Shell, and Break Views', () => {
  const indexMd = readMasterSkillIndex();
  const modeling = readDomainSkill('modeling');
  const sketching = readDomainSkill('sketching');
  const drawings = readDomainSkill('drawings');
  assert.equal(modeling.ok, true);
  assert.equal(sketching.ok, true);
  assert.equal(drawings.ok, true);
  assert.ok(indexMd.includes("overflow: 'auto'"));
  assert.ok(indexMd.includes('export_drawing'));
  assert.ok(modeling.ok && modeling.markdown.includes("overflow: 'auto'"));
  assert.ok(modeling.ok && modeling.markdown.includes('Pipe Manifold'));
  assert.ok(sketching.ok && sketching.markdown.includes('edgeIndices'));
  assert.ok(drawings.ok && drawings.markdown.includes('breakView'));
});
