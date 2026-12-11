import test from 'node:test';
import assert from 'node:assert/strict';
import { directDisplay, emptyDirect, importIGESFile } from '../src/engine/direct';

function pad8(n: number | string): string {
  return String(n).padStart(8, ' ');
}

function buildTrimmedPlateIges(): string {
  const lines: string[] = [];
  const rec = (body: string, sec: string, seq: number) => body.padEnd(72, ' ') + sec + String(seq).padStart(7, ' ');
  lines.push(rec('External CAD Trimmed Surface IGES Sample', 'S', 1));
  const gText = '1H,,1H;,12Htrimmed_face,10Hsample.igs,8HExternal,4H2026,32,38,6,308,15,12Htrimmed_face,1.0,2,2HMM,1,0.001,15H20261211.000000,0.0001,1000.0,6HAuthor,3HOrg,11,0,15H20261211.000000;';
  const gLines: string[] = [];
  for (let i = 0; i < gText.length; i += 72) gLines.push(rec(gText.slice(i, i + 72), 'G', gLines.length + 1));
  lines.push(...gLines);

  const entities = [
    {
      type: 128,
      status: '00010000',
      params: [
        1, 1, 1, 1, 0, 0, 1, 0, 0,
        0, 0, 60, 60,
        0, 0, 40, 40,
        1, 1, 1, 1,
        0, 0, 0, 60, 0, 0,
        0, 40, 0, 60, 40, 0,
        0, 60, 0, 40,
      ],
    },
    { type: 110, status: '00010000', params: [4, 4, 0, 56, 4, 0] },
    { type: 110, status: '00010000', params: [56, 4, 0, 56, 36, 0] },
    { type: 110, status: '00010000', params: [56, 36, 0, 4, 36, 0] },
    { type: 110, status: '00010000', params: [4, 36, 0, 4, 4, 0] },
    { type: 102, status: '00010000', params: [4, 3, 5, 7, 9] },
    { type: 142, status: '00010000', params: [0, 1, 11, 0, 1] },
    { type: 100, status: '00010000', params: [0, 30, 20, 38, 20, 38, 20] },
    { type: 142, status: '00010000', params: [0, 1, 15, 0, 1] },
    { type: 144, status: '00000000', params: [1, 1, 1, 13, 17], label: 'TRIM_PLT' },
  ];

  const dLines: string[] = [];
  const pLines: string[] = [];
  let pSeq = 1;
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    const dePtr = i * 2 + 1;
    const pStart = pSeq;
    const paramStr = `${e.type},${e.params.join(',')};`;
    const chunks: string[] = [];
    for (let c = 0; c < paramStr.length; c += 64) chunks.push(paramStr.slice(c, c + 64));
    for (const chunk of chunks) {
      pLines.push(chunk.padEnd(64, ' ') + pad8(dePtr) + 'P' + String(pSeq).padStart(7, ' '));
      pSeq++;
    }
    const d1 = pad8(e.type) + pad8(pStart) + pad8(0) + pad8(0) + pad8(0) + pad8(0) + pad8(0) + pad8(0) + e.status;
    const d2 = pad8(e.type) + pad8(0) + pad8(0) + pad8(chunks.length) + pad8(0) + pad8(0) + pad8(0) + pad8(e.label ?? '') + pad8(0);
    dLines.push(rec(d1, 'D', dePtr));
    dLines.push(rec(d2, 'D', dePtr + 1));
  }
  lines.push(...dLines, ...pLines);
  lines.push(rec(`S${String(1).padStart(7, '0')}G${String(gLines.length).padStart(7, '0')}D${String(dLines.length).padStart(7, '0')}P${String(pLines.length).padStart(7, '0')}`, 'T', 1));
  return lines.join('\n') + '\n';
}

test('importIGESFile imports external CAD Type 144 trimmed surface with outer boundary & inner hole into DirectGeometry and tessellates cleanly', () => {
  const iges = buildTrimmedPlateIges();
  const imported = importIGESFile(emptyDirect(), iges, 'external_plate');

  assert.equal(imported.surfaces, 1);
  assert.equal(imported.trimmedFaces, 1);
  assert.ok(imported.generalReport);
  assert.equal(imported.direct.objects.length, 1);
  const obj = imported.direct.objects[0];
  assert.equal(obj.trims?.length, 2);
  assert.equal(obj.trims?.[0].keep, 'inside');
  assert.equal(obj.trims?.[1].keep, 'outside');

  const display = directDisplay(imported.direct);
  assert.equal(display.length, 1);
  assert.equal(display[0].kind, 'surface');
  assert.ok(display[0].indices && display[0].indices.length > 0);
});
