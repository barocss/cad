import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PCB_LIFECYCLE_TOOL_NAMES,
  PCB_LIFECYCLE_TOOLS,
  PCB_REFUSAL_CODES,
  executePcbCliCommand,
  handlePcbLifecycleTool,
  runPcbFitCheck,
  runPcbImport,
  runPcbRevisionDiff,
} from '../src/pcbLifecycle.ts';

const SAMPLE_KICAD_PCB = `(kicad_pcb (version 20221018) (generator pcbnew)
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.15))
  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu")
    (at 4 4)
    (property "Reference" "H1" (at 0 0) (layer "F.SilkS"))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "Package_QFP:LQFP-32" (layer "F.Cu")
    (at 20 15)
    (property "Reference" "U1" (at 0 0) (layer "F.SilkS"))
    (fp_text value "MCU" (at 0 2) (layer "F.Fab"))
  )
)`;

const SAMPLE_FIT_SPEC = {
  version: 1,
  specimen: {
    id: 'sample-enclosure-1',
    name: 'sample-enclosure',
  },
  datum: {
    name: 'sample-datum',
  },
  mountingHoles: [
    {
      id: 'H1',
      enclosureDatumCenterMM: [4, 4],
      expectedBoardDiameterMM: 3.2,
    },
  ],
  lidClearance: {
    minClearanceMM: 1,
  },
  connectorPorts: [],
};

test('pcb_import imports sample .kicad_pcb and refuses empty/invalid input', () => {
  assert.deepEqual(PCB_LIFECYCLE_TOOL_NAMES, ['pcb_import', 'pcb_fit_check', 'pcb_revision_diff']);
  assert.equal(PCB_LIFECYCLE_TOOLS.length, 3);

  const empty = runPcbImport({ source: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.refusal.code, PCB_REFUSAL_CODES.IMPORT_EMPTY_SOURCE);

  const imported = handlePcbLifecycleTool('pcb_import', {
    source: SAMPLE_KICAD_PCB,
    name: 'sample.kicad_pcb',
  });
  assert.equal(imported.ok, true);
  if (imported.ok && 'doc' in imported) {
    assert.equal(imported.summary.boardName, 'sample.kicad_pcb');
    assert.equal(imported.summary.hasPcbState, true);
  }
});

test('pcb_fit_check keeps untested items separated from pass and refuses invalid spec', () => {
  const imported = runPcbImport({ source: SAMPLE_KICAD_PCB, options: { fileName: 'sample.kicad_pcb' } });
  assert.equal(imported.ok, true);
  if (!imported.ok) return;

  const badSpec = runPcbFitCheck({ doc: imported.doc, fitSpec: { invalid: true } });
  assert.equal(badSpec.ok, false);
  assert.equal(badSpec.refusal.code, PCB_REFUSAL_CODES.FIT_INVALID_SPEC);

  const checked = runPcbFitCheck({ doc: imported.doc, fitSpec: SAMPLE_FIT_SPEC });
  assert.equal(checked.ok, true);
  if (!checked.ok) return;

  assert.equal(checked.untested.neverReportedAsPass, true);
  assert.notEqual(checked.status, 'pass', 'untested items on a doc without enclosure bodies must not report pass');
  assert.ok(checked.counts.untested > 0 || checked.untested.reasons.length > 0);
});

test('pcb_revision_diff compares two revisions and CLI wrapper handles subcommands', () => {
  const base = runPcbImport({ source: SAMPLE_KICAD_PCB, options: { fileName: 'revA.kicad_pcb' } });
  const revBSource = SAMPLE_KICAD_PCB.replace('(at 20 15)', '(at 22 15)');
  const cand = runPcbImport({ source: revBSource, options: { fileName: 'revB.kicad_pcb' } });
  assert.equal(base.ok, true);
  assert.equal(cand.ok, true);
  if (!base.ok || !cand.ok) return;

  const diff = runPcbRevisionDiff({
    currentDoc: base.doc,
    candidateDoc: cand.doc,
    currentRevision: 'A',
    candidateRevision: 'B',
  });
  assert.equal(diff.ok, true);
  if (!diff.ok) return;
  assert.equal(typeof diff.summary.componentChanges, 'number');
  assert.equal(typeof diff.summary.holeChanges, 'number');

  const cliImport = executePcbCliCommand(['import', 'board.kicad_pcb'], {
    readTextFile: () => SAMPLE_KICAD_PCB,
  });
  assert.equal(cliImport.ok, true);

  const cliUnknown = executePcbCliCommand(['unknown'], {
    readTextFile: () => '',
  });
  assert.equal(cliUnknown.ok, false);
  assert.equal(cliUnknown.refusal.code, PCB_REFUSAL_CODES.CLI_UNKNOWN_SUBCOMMAND);
});
