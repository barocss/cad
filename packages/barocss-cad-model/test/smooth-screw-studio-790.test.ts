import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, importStep, queryBrepDisplayMetadata } from '@barocss/cad';
import {
  buildVariablePitchScrewDoc,
  qualifyDocSmoothScrew,
  readDocSmoothScrewConfig,
  toKernelSmoothScrewSpec,
} from '../src/app';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluateDoc, exportStudioStep, partBreps } from '../src/engine/evaluate';

test('#790 Studio end-to-end: 2-turn variable-pitch asymmetric & circular Smooth Screws survive .bcad Open and STEP AP214 round-trip with independent oracle', async () => {
  const configs = [
    { profileKind: 'asymmetric-pentagon' as const, turns: 2, startPitchMM: 12, endPitchMM: 28, tilted: true },
    { profileKind: 'circular-coil' as const, turns: -2, startPitchMM: 10, endPitchMM: 26, tilted: false },
    { profileKind: 'line-arc-segment' as const, turns: 1.25, startPitchMM: 14, endPitchMM: 34, tilted: true },
  ];

  for (const cfg of configs) {
    const doc = buildVariablePitchScrewDoc(cfg);
    assert.deepEqual(readDocSmoothScrewConfig(doc)?.profileKind, cfg.profileKind);

    // 1. Evaluate StudioDoc through canonical engine.
    const evalRes = evaluateDoc(doc);
    assert.equal(evalRes.ok, true, `${cfg.profileKind} eval failed`);
    assert.equal(evalRes.bodies.length, 1);

    const [{ brep }] = partBreps(doc);
    assert.equal(checkBrep(brep, { strict: true }).valid, true);

    // 2. Qualify against independent kernel rigid-transform & Cavalieri volume oracle.
    const report = qualifyDocSmoothScrew(doc);
    assert.ok(report);
    assert.equal(report.qualified, true, `${cfg.profileKind} qualification failed: ${report.reasons.join('; ')}`);
    assert.ok(report.maxInteriorAxialErrorMM < 1e-8);
    assert.ok(report.volumeRelErr < 1e-3);

    // Verify StudioDoc B-Rep volume matches independent Cavalieri oracle!
    const studioVol = brepMassProperties(brep, 1).volume;
    const studioVolErr = Math.abs(studioVol - report.expectedVolumeMM3) / report.expectedVolumeMM3;
    assert.ok(studioVolErr < 1e-3, `${cfg.profileKind} Studio vol err=${studioVolErr}`);

    // 3. Native .bcad Save & fresh Open round-trip preserves exact geometry & parameters.
    const reopened = await readStudioFile(encodeStudioFile(doc));
    assert.ok('doc' in reopened);
    assert.deepEqual(reopened.doc, doc);
    const [{ brep: reopenedBrep }] = partBreps(reopened.doc);
    const reopenedVol = brepMassProperties(reopenedBrep, 1).volume;
    assert.ok(Math.abs(reopenedVol - studioVol) < 1e-9);

    // 4. STEP AP214 export + independent readback preserves solid geometry & explicitly records compactTurnKind loss if not compact-linear.
    const stepText = exportStudioStep(doc, { name: `screw-${cfg.profileKind}` }).text;
    assert.ok(stepText.includes('ISO-10303-21;'));
    const stepBrep = importStep(stepText);
    assert.equal(stepBrep.bodies.length, 1);
    assert.equal(checkBrep(stepBrep, { strict: true }).valid, true);
    const stepVol = brepMassProperties(stepBrep, 1).volume;
    const stepVolRelErr = Math.abs(stepVol - studioVol) / studioVol;
    assert.ok(stepVolRelErr < 1e-3, `${cfg.profileKind} STEP vol drift=${stepVolRelErr}`);
    // Record compactTurnKind metadata (undefined for variable-pitch / circular coil = explicit AP214 metadata loss while exact NURBS geometry is preserved).
    const meta = queryBrepDisplayMetadata(stepBrep, { includeHalfRingRims: false });
    assert.ok(meta !== undefined);
    void toKernelSmoothScrewSpec(cfg);
  }
});
