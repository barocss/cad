import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readUnderlay } from '../src/sketch/dxfUnderlay';
import { isRefusal } from '../src/engine/refusal';

describe('DXF underlay MINSERT & BLOCK->INSERT DAG expansion budget (#4521)', () => {
  it('rejects oversized MINSERT rows*cols immediately with DXF_LIMIT', () => {
    const dxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'B0', '10', '0', '20', '0',
      '0', 'LINE', '10', '0', '20', '0', '11', '1', '21', '0',
      '0', 'ENDBLK', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '2', 'B0', '10', '0', '20', '0', '70', '100000', '71', '100000',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n') + '\n';

    assert.throws(
      () => readUnderlay(dxf, 1),
      (err: unknown) => isRefusal(err, 'DXF_LIMIT'),
    );
  });

  it('rejects exponential 22-level binary BLOCK->INSERT DAG immediately with DXF_LIMIT', () => {
    const blocks = ['0\nBLOCK\n2\nB0\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDBLK'];
    for (let i = 1; i <= 22; i++) {
      blocks.push(
        `0\nBLOCK\n2\nB${i}\n10\n0\n20\n0\n0\nINSERT\n2\nB${i - 1}\n10\n0\n20\n0\n0\nINSERT\n2\nB${i - 1}\n10\n0\n20\n0\n0\nENDBLK`,
      );
    }
    const dxf = `0\nSECTION\n2\nBLOCKS\n${blocks.join('\n')}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB22\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF\n`;

    assert.throws(
      () => readUnderlay(dxf, 1),
      (err: unknown) => isRefusal(err, 'DXF_LIMIT'),
    );
  });

  it('rejects excessive INSERT nesting depth with DXF_LIMIT', () => {
    const blocks = ['0\nBLOCK\n2\nB0\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDBLK'];
    for (let i = 1; i <= 40; i++) {
      blocks.push(`0\nBLOCK\n2\nB${i}\n10\n0\n20\n0\n0\nINSERT\n2\nB${i - 1}\n10\n0\n20\n0\n0\nENDBLK`);
    }
    const dxf = `0\nSECTION\n2\nBLOCKS\n${blocks.join('\n')}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB40\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF\n`;

    assert.throws(
      () => readUnderlay(dxf, 1),
      (err: unknown) => isRefusal(err, 'DXF_LIMIT'),
    );
  });

  it('rejects negative or non-integer MINSERT grid counts with DXF_MALFORMED', () => {
    const dxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'B0', '10', '0', '20', '0',
      '0', 'LINE', '10', '0', '20', '0', '11', '1', '21', '0',
      '0', 'ENDBLK', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '2', 'B0', '10', '0', '20', '0', '70', '-5', '71', '2',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n') + '\n';

    assert.throws(
      () => readUnderlay(dxf, 1),
      (err: unknown) => isRefusal(err, 'DXF_MALFORMED'),
    );
  });

  it('still expands normal MINSERT grids cleanly within budget', () => {
    const dxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'B0', '10', '0', '20', '0',
      '0', 'LINE', '10', '0', '20', '0', '11', '1', '21', '0',
      '0', 'ENDBLK', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '2', 'B0', '10', '0', '20', '0', '70', '3', '71', '2', '44', '10', '45', '5',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n') + '\n';

    const res = readUnderlay(dxf, 1);
    assert.equal(res.polylines.length, 6);
    assert.equal(res.counts.LINE, 6);
  });
});
