import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPcbBomLines, mergePcbIntoBom } from '../src/bom/pcbBom.ts';
import type { Bom } from '../src/bom/core.ts';
import type { KicadPcbDocState } from '../src/doc/kicadPcbTypes.ts';

function makeSamplePcb(): KicadPcbDocState {
  return {
    version: 1,
    fileName: 'controller.kicad_pcb',
    sourceDigest: 'sha256:sample',
    originOffsetMM: [0, 0],
    thicknessMM: 1.6,
    boardBoundsMM: { min: [0, 0, 0], max: [50, 30, 1.6] },
    titleBlock: { title: 'Controller', date: '', rev: '1.0', company: '', comments: [] },
    textVariables: {},
    drills: {},
    holes: [],
    layers: [],
    components: [
      {
        id: 'c1',
        instanceId: 'i1',
        refdes: 'R10',
        value: '10k',
        footprint: '0402',
        side: 'top',
        positionMM: [5, 5, 1.6],
        angleDeg: 0,
        heightMM: 0.4,
        sourceKind: 'parametric',
        mpn: 'RC0402FR-0710KL',
      },
      {
        id: 'c2',
        instanceId: 'i2',
        refdes: 'R2',
        value: '10k',
        footprint: '0402',
        side: 'top',
        positionMM: [10, 5, 1.6],
        angleDeg: 0,
        heightMM: 0.4,
        sourceKind: 'parametric',
        mpn: 'RC0402FR-0710KL',
      },
      {
        id: 'c3',
        instanceId: 'i3',
        refdes: 'U1',
        value: 'STM32',
        footprint: 'LQFP-48',
        side: 'top',
        positionMM: [25, 15, 1.6],
        angleDeg: 0,
        heightMM: 1.4,
        sourceKind: 'parametric',
      },
      {
        id: 'c4',
        instanceId: 'i4',
        refdes: 'R99',
        value: '0R',
        footprint: '0402',
        side: 'bottom',
        positionMM: [15, 15, 0],
        angleDeg: 0,
        heightMM: 0.4,
        sourceKind: 'parametric',
        dnp: true,
      },
    ],
    boardSketchNodeIndex: 0,
    boardEndNodeIndex: 1,
    boardBodyKey: 'board_0',
  };
}

test('#4482 buildPcbBomLines aggregates by value/footprint/mpn and excludes DNP by default', () => {
  const pcb = makeSamplePcb();
  const res = buildPcbBomLines(pcb);

  assert.equal(res.totalComponents, 3);
  assert.equal(res.excludedDnpCount, 1);
  assert.equal(res.lines.length, 2);
  assert.deepEqual(res.lines[0].refdes, ['R2', 'R10']);
  assert.equal(res.lines[0].qty, 2);
  assert.equal(res.lines[0].mpn, 'RC0402FR-0710KL');
  assert.deepEqual(res.lines[1].refdes, ['U1']);
  assert.equal(res.lines[1].qty, 1);
  assert.equal(res.lines[1].mpn, null);

  const withDnp = buildPcbBomLines(pcb, { excludeDnp: false });
  assert.equal(withDnp.totalComponents, 4);
  assert.equal(withDnp.excludedDnpCount, 0);
  assert.equal(withDnp.lines.length, 3);
});

test('#4482 mergePcbIntoBom combines mechanical and PCB BOM lines accurately', () => {
  const pcb = makeSamplePcb();
  const mechBom = {
    lines: [
      {
        item: 'enclosure_base',
        qty: 1,
        material: 'aluminum',
        mass: 120,
        catalogue: null,
        source: null,
        estimate: false,
      },
    ],
    totalMass: 120,
  } as unknown as Bom;

  const merged = mergePcbIntoBom(mechBom, pcb);
  assert.equal(merged.totalMechanicalLines, 1);
  assert.equal(merged.totalPcbLines, 2);
  assert.equal(merged.totalPcbComponents, 3);
  assert.equal(merged.excludedDnpCount, 1);
  assert.equal(merged.lines.length, 3);
  assert.equal(merged.lines[0].item, 'enclosure_base');
  assert.equal(merged.lines[1].kind, 'pcb-component');
  assert.deepEqual(merged.lines[1].refdes, ['R2', 'R10']);
  assert.equal(merged.lines[1].source, 'controller.kicad_pcb');
});
