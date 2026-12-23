import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportIdfEmpLibrary,
  exportIdxEdmdEnvelope,
} from '../src/ecad-idx-emp-export.ts';

test('exportIdfEmpLibrary deduplicates packages and emits closed CCW footprints', () => {
  const emp = exportIdfEmpLibrary([
    {
      refDes: 'U1',
      packageName: 'QFN-32',
      partNumber: 'MCU-32',
      widthMm: 5,
      lengthMm: 5,
      heightMm: 0.9,
      xMm: 10,
      yMm: 12,
    },
    {
      refDes: 'U2',
      packageName: 'QFN-32',
      partNumber: 'MCU-32',
      widthMm: 5,
      lengthMm: 5,
      heightMm: 0.9,
      xMm: 22,
      yMm: 12,
    },
  ]);
  assert.ok(emp.includes('.HEADER'));
  assert.ok(emp.includes('LIBRARY_FILE 3.0'));
  assert.equal((emp.match(/\.ELECTRICAL/g) ?? []).length, 1);
  assert.ok(emp.includes('QFN-32 "MCU-32" MM 0.900'));
  assert.throws(() =>
    exportIdfEmpLibrary([
      {
        refDes: 'R1',
        packageName: '0603',
        partNumber: 'RES',
        widthMm: 0,
        lengthMm: 0.8,
        heightMm: 0.5,
        xMm: 1,
        yMm: 1,
      },
    ]),
  );
});

test('exportIdxEdmdEnvelope serializes board metadata and escaped ECO decisions', () => {
  const board = {
    name: 'MainBoard <RevA>',
    thicknessMM: 1.6,
    outline: [
      [0, 0],
      [60, 0],
      [60, 40],
      [0, 40],
    ],
    holes: [{ id: 'MH1', x: 4, y: 4, drillMM: 3.2 }],
    keepouts: [],
  };
  const xml = exportIdxEdmdEnvelope(board, [
    {
      id: 'eco-1',
      revision: 2,
      board,
      decisions: {
        MH1: 'accept',
        KO1: 'reject',
      },
    },
  ]);
  assert.ok(xml.includes('<EDMDDataSet xmlns="http://www.prostep.org/EDMD/3.0">'));
  assert.ok(xml.includes('boardName="MainBoard &lt;RevA&gt;"'));
  assert.ok(xml.includes('thicknessMM="1.600"'));
  assert.ok(xml.includes('<OutlinePointCount>4</OutlinePointCount>'));
  assert.ok(xml.includes('<MountingHoleCount>1</MountingHoleCount>'));
  assert.ok(xml.includes('revision="2"'));
  assert.ok(xml.includes('<Decision target="MH1" status="accept" />'));
  assert.ok(xml.includes('<Decision target="KO1" status="reject" />'));
});

test('exportIdfEmpLibrary preserves distinct (packageName, partNumber) heights sharing a footprint (#5193)', () => {
  const emp = exportIdfEmpLibrary([
    { refDes: 'C1', packageName: 'RADIAL_D8', partNumber: 'CAP_8x12MM', widthMm: 8, lengthMm: 8, heightMm: 12, xMm: 10, yMm: 10 },
    { refDes: 'C2', packageName: 'RADIAL_D8', partNumber: 'CAP_8x28MM_HV', widthMm: 8, lengthMm: 8, heightMm: 28, xMm: 25, yMm: 10 },
    { refDes: 'C3', packageName: 'RADIAL_D8', partNumber: 'CAP_8x28MM_HV', widthMm: 8, lengthMm: 8, heightMm: 28, xMm: 40, yMm: 10 },
  ]);
  assert.equal((emp.match(/\.ELECTRICAL/g) ?? []).length, 2);
  assert.ok(emp.includes('RADIAL_D8 "CAP_8x12MM" MM 12.000'));
  assert.ok(emp.includes('RADIAL_D8 "CAP_8x28MM_HV" MM 28.000'));
});
