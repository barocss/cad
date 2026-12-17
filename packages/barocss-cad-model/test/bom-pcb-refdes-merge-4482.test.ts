import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { bomPanelData } from '../src/bom/bom';
import {
  extractPcbComponentsFromDoc,
  mergePcbBomIntoAssemblyBom,
  mergedBomCsv,
  type PcbComponentBomInput,
} from '../src/bom/pcbBomMerge';

const sampleComponents: readonly PcbComponentBomInput[] = [
  { refdes: 'R10', value: '10k', footprint: '0603', side: 'top', mpn: 'RC0603FR-0710KL' },
  { refdes: 'R2', value: '10k', footprint: '0603', side: 'top', mpn: 'RC0603FR-0710KL' },
  { refdes: 'R1', value: '10k', footprint: '0603', side: 'top', mpn: 'RC0603FR-0710KL' },
  { refdes: 'C1', value: '100nF', footprint: '0402', side: 'bottom' },
  { refdes: 'C2', value: '100nF', footprint: '0402', side: 'bottom' },
  { refdes: 'U1', value: 'MCU', footprint: 'QFN-32', side: 'top', mpn: 'STM32G071' },
  { refdes: 'R99', value: '0R', footprint: '0603', side: 'top', dnp: true },
];

test('#4482 mergePcbBomIntoAssemblyBom aggregates qty by refdes, supports DNP filter and MPN', async () => {
  const doc = rectanglePart(60, 40, 2);
  const mechBom = await bomPanelData(doc, d => evaluateDoc(d, 1), 'PCB Enclosure');

  // Default: include all 7 components across 4 groups
  const mergedAll = mergePcbBomIntoAssemblyBom(mechBom, sampleComponents);
  assert.equal(mergedAll.totalPcbComponents, 7);
  assert.equal(mergedAll.excludedDnpCount, 0);
  assert.equal(mergedAll.pcbLines.length, 4);

  const r10k = mergedAll.pcbLines.find(l => l.value === '10k' && l.footprint === '0603')!;
  assert.equal(r10k.qty, 3);
  assert.deepEqual(r10k.refdes, ['R1', 'R2', 'R10'], 'natural numeric refdes sort');
  assert.equal(r10k.mpn, 'RC0603FR-0710KL');

  const dnpLine = mergedAll.pcbLines.find(l => l.dnp === true)!;
  assert.equal(dnpLine.qty, 1);
  assert.deepEqual(dnpLine.refdes, ['R99']);
  assert.ok(dnpLine.item.includes('(DNP)'));

  // With excludeDnp: true and mpnByRefdes override
  const mergedNoDnp = mergePcbBomIntoAssemblyBom(mechBom, sampleComponents, {
    excludeDnp: true,
    mpnByRefdes: { C1: 'GRM155R71H104KE14D', C2: 'GRM155R71H104KE14D' },
  });
  assert.equal(mergedNoDnp.totalPcbComponents, 6);
  assert.equal(mergedNoDnp.excludedDnpCount, 1);
  assert.equal(mergedNoDnp.pcbLines.length, 3);
  const caps = mergedNoDnp.pcbLines.find(l => l.value === '100nF')!;
  assert.equal(caps.qty, 2);
  assert.equal(caps.mpn, 'GRM155R71H104KE14D');

  const csv = mergedBomCsv(mergedNoDnp, true);
  assert.ok(csv.includes('refdes,mpn'));
  assert.ok(csv.includes('R1 R2 R10,RC0603FR-0710KL'));
  assert.ok(csv.includes('GRM155R71H104KE14D'));
  assert.equal(csv.includes('R99'), false);
});

test('#4482 extractPcbComponentsFromDoc reads StudioDoc.pcb.components including optional mpn/dnp', () => {
  const baseDoc = rectanglePart(40, 30, 1.6);
  assert.deepEqual(extractPcbComponentsFromDoc(baseDoc), []);

  const docWithPcb = {
    ...baseDoc,
    pcb: {
      version: 1 as const,
      fileName: 'sample.kicad_pcb',
      sourceDigest: 'sha256:test',
      originOffsetMM: [0, 0] as const,
      thicknessMM: 1.6,
      boardBoundsMM: { min: [0, 0, 0] as const, max: [40, 30, 1.6] as const },
      titleBlock: { title: 'Sample', rev: 'A', date: '2026-12-17', company: '', comment: {} },
      textVariables: {},
      drills: { thruHole: true, npThruHole: true, via: false, cutout: true, castellated: false },
      holes: [],
      layers: [],
      components: [
        {
          id: 'c1',
          instanceId: 'p1',
          refdes: 'J1',
          value: 'USB-C',
          footprint: 'USB_C_Receptacle',
          side: 'top' as const,
          positionMM: [20, 0, 1.6] as const,
          angleDeg: 0,
          heightMM: 3.2,
          sourceKind: 'parametric' as const,
          mpn: 'USB4105-GF-A',
          dnp: false,
        },
      ],
      boardSketchNodeIndex: 0,
      boardEndNodeIndex: 1,
      boardBodyKey: 'b1',
    },
  };

  const extracted = extractPcbComponentsFromDoc(docWithPcb);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].refdes, 'J1');
  assert.equal(extracted[0].mpn, 'USB4105-GF-A');
  assert.equal(extracted[0].dnp, false);
});
