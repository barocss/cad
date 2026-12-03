import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  checkPcbEnclosureFit,
  evaluateStepAssemblyBodies,
  parsePcbEnclosureFitSpec,
  parsePcbStepManifest,
} from '@barocss/cad-model/assembly';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { StepAssemblyCheckPanel } from '../src/ui/StepAssemblyCheckPanel';
import {
  buildPcbEnclosureFitOverlayDrawings,
  buildPcbEnclosureFitOverlayLabels,
} from '../src/viewport/pcbFitOverlay';

const FIT_FIXTURE_DIR = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/test/fixtures/pcb-enclosure-fit');
const KICAD_FIXTURE_DIR = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/test/fixtures/kicad-step-reference');

function loadFitDoc(name: string): StudioDoc {
  return JSON.parse(readFileSync(join(FIT_FIXTURE_DIR, name), 'utf8')) as StudioDoc;
}

function shiftTopInstance(doc: StudioDoc, instanceId: string, delta: readonly [number, number, number]): StudioDoc {
  return {
    ...doc,
    instances: (doc.instances ?? []).map(inst => {
      if (inst.id !== instanceId) return inst;
      const base = inst.position ?? [0, 0, 0];
      return {
        ...inst,
        position: [base[0] + delta[0], base[1] + delta[1], base[2] + delta[2]],
      };
    }),
  };
}

function renderPanel(doc: StudioDoc, spec: ReturnType<typeof parsePcbEnclosureFitSpec>, manifest: ReturnType<typeof parsePcbStepManifest> | null, placedBusy = false) {
  const evaluated = evaluateStepAssemblyBodies(doc);
  const fitReport = checkPcbEnclosureFit(doc, evaluated, spec, manifest);
  const instanceBodies = new Map<string, { readonly bodies: readonly ReturnType<typeof evaluateStepAssemblyBodies>['rootBodies'][number][] }>();
  for (const [id, bodies] of evaluated.instanceBodies) {
    instanceBodies.set(id, { bodies });
  }
  const html = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc,
    rootBodies: evaluated.rootBodies,
    instanceBodies,
    placedBusy,
    manifest,
    onManifestChange: () => {},
    fitSpec: spec,
    onFitSpecChange: () => {},
    fitReport,
    fitOverlayEnabled: true,
    onFitOverlayToggle: () => {},
    onSelectInstance: () => {},
    onNotice: () => {},
  }));
  return { fitReport, html };
}

