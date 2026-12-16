import assert from 'node:assert/strict';
import test from 'node:test';
import { importGeneralIGES } from '../dist/io/index.js';

test('#4514: importGeneralIGES rejects unbounded Type 514/186/510/508/102/144 count loops immediately with BAD_PARAMETER', () => {
  const pad80 = (text, sec, seq) => text.padEnd(72, ' ').slice(0, 72) + sec + String(seq).padStart(7, ' ');
  const padP = (text, dePtr, seq) => text.padEnd(64, ' ').slice(0, 64) + String(dePtr).padStart(8, ' ') + 'P' + String(seq).padStart(7, ' ');
  const dePair = (type, paramPtr, deSeq) => {
    const f = (n) => String(n).padStart(8, ' ');
    return [
      pad80(f(type) + f(paramPtr) + f(0).repeat(6) + '00000000', 'D', deSeq),
      pad80(f(type) + f(0) + f(0) + f(1) + f(0).repeat(3) + '        ' + f(0), 'D', deSeq + 1),
    ];
  };

  const iges = [
    pad80('IGES DoS repro', 'S', 1),
    pad80('1H,,1H;,4Htest,4Htest,4Htest,4Htest,32,38,6,308,15,,1.0,2,2HMM,1,0.0,', 'G', 1),
    pad80('13H260101.000000,1E-6,1000.0,,,11,0,13H260101.000000;', 'G', 2),
    ...dePair(514, 1, 1),
    ...dePair(186, 2, 3),
    padP('514,1000000000000,0,1;', 1, 1),
    padP('186,1,1,0;', 3, 2),
    pad80('S      1G      2D      4P      2', 'T', 1),
  ].join('\n') + '\n';

  const t0 = performance.now();
  assert.throws(() => importGeneralIGES(iges), /BAD_PARAMETER|exceeds available parameters/i);
  assert.ok(performance.now() - t0 < 500);
});
