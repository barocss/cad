import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDxf } from '../dist/io/index.js';

test('#4519 parseDxf checkBlockCycles handles 12,000-level acyclic BLOCK->INSERT chain without stack overflow', () => {
  const blocks = [];
  for (let i = 0; i < 12000; i++) {
    blocks.push(`0\nBLOCK\n2\nB${i}\n10\n0\n20\n0\n0\nINSERT\n2\nB${i + 1}\n10\n0\n20\n0\n0\nENDBLK`);
  }
  blocks.push('0\nBLOCK\n2\nB12000\n10\n0\n20\n0\n0\nENDBLK');
  const dxf = `0\nSECTION\n2\nBLOCKS\n${blocks.join('\n')}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n`;

  const res = parseDxf(dxf);
  assert.equal(res.document.blocks.length, 12001);
});

test('#4519 parseDxf checkBlockCycles still detects deep cyclic BLOCK->INSERT chains with BLOCK_CYCLE', () => {
  const blocks = [];
  for (let i = 0; i < 5000; i++) {
    blocks.push(`0\nBLOCK\n2\nC${i}\n10\n0\n20\n0\n0\nINSERT\n2\nC${i + 1}\n10\n0\n20\n0\n0\nENDBLK`);
  }
  blocks.push('0\nBLOCK\n2\nC5000\n10\n0\n20\n0\n0\nINSERT\n2\nC0\n10\n0\n20\n0\n0\nENDBLK');
  const dxf = `0\nSECTION\n2\nBLOCKS\n${blocks.join('\n')}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n`;

  assert.throws(
    () => parseDxf(dxf),
    (err) => err && err.code === 'BLOCK_CYCLE',
  );
});