test('Stage 2 Studio panel and 3D fit overlay render PASS, scope audit, holes, lid clearance, and 3.5 mm plug', () => {
  const doc = loadFitDoc('enclosure-ref-v1.bcad');
  const spec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-passage.fit.json'), 'utf8'));
  const manifest = parsePcbStepManifest(readFileSync(join(KICAD_FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

  const { fitReport, html } = renderPanel(doc, spec, manifest);
  assert.equal(fitReport.fitStatus, 'pass');
  assert.match(html, /ENCLOSURE FIT CHECK/);
  assert.match(html, /FIT PASS/);
  assert.match(html, /existing Interference covers base only/);
  assert.match(html, /4\/4 aligned/);
  assert.match(html, /Passage · PASS · 0 mm³/);
  assert.match(html, /Lid clearance.*U1/);
  assert.match(html, /\+2\.9 mm/);
  assert.match(html, /Open 10×6 mm at \(30, 7\.2\)/);
  assert.match(html, /Cable plug.*3\.5 mm nose/);

  const drawings = buildPcbEnclosureFitOverlayDrawings(fitReport);
  const labels = buildPcbEnclosureFitOverlayLabels(fitReport);
  assert.ok(drawings.some(d => d.name === 'fit:holes:pass' && d.topology === 'lines'));
  assert.ok(!drawings.some(d => d.name === 'fit:holes:fail'));
  assert.ok(drawings.some(d => d.name === 'fit:lid:stem'));
  assert.ok(!drawings.some(d => d.name === 'fit:lid:overlap:mesh'));
  assert.ok(drawings.some(d => d.name === 'fit:port:J1_USB_C:conn'));
  assert.ok(drawings.some(d => d.name === 'fit:port:J1_USB_C:opening'));
  assert.ok(drawings.some(d => d.name === 'fit:plug:J1_USB_C:nose:mesh' && d.topology === 'triangles'));
  assert.ok(drawings.some(d => d.name === 'fit:plug:J1_USB_C:shoulder:mesh'));
  assert.ok(!drawings.some(d => d.name === 'fit:plug:J1_USB_C:overlap:mesh'));
  for (const d of drawings) {
    assert.ok(d.positions.every(Number.isFinite), `${d.name} has finite vertex coordinates`);
  }
  assert.ok(labels.some(l => l.text.includes('Lid +2.90 mm')));
  assert.ok(labels.some(l => l.text.includes('Plug +0.50 mm CLEAR')));

  // Busy state displays CHECKING… while placed workers re-evaluate, and disabled overlay returns [].
  const busyHtml = renderPanel(doc, spec, manifest, true).html;
  assert.match(busyHtml, /CHECKING…/);
  assert.deepEqual(buildPcbEnclosureFitOverlayDrawings(null), []);
  assert.deepEqual(buildPcbEnclosureFitOverlayLabels(null), []);
});

test('Stage 2 Studio panel and overlay expose mounting hole shift (+0.25 mm) and lid clash (-4.0 mm) accurately', () => {
  const nominalDoc = loadFitDoc('enclosure-ref-v1.bcad');
  const spec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-nominal.fit.json'), 'utf8'));
  const manifest = parsePcbStepManifest(readFileSync(join(KICAD_FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

  const shiftedPcb = shiftTopInstance(nominalDoc, 'pcb_asm', [0.25, 0, 0]);
  const shiftResult = renderPanel(shiftedPcb, spec, manifest);
  assert.equal(shiftResult.fitReport.fitStatus, 'fail');
  assert.match(shiftResult.html, /FIT FAIL/);
  assert.match(shiftResult.html, /0\/4 aligned/);
  assert.match(shiftResult.html, /Δ 0\.25 mm/);
  const shiftDrawings = buildPcbEnclosureFitOverlayDrawings(shiftResult.fitReport);
  const shiftLabels = buildPcbEnclosureFitOverlayLabels(shiftResult.fitReport);
  assert.ok(shiftDrawings.some(d => d.name === 'fit:holes:fail'));
  assert.equal(shiftLabels.filter(l => l.text.includes('Δ0.25 mm')).length, 4);

  const loweredLid = shiftTopInstance(nominalDoc, 'enc_lid', [0, 0, -4]);
  const lidResult = renderPanel(loweredLid, spec, manifest);
  assert.equal(lidResult.fitReport.fitStatus, 'fail');
  assert.match(lidResult.html, /FIT FAIL/);
  assert.match(lidResult.html, /-1\.1 mm · FAIL/);
  assert.match(lidResult.html, /52\.80 mm³/);
  assert.match(lidResult.html, /1 clash/);
  const lidDrawings = buildPcbEnclosureFitOverlayDrawings(lidResult.fitReport);
  const lidLabels = buildPcbEnclosureFitOverlayLabels(lidResult.fitReport);
  assert.ok(lidDrawings.some(d => d.name === 'fit:lid:overlap:mesh' && d.topology === 'triangles'));
  assert.ok(lidDrawings.some(d => d.name === 'fit:lid:overlap:wire'));
  assert.ok(lidLabels.some(l => l.text.includes('Lid -1.10 mm (52.8 mm³)')));
});

test('Stage 2 Studio panel distinguishes port opening PASS + blocked 2.0 mm plug shoulder, occluded port, and UNTESTED states', () => {
  const nominalDoc = loadFitDoc('enclosure-ref-v1.bcad');
  const manifest = parsePcbStepManifest(readFileSync(join(KICAD_FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

  // 1. Port contrast failure (10x6 mm cutout PASS, 2.0 mm nose -> shoulder overlaps wall by 36 mm³)
  const shortNoseSpec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-short-nose.fit.json'), 'utf8'));
  const shortNose = renderPanel(nominalDoc, shortNoseSpec, manifest);
  assert.equal(shortNose.fitReport.fitStatus, 'fail');
  assert.match(shortNose.html, /Open 10×6 mm/);
  assert.match(shortNose.html, /Cable plug.*2 mm nose/);
  assert.match(shortNose.html, /36\.00 mm³/);
  const plugOverlap = buildPcbEnclosureFitOverlayDrawings(shortNose.fitReport).find(d => d.name === 'fit:plug:J1_USB_C:overlap:mesh');
  assert.ok(plugOverlap && plugOverlap.indices && plugOverlap.indices.length > 0);
  assert.ok(buildPcbEnclosureFitOverlayLabels(shortNose.fitReport).some(l => l.text.includes('Plug -1.00 mm BLOCKED (36.0 mm³)')));

  // 2. Occluded panel opening
  const nominalSpec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-nominal.fit.json'), 'utf8'));
  const occludedDoc = loadFitDoc('enclosure-ref-v1-port-occluded.bcad');
  const occluded = renderPanel(occludedDoc, nominalSpec, manifest);
  assert.equal(occluded.fitReport.fitStatus, 'fail');
  assert.match(occluded.html, /OCCLUDED · FAIL/);
  assert.ok(buildPcbEnclosureFitOverlayLabels(occluded.fitReport).some(l => l.text === 'J1 OCCLUDED'));

  // 3. Omitted cable plug -> UNTESTED · 미검사 (never PASS)
  const noPlugSpec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-no-plug.fit.json'), 'utf8'));
  const noPlug = renderPanel(nominalDoc, noPlugSpec, manifest);
  assert.equal(noPlug.fitReport.fitStatus, 'untested');
  assert.doesNotMatch(noPlug.html, /FIT PASS/);
  assert.match(noPlug.html, /UNTESTED · 미검사/);
  assert.ok(buildPcbEnclosureFitOverlayLabels(noPlug.fitReport).some(l => l.text === 'J1 · Plug UNTESTED'));

  // 4. Missing STEP component U2 -> UNTESTED · 미검사
  const missingU2Doc = loadFitDoc('enclosure-ref-v1-missing-u2.bcad');
  const missingU2 = renderPanel(missingU2Doc, nominalSpec, manifest);
  assert.equal(missingU2.fitReport.fitStatus, 'untested');
  assert.match(missingU2.html, /UNTESTED · 미검사/);
  assert.match(missingU2.html, /pcb-fit-untested-reason.*U2/);
});
