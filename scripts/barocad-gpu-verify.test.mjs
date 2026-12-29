import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildScenePayload,
  buildSectionClipPlane,
  computeNonBackgroundRatio,
  decodePngToRgba,
  hexToRgb,
  materialFinishOption,
  parseCliArgs,
  parseRenderStyle,
  parseViewSpecs,
  parseViewsJson,
  resolveStudioStyle,
  resolveWorkspaceSourceSpec,
} from './barocad-gpu-verify.mjs';
import { DEFAULT_ORTHO_FILL, DEFAULT_PERSP_FILL, dirFromAzEl, orthonormalizeUp, resolveViewFill } from './barocad-gpu-view-specs.mjs';
import {
  attachSmoothRenderBodies,
  bindFinishToBodyTransform,
  formatClearanceInterferenceWarning,
  formatInterferencePairLabel,
  isManifoldOk,
  parseEdgeBevel,
  resolveBodyAccumulatedTransform,
  selectRenderMeshBuffers,
  summarizeClearanceMetrics,
  summarizeDeferredClearance,
  summarizeSkippedBlends,
} from './barocad-gpu-verify-helpers.mjs';
import {
  computeAdaptiveNonBackgroundRatio,
  estimateCornerBackgroundRgb,
} from './barocad-png-decode.mjs';
import { serializeCalloutOverlaySource } from './barocad-callout-overlay.mjs';
import {
  detectMotionSweepParams,
  evaluateMotionFrames,
  parseMotionFrames,
  rewriteBarocadParamValues,
} from './barocad-motion-verify.mjs';
import {
  applyRigidMateSweepsToSource,
  extractLimitedMates,
  resolveMateKinematics,
} from './barocad-motion-mates.mjs';
import { resolveTourStepViewSpec, selectTourSpec } from './barocad-tour-verify.mjs';
import { layoutCalloutLabels } from './barocad-callout-overlay.mjs';
import { buildStudioPreviewMeshes, clipMeshByPlane } from './barocad-cpu-render.mjs';
import {
  KEYFRAME_FRACTIONS,
  buildAssemblyTimelinePayload,
  buildPoseTransformMatrix,
  findFfmpegBinary,
  parseDofAperture,
  parseVideoDuration,
  parseVideoFps,
  unionKnollingBounds,
} from './barocad-assemble-video.mjs';
import { buildViewerRigConfig } from './barocad-gpu-style.mjs';

const SCRIPT_PATH = resolve(fileURLToPath(new URL('./barocad-gpu-verify.mjs', import.meta.url)));

const SIMPLE_MODEL = `
param w = 40 [20..80]
param d = 30 [15..60]
param h = 12 [6..24]
material alloy base="#cbd5e1" metalness=0.88 roughness=0.22
material accent base="#2563eb" metalness=0.14 roughness=0.24 clearcoat=0.4
part base_plate material=alloy:
  box plate size=[w, d, h]
part top_boss material=accent:
  cylinder pin r=6 h=10 at=[0, 0, h/2 + 5]
check w > d
`.trim();

describe('barocad-gpu-verify CLI & CPU fallback', () => {
  it('parses defaults and explicit CLI flags', () => {
    const def = parseCliArgs(['part.barocad']);
    assert.equal(def.input, 'part.barocad');
    assert.deepEqual(def.views, ['iso', 'front', 'right', 'top']);
    assert.equal(def.width, 800);
    assert.equal(def.height, 600);
    assert.equal(def.backend, 'auto');
    assert.equal(def.cpuMode, 'flat');
    assert.equal(def.skipClearance, false);
    assert.equal(def.json, false);

    const custom = parseCliArgs([
      'car.barocad',
      '--out', '/tmp/out',
      '--views', 'iso,top,front,iso',
      '--size', '640x480',
      '--backend', 'cpu',
      '--cpu-mode', 'studio',
      '--skip-clearance',
      '--json',
    ]);
    assert.equal(custom.input, 'car.barocad');
    assert.equal(custom.out, '/tmp/out');
    assert.deepEqual(custom.views, ['iso', 'top', 'front']);
    assert.equal(custom.width, 640);
    assert.equal(custom.height, 480);
    assert.equal(custom.backend, 'cpu');
    assert.equal(custom.cpuMode, 'studio');
    assert.equal(custom.skipClearance, true);
    assert.equal(custom.json, true);

    assert.equal(parseCliArgs(['part.barocad', '--cpu-mode', 'shaded']).cpuMode, 'shaded');
  });

  it('rejects invalid CLI options, sizes, views, and backends', () => {
    assert.throws(() => parseCliArgs([]), /Missing required/);
    assert.throws(() => parseCliArgs(['a.barocad', '--bogus']), /Unknown option/);
    assert.throws(() => parseCliArgs(['a.barocad', '--size', '10x10']), /Invalid --size/);
    assert.throws(() => parseCliArgs(['a.barocad', '--size', 'wide']), /Invalid --size/);
    assert.throws(() => parseCliArgs(['a.barocad', '--views', 'diagonal']), /Unknown view/);
    assert.throws(() => parseCliArgs(['a.barocad', '--backend', 'vulkan']), /Invalid --backend/);
    assert.throws(() => parseCliArgs(['a.barocad', '--cpu-mode', 'raytrace']), /Invalid --cpu-mode/);
    assert.throws(() => parseCliArgs(['a.barocad', '--cpu-mode']), /Missing value for --cpu-mode/);
    assert.throws(() => parseCliArgs(['a.barocad', 'b.barocad']), /extra positional/);
  });

  it('computes hex RGB conversion and non-background pixel ratio accurately', () => {
    assert.deepEqual(hexToRgb('#0f172a'), [15, 23, 42]);
    assert.deepEqual(hexToRgb('#fff'), [255, 255, 255]);
    const rgba = new Uint8ClampedArray([
      255, 255, 255, 255,
      255, 255, 255, 255,
      10, 20, 30, 255,
      250, 250, 250, 255,
    ]);
    assert.equal(computeNonBackgroundRatio(rgba, [255, 255, 255], 8), 0.25);
  });

  it('generates deterministic CPU-fallback 4-view PNGs, contact sheet, and JSON report', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-test-'));
    try {
      const inputPath = join(tmp, 'fixture.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');

      const stdout = execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', outDir, '--views', 'iso,front,right,top', '--size', '320x240', '--backend', 'cpu', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      );

      const report = JSON.parse(stdout.trim());
      assert.equal(report.ok, true, `Expected ok=true, errors=${JSON.stringify(report.errors)}`);
      assert.equal(report.backend, 'cpu-fallback');
      assert.equal(report.bodyCount, 2);
      assert.equal(report.manifoldOk, true);
      assert.equal(typeof report.compileMs, 'number');
      assert.equal(typeof report.renderMs, 'number');
      assert.equal(typeof report.roundTripVolRelErr, 'number');
      assert.ok(report.roundTripVolRelErr < 1e-4, `Expected tight round-trip err, got ${report.roundTripVolRelErr}`);
      assert.equal(report.interferenceCount, 0);
      assert.equal(report.totalInterferenceVolumeMm3, 0);
      assert.equal(report.views.length, 4);
      assert.ok(report.contactSheetPath && existsSync(report.contactSheetPath));

      for (const view of report.views) {
        assert.ok(existsSync(view.path), `Missing view PNG: ${view.path}`);
        assert.ok(view.nonBackgroundRatio > 0.05, `Expected non-blank view ${view.name}, got ${view.nonBackgroundRatio}`);
        const decoded = decodePngToRgba(readFileSync(view.path));
        assert.ok(decoded.width >= 64 && decoded.height >= 64);
      }

      const savedReport = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
      assert.equal(savedReport.ok, true);
      assert.equal(savedReport.backend, 'cpu-fallback');
      assert.equal(savedReport.views.length, 4);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('emits backend="none" on compile failure even with --backend cpu', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-fail-'));
    try {
      const inputPath = join(tmp, 'broken.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, 'box broken size=[10, 10]', 'utf8');
      let stderr = '';
      let stdout = '';
      let exitCode = 0;
      try {
        stdout = execFileSync(
          process.execPath,
          [SCRIPT_PATH, inputPath, '--out', outDir, '--backend', 'cpu', '--json'],
          { encoding: 'utf8', timeout: 60_000 },
        );
      } catch (err) {
        exitCode = err.status ?? 1;
        stdout = String(err.stdout ?? '');
        stderr = String(err.stderr ?? '');
      }
      assert.equal(exitCode, 1, `Expected exit 1 on compile failure, stderr=${stderr}`);
      const report = JSON.parse(stdout.trim());
      assert.equal(report.ok, false);
      assert.equal(report.backend, 'none');
      assert.equal(report.renderMs, 0);
      assert.ok(report.errors.length > 0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails clearly on explicit invalid CHROME or PW_DIR override instead of falling back', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-override-'));
    try {
      const inputPath = join(tmp, 'fixture.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');

      for (const [envKey, envVal, pattern] of [
        ['CHROME', join(tmp, 'missing-chrome'), /Explicit CHROME override not found/],
        ['PW_DIR', join(tmp, 'missing-pw-dir'), /Explicit PW_DIR override/],
      ]) {
        let stderr = '';
        let status = 0;
        try {
          execFileSync(
            process.execPath,
            [SCRIPT_PATH, inputPath, '--out', outDir, '--backend', 'auto', '--json'],
            {
              encoding: 'utf8',
              timeout: 60_000,
              env: { ...process.env, [envKey]: envVal },
            },
          );
        } catch (err) {
          status = err.status ?? 1;
          stderr = String(err.stderr ?? '');
        }
        assert.notEqual(status, 0, `Expected non-zero exit for invalid ${envKey}`);
        assert.match(stderr, pattern);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses and validates --motion, --motion-frames (clamped 2..8), and --motion-view flags', () => {
    const def = parseCliArgs(['part.barocad']);
    assert.equal(def.motion, false);
    assert.equal(def.motionFrames, 4);
    assert.equal(def.motionView, 'iso');

    const m = parseCliArgs(['part.barocad', '--motion', '--motion-frames', '6', '--motion-view', 'front']);
    assert.equal(m.motion, true);
    assert.equal(m.motionFrames, 6);
    assert.equal(m.motionView, 'front');

    assert.equal(parseMotionFrames('1'), 2);
    assert.equal(parseMotionFrames('99'), 8);
    assert.throws(() => parseMotionFrames('0'), /Invalid --motion-frames/);
    assert.throws(() => parseMotionFrames('abc'), /Invalid --motion-frames/);
    assert.throws(() => parseCliArgs(['a.barocad', '--motion-frames', '2.5']), /Invalid --motion-frames/);
    assert.throws(() => parseCliArgs(['a.barocad', '--motion-view', 'diagonal']), /Unknown --motion-view/);
  });

  it('detects articulated params (Tier A/B/C) and rewrites defaults losslessly', () => {
    const heloSrc = [
      'param main_rotor_r = 144 [120..165] label="Main Rotor Radius"',
      'param wing_half_span = 66 [54..78] label="Stub Wing Half Span"',
      'param main_rotor_deg = 38 [-180..180] label="Main Rotor Angle Deg" # blade phase',
      'param gun_pitch = -5 [-20..10] label="M230 Gun Pitch Deg"',
    ].join('\n');
    const sweptA = detectMotionSweepParams(heloSrc, { doc: { mates: [] } });
    assert.deepEqual(sweptA.map((p) => p.name), ['main_rotor_deg', 'gun_pitch']);

    const rewritten = rewriteBarocadParamValues(heloSrc, { main_rotor_deg: -60, gun_pitch: 5.5 });
    assert.match(rewritten, /^param main_rotor_r = 144 \[120\.\.165\] label="Main Rotor Radius"$/m);
    assert.match(rewritten, /^param main_rotor_deg = -60 \[-180\.\.180\] label="Main Rotor Angle Deg" # blade phase$/m);
    assert.match(rewritten, /^param gun_pitch = 5\.5 \[-20\.\.10\] label="M230 Gun Pitch Deg"$/m);

    const mateSrc = [
      'param width = 20 [10..40]',
      'param flap = 0 [0..90]',
      'place door_part as door at=[0, 0, 0] rot=[0, flap, 0]',
      'mate hinge revolute frame door axis=y at=[0, 0, 0] limits=[0, 90]',
    ].join('\n');
    const sweptB = detectMotionSweepParams(mateSrc, { doc: { mates: [{ kind: 'revolute', bodyB: 'door' }] } });
    assert.deepEqual(sweptB.map((p) => p.name), ['flap']);

    const simpleSrc = 'param span = 10 [10..30]\nbox b size=[span, 10, 10]\n';
    const sweptC = detectMotionSweepParams(simpleSrc, { doc: { mates: [] } });
    assert.deepEqual(sweptC.map((p) => p.name), ['span']);

    // Inline units + quoted `#` inside label + trailing comment preservation.
    const unitSrc = [
      'param stroke = 0mm [0mm..40mm] label="Stage #1 Travel" # linear slide',
      'param pivot = 0deg [-90deg..90deg] label="Jaw #2 Angle" # rotary jaw',
      'param width = 20 mm [10 mm..30 mm] label="Frame Width"',
    ].join('\n');
    const sweptUnits = detectMotionSweepParams(unitSrc, { doc: { mates: [] } });
    assert.deepEqual(sweptUnits.map((p) => p.name), ['stroke', 'pivot']);
    assert.deepEqual(sweptUnits.map((p) => [p.min, p.max, p.unit]), [[0, 40, 'mm'], [-90, 90, 'deg']]);
    const unitRewritten = rewriteBarocadParamValues(unitSrc, { stroke: 20, pivot: -45 });
    assert.match(unitRewritten, /^param stroke = 20mm \[0mm\.\.40mm\] label="Stage #1 Travel" # linear slide$/m);
    assert.match(unitRewritten, /^param pivot = -45deg \[-90deg\.\.90deg\] label="Jaw #2 Angle" # rotary jaw$/m);
    assert.match(unitRewritten, /^param width = 20 mm \[10 mm\.\.30 mm\] label="Frame Width"$/m);

    // Tier B without `as <alias>` and matching mate bodyA as well as bodyB.
    const tierBNoAlias = [
      'param width = 20 [10..40]',
      'param swing = 0 [0..60]',
      'place door_leaf at=[0, 0, 0] rot=[0, swing, 0]',
      'mate hinge revolute door_leaf frame axis=y at=[0, 0, 0] limits=[0, 60]',
    ].join('\n');
    assert.deepEqual(
      detectMotionSweepParams(tierBNoAlias, { doc: { mates: [] } }).map((p) => p.name),
      ['swing'],
    );
  });

  it('anchors motion baseline strictly to frame 0 even when frame 0 fails to compile', () => {
    const src = 'param stroke = 0 [0..10]\nbox a size=[10, 10, 10]\n';
    const sweepParams = detectMotionSweepParams(src, { doc: { mates: [] } });
    let callIdx = 0;
    const mockCore = {
      compileBarocad: () => {
        const idx = callIdx++;
        if (idx === 0) return { ok: false, errors: ['Frame 0 failed'] };
        return {
          ok: true,
          doc: { bodies: { a: { name: 'a' }, b: { name: 'b' } } },
          evalResult: { ok: true, bodies: [{ key: 'a', centroid: [0, 0, 0], volume: 100 }, { key: 'b', centroid: [1, 0, 0], volume: 100 }] },
          checks: [],
          kernelErrors: [],
        };
      },
      analyzeBarocadAssemblyClearance: () => ({
        overlappingPairs: [{ bodyA: 'a', bodyB: 'b', interferenceVolumeMm3: 12.5, minClearanceMm: 0 }],
        totalInterferenceVolumeMm3: 12.5,
        minClearanceMm: 0,
      }),
    };
    const res = evaluateMotionFrames(mockCore, src, 'mock.barocad', sweepParams, 2);
    assert.equal(res.frames[0].manifoldOk, false);
    assert.equal(res.frames[0].strokeClean, false);
    assert.equal(res.frames[1].newInterferencePairs.length, 1);
    assert.equal(res.frames[1].newInterferencePairs[0].bodyA, 'a');
    assert.equal(res.frames[1].strokeClean, false);
    assert.equal(res.effectiveCleanStrokeRatio, 0);
  });

  it('runs --motion CPU-fallback sweep and reports new interference pairs + contact sheet', () => {
    const motionModel = `
param slide_pos = 0 [0..60] label="Slider Travel"
material steel base="#94a3b8" metalness=0.8 roughness=0.25
material warn_red base="#dc2626" metalness=0.15 roughness=0.35
part rail_wall material=steel:
  box wall size=[16, 40, 20] at=[30, 0, 10]
part carriage material=warn_red:
  box block size=[14, 14, 14] at=[slide_pos, 0, 10]
`.trim();
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-motion-'));
    try {
      const inputPath = join(tmp, 'slider.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, motionModel, 'utf8');

      const stdout = execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--motion', '--motion-frames', '4', '--motion-view', 'front', '--out', outDir, '--size', '256x192', '--backend', 'cpu', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      );

      const report = JSON.parse(stdout.trim());
      assert.equal(report.ok, true, `Expected ok=true, errors=${JSON.stringify(report.errors)}`);
      assert.ok(report.motion, 'Expected motion telemetry in JSON output');
      assert.equal(report.motion.frameCount, 4);
      assert.equal(report.motion.view, 'front');
      assert.deepEqual(report.motion.sweptParams, ['slide_pos']);
      assert.equal(report.motion.frames.length, 4);
      assert.ok(report.motion.contactSheetPath && existsSync(report.motion.contactSheetPath));

      const sheetDecoded = decodePngToRgba(readFileSync(report.motion.contactSheetPath));
      assert.ok(sheetDecoded.width >= 128 && sheetDecoded.height >= 128);

      // Frame 0 (x=0) clear; Frame 1 (x=20) & Frame 2 (x=40) collide with wall at x=30±8; Frame 3 (x=60) clear!
      assert.equal(report.motion.frames[0].interferenceCount, 0);
      assert.equal(report.motion.frames[0].strokeClean, true);
      assert.ok(report.motion.frames[1].interferenceCount >= 1);
      assert.ok(report.motion.frames[1].newInterferencePairs.length >= 1);
      assert.equal(report.motion.frames[1].strokeClean, false);
      assert.ok(report.motion.frames[2].interferenceCount >= 1);
      assert.equal(report.motion.frames[2].strokeClean, false);
      assert.equal(report.motion.frames[3].interferenceCount, 0);
      assert.equal(report.motion.frames[3].strokeClean, true);
      assert.equal(report.motion.effectiveCleanStrokeRatio, 0.5);

      for (const frame of report.motion.frames) {
        assert.ok(frame.imagePath && existsSync(frame.imagePath), `Missing motion frame PNG: ${frame.imagePath}`);
        assert.ok(frame.nonBackgroundRatio > 0.01, `Blank motion frame ${frame.index}`);
        assert.equal(frame.manifoldOk, true);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports --cpu-mode shaded and --cpu-mode studio (with real material colors) and --motion studio', () => {
    const colorModel = `
param slide_pos = 0 [0..50] label="Carriage Slide"
material crimson base="#dc2626" metalness=0.12 roughness=0.32
material cobalt base="#2563eb" metalness=0.15 roughness=0.28
part base_block material=crimson:
  box base size=[40, 30, 14] at=[0, 0, 7]
part upper_block material=cobalt:
  box slider size=[18, 18, 16] at=[slide_pos, 0, 22]
`.trim();
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-cpu-modes-'));
    try {
      const inputPath = join(tmp, 'colored.barocad');
      writeFileSync(inputPath, colorModel, 'utf8');

      // 1. shaded mode: reports cpuMode='shaded' and renders non-blank views with normal-shaded gray variation.
      const shadedOut = join(tmp, 'shaded');
      const shadedReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', shadedOut, '--views', 'iso,front,right,top', '--size', '256x192', '--backend', 'cpu', '--cpu-mode', 'shaded', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(shadedReport.ok, true, JSON.stringify(shadedReport.errors));
      assert.equal(shadedReport.backend, 'cpu-fallback');
      assert.equal(shadedReport.cpuMode, 'shaded');
      assert.ok(shadedReport.contactSheetPath && existsSync(shadedReport.contactSheetPath));
      const isoShaded = decodePngToRgba(readFileSync(shadedReport.views[0].path));
      const shadeLevels = new Set();
      for (let i = 0; i < isoShaded.rgba.length; i += 4) {
        const r = isoShaded.rgba[i];
        const g = isoShaded.rgba[i + 1];
        const b = isoShaded.rgba[i + 2];
        if (r < 245 && Math.abs(r - g) <= 2 && Math.abs(g - b) <= 2) shadeLevels.add(r);
      }
      assert.ok(shadeLevels.size >= 3, `Expected multiple normal-shaded gray levels, got ${shadeLevels.size}`);

      // 2. studio mode: renders real .barocad crimson & cobalt colors (non-grayscale pixels!) + contact sheet.
      const studioOut = join(tmp, 'studio');
      const studioReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', studioOut, '--views', 'iso,front,right,top', '--size', '256x192', '--backend', 'cpu', '--cpu-mode', 'studio', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(studioReport.ok, true, JSON.stringify(studioReport.errors));
      assert.equal(studioReport.backend, 'cpu-fallback');
      assert.equal(studioReport.cpuMode, 'studio');
      assert.ok(studioReport.contactSheetPath && existsSync(studioReport.contactSheetPath));
      for (const view of studioReport.views) {
        assert.ok(existsSync(view.path), `Missing studio view PNG: ${view.path}`);
        assert.ok(view.nonBackgroundRatio > 0.05, `Blank studio view ${view.name}: ${view.nonBackgroundRatio}`);
      }
      const isoStudio = decodePngToRgba(readFileSync(studioReport.views[0].path));
      let crimsonPx = 0;
      let cobaltPx = 0;
      for (let i = 0; i < isoStudio.rgba.length; i += 4) {
        const r = isoStudio.rgba[i];
        const g = isoStudio.rgba[i + 1];
        const b = isoStudio.rgba[i + 2];
        if (r > g + 35 && r > b + 35) crimsonPx++;
        if (b > r + 35 && b > g + 15) cobaltPx++;
      }
      assert.ok(crimsonPx > 100, `Expected crimson material pixels in studio ISO render, got ${crimsonPx}`);
      assert.ok(cobaltPx > 100, `Expected cobalt material pixels in studio ISO render, got ${cobaltPx}`);

      // Confirm contact-sheet view label badges render bright uppercase glyphs (ISO & FRONT, not blank boxes).
      const sheetStudio = decodePngToRgba(readFileSync(studioReport.contactSheetPath));
      const countBrightInRect = (x0, y0, w, h) => {
        let count = 0;
        for (let y = y0; y < Math.min(sheetStudio.height, y0 + h); y++) {
          for (let x = x0; x < Math.min(sheetStudio.width, x0 + w); x++) {
            const o = (y * sheetStudio.width + x) * 4;
            if (sheetStudio.rgba[o] >= 220 && sheetStudio.rgba[o + 1] >= 220 && sheetStudio.rgba[o + 2] >= 220) count++;
          }
        }
        return count;
      };
      const isoBadgeGlyphPx = countBrightInRect(12, 12, 60, 26);
      const frontBadgeGlyphPx = countBrightInRect(256 + 12, 12, 90, 26);
      assert.ok(isoBadgeGlyphPx > 40, `Expected legible ISO label glyph pixels, got ${isoBadgeGlyphPx}`);
      assert.ok(frontBadgeGlyphPx > 60, `Expected legible FRONT label glyph pixels, got ${frontBadgeGlyphPx}`);

      // 3. --motion --backend cpu --cpu-mode studio produces colored motion contact sheet.
      const motionOut = join(tmp, 'motion-studio');
      const motionReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--motion', '--motion-frames', '3', '--motion-view', 'iso', '--out', motionOut, '--size', '192x144', '--backend', 'cpu', '--cpu-mode', 'studio', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(motionReport.ok, true, JSON.stringify(motionReport.errors));
      assert.equal(motionReport.cpuMode, 'studio');
      assert.ok(motionReport.motion?.contactSheetPath && existsSync(motionReport.motion.contactSheetPath));
      const mSheet = decodePngToRgba(readFileSync(motionReport.motion.contactSheetPath));
      let mCrimsonPx = 0;
      let mCobaltPx = 0;
      for (let i = 0; i < mSheet.rgba.length; i += 4) {
        const r = mSheet.rgba[i];
        const g = mSheet.rgba[i + 1];
        const b = mSheet.rgba[i + 2];
        if (r > g + 35 && r > b + 35) mCrimsonPx++;
        if (b > r + 35 && b > g + 15) mCobaltPx++;
      }
      assert.ok(mCrimsonPx > 100 && mCobaltPx > 100, `Expected colored pixels in motion studio sheet (red=${mCrimsonPx}, blue=${mCobaltPx})`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses and validates --render-style cad|product and exposes renderStyle in JSON report', () => {
    assert.equal(parseCliArgs(['part.barocad']).renderStyle, 'cad');
    assert.equal(parseCliArgs(['part.barocad', '--render-style', 'product']).renderStyle, 'product');
    assert.equal(parseCliArgs(['part.barocad', '--render-style', 'CAD']).renderStyle, 'cad');
    assert.throws(() => parseRenderStyle('toon'), /Invalid --render-style/);
    assert.throws(() => parseCliArgs(['part.barocad', '--render-style']), /Missing value for --render-style/);
    assert.throws(() => parseCliArgs(['part.barocad', '--render-style', 'raytrace']), /Invalid --render-style/);

    const cadStyle = resolveStudioStyle({ look: 'dark-rim' }, 'cad');
    assert.equal(cadStyle.renderStyle, 'cad');
    assert.equal(cadStyle.edgeOverlay, true);
    assert.equal(cadStyle.groundShadow, false);

    const productStyle = resolveStudioStyle({ look: 'dark-rim', background: '#111111' }, 'product');
    assert.equal(productStyle.renderStyle, 'product');
    assert.equal(productStyle.background, '#ECEFF3');
    assert.equal(productStyle.edgeOverlay, false);
    assert.equal(productStyle.groundShadow, true);

    const warmStyle = resolveStudioStyle({ look: 'dark-rim', background: '#111111' }, 'studio-warm');
    assert.equal(warmStyle.renderStyle, 'studio-warm');
    assert.equal(warmStyle.isStudio, true);
    assert.equal(warmStyle.background, '#F4F3EF');
    assert.equal(warmStyle.envPreset, 'studio-warm');
    assert.equal(warmStyle.edgeOverlay, false);
    assert.equal(warmStyle.groundShadow, true);
    const warmRig = buildViewerRigConfig(warmStyle);
    assert.equal(warmRig.environment.renderStyle, 'studio-warm');
    assert.equal(warmRig.environment.toneMapping, 'agx');

    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-style-'));
    try {
      const inputPath = join(tmp, 'fixture.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');
      const stdout = execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', outDir, '--views', 'iso', '--size', '128x96', '--backend', 'cpu', '--render-style', 'product', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      );
      const report = JSON.parse(stdout.trim());
      assert.equal(report.ok, true);
      assert.equal(report.renderStyle, 'product');
      const saved = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
      assert.equal(saved.renderStyle, 'product');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolves exact and wildcard ./* workspace exports and blocks path traversal (#5710)', () => {
    const viewsPath = resolveWorkspaceSourceSpec('@barocss/cad-model/chat/views');
    const reviewPath = resolveWorkspaceSourceSpec('@barocss/cad-model/chat/localVlmVisualReview');
    assert.ok(viewsPath && viewsPath.endsWith('packages/barocss-cad-model/src/chat/views.ts'), `unexpected viewsPath: ${viewsPath}`);
    assert.ok(reviewPath && reviewPath.endsWith('packages/barocss-cad-model/src/chat/localVlmVisualReview.ts'), `unexpected reviewPath: ${reviewPath}`);
    assert.ok(existsSync(viewsPath) && existsSync(reviewPath));

    // Exact export remains prioritized
    const docPath = resolveWorkspaceSourceSpec('@barocss/cad-model/doc');
    assert.ok(docPath && docPath.endsWith('packages/barocss-cad-model/src/doc.ts'));

    // More specific wildcard (.json) takes precedence over catch-all (./*)
    const tmpPkg = mkdtempSync(join(tmpdir(), 'barocad-wc-'));
    try {
      mkdirSync(join(tmpPkg, 'src'), { recursive: true });
      const jsonFile = join(tmpPkg, 'src/cfg.json');
      const tsFile = join(tmpPkg, 'src/cfg.json.ts');
      const nestedIndex = join(tmpPkg, 'src/sub/index.ts');
      mkdirSync(join(tmpPkg, 'src/sub'), { recursive: true });
      writeFileSync(jsonFile, '{}');
      writeFileSync(tsFile, 'export {};');
      writeFileSync(nestedIndex, 'export {};');
      const syntheticMap = {
        exact: new Map([['@barocss/fake/exact', tsFile]]),
        wildcards: [
          { prefix: '@barocss/fake/', suffix: '.json', pkgDir: tmpPkg, targetPrefix: './src/', targetSuffix: '.json' },
          { prefix: '@barocss/fake/', suffix: '', pkgDir: tmpPkg, targetPrefix: './src/', targetSuffix: '.ts' },
          { prefix: '@barocss/fake-noext/', suffix: '', pkgDir: tmpPkg, targetPrefix: './src/', targetSuffix: '' },
        ],
      };
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake/exact', syntheticMap), tsFile);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake/cfg.json', syntheticMap), jsonFile);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake-noext/sub', syntheticMap), nestedIndex);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake/../src/cfg.json', syntheticMap), null);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake/..', syntheticMap), null);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake//cfg.json', syntheticMap), null);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake/a\\..\\cfg.json', syntheticMap), null);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/fake/cfg\0.json', syntheticMap), null);
      assert.equal(resolveWorkspaceSourceSpec('@barocss/cad-model/../../package', undefined), null);
    } finally {
      rmSync(tmpPkg, { recursive: true, force: true });
    }
  });

  it('routes procedural surfaceFinish presets and legacy G15a finish kinds without crashing', () => {
    const proc = ['none', 'carbon_weave', 'brushed_metal', 'cast_grain', 'knurled', 'leather_grain', 'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain'];
    assert.deepEqual(materialFinishOption(undefined, proc), {});
    assert.deepEqual(materialFinishOption('none', proc), {});
    for (const kind of ['carbon_weave', 'brushed_metal', 'cast_grain', 'knurled', 'leather_grain', 'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain']) {
      assert.deepEqual(materialFinishOption(kind, proc), { surfaceFinish: kind });
    }
    for (const kind of ['cast', 'sand-cast', 'machined', 'turned', 'brushed', 'blasted']) {
      assert.deepEqual(materialFinishOption(kind, proc), { finish: { kind } });
    }
    assert.deepEqual(
      materialFinishOption({ kind: 'machined', scale: 0.4, strength: 0.6 }, proc),
      { finish: { kind: 'machined', scale: 0.4, strength: 0.6 } },
    );
    assert.deepEqual(
      materialFinishOption({ kind: 'carbon_weave', scale: 14, strength: 0.85 }, proc),
      { finish: { kind: 'carbon_weave', scale: 14, strength: 0.85 } },
    );
    const dummyBody = [{ key: 'b1', mesh: { positions: [0, 0, 0], indices: [0] } }];
    const payloadFromDoc = buildScenePayload({
      render: { bodyAppearances: { b1: { color: '#232830', finish: 'carbon_weave', finishScale: 14, finishStrength: 0.85 } } },
      doc: { bodies: { b1: { name: 'panel' } }, render: { appearances: { b1: { color: '#232830', finish: { kind: 'carbon_weave', scale: 14, strength: 0.85 } } } } },
    }, dummyBody, 'product');
    assert.deepEqual(payloadFromDoc.bodies[0].finish, { kind: 'carbon_weave', scale: 14, strength: 0.85 });
    const payloadFromApp = buildScenePayload({
      render: { bodyAppearances: { b1: { color: '#232830', finish: 'carbon_weave', finishScale: 14, finishStrength: 0.85 } } },
      doc: { bodies: { b1: { name: 'panel' } } },
    }, dummyBody, 'product');
    assert.deepEqual(payloadFromApp.bodies[0].finish, { kind: 'carbon_weave', scale: 14, strength: 0.85 });
    const payloadEm = buildScenePayload({
      render: { bodyAppearances: { b1: { color: '#222222' } } },
      doc: { bodies: { b1: { name: 'filament' } }, render: { materials: { 'barocad:emissive:b1': '#ff8c2a' } } },
    }, dummyBody, 'studio-warm');
    assert.equal(payloadEm.bodies[0].emissiveColor, '#ff8c2a');
    assert.equal(payloadEm.bodies[0].emissive, 4.5);
    const payloadEmCad = buildScenePayload({
      render: { bodyAppearances: { b1: { color: '#222222', emissive: '#ffaa44' } } },
      doc: { bodies: { b1: { name: 'meter' } } },
    }, dummyBody, 'cad');
    assert.equal(payloadEmCad.bodies[0].emissiveColor, '#ffaa44');
    assert.equal(payloadEmCad.bodies[0].emissive, 2.5);
    const payloadEmExplicit = buildScenePayload({
      render: { bodyAppearances: { b1: { color: '#222222', emissive: '#ffaa44' } } },
      doc: { bodies: { b1: { name: 'vu' } }, render: { materials: { 'barocad:emissive:b1': '#ffaa44', 'barocad:emissiveStrength:b1': '0.35' } } },
    }, dummyBody, 'studio-warm');
    assert.equal(payloadEmExplicit.bodies[0].emissiveColor, '#ffaa44');
    assert.equal(payloadEmExplicit.bodies[0].emissive, 0.35);
    const payloadEmZero = buildScenePayload({
      render: { bodyAppearances: { b1: { color: '#222222', emissive: '#ffaa44' } } },
      doc: { bodies: { b1: { name: 'off' } }, render: { materials: { 'barocad:emissive:b1': '#ffaa44', 'barocad:emissiveStrength:b1': '0' } } },
    }, dummyBody, 'studio-warm');
    assert.equal(payloadEmZero.bodies[0].emissive, 0);
  });

  it('emits evalMs, roundTripMs, clearanceMs and wraps thrown errors into JSON report under --json', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-json-err-'));
    try {
      const inputPath = join(tmp, 'ok.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');
      const okRaw = execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', outDir, '--views', 'iso', '--size', '128x96', '--backend', 'cpu', '--json'],
        { encoding: 'utf8' },
      );
      const okReport = JSON.parse(okRaw);
      assert.equal(okReport.ok, true);
      assert.equal(typeof okReport.evalMs, 'number');
      assert.equal(typeof okReport.roundTripMs, 'number');
      assert.equal(typeof okReport.clearanceMs, 'number');
      assert.ok(okReport.roundTripMs >= 0 && okReport.clearanceMs >= 0 && okReport.evalMs >= 0);

      // Missing file under --json must return valid JSON error report (no raw stack trace on stdout)
      const missingPath = join(tmp, 'does_not_exist.barocad');
      let errStdout = '';
      let exitCode = 0;
      try {
        execFileSync(process.execPath, [SCRIPT_PATH, missingPath, '--backend', 'cpu', '--json'], { encoding: 'utf8' });
      } catch (e) {
        exitCode = e.status ?? 1;
        errStdout = String(e.stdout ?? '');
      }
      assert.equal(exitCode, 1);
      const errReport = JSON.parse(errStdout);
      assert.equal(errReport.ok, false);
      assert.ok(Array.isArray(errReport.errors) && errReport.errors.length >= 1);
      assert.equal(typeof errReport.roundTripMs, 'number');
      assert.equal(typeof errReport.clearanceMs, 'number');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('skips pairwise motion clearance under --skip-clearance and auto-skips on >400-body assemblies', async () => {
    const { evaluateMotionFrames } = await import('./barocad-motion-verify.mjs');
    let clearanceCalls = 0;
    const makeCore = (bodyCount) => ({
      compileBarocad: () => ({
        ok: true,
        doc: { bodies: Object.fromEntries(Array.from({ length: bodyCount }, (_, i) => [`b${i}`, { name: `p${i}` }])) },
        evalResult: {
          ok: true,
          bodies: Array.from({ length: bodyCount }, (_, i) => ({
            key: `b${i}`,
            centroid: [i * 10, 0, 0],
            volume: 100,
            mesh: { positions: new Float32Array([i * 10, 0, 0, i * 10 + 1, 1, 1]), indices: new Uint32Array([0, 1, 0]) },
          })),
        },
        errors: [],
        warnings: [],
      }),
      verifyBarocadScript: () => ({ ok: true, errors: [] }),
      analyzeBarocadAssemblyClearance: () => {
        clearanceCalls++;
        return { overlappingPairs: [], totalInterferenceVolumeMm3: 0, minClearanceMm: null };
      },
      evaluateDoc: () => ({ ok: true, bodies: [] }),
    });

    const explicitSkip = evaluateMotionFrames(makeCore(2), SIMPLE_MODEL, 'small.barocad', [], 2, { skipClearance: true });
    assert.equal(clearanceCalls, 0);
    assert.ok(explicitSkip.warnings.some((w) => w.includes('--skip-clearance')));

    const mediumRuns = evaluateMotionFrames(makeCore(120), SIMPLE_MODEL, 'medium.barocad', [], 2);
    // Identical static frames memoize clearance once (#5807) rather than recomputing per frame.
    assert.equal(clearanceCalls, 1);
    assert.equal(mediumRuns.warnings.length, 0);

    clearanceCalls = 0;
    const largeAutoSkip = evaluateMotionFrames(makeCore(405), SIMPLE_MODEL, 'large.barocad', [], 2);
    assert.equal(clearanceCalls, 0);
    assert.ok(largeAutoSkip.warnings.some((w) => w.includes('405 bodies > 400')));

    const smallNormal = evaluateMotionFrames(makeCore(2), SIMPLE_MODEL, 'small.barocad', [], 2);
    assert.equal(clearanceCalls, 1);
    assert.equal(smallNormal.warnings.length, 0);
  });

  it('promotes compiled.kernelErrors (e.g. missing bodies) to report.errors with ok:false even when verifyBarocadScript succeeds (#5732)', async () => {
    const { verifyAndRenderBarocad } = await import('./barocad-gpu-verify.mjs');
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-kerr-'));
    try {
      const inputPath = join(tmp, 'missing-bodies.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, 'box a size=[10, 10, 10]\n', 'utf8');
      const missingMsg = 'Expected 1036 solid bodies but B-Rep kernel produced 989 (47 missing).';
      const mockCore = {
        compileBarocad: () => ({
          ok: true,
          doc: { nodes: [], bodies: { b0: { name: 'a' } }, outputs: {} },
          evalResult: {
            ok: true,
            bodies: [],
          },
          errors: [],
          kernelErrors: [missingMsg],
          warnings: [missingMsg],
        }),
        verifyBarocadScript: () => ({
          ok: true,
          errors: [],
          roundTripVolRelErr: 1e-9,
          checksPassed: 0,
          checksTotal: 0,
        }),
        evaluateDoc: () => ({ ok: true, bodies: [] }),
        analyzeBarocadAssemblyClearance: () => ({ overlappingPairs: [], totalInterferenceVolumeMm3: 0, minClearanceMm: null }),
      };
      const report = await verifyAndRenderBarocad({
        input: inputPath,
        out: outDir,
        backend: 'cpu',
        width: 256,
        height: 192,
        views: ['iso'],
        skipClearance: true,
        core: mockCore,
      });
      assert.equal(report.ok, false);
      assert.ok(report.errors.includes(missingMsg), `expected missingMsg in report.errors, got: ${JSON.stringify(report.errors)}`);
      const persisted = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
      assert.equal(persisted.ok, false);
      assert.ok(persisted.errors.includes(missingMsg));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('barocad-assemble-video CLI & timeline helpers', () => {
  it('parses --assemble-video, --video-fps, --video-duration, and --dof-aperture with strict bounds', () => {
    const parsed = parseCliArgs([
      'model.barocad',
      '--assemble-video', '/tmp/out/anim.mp4',
      '--video-fps', '30',
      '--video-duration', '4.5',
      '--dof-aperture', '0.18',
      '--size', '720x720',
      '--render-style', 'product',
      '--skip-clearance',
      '--json',
    ]);
    assert.equal(parsed.assembleVideo, '/tmp/out/anim.mp4');
    assert.equal(parsed.videoFps, 30);
    assert.equal(parsed.videoDuration, 4.5);
    assert.equal(parsed.dofAperture, 0.18);
    assert.equal(parsed.width, 720);
    assert.equal(parsed.height, 720);
    assert.equal(parsed.renderStyle, 'product');
    assert.equal(parsed.skipClearance, true);

    assert.throws(() => parseVideoFps('0'), /Invalid --video-fps/);
    assert.throws(() => parseVideoFps('61'), /Invalid --video-fps/);
    assert.throws(() => parseVideoFps('24.5'), /Invalid --video-fps/);
    assert.throws(() => parseVideoDuration('0.1'), /Invalid --video-duration/);
    assert.throws(() => parseVideoDuration('61'), /Invalid --video-duration/);
    assert.throws(() => parseDofAperture('-0.01'), /Invalid --dof-aperture/);
    assert.throws(() => parseDofAperture('2.5'), /Invalid --dof-aperture/);
    assert.throws(() => parseDofAperture('NaN'), /Invalid --dof-aperture/);
    assert.throws(() => parseDofAperture(''), /Invalid --dof-aperture/);
    assert.throws(() => parseDofAperture('   '), /Invalid --dof-aperture/);
    assert.throws(() => parseCliArgs(['model.barocad', '--assemble-video', '/tmp/a.mp4', '--backend', 'cpu']), /requires WebGPU/);
    assert.throws(() => parseCliArgs(['model.barocad', '--assemble-video']), /Missing value for --assemble-video/);
    assert.throws(() => parseCliArgs(['model.barocad', '--video-fps']), /Missing value for --video-fps/);
    assert.throws(() => parseCliArgs(['model.barocad', '--video-duration']), /Missing value for --video-duration/);
    assert.throws(() => parseCliArgs(['model.barocad', '--dof-aperture']), /Missing value for --dof-aperture/);

    const prevFfmpeg = process.env.FFMPEG;
    try {
      process.env.FFMPEG = '/tmp/nonexistent-ffmpeg-binary-check';
      assert.throws(() => findFfmpegBinary(), /Explicit FFMPEG override is missing or not a file/);
      process.env.FFMPEG = '/tmp';
      assert.throws(() => findFfmpegBinary(), /Explicit FFMPEG override is missing or not a file/);
    } finally {
      if (prevFfmpeg === undefined) delete process.env.FFMPEG;
      else process.env.FFMPEG = prevFfmpeg;
    }
  });

  it('builds exact identity and pivoted extrinsic Euler XYZ rigid transforms', () => {
    const idMat = buildPoseTransformMatrix([10, 20, 30], [0, 0, 0], [0, 0, 0]);
    const expId = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let i = 0; i < 16; i++) assert.ok(Math.abs(idMat[i] - expId[i]) < 1e-12, `id[${i}]=${idMat[i]}`);

    // Rotate point (15, 20, 30) around center (10, 20, 30) by +90° Z -> (10, 25, 30), then translate (+5, -3, +2) -> (15, 22, 32)
    const m = buildPoseTransformMatrix([10, 20, 30], [5, -3, 2], [0, 0, 90]);
    const px = 15, py = 20, pz = 30;
    const x = m[0] * px + m[4] * py + m[8] * pz + m[12];
    const y = m[1] * px + m[5] * py + m[9] * pz + m[13];
    const z = m[2] * px + m[6] * py + m[10] * pz + m[14];
    assert.ok(Math.abs(x - 15) < 1e-9 && Math.abs(y - 22) < 1e-9 && Math.abs(z - 32) < 1e-9, `got (${x},${y},${z})`);

    const u = unionKnollingBounds({ min: [-50, -10, 2], max: [50, 20, 40] }, { min: [-20, -30, 5], max: [30, 60, 80] }, 0);
    assert.deepEqual(u, { min: [-50, -30, 0], max: [50, 60, 80] });
  });

  it('wires assembly sequence pose, camera, dynamic DoF focusDistance, and 4 keyframe indices', () => {
    const calls = { layout: 0, seq: 0, pose: 0, cam: 0 };
    const bodies = [
      { key: 'b0', volume: 1000, mesh: { bounds: { min: [0, 0, 0], max: [10, 10, 10] } } },
      { key: 'b1', volume: 200, mesh: { bounds: { min: [20, 0, 0], max: [26, 6, 4] } } },
    ];
    const compiled = {
      doc: { bodies: { b0: { name: 'gb_inst.base' }, b1: { name: 'gb_inst.bolt' } } },
      mates: [{ id: 'sun_spin', kind: 'revolute', partA: 'gb_inst.base', partB: 'gb_inst.bolt', axis: 'y' }],
      render: { bodyAppearances: {} },
    };
    let capturedMates;
    const mockCore = {
      computeKnollingLayout(inBodies) {
        calls.layout++;
        assert.equal(inBodies.length, 2);
        assert.equal(inBodies[0].subassemblyId, 'gb_inst');
        assert.equal(inBodies[1].subassemblyId, 'gb_inst');
        return {
          floorZ: 0,
          bounds: { min: [-20, -10, 0], max: [40, 10, 10] },
          assembledBounds: { min: [0, 0, 0], max: [26, 10, 10] },
        };
      },
      computeAssemblySequence(_b, layout, opts) {
        calls.seq++;
        capturedMates = opts?.mates;
        return {
          assembleEndT: 0.78,
          motionMode: 'linear-insert',
          floorZ: layout.floorZ,
          layoutBounds: layout.bounds,
          assembledBounds: layout.assembledBounds,
          steps: [
            { order: 0, key: 'b0', name: 'gb_inst.base', stage: 'core', waveDepth: 0, parentIds: [], insertionAxis: [0, 0, 1], screwTurns: 0 },
            { order: 1, key: 'b1', name: 'gb_inst.bolt', stage: 'fastener', waveDepth: 1, parentIds: ['b0'], insertionAxis: [0, 1, 0], screwTurns: 1.5 },
          ],
          byKey: new Map([
            ['b0', { key: 'b0', assembledCenter: [5, 5, 5] }],
            ['b1', { key: 'b1', assembledCenter: [23, 3, 2] }],
          ]),
        };
      },
      evaluateAssemblyPoseAt(_seq, t) {
        calls.pose++;
        return [
          { key: 'b0', translation: [0, 0, (1 - t) * 10], rotationDeg: [0, 0, 0], progress: t },
          { key: 'b1', translation: [(1 - t) * 20, 0, (1 - t) * 5], rotationDeg: [0, (1 - t) * 90, 0], progress: t },
        ];
      },
      evaluateAssemblyCameraAt(_seq, t) {
        calls.cam++;
        return { eye: [100 * t, -100, 50], target: [0, 0, 50], up: [0, 0, 1], phase: t < 0.78 ? 'assemble' : 'orbit' };
      },
    };
    const tl = buildAssemblyTimelinePayload(mockCore, compiled, bodies, { fps: 10, durationSec: 2 });
    assert.equal(calls.layout, 1);
    assert.equal(calls.seq, 1);
    assert.deepEqual(capturedMates, [{ bodyA: 'gb_inst.base', bodyB: 'gb_inst.bolt', kind: 'revolute', axis: [0, 1, 0] }]);
    assert.equal(tl.stageSummary?.motionMode, 'linear-insert');
    assert.equal(tl.stageSummary?.maxWaveDepth, 1);
    assert.equal(tl.stageSummary?.threadedFastenerCount, 1);
    assert.deepEqual(tl.stageSummary?.stageCounts, { core: 1, fastener: 1 });
    assert.equal(tl.totalFrames, 20);
    assert.equal(calls.pose, 20);
    assert.equal(calls.cam, 20);
    assert.deepEqual(
      tl.keyframeIndices,
      KEYFRAME_FRACTIONS.map((f) => Math.round(f * 19)),
    );
    assert.equal(tl.frames[0].focusDistance, Math.hypot(0, -100, 0));
    assert.equal(tl.frames[19].focusDistance, Math.hypot(100, -100, 0));
    assert.deepEqual(tl.frames[0].poses[1], [20, 0, 5, 0, 90, 0]);
    assert.deepEqual(tl.frames[19].poses[1], [0, 0, 0, 0, 0, 0]);
  });

  it('emits machine-readable diagnostics with remediation hints under --json on typos and oversized fillets', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-diags-'));
    try {
      const typoPath = join(tmp, 'typo.barocad');
      writeFileSync(typoPath, 'box b size=[10,10,10] materal=steel\n', 'utf8');
      let typoStdout = '';
      try {
        execFileSync(process.execPath, [SCRIPT_PATH, typoPath, '--out', join(tmp, 'out-typo'), '--backend', 'cpu', '--json'], { encoding: 'utf8' });
      } catch (err) {
        typoStdout = String(err.stdout ?? '');
      }
      const typoReport = JSON.parse(typoStdout.trim());
      assert.equal(typoReport.ok, false);
      assert.equal(typoReport.diagnostics?.[0]?.kind, 'unknown_parameter');
      assert.equal(typoReport.diagnostics?.[0]?.remediation?.action, 'replace_parameter');
      assert.equal(typoReport.diagnostics?.[0]?.remediation?.suggestedParameter, 'material');

      const filletPath = join(tmp, 'fillet.barocad');
      writeFileSync(filletPath, 'box b size=[10,10,10]\nfillet b r=8\n', 'utf8');
      const filletOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, filletPath, '--out', join(tmp, 'out-fillet'), '--views', 'iso', '--size', '128x96', '--backend', 'cpu', '--json'],
        { encoding: 'utf8' },
      );
      const filletReport = JSON.parse(filletOut.trim());
      assert.ok(Array.isArray(filletReport.diagnostics));
      const fd = filletReport.diagnostics.find((d) => d.kind === 'geometry_refused');
      assert.ok(fd, `expected geometry_refused diagnostic, got ${JSON.stringify(filletReport.diagnostics)}`);
      assert.equal(fd.remediation?.action, 'adjust_value');
      assert.equal(fd.remediation?.suggestedValue, 4.5);

      const multiPath = join(tmp, 'multi-err.barocad');
      writeFileSync(multiPath, 'box a size=[10,10,10] bogus1=1\nbox b size=[10,10,10] bogus2=2\n', 'utf8');
      let multiStdout = '';
      try {
        execFileSync(process.execPath, [SCRIPT_PATH, multiPath, '--out', join(tmp, 'out-multi'), '--backend', 'cpu', '--json'], { encoding: 'utf8' });
      } catch (err) {
        multiStdout = String(err.stdout ?? '');
      }
      const multiReport = JSON.parse(multiStdout.trim());
      assert.equal(multiReport.ok, false);
      assert.equal(multiReport.diagnostics?.length, 2);
      assert.deepEqual(multiReport.diagnostics.map((d) => d.remediation?.parameter), ['bogus1', 'bogus2']);

      const skipPath = join(tmp, 'skip-info.barocad');
      writeFileSync(skipPath, 'box a size=[10,10,10]\nbox b size=[10,10,10] at=[30,0,0]\n', 'utf8');
      const skipOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, skipPath, '--out', join(tmp, 'out-skip'), '--views', 'iso', '--size', '128x96', '--backend', 'cpu', '--skip-clearance', '--json'],
        { encoding: 'utf8' },
      );
      const skipReport = JSON.parse(skipOut.trim());
      assert.equal(skipReport.ok, true);
      assert.equal(skipReport.diagnostics?.filter((d) => d.kind === 'syntax_error').length, 0);
      const infoDiag = skipReport.diagnostics?.find((d) => /clearance skipped/i.test(d.message));
      assert.ok(infoDiag, `expected info diagnostic, got ${JSON.stringify(skipReport.diagnostics)}`);
      assert.equal(infoDiag.kind, 'info');
      assert.equal(infoDiag.severity, 'info');
      assert.equal(infoDiag.remediation, undefined);

      const clampPath = join(tmp, 'pipe-clamp.barocad');
      writeFileSync(clampPath, 'pipe jb_conduit_1 path=[[0,0,0],[12,0,0],[12,12,0]] r=1.5 bend_r=15\n', 'utf8');
      const clampOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, clampPath, '--out', join(tmp, 'out-clamp'), '--views', 'iso', '--size', '128x96', '--backend', 'cpu', '--skip-clearance', '--json'],
        { encoding: 'utf8' },
      );
      const clampReport = JSON.parse(clampOut.trim());
      assert.equal(clampReport.ok, true);
      assert.equal(clampReport.diagnostics?.filter((d) => d.kind === 'syntax_error').length, 0);
      const clampDiag = clampReport.diagnostics?.find((d) => d.kind === 'geometry_clamped');
      assert.ok(clampDiag, `expected geometry_clamped diagnostic, got ${JSON.stringify(clampReport.diagnostics)}`);
      assert.equal(clampDiag.severity, 'warning');
      assert.equal(clampDiag.remediation?.action, 'adjust_value');
      assert.equal(clampDiag.remediation?.parameter, 'bend_r');

      const overlapPath = join(tmp, 'overlap.barocad');
      writeFileSync(overlapPath, 'box a size=[10,10,10]\nbox b size=[10,10,10] at=[5,0,0]\n', 'utf8');
      const overlapOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, overlapPath, '--out', join(tmp, 'out-overlap'), '--views', 'iso', '--size', '128x96', '--backend', 'cpu', '--json'],
        { encoding: 'utf8' },
      );
      const overlapReport = JSON.parse(overlapOut.trim());
      assert.equal(overlapReport.ok, true);
      assert.equal(overlapReport.diagnostics?.filter((d) => d.kind === 'syntax_error').length, 0);
      const overlapDiag = overlapReport.diagnostics?.find((d) => d.kind === 'interference_detected');
      assert.ok(overlapDiag, `expected interference_detected diagnostic, got ${JSON.stringify(overlapReport.diagnostics)}`);
      assert.equal(overlapDiag.severity, 'warning');
      assert.equal(overlapDiag.remediation?.action, 'adjust_value');
      assert.match(overlapDiag.message, /\ba <-> b \(/);
      assert.match(overlapDiag.remediation?.hint ?? '', /\ba <-> b \(/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses --path-trace, --pt-samples, --ao-strength, --no-ao, configures AgX+GTAO, and forwards optical glass fields', () => {
    const def = parseCliArgs(['cam.barocad']);
    assert.equal(def.pathTrace, false);
    assert.equal(def.ptSamples, 32);
    assert.equal(def.aoStrength, undefined);

    const pt = parseCliArgs(['cam.barocad', '--path-trace', '--pt-samples', '64', '--render-style', 'product', '--ao-strength', '0.75']);
    assert.equal(pt.pathTrace, true);
    assert.equal(pt.ptSamples, 64);
    assert.equal(pt.aoStrength, 0.75);
    assert.equal(parseCliArgs(['cam.barocad', '--no-ao']).aoStrength, 0);

    assert.throws(() => parseCliArgs(['cam.barocad', '--pt-samples', '0']), /Invalid --pt-samples/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--pt-samples', '513']), /Invalid --pt-samples/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--pt-samples', '16.5']), /Invalid --pt-samples/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--pt-samples']), /Missing value for --pt-samples/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--ao-strength', '-0.1']), /Invalid --ao-strength/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--ao-strength', '2.1']), /Invalid --ao-strength/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--ao-strength', 'NaN']), /Invalid --ao-strength/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--path-trace', '--backend', 'cpu']), /requires WebGPU/);
    assert.throws(() => parseCliArgs(['cam.barocad', '--path-trace', '--assemble-video', '/tmp/a.mp4']), /cannot be combined/);

    const prodRig = buildViewerRigConfig(resolveStudioStyle({}, 'product'));
    assert.equal(prodRig.environment.toneMapping, 'agx');
    assert.deepEqual(prodRig.environment.ambientOcclusion, { strength: 0.55 });
    const noAoRig = buildViewerRigConfig(resolveStudioStyle({}, 'product'), { aoStrength: 0 });
    assert.equal(noAoRig.environment.ambientOcclusion, false);

    const glassBody = [{ key: 'g1', mesh: { positions: [0, 0, 0], indices: [0] } }];
    const glassPayload = buildScenePayload({
      render: { bodyAppearances: { g1: { color: '#1E4D5C', roughness: 0.04, clearcoat: 1, transmission: 0.88, ior: 1.52, film: 0.65 } } },
      doc: { bodies: { g1: { name: 'lens' } }, render: { appearances: { g1: { color: '#1E4D5C', roughness: 0.04, clearcoat: 1, transmission: 0.88, ior: 1.52, film: 0.65 } } } },
    }, glassBody, 'product');
    assert.equal(glassPayload.bodies[0].transmission, 0.88);
    assert.equal(glassPayload.bodies[0].ior, 1.52);
    assert.equal(glassPayload.bodies[0].film, 0.65);
  });

  it('supports --cpu-theme light|dark, forwards glass/finish fields, and renders #5769 reproducer transparently', async () => {
    const { buildStudioPreviewMeshes, parseCpuTheme, resolveStudioPreviewTheme } = await import('./barocad-cpu-render.mjs');
    assert.equal(parseCliArgs(['p.barocad']).cpuTheme, undefined);
    assert.equal(parseCliArgs(['p.barocad', '--cpu-theme', 'light']).cpuTheme, 'light');
    assert.equal(parseCliArgs(['p.barocad', '--cpu-theme', 'DARK']).cpuTheme, 'dark');
    assert.throws(() => parseCpuTheme('neon'), /Invalid --cpu-theme/);
    assert.throws(() => parseCliArgs(['p.barocad', '--cpu-theme']), /Missing value for --cpu-theme/);
    assert.throws(() => parseCliArgs(['p.barocad', '--cpu-theme', 'sepia']), /Invalid --cpu-theme/);

    assert.equal(resolveStudioPreviewTheme({ look: 'dark-rim' }, 'light').theme, 'light');
    assert.equal(resolveStudioPreviewTheme({ look: 'studio-white' }, 'dark').theme, 'dark');
    assert.equal(resolveStudioPreviewTheme({ look: 'studio-white' }, undefined).theme, 'light');

    const forwarded = buildStudioPreviewMeshes({
      render: {
        bodyAppearances: {
          b1: {
            color: '#1f2d38',
            metallic: 0.1,
            roughness: 0.06,
            opacity: 0.35,
            transmission: 0.82,
            ior: 1.52,
            film: 0.45,
            finish: 'straight_knurl',
            finishScale: 0.95,
            finishStrength: 0.8,
            finishAxis: [0, 1, 0],
          },
          b2: {
            color: '#484e56',
            opacity: Number.NaN,
            finish: 'none',
            finishScale: 0,
            finishAxis: [0, 0, 0],
          },
        },
      },
      doc: { bodies: { b1: { name: 'win' }, b2: { name: 'bad' } } },
    }, [
      { key: 'b1', mesh: { positions: [0, 0, 0], indices: [0] } },
      { key: 'b2', mesh: { positions: [0, 0, 0], indices: [0] } },
    ], ['#888888'], hexToRgb);
    assert.equal(forwarded[0].opacity, 0.35);
    assert.equal(forwarded[0].transmission, 0.82);
    assert.equal(forwarded[0].ior, 1.52);
    assert.equal(forwarded[0].film, 0.45);
    assert.equal(forwarded[0].finish, 'straight_knurl');
    assert.equal(forwarded[0].finishScale, 0.95);
    assert.equal(forwarded[0].finishStrength, 0.8);
    assert.deepEqual(forwarded[0].finishAxis, [0, 1, 0]);
    assert.equal(forwarded[1].opacity, undefined);
    assert.equal(forwarded[1].finish, undefined);
    assert.equal(forwarded[1].finishScale, undefined);
    assert.equal(forwarded[1].finishAxis, undefined);

    // End-to-end #5769 reproducer on --backend cpu --cpu-mode studio --cpu-theme light.
    const glassModel = `
material chassis_ti base="#484e56" metalness=0.65 roughness=0.42 finish=bead_blasted
material knob_knurl base="#adb5bd" metalness=0.92 roughness=0.28 finish=straight_knurl finish_axis=y
material lcd_glass base="#1f2d38" metalness=0.10 roughness=0.06 opacity=0.35 transmission=0.82 ior=1.52 film=0.45

part sample:
  box housing size=[40,60,20] at=[0,0,10] material=chassis_ti
  cylinder inner_marker r=8 h=6 at=[0,0,18] color="#d95b2b"
  box window size=[30,44,1.6] at=[0,0,22] material=lcd_glass
  cylinder knob r=8 h=10 axis=y at=[0,35,10] material=knob_knurl
`.trim();
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-cpu-studio-5769-'));
    try {
      const inputPath = join(tmp, 'glass_cpu.barocad');
      const outDir = join(tmp, 'out');
      writeFileSync(inputPath, glassModel, 'utf8');
      const report = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light', '--views', 'iso,top', '--size', '320x240', '--out', outDir, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(report.ok, true, JSON.stringify(report.errors));
      assert.equal(report.cpuMode, 'studio');
      assert.equal(report.cpuTheme, 'light');

      const topPng = decodePngToRgba(readFileSync(join(outDir, 'top.png')));
      // Bright light-theme backdrop in top-left corner
      assert.ok(topPng.rgba[0] > 215 && topPng.rgba[1] > 215 && topPng.rgba[2] > 215, `expected light corner, got ${[...topPng.rgba.slice(0, 3)]}`);
      // Orange inner_marker shows clearly through lcd_glass near center of top.png
      let maxWarmDiff = -999;
      const x0 = Math.floor(topPng.width * 0.35);
      const x1 = Math.floor(topPng.width * 0.65);
      const y0 = Math.floor(topPng.height * 0.35);
      const y1 = Math.floor(topPng.height * 0.65);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const o = (y * topPng.width + x) * 4;
          const diff = topPng.rgba[o] - topPng.rgba[o + 2];
          if (diff > maxWarmDiff) maxWarmDiff = diff;
        }
      }
      assert.ok(maxWarmDiff > 30, `expected orange marker transmitted through lcd_glass in top.png (max R-B=${maxWarmDiff})`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('aligns flat vs studio view axes (#5779), emits binary --mask PNGs, and supports --bg light|white|dark (#5778)', async () => {
    const { parseBgMode } = await import('./barocad-cpu-render.mjs');
    // --bg validation & mapping
    assert.equal(parseCliArgs(['a.barocad']).bg, undefined);
    assert.equal(parseCliArgs(['a.barocad']).mask, false);
    const bgWhite = parseCliArgs(['a.barocad', '--bg', 'white', '--mask']);
    assert.equal(bgWhite.bg, 'white');
    assert.equal(bgWhite.cpuTheme, 'light');
    assert.equal(bgWhite.mask, true);
    const bgLight = parseCliArgs(['a.barocad', '--bg', 'LIGHT']);
    assert.equal(bgLight.bg, 'light');
    assert.equal(bgLight.cpuTheme, 'light');
    const bgDark = parseCliArgs(['a.barocad', '--bg', 'dark']);
    assert.equal(bgDark.bg, 'dark');
    assert.equal(bgDark.cpuTheme, 'dark');
    assert.throws(() => parseBgMode('neon'), /Invalid --bg/);
    assert.throws(() => parseCliArgs(['a.barocad', '--bg']), /Missing value for --bg/);
    assert.throws(() => parseCliArgs(['a.barocad', '--bg', 'neon']), /Invalid --bg/);

    assert.equal(resolveStudioStyle({}, 'product', 'white').background, '#FFFFFF');
    assert.equal(resolveStudioStyle({}, 'product', 'light').background, '#ECEFF3');
    assert.equal(resolveStudioStyle({}, 'product', 'dark').background, '#182234');
    assert.equal(resolveStudioStyle({}, 'product', 'dark').isBright, false);

    // Asymmetric 120 x 40 x 60 dark solid (#1a1d22) with corner lug to verify both AR and orientation parity.
    const asymModel = `
material dark_body base="#1a1d22" metalness=0.12 roughness=0.55
part block material=dark_body:
  box main size=[120, 40, 60] at=[0, 0, 30]
  box lug size=[16, 16, 16] at=[44, 12, 68]
`.trim();
    const maskBbox = (decoded) => {
      let minX = decoded.width, minY = decoded.height, maxX = -1, maxY = -1, fg = 0;
      const total = decoded.width * decoded.height;
      for (let y = 0; y < decoded.height; y++) {
        for (let x = 0; x < decoded.width; x++) {
          const o = (y * decoded.width + x) * 4;
          const r = decoded.rgba[o], g = decoded.rgba[o + 1], b = decoded.rgba[o + 2];
          assert.ok((r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255),
            `non-binary mask pixel (${r},${g},${b}) at (${x},${y})`);
          if (r === 255) {
            fg++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      assert.ok(fg > 200, `expected substantial foreground mask pixels, got ${fg}`);
      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      return { w, h, ar: w / h, fgRatio: fg / total };
    };

    const tmp = mkdtempSync(join(tmpdir(), 'barocad-align-mask-'));
    try {
      const inputPath = join(tmp, 'asym.barocad');
      const flatOut = join(tmp, 'flat');
      const studioOut = join(tmp, 'studio');
      writeFileSync(inputPath, asymModel, 'utf8');

      const flatReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--backend', 'cpu', '--cpu-mode', 'flat', '--mask', '--views', 'iso,front,right,top', '--size', '320x320', '--out', flatOut, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(flatReport.ok, true, JSON.stringify(flatReport.errors));
      assert.equal(flatReport.maskFiles?.length, 4);

      const studioReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--backend', 'cpu', '--cpu-mode', 'studio', '--bg', 'dark', '--mask', '--views', 'iso,front,right,top', '--size', '320x320', '--out', studioOut, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(studioReport.ok, true, JSON.stringify(studioReport.errors));
      assert.equal(studioReport.cpuTheme, 'dark');
      assert.equal(studioReport.maskFiles?.length, 4);

      // Verify AR parity across front (Y/Z=40/76), right (X/Z=120/76), and top (Y/X=40/120).
      for (const view of ['front', 'right', 'top']) {
        const fm = maskBbox(decodePngToRgba(readFileSync(join(flatOut, `${view}-mask.png`))));
        const sm = maskBbox(decodePngToRgba(readFileSync(join(studioOut, `${view}-mask.png`))));
        const relArErr = Math.abs(fm.ar - sm.ar) / sm.ar;
        assert.ok(relArErr < 0.05, `${view}: AR mismatch flat=${fm.ar.toFixed(3)} (${fm.w}x${fm.h}) vs studio=${sm.ar.toFixed(3)} (${sm.w}x${sm.h}), err=${(relArErr * 100).toFixed(2)}%`);
      }

      // Check expected orientation ratios on flat & studio: front is tall (W < H), right is wide (W > H), top is tall (Y=40 < X=120).
      const frontFlat = maskBbox(decodePngToRgba(readFileSync(join(flatOut, 'front-mask.png'))));
      const rightFlat = maskBbox(decodePngToRgba(readFileSync(join(flatOut, 'right-mask.png'))));
      const topFlat = maskBbox(decodePngToRgba(readFileSync(join(flatOut, 'top-mask.png'))));
      assert.ok(frontFlat.ar < 0.7, `expected narrow tall front view (40x76), got ${frontFlat.ar.toFixed(3)}`);
      assert.ok(rightFlat.ar > 1.35, `expected wide right view (120x76), got ${rightFlat.ar.toFixed(3)}`);
      assert.ok(topFlat.ar < 0.45, `expected narrow tall top view (40x120), got ${topFlat.ar.toFixed(3)}`);

      // Verify dark-on-dark studio mask still captures full solid (no dropped shadow/dark-albedo regions).
      const frontDarkMask = maskBbox(decodePngToRgba(readFileSync(join(studioOut, 'front-mask.png'))));
      assert.ok(frontDarkMask.fgRatio > 0.08, `expected dark solid fully captured on dark-theme mask, got ${frontDarkMask.fgRatio}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps motion interference parity with static clearance (incl. >80 bodies), flags skipped frames honestly, and detects unbound no-op params (#5774)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-motion-5774-'));
    try {
      // 1. Overlapping 2-body model: every motion frame matches static interference (>0, strokeClean=false, ratio=0).
      const overlapSrc = `
param slide_pos = 0 [0..10]
box a size=[20, 20, 20] at=[0, 0, 10]
box b size=[20, 20, 20] at=[5, 0, 10]
`.trim();
      const overlapPath = join(tmp, 'overlap.barocad');
      writeFileSync(overlapPath, overlapSrc, 'utf8');
      const overlapReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, overlapPath, '--backend', 'cpu', '--motion', '--motion-frames', '3', '--views', 'iso', '--size', '128x96', '--out', join(tmp, 'out-overlap'), '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(overlapReport.ok, true, JSON.stringify(overlapReport.errors));
      assert.ok(overlapReport.interferenceCount > 0, `expected static interferenceCount > 0, got ${overlapReport.interferenceCount}`);
      assert.equal(overlapReport.motion.frames.length, 3);
      for (const f of overlapReport.motion.frames) {
        assert.equal(f.clearanceSkipped, false);
        assert.equal(f.interferenceCount, overlapReport.interferenceCount);
        assert.equal(f.strokeClean, false);
      }
      assert.equal(overlapReport.motion.effectiveCleanStrokeRatio, 0);
      assert.deepEqual(overlapReport.motion.noOpParams, ['slide_pos']);
      const noOpDiag1 = overlapReport.diagnostics?.find((d) => d.kind === 'motion_no_op');
      assert.ok(noOpDiag1, `expected motion_no_op diagnostic, got ${JSON.stringify(overlapReport.diagnostics)}`);
      assert.equal(noOpDiag1.severity, 'warning');
      assert.equal(noOpDiag1.remediation?.action, 'adjust_value');

      // 2. Unbound param dial_angle on clean non-overlapping solid: noOpParams includes 'dial_angle', ratio=0 (never 1).
      const unboundSrc = `
param dial_angle = 0 [-180..180] type=angle unit=deg
box body size=[20, 20, 20] at=[0, 0, 10]
`.trim();
      const unboundPath = join(tmp, 'unbound.barocad');
      writeFileSync(unboundPath, unboundSrc, 'utf8');
      const unboundReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, unboundPath, '--backend', 'cpu', '--motion', '--motion-frames', '3', '--views', 'iso', '--size', '128x96', '--out', join(tmp, 'out-unbound'), '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(unboundReport.ok, true, JSON.stringify(unboundReport.errors));
      assert.deepEqual(unboundReport.motion.noOpParams, ['dial_angle']);
      assert.equal(unboundReport.motion.effectiveCleanStrokeRatio, 0);
      assert.ok(unboundReport.warnings.some((w) => /Motion sweep for param "dial_angle" produced zero geometric change/i.test(w)));
      const noOpDiag2 = unboundReport.diagnostics?.find((d) => d.kind === 'motion_no_op');
      assert.ok(noOpDiag2 && noOpDiag2.severity === 'warning' && noOpDiag2.remediation?.parameter === 'dial_angle');

      // 3. Mixed 1 bound + 1 unbound param: detects unbound dial_angle even though slide_pos moves!
      const mixedSrc = `
param slide_pos = 0 [0..20]
param dial_angle = 0 [-180..180] type=angle unit=deg
box a size=[10, 10, 10] at=[slide_pos, 0, 5]
box b size=[10, 10, 10] at=[0, 40, 5]
`.trim();
      const mixedPath = join(tmp, 'mixed.barocad');
      writeFileSync(mixedPath, mixedSrc, 'utf8');
      const mixedReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, mixedPath, '--backend', 'cpu', '--motion', '--motion-frames', '3', '--views', 'iso', '--size', '128x96', '--out', join(tmp, 'out-mixed'), '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(mixedReport.ok, true, JSON.stringify(mixedReport.errors));
      assert.deepEqual(mixedReport.motion.noOpParams, ['dial_angle']);
      assert.equal(mixedReport.motion.effectiveCleanStrokeRatio, 0.5);

      // 4. --skip-clearance reports clearanceSkipped=true, interferenceCount=null, strokeClean=null, and ratio=null (never 0/true or misleading 0.0% warning).
      const skipReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, overlapPath, '--backend', 'cpu', '--motion', '--motion-frames', '2', '--skip-clearance', '--views', 'iso', '--size', '128x96', '--out', join(tmp, 'out-skip'), '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      for (const f of skipReport.motion.frames) {
        assert.equal(f.clearanceSkipped, true);
        assert.equal(f.interferenceCount, null);
        assert.equal(f.strokeClean, null);
      }
      assert.equal(skipReport.motion.effectiveCleanStrokeRatio, null);
      assert.equal(skipReport.warnings.some((w) => /clean-stroke ratio/i.test(w)), false);

      // 4b. Single-param symmetric rotation ([-180..180] with frames=2 and frames=3) must NOT falsely flag motion_no_op.
      const symRotSrc = `
param rot_angle = 0 [-180..180] type=angle unit=deg
box bar size=[30, 8, 6] at=[0, 0, 3] rot=[0, 0, rot_angle]
`.trim();
      const symRotPath = join(tmp, 'sym-rot.barocad');
      writeFileSync(symRotPath, symRotSrc, 'utf8');
      for (const fc of ['2', '3']) {
        const symReport = JSON.parse(execFileSync(
          process.execPath,
          [SCRIPT_PATH, symRotPath, '--backend', 'cpu', '--motion', '--motion-frames', fc, '--views', 'iso', '--size', '128x96', '--out', join(tmp, `out-sym-${fc}`), '--json'],
          { encoding: 'utf8', timeout: 120_000 },
        ).trim());
        assert.equal(symReport.ok, true, JSON.stringify(symReport.errors));
        assert.deepEqual(symReport.motion.noOpParams, [], `expected no false noOpParams for frames=${fc}`);
        assert.equal(symReport.motion.effectiveCleanStrokeRatio, 1, `expected ratio=1 for frames=${fc}`);
      }

      // 5. >80 bodies (90 bodies) still preserves static overlapping pairs instead of ignoring them.
      const mockBodies = Array.from({ length: 90 }, (_, i) => ({
        key: `b${i}`,
        centroid: [i * 10, 0, 0],
        volume: 100,
        mesh: { positions: new Float32Array([i * 10, 0, 0, i * 10 + 1, 1, 1]), indices: new Uint32Array([0, 1, 0]) },
      }));
      let capturedOpts;
      const mockCore90 = {
        compileBarocad: () => ({
          ok: true,
          doc: { bodies: Object.fromEntries(mockBodies.map((b) => [b.key, { name: b.key }])) },
          evalResult: { ok: true, bodies: mockBodies },
          checks: [],
          kernelErrors: [],
        }),
        analyzeBarocadAssemblyClearance: (_c, opts) => {
          capturedOpts = opts;
          return {
            overlappingPairs: [{ bodyA: 'b0', bodyB: 'b1', interferenceVolumeMm3: 42, minClearanceMm: 0 }],
            totalInterferenceVolumeMm3: 42,
            minClearanceMm: 0,
          };
        },
      };
      const res90 = evaluateMotionFrames(mockCore90, 'param s = 0 [0..10]\nbox b0 size=[10,10,10]\n', 'm90.barocad', [], 2);
      assert.equal(capturedOpts?.ignorePairs, undefined);
      assert.equal(capturedOpts?.pairBudgetMs, undefined);
      assert.equal(res90.frames[0].interferenceCount, 1);
      assert.equal(res90.frames[0].strokeClean, false);
      assert.equal(res90.effectiveCleanStrokeRatio, 0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('emits structured coplanar_overlap (z-fighting) warnings and diagnostics while ignoring flush mates (#5791)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-coplanar-5791-'));
    try {
      const zfightPath = join(tmp, 'zfight.barocad');
      writeFileSync(zfightPath, 'box slab size=[40, 20, 22] at=[0, 0, 37]\nbox lobe_rl size=[20, 30, 22] at=[15, 10, 37]\n', 'utf8');
      const report = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, zfightPath, '--backend', 'cpu', '--views', 'iso', '--size', '128x96', '--out', join(tmp, 'out-zf'), '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(report.ok, true, JSON.stringify(report.errors));
      assert.ok(Array.isArray(report.coplanarOverlaps) && report.coplanarOverlaps.length === 2);
      const cpDiags = (report.diagnostics ?? []).filter((d) => d.kind === 'coplanar_overlap');
      assert.equal(cpDiags.length, 2, `expected 2 coplanar_overlap diagnostics, got ${JSON.stringify(report.diagnostics)}`);
      const topDiag = cpDiags.find((d) => d.coplanarOverlap?.plane?.axis === 'z' && d.coplanarOverlap?.plane?.offset === 48);
      assert.ok(topDiag, `expected z=48 coplanar_overlap diagnostic, got ${JSON.stringify(cpDiags)}`);
      assert.equal(topDiag.severity, 'warning');
      assert.deepEqual(topDiag.coplanarOverlap?.bodies, ['slab', 'lobe_rl']);
      assert.ok(Math.abs((topDiag.coplanarOverlap?.areaMm2 ?? 0) - 225) < 0.05);
      assert.equal(topDiag.remediation?.action, 'adjust_value');

      const flushPath = join(tmp, 'flush.barocad');
      writeFileSync(flushPath, 'box lower size=[40, 40, 20] at=[0, 0, 10]\nbox upper size=[40, 40, 20] at=[0, 0, 30]\n', 'utf8');
      const flushReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, flushPath, '--backend', 'cpu', '--views', 'iso', '--size', '128x96', '--out', join(tmp, 'out-flush'), '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(flushReport.ok, true);
      assert.equal(flushReport.coplanarOverlaps, undefined);
      assert.equal((flushReport.diagnostics ?? []).filter((d) => d.kind === 'coplanar_overlap').length, 0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses custom inline --views specs, az/el math, orthonormalized up, and preset inheritance', () => {
    const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `expected ${a} ≈ ${b} (tol=${tol})`);
    const closeVec = (a, b, tol = 1e-9) => {
      assert.equal(a.length, 3);
      for (let i = 0; i < 3; i++) close(a[i], b[i], tol);
    };

    closeVec(dirFromAzEl(0, 0), [1, 0, 0]);
    closeVec(dirFromAzEl(90, 0), [0, 1, 0]);
    closeVec(dirFromAzEl(-90, 0), [0, -1, 0]);
    closeVec(dirFromAzEl(0, 90), [0, 0, 1]);
    closeVec(dirFromAzEl(0, -90), [0, 0, -1]);
    const azRad = (-35 * Math.PI) / 180;
    const elRad = (22 * Math.PI) / 180;
    closeVec(dirFromAzEl(-35, 22), [Math.cos(elRad) * Math.cos(azRad), Math.cos(elRad) * Math.sin(azRad), Math.sin(elRad)]);

    const orthoUp = orthonormalizeUp([0, 1, 1], [0, 0, 1], 'test');
    closeVec(orthoUp, [0, 1, 0]);

    const raw = 'hero:az=-35:el=22:persp,front:az=90:el=0:ortho,side:dir=0,-1,0:ortho:up=0,0,1,top:az=0:el=90:up=0,1,0:ortho,detail:dir=1,1,0.4:persp:fov=32:fill=0.88';
    const parsed = parseViewSpecs(raw);
    assert.deepEqual(parsed.views, ['hero', 'front', 'side', 'top', 'detail']);
    assert.equal(parsed.viewSpecs.hero.projection, 'perspective');
    closeVec(parsed.viewSpecs.hero.dir, dirFromAzEl(-35, 22));
    assert.equal(parsed.viewSpecs.front.projection, 'orthographic');
    closeVec(parsed.viewSpecs.front.dir, [0, 1, 0]);
    closeVec(parsed.viewSpecs.side.dir, [0, -1, 0]);
    closeVec(parsed.viewSpecs.side.up, [0, 0, 1]);
    closeVec(parsed.viewSpecs.top.dir, [0, 0, 1]);
    closeVec(parsed.viewSpecs.top.up, [0, 1, 0]);
    assert.equal(parsed.viewSpecs.detail.fovY, 32);
    assert.equal(parsed.viewSpecs.detail.fill, 0.88);
    assert.equal(parsed.viewSpecs.detail.projection, 'perspective');

    const slashAndBracket = parseViewSpecs('a:dir=1/-1/0.6:persp,b:dir=[1,-1,0.6]:persp,iso:az=-35:el=22');
    assert.deepEqual(slashAndBracket.views, ['a', 'b', 'iso']);
    closeVec(slashAndBracket.viewSpecs.a.dir, slashAndBracket.viewSpecs.b.dir);
    assert.equal(slashAndBracket.viewSpecs.iso.projection, 'perspective');
    assert.equal(slashAndBracket.viewSpecs.iso.fovY, 32);

    // Preset zenith without explicit up still produces a safe unit perpendicular up.
    const zenith = parseViewSpecs('zenith:az=45:el=90:ortho').viewSpecs.zenith;
    closeVec(zenith.dir, [0, 0, 1]);
    close(zenith.up[0] * zenith.dir[0] + zenith.up[1] * zenith.dir[1] + zenith.up[2] * zenith.dir[2], 0);
    close(Math.hypot(...zenith.up), 1);

    // CLI supports --motion-view referencing a custom inline view declared later in argv.
    const cli = parseCliArgs(['part.barocad', '--motion', '--motion-view', 'hero', '--views', 'hero:az=-35:el=22:persp']);
    assert.equal(cli.motionView, 'hero');
    assert.equal(cli.viewSpecs.hero.projection, 'perspective');
  });

  it('rejects invalid view specs, collinear up, out-of-range numbers, and path-traversal names', () => {
    assert.throws(() => parseViewSpecs('../evil:az=0:el=0'), /Invalid view name/);
    assert.throws(() => parseViewSpecs('a/b:az=0:el=0'), /Invalid view name/);
    assert.throws(() => parseViewSpecs('a\\b:az=0:el=0'), /Invalid view name/);
    assert.throws(() => parseViewSpecs('.hidden:az=0:el=0'), /Invalid view name/);
    assert.throws(() => parseViewSpecs('foo..bar:az=0:el=0'), /Invalid view name/);
    assert.throws(() => parseViewSpecs('bad:dir=0/0/0'), /non-zero/);
    assert.throws(() => parseViewSpecs('bad:dir=0,0,1:up=0,0,2'), /collinear/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:az=10'), /cannot combine dir with az\/el/);
    assert.throws(() => parseViewSpecs('bad:az=0:el=95'), /elevation/);
    assert.throws(() => parseViewSpecs('bad:az=NaN:el=0'), /finite number/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:fov=1'), /fov/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:fov=121'), /fov/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:fill=0.05'), /fill/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:fill=1.2'), /fill/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:bogus=1'), /Unknown view option/);
    assert.throws(() => parseViewsJson('[]'), /non-empty JSON array/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"extra":1}]'), /Unknown key/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"fov":30,"fovY":30}]'), /both "fov" and "fovY"/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0]},{"name":"a","dir":[0,1,0]}]'), /Duplicate view name/);
    assert.throws(() => parseViewsJson('[{"name":"../pwn","dir":[1,0,0]}]'), /Invalid view name/);
    assert.throws(() => parseViewsJson('/nonexistent/views.json'), /not found/);
    assert.throws(() => parseCliArgs(['part.barocad', '--views', 'iso', '--views-json', '[{"name":"a","dir":[1,0,0]}]']), /Cannot combine/);
    assert.throws(() => parseCliArgs(['part.barocad', '--motion-view', 'nonexistent']), /Unknown --motion-view/);
    // #6127: target & dist validation (both --views-json and inline --views).
    const parsedJsonTD = parseViewsJson(JSON.stringify([
      { name: 'lens_lock', az: -78, el: 14, target: [0, -16, 0], dist: 72, fovY: 28 },
      { name: 'origin_tgt', dir: [0, -1, 0], target: [0, 0, 0], dist: 120 },
    ]));
    assert.deepEqual(parsedJsonTD.viewSpecs.lens_lock.target, [0, -16, 0]);
    assert.equal(parsedJsonTD.viewSpecs.lens_lock.dist, 72);
    assert.deepEqual(parsedJsonTD.viewSpecs.origin_tgt.target, [0, 0, 0]);
    assert.equal(parsedJsonTD.viewSpecs.origin_tgt.dist, 120);
    assert.equal(parsedJsonTD.viewSpecs.lens_lock.pictureView, undefined);
    const parsedInlineTD = parseViewSpecs('close:az=-75:el=12:target=0/-16/0:dist=68:fov=30,comma_tgt:az=-60:el=15:target=1,-3.5,2:dist=95');
    assert.deepEqual(parsedInlineTD.viewSpecs.close.target, [0, -16, 0]);
    assert.equal(parsedInlineTD.viewSpecs.close.dist, 68);
    assert.deepEqual(parsedInlineTD.viewSpecs.comma_tgt.target, [1, -3.5, 2]);
    assert.equal(parsedInlineTD.viewSpecs.comma_tgt.dist, 95);
    // Preset with explicit target clears pictureView so explicit framing is never bypassed.
    const presetTgt = parseViewSpecs('iso:target=1/2/3:dist=80');
    assert.deepEqual(presetTgt.viewSpecs.iso.target, [1, 2, 3]);
    assert.equal(presetTgt.viewSpecs.iso.dist, 80);
    assert.equal(presetTgt.viewSpecs.iso.pictureView, undefined);
    // Strict rejection of invalid target & dist values.
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"dist":0}]'), /Invalid dist/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"dist":-10}]'), /Invalid dist/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"dist":"abc"}]'), /Invalid dist/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"target":[1,2]}]'), /Invalid target/);
    assert.throws(() => parseViewsJson('[{"name":"a","dir":[1,0,0],"target":[1,null,3]}]'), /Invalid target/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:dist=0'), /Invalid dist/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:dist=-5'), /Invalid dist/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:target=1/2'), /Invalid target/);
    assert.throws(() => parseViewSpecs('bad:dir=1,0,0:target=1/NaN/3'), /Invalid target/);
    // Verify serialized fitBoxToCamera honors explicit target and dist cleanly (both persp and ortho).
    const overlaySrc = serializeCalloutOverlaySource();
    const fitMatch = /export (function fitBoxToCamera[\s\S]*?\n\})/.exec(overlaySrc);
    assert.ok(fitMatch, 'expected exported fitBoxToCamera in overlay source');
    const fitBoxToCameraFn = new Function(`return (${fitMatch[1]});`)();
    const camPersp = { projection: 'perspective', fovY: 30, up: [0, 0, 1], target: [0, 0, 0], position: [0, 0, 0], orthoHalfHeight: 5, basis() { return { right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] }; } };
    fitBoxToCameraFn(camPersp, { min: [-20, -40, -10], max: [20, 10, 10] }, [0, -1, 0], [0, 0, 1], 4 / 3, 0.84, [0, -16, 0], 72);
    assert.deepEqual(camPersp.target, [0, -16, 0]);
    assert.deepEqual(camPersp.position, [0, -88, 0]);
    assert.equal(camPersp.orthoHalfHeight, undefined);
    const camOrtho = { projection: 'orthographic', fovY: 30, up: [0, 0, 1], target: [0, 0, 0], position: [0, 0, 0], orthoHalfHeight: undefined, basis() { return { right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] }; } };
    fitBoxToCameraFn(camOrtho, { min: [-20, -40, -10], max: [20, 10, 10] }, [0, -1, 0], [0, 0, 1], 4 / 3, 0.78, [2, -16, 4], 100);
    assert.deepEqual(camOrtho.target, [2, -16, 4]);
    assert.deepEqual(camOrtho.position, [2, -116, 4]);
    assert.ok(Math.abs(camOrtho.orthoHalfHeight - 100 * Math.tan((30 * Math.PI) / 360)) < 1e-9);
  });

  it('renders custom inline views and --views-json rigs end-to-end with distinct <name>.png outputs', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-custom-views-'));
    try {
      const inputPath = join(tmp, 'fixture.barocad');
      writeFileSync(inputPath, SIMPLE_MODEL, 'utf8');

      // 1. Inline custom specs via --views
      const outInline = join(tmp, 'out-inline');
      const inlineReport = JSON.parse(execFileSync(
        process.execPath,
        [
          SCRIPT_PATH, inputPath,
          '--out', outInline,
          '--views', 'hero_cam:az=-35:el=22:persp:fov=36:fill=0.86,zenith:az=0:el=90:up=0,1,0:ortho',
          '--size', '256x192', '--backend', 'cpu', '--cpu-mode', 'studio', '--json',
        ],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(inlineReport.ok, true, JSON.stringify(inlineReport.errors));
      assert.deepEqual(inlineReport.views.map((v) => v.name), ['hero_cam', 'zenith']);
      assert.equal(inlineReport.views[0].projection, 'perspective');
      assert.equal(inlineReport.views[0].fovY, 36);
      assert.equal(inlineReport.views[0].fill, 0.86);
      assert.equal(inlineReport.views[1].projection, 'orthographic');
      assert.ok(existsSync(join(outInline, 'hero_cam.png')));
      assert.ok(existsSync(join(outInline, 'zenith.png')));
      assert.ok(inlineReport.contactSheetPath && existsSync(inlineReport.contactSheetPath));
      for (const v of inlineReport.views) {
        assert.ok(v.nonBackgroundRatio > 0.05, `blank custom view ${v.name}`);
      }
      const heroPx = decodePngToRgba(readFileSync(join(outInline, 'hero_cam.png'))).rgba;
      const zenithPx = decodePngToRgba(readFileSync(join(outInline, 'zenith.png'))).rgba;
      let diffPx = 0;
      for (let i = 0; i < heroPx.length; i += 4) {
        if (Math.abs(heroPx[i] - zenithPx[i]) + Math.abs(heroPx[i + 1] - zenithPx[i + 1]) + Math.abs(heroPx[i + 2] - zenithPx[i + 2]) > 20) diffPx++;
      }
      assert.ok(diffPx > 500, `expected hero_cam and zenith renders to differ meaningfully, diffPx=${diffPx}`);

      // 2. --views-json file input
      const rigPath = join(tmp, 'rig.json');
      writeFileSync(rigPath, JSON.stringify([
        { name: 'concept_34', label: 'CONCEPT 3/4', dir: [1, -1.2, 0.55], projection: 'perspective', fovY: 34, fill: 0.82 },
        { name: 'concept_side', dir: [0, -1, 0], up: [0, 0, 1], projection: 'orthographic' },
      ]), 'utf8');
      const outJson = join(tmp, 'out-json');
      const jsonReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, inputPath, '--out', outJson, '--views-json', rigPath, '--size', '256x192', '--backend', 'cpu', '--cpu-mode', 'studio', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(jsonReport.ok, true, JSON.stringify(jsonReport.errors));
      assert.deepEqual(jsonReport.views.map((v) => v.name), ['concept_34', 'concept_side']);
      assert.ok(existsSync(join(outJson, 'concept_34.png')));
      assert.ok(existsSync(join(outJson, 'concept_side.png')));
      assert.equal(jsonReport.views[0].fovY, 34);
      assert.equal(jsonReport.views[0].fill, 0.82);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('wires render: section <x|y|z> offset=<mm> into clipPlane payload and clips CPU/GPU views (#5873)', () => {
    const secZ = buildSectionClipPlane({ section: { axis: 'z', offset: 15 } }, null);
    assert.deepEqual(secZ?.normal, [0, 0, -1]);
    assert.equal(secZ?.offset, -15);
    assert.equal(secZ?.axis, 'z');
    assert.equal(secZ?.rawOffset, 15);
    const secX = buildSectionClipPlane({ section: { axis: 'x', offset: 10 } }, null);
    assert.deepEqual(secX?.normal, [-1, 0, 0]);
    assert.equal(secX?.offset, -10);
    const secYFlip = buildSectionClipPlane({ section: { axis: 'y', offset: -5, flip: true } }, null);
    assert.deepEqual(secYFlip?.normal, [0, 1, 0]);
    assert.equal(secYFlip?.offset, -5);
    const secFromDoc = buildSectionClipPlane({}, { sectionViews: [{ active: true, planes: [{ axis: 'z', offset: 12 }] }] });
    assert.deepEqual(secFromDoc?.normal, [0, 0, -1]);
    assert.equal(secFromDoc?.offset, -12);
    const secZero = buildSectionClipPlane({ section: { axis: 'x', offset: 0 } }, null);
    assert.ok(Object.is(secZero?.offset, 0), `expected +0 offset, got ${Object.is(secZero?.offset, -0) ? '-0' : secZero?.offset}`);
    assert.ok(Object.is(secZero?.rawOffset, 0), `expected +0 rawOffset, got ${secZero?.rawOffset}`);
    assert.equal(buildSectionClipPlane({}, {}), null);

    const payload = buildScenePayload(
      { render: { section: { axis: 'z', offset: 15 }, look: 'dark-rim', background: '#0f172a' }, doc: { bodies: {} } },
      [{ key: 'b0', mesh: { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), indices: new Uint32Array([0, 1, 2]) } }],
    );
    assert.deepEqual(payload.section?.normal, [0, 0, -1]);
    assert.equal(payload.section?.offset, -15);

    const baseSrc = `
render:
  look dark-rim
  exposure 1.1
  background "#0f172a"
  ground_shadow true
part cut_check:
  box outer size=[50, 50, 30] at=[0, 0, 15]
  shell outer t=4 open=top
  cylinder inner_post r=8 h=26 axis=z at=[0, 0, 17]
`.trim();
    const cutSrc = baseSrc.replace('ground_shadow true', 'section z offset=15\n  ground_shadow true');
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-section-5873-'));
    try {
      const fullPath = join(tmp, 'full.barocad');
      const cutPath = join(tmp, 'cut.barocad');
      writeFileSync(fullPath, baseSrc, 'utf8');
      writeFileSync(cutPath, cutSrc, 'utf8');
      const fullReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, fullPath, '--out', join(tmp, 'full'), '--views', 'front', '--size', '256x192', '--backend', 'cpu', '--cpu-mode', 'studio', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      const cutReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, cutPath, '--out', join(tmp, 'cut'), '--views', 'front', '--size', '256x192', '--backend', 'cpu', '--cpu-mode', 'studio', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(fullReport.ok, true, JSON.stringify(fullReport.errors));
      assert.equal(cutReport.ok, true, JSON.stringify(cutReport.errors));
      const fullRgba = decodePngToRgba(readFileSync(fullReport.views[0].path)).rgba;
      const cutRgba = decodePngToRgba(readFileSync(cutReport.views[0].path)).rgba;
      let diffPx = 0;
      for (let i = 0; i < fullRgba.length; i += 4) {
        if (Math.abs(fullRgba[i] - cutRgba[i]) + Math.abs(fullRgba[i + 1] - cutRgba[i + 1]) + Math.abs(fullRgba[i + 2] - cutRgba[i + 2]) > 20) diffPx++;
      }
      assert.ok(diffPx > 500, `expected section z offset=15 render to differ substantially from uncut render (diffPx=${diffPx})`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('sweeps mate revolute|slider limits under --motion and warns when sweptParams is empty (#5853)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-motion-5853-'));
    try {
      // 1. Exact #5853 repro: unranged `param arm_tilt = 20` bound to `mate tilt_joint revolute ... limits=[-35, 35]`
      const mateParamSrc = `
param arm_tilt = 20
cylinder base d=40 h=10 at=[0,0,0]
box arm size=[40,12,12] at=[16,0,16] rot=[0,arm_tilt,0]
mate tilt_joint revolute base arm axis=y at=[0,0,10] limits=[-35, 35]
`.trim();
      const mateParamPath = join(tmp, 'mate-param.barocad');
      writeFileSync(mateParamPath, mateParamSrc, 'utf8');
      const mateParamReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, mateParamPath, '--out', join(tmp, 'out-mp'), '--backend', 'cpu', '--cpu-mode', 'flat', '--size', '240x180', '--views', 'iso', '--motion', '--motion-frames', '4', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(mateParamReport.ok, true, JSON.stringify(mateParamReport.errors));
      assert.deepEqual(mateParamReport.motion.sweptParams, ['arm_tilt']);
      assert.deepEqual(mateParamReport.motion.noOpParams, []);
      assert.equal(mateParamReport.motion.frames[0].params.arm_tilt, -35);
      assert.equal(mateParamReport.motion.frames[3].params.arm_tilt, 35);
      assert.ok(
        mateParamReport.motion.frames[0].nonBackgroundRatio !== mateParamReport.motion.frames[3].nonBackgroundRatio,
        'expected distinct motion renders across swept mate limits',
      );
      assert.ok(mateParamReport.motion.frames[0].interferenceCount >= 1, 'expected frame 0 (-35 deg) interference with base');
      assert.equal(mateParamReport.motion.frames[3].interferenceCount, 0);

      // 2. Pure rigid mate limits (no param declared at all): sweeps `mate:tilt_joint` directly!
      const rigidMateSrc = `
cylinder base d=40 h=10 at=[0,0,0]
box arm size=[40,12,12] at=[16,0,16]
mate tilt_joint revolute base arm axis=y at=[0,0,10] limits=[-35, 35]
`.trim();
      const rigidPath = join(tmp, 'mate-rigid.barocad');
      writeFileSync(rigidPath, rigidMateSrc, 'utf8');
      const rigidReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, rigidPath, '--out', join(tmp, 'out-rigid'), '--backend', 'cpu', '--cpu-mode', 'flat', '--size', '240x180', '--views', 'iso', '--motion', '--motion-frames', '3', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(rigidReport.ok, true, JSON.stringify(rigidReport.errors));
      assert.deepEqual(rigidReport.motion.sweptParams, ['mate:tilt_joint']);
      assert.deepEqual(rigidReport.motion.noOpParams, []);
      assert.equal(rigidReport.motion.frames[0].params['mate:tilt_joint'], -35);
      assert.equal(rigidReport.motion.frames[2].params['mate:tilt_joint'], 35);

      // 3. Static script with zero ranged params and zero limited mates MUST emit non-empty motion.warnings & motion_no_op diagnostic
      const staticSrc = `
box base size=[30, 30, 10] at=[0, 0, 5]
`.trim();
      const staticPath = join(tmp, 'static.barocad');
      writeFileSync(staticPath, staticSrc, 'utf8');
      const staticReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, staticPath, '--out', join(tmp, 'out-static'), '--backend', 'cpu', '--cpu-mode', 'flat', '--size', '192x144', '--views', 'iso', '--motion', '--motion-frames', '2', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(staticReport.ok, true, JSON.stringify(staticReport.errors));
      assert.deepEqual(staticReport.motion.sweptParams, []);
      assert.ok(staticReport.motion.warnings.length >= 1, `expected non-empty motion.warnings for empty sweep, got ${JSON.stringify(staticReport.motion)}`);
      assert.match(staticReport.motion.warnings[0], /0 sweepable parameters or limited mates/i);
      const emptyDiag = staticReport.diagnostics?.find((d) => d.kind === 'motion_no_op');
      assert.ok(emptyDiag && emptyDiag.severity === 'warning', `expected motion_no_op diagnostic, got ${JSON.stringify(staticReport.diagnostics)}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('uses key-anchored spans in rewriteHeaderTransformOpts and scopes qualified part.body transforms inside part blocks (#5912)', () => {
    // 1. Key-anchored bracket span replacement: identical `[0, 0, 0]` literals must never collide across `at=` and `rot=`.
    const revSrc = 'place arm_p as arm at=[0, 0, 0] rot=[0, 0, 0]\n';
    const revSpec = {
      name: 'mate:hinge',
      kind: 'mate-rigid',
      mateKind: 'revolute',
      partA: 'base',
      partB: 'arm',
      axis: 'y',
      at: [0, 0, 0],
      min: -30,
      max: 30,
    };
    const revOut = applyRigidMateSweepsToSource(revSrc, [revSpec], { 'mate:hinge': -30 });
    assert.equal(revOut.trim(), 'place arm_p as arm at=[0, 0, 0] rot=[0, -30, 0]');

    const slideSrc = 'place slide_p as slider_part rot=[0, 0, 0] at=[0, 0, 0]\n';
    const slideSpec = {
      name: 'mate:rail',
      kind: 'mate-rigid',
      mateKind: 'slider',
      partA: 'base',
      partB: 'slider_part',
      axis: 'x',
      at: [0, 0, 0],
      min: 0,
      max: 25,
    };
    const slideOut = applyRigidMateSweepsToSource(slideSrc, [slideSpec], { 'mate:rail': 25 });
    assert.equal(slideOut.trim(), 'place slide_p as slider_part rot=[0, 0, 0] at=[25, 0, 0]');

    // 2. Qualified `<partName>.<bodyName>` inserts indented `transform <bodyName>` inside `part <partName>:` and compiles cleanly.
    const qualSrc = [
      'part mech:',
      '  cylinder base d=40 h=10 at=[0,0,0]',
      '  box arm size=[40,12,12] at=[16,0,16]',
      'mate tilt_joint revolute mech.base mech.arm axis=y at=[0,0,10] limits=[-35, 35]',
    ].join('\n');
    const qualSpec = {
      name: 'mate:tilt_joint',
      kind: 'mate-rigid',
      mateKind: 'revolute',
      partA: 'mech.base',
      partB: 'mech.arm',
      axis: 'y',
      at: [0, 0, 10],
      min: -35,
      max: 35,
    };
    const qualRewritten = applyRigidMateSweepsToSource(qualSrc, [qualSpec], { 'mate:tilt_joint': -35 });
    assert.doesNotMatch(qualRewritten, /transform\s+mech\.arm/);
    assert.ok(
      qualRewritten.includes('\n  transform arm at=[0, 0, -10]\n  transform arm rot=[0, -35, 0]\n  transform arm at=[0, 0, 10]\nmate tilt_joint'),
      `expected indented transform statements inside part mech, got:\n${qualRewritten}`,
    );

    const tmp = mkdtempSync(join(tmpdir(), 'barocad-motion-qual-5912-'));
    try {
      const qualPath = join(tmp, 'qual-mech.barocad');
      writeFileSync(qualPath, qualSrc, 'utf8');
      const report = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, qualPath, '--out', join(tmp, 'out'), '--backend', 'cpu', '--cpu-mode', 'flat', '--size', '240x180', '--views', 'iso', '--motion', '--motion-frames', '3', '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(report.ok, true, JSON.stringify(report.errors));
      assert.deepEqual(report.motion.sweptParams, ['mate:tilt_joint']);
      assert.deepEqual(report.motion.noOpParams, []);
      assert.equal(report.motion.frames.length, 3);
      for (const frame of report.motion.frames) {
        assert.equal(frame.manifoldOk, true, `frame ${frame.index} errors=${JSON.stringify(frame.errors)}`);
        assert.deepEqual(frame.errors, []);
      }
      // Around +Y pivot [0,0,10], -35 deg lifts the +X arm upward (clear), while +35 deg swings it down into base (interference).
      assert.equal(report.motion.frames[0].interferenceCount, 0);
      assert.ok(report.motion.frames[2].interferenceCount >= 1);
      assert.notEqual(report.motion.frames[0].nonBackgroundRatio, report.motion.frames[2].nonBackgroundRatio);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('deduplicates clipMeshByPlane vertices, drops degenerate triangles, renormalizes normals, and clips CPU flat/shaded motion frames (#5912)', () => {
    const sec = { normal: [0, 0, -1], offset: 0 }; // Keeps z <= 0

    // Triangle A: v0 strictly on plane (z=0), v1 outside (z=10), v2 inside (z=-10) -> exactly 1 valid triangle, zero degenerates.
    // Triangle B: edge (v3, v4) on plane (z=0), v5 outside (z=10) -> 0 triangles (fully pruned).
    const mesh = {
      positions: new Float32Array([
        0, 0, 0,      // 0: on plane
        10, 0, 10,    // 1: outside
        0, 10, -10,   // 2: inside
        20, 0, 0,     // 3: on plane
        30, 0, 0,     // 4: on plane
        25, 10, 10,   // 5: outside
      ]),
      normals: new Float32Array([
        1, 0, 0,
        0, 1, 0,
        0, 0, 1,
        0, 0, 1,
        0, 0, 1,
        0, 0, -1,
      ]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    };
    const clipped = clipMeshByPlane(mesh, sec);
    assert.equal(clipped.indices.length, 3, `expected exactly 1 clipped triangle (3 indices), got ${clipped.indices.length}`);
    for (let t = 0; t + 2 < clipped.indices.length; t += 3) {
      const i0 = clipped.indices[t] * 3, i1 = clipped.indices[t + 1] * 3, i2 = clipped.indices[t + 2] * 3;
      const e1x = clipped.positions[i1] - clipped.positions[i0];
      const e1y = clipped.positions[i1 + 1] - clipped.positions[i0 + 1];
      const e1z = clipped.positions[i1 + 2] - clipped.positions[i0 + 2];
      const e2x = clipped.positions[i2] - clipped.positions[i0];
      const e2y = clipped.positions[i2 + 1] - clipped.positions[i0 + 1];
      const e2z = clipped.positions[i2 + 2] - clipped.positions[i0 + 2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      assert.ok(cx * cx + cy * cy + cz * cz > 1e-12, 'clipped mesh must not contain degenerate triangles');
    }
    for (let i = 0; i + 2 < clipped.normals.length; i += 3) {
      const len = Math.hypot(clipped.normals[i], clipped.normals[i + 1], clipped.normals[i + 2]);
      assert.ok(Math.abs(len - 1) < 1e-5, `expected unit-length interpolated normal, got ${len}`);
    }

    // Opposing normals [0, 0, 1] and [0, 0, -1] at midpoint t=0.5 must fall back to normalized a.n (unit length, no NaN/zero).
    const opposingMesh = {
      positions: new Float32Array([
        0, 0, -10,
        10, 0, -10,
        0, 10, 10,
      ]),
      normals: new Float32Array([
        0, 0, 1,
        0, 0, 1,
        0, 0, -1,
      ]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const opposingClipped = clipMeshByPlane(opposingMesh, sec);
    assert.equal(opposingClipped.indices.length, 6); // clipped quad -> 2 triangles
    for (let i = 0; i + 2 < opposingClipped.normals.length; i += 3) {
      const nx = opposingClipped.normals[i], ny = opposingClipped.normals[i + 1], nz = opposingClipped.normals[i + 2];
      assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz));
      assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-5, `expected unit normal after opposing-normal lerp, got [${nx},${ny},${nz}]`);
    }

    // Motion CPU flat & shaded modes must apply `render: section` clipping identically to static views.
    const uncutMotionSrc = `
param slide_x = 0 [0..20]
part cut_motion:
  box outer size=[50, 50, 30] at=[slide_x, 0, 15]
`.trim();
    const cutMotionSrc = `render:\n  section z offset=15\n${uncutMotionSrc}`;
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-motion-section-cpu-5912-'));
    try {
      const uncutPath = join(tmp, 'uncut.barocad');
      const cutPath = join(tmp, 'cut.barocad');
      writeFileSync(uncutPath, uncutMotionSrc, 'utf8');
      writeFileSync(cutPath, cutMotionSrc, 'utf8');
      for (const mode of ['flat', 'shaded']) {
        const uncutRep = JSON.parse(execFileSync(
          process.execPath,
          [SCRIPT_PATH, uncutPath, '--out', join(tmp, `uncut-${mode}`), '--views', 'front', '--motion', '--motion-frames', '2', '--motion-view', 'front', '--size', '200x150', '--backend', 'cpu', '--cpu-mode', mode, '--json'],
          { encoding: 'utf8', timeout: 120_000 },
        ).trim());
        const cutRep = JSON.parse(execFileSync(
          process.execPath,
          [SCRIPT_PATH, cutPath, '--out', join(tmp, `cut-${mode}`), '--views', 'front', '--motion', '--motion-frames', '2', '--motion-view', 'front', '--size', '200x150', '--backend', 'cpu', '--cpu-mode', mode, '--json'],
          { encoding: 'utf8', timeout: 120_000 },
        ).trim());
        assert.equal(uncutRep.ok, true, JSON.stringify(uncutRep.errors));
        assert.equal(cutRep.ok, true, JSON.stringify(cutRep.errors));
        const uncutPx = decodePngToRgba(readFileSync(uncutRep.motion.frames[0].imagePath)).rgba;
        const cutPx = decodePngToRgba(readFileSync(cutRep.motion.frames[0].imagePath)).rgba;
        let diffPx = 0;
        for (let i = 0; i < uncutPx.length; i += 4) {
          if (Math.abs(uncutPx[i] - cutPx[i]) + Math.abs(uncutPx[i + 1] - cutPx[i + 1]) + Math.abs(uncutPx[i + 2] - cutPx[i + 2]) > 20) diffPx++;
        }
        assert.ok(diffPx > 300, `expected --motion --backend cpu --cpu-mode ${mode} to honor render: section (diffPx=${diffPx})`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('honors rectangular --size on --cpu-mode flat/shaded + --mask (#5907), wires static --dof-aperture (#5884), and hardens WebGPU --mask (#5883)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-rect-mask-dof-'));
    try {
      const darkSrc = `
material dark_iron base="#1f242c" metalness=0.68 roughness=0.52
part dark_housing:
  box base_plate size=[80, 40, 20] at=[0, 0, 10] material=dark_iron
`.trim();
      const inputPath = join(tmp, 'rect.barocad');
      writeFileSync(inputPath, darkSrc, 'utf8');

      for (const mode of ['flat', 'shaded']) {
        const outDir = join(tmp, `out-${mode}`);
        const report = JSON.parse(execFileSync(
          process.execPath,
          [SCRIPT_PATH, inputPath, '--backend', 'cpu', '--cpu-mode', mode, '--mask', '--views', 'iso', '--size', '400x300', '--out', outDir, '--json'],
          { encoding: 'utf8', timeout: 120_000 },
        ).trim());
        assert.equal(report.ok, true, JSON.stringify(report.errors));
        assert.equal(report.views[0].width, 400);
        assert.equal(report.views[0].height, 300);
        const viewImg = decodePngToRgba(readFileSync(join(outDir, 'iso.png')));
        const maskImg = decodePngToRgba(readFileSync(join(outDir, 'iso-mask.png')));
        assert.equal(viewImg.width, 400);
        assert.equal(viewImg.height, 300);
        assert.equal(maskImg.width, 400);
        assert.equal(maskImg.height, 300);
        let fg = 0;
        for (let i = 0; i < maskImg.rgba.length; i += 4) {
          const r = maskImg.rgba[i], g = maskImg.rgba[i + 1], b = maskImg.rgba[i + 2];
          assert.ok((r === 0 || r === 255) && r === g && g === b, 'mask must be strictly binary');
          if (r === 255) fg++;
        }
        assert.ok(fg / (400 * 300) > 0.15, `expected solid rectangular ${mode} mask, got ${(fg / (400 * 300)).toFixed(4)}`);
      }

      // Verify static WebGPU pipeline wires --dof-aperture into depthOfField and resets all material flags + uses viewer.capture() for --mask.
      const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
      assert.match(scriptSrc, /dofAperture:\s*options\.dofAperture\s*\?\?\s*DEFAULT_DOF_APERTURE/);
      assert.match(scriptSrc, /depthOfField:\s*\{\s*focusDistance,\s*aperture:\s*opts\.dofAperture \* 24/);
      assert.match(scriptSrc, /transmission:\s*0,\s*film:\s*0,\s*finish:\s*null,\s*surfaceFinish:\s*null/);
      assert.match(scriptSrc, /const cap = await viewer\.capture\(\)/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('renders wood_grain, turned brass, mirror chrome, emissive-through-glass, AR sapphire, and frosted LED glow in CPU studio (#5891, #5843, #5834, #5824)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-cpu-pbr-parity-'));
    try {
      // 1. #5891 + #5843: wood_grain plinth + seam-free brushed_metal deck + emissive filament inside glass tube
      const ampPath = join(tmp, 'amp.barocad');
      writeFileSync(ampPath, [
        'material walnut_mat base="#5c3a21" metalness=0.03 roughness=0.52 clearcoat=0.18 finish=wood_grain finish_scale=1.5 finish_strength=0.80 finish_axis=y',
        'material chassis_mat base="#2c3036" metalness=0.84 roughness=0.34 finish=brushed_metal finish_scale=1.2 finish_strength=0.72 finish_axis=y',
        'material glass_mat base="#dbeafe" metalness=0.02 roughness=0.04 transmission=0.88 ior=1.52 clearcoat=0.9',
        'material filament_mat base="#ff7a18" emissive="#ff7a18" emissive_strength=10',
        'box plinth size=[120, 160, 16] at=[0, 0, 8] material=walnut_mat',
        'box deck size=[100, 130, 30] at=[0, 0, 31] material=chassis_mat',
        'cylinder fil r=2.2 h=24 at=[0, 0, 62] material=filament_mat',
        'cylinder bulb r=15 h=42 at=[0, 0, 67] material=glass_mat',
      ].join('\n'));
      const ampOut = join(tmp, 'out-amp');
      const ampReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, ampPath, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light', '--views', 'iso', '--size', '320x240', '--out', ampOut, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(ampReport.ok, true, JSON.stringify(ampReport.errors));
      const ampImg = decodePngToRgba(readFileSync(join(ampOut, 'iso.png')));
      // Verify glowing orange-gold emissive filament pixels survive glass transmission with high R > 230 & R - B > 110
      let brightFilamentPx = 0;
      for (let i = 0; i < ampImg.rgba.length; i += 4) {
        if (ampImg.rgba[i] > 230 && ampImg.rgba[i + 1] > 140 && ampImg.rgba[i] - ampImg.rgba[i + 2] > 110) {
          brightFilamentPx++;
        }
      }
      assert.ok(brightFilamentPx >= 20, `expected luminous emissive filament pixels through glass (>=20), got ${brightFilamentPx}`);

      // 2. #5824: dark dial under sapphire crystal + frosted acrylic housing with embedded blue LED ring
      const chronoPath = join(tmp, 'chrono.barocad');
      writeFileSync(chronoPath, [
        'material frosted_mat base="#dbeaff" metalness=0.0 roughness=0.45 transmission=0.58 ior=1.49',
        'material led_mat base="#4da6ff" metalness=0.0 roughness=0.20 emissive="#4da6ff" emissive_strength=3.5',
        'material dial_mat base="#151920" metalness=0.35 roughness=0.38',
        'material sapphire_mat base="#eef5ff" metalness=0.0 roughness=0.03 transmission=0.88 ior=1.77',
        'cylinder acrylic_base r=44 h=14 at=[0,0,7] material=frosted_mat',
        'shell acrylic_base t=3.0 open=top',
        'sketch led_sk on xz:',
        '  polygon [[31,3.0],[38,3.0],[38,9.5],[31,9.5]]',
        'revolve led_ring from led_sk axis=z material=led_mat',
        'cylinder dial_plate r=26.9 h=1.5 at=[0,0,15] material=dial_mat',
        'dome sapphire_crystal r=26.5 wall=1.5 at=[0,0,16] material=sapphire_mat',
      ].join('\n'));
      const chronoOut = join(tmp, 'out-chrono');
      const chronoReport = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, chronoPath, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light', '--views', 'iso', '--size', '320x240', '--out', chronoOut, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(chronoReport.ok, true, JSON.stringify(chronoReport.errors));
      const chronoImg = decodePngToRgba(readFileSync(join(chronoOut, 'iso.png')));
      // Verify dark dial remains dark (< 85 luma) under sapphire AND blue LED glow pixels (B > 215 && B - R > 25) appear!
      let darkDialPx = 0;
      let blueGlowPx = 0;
      for (let i = 0; i < chronoImg.rgba.length; i += 4) {
        const r = chronoImg.rgba[i], g = chronoImg.rgba[i + 1], b = chronoImg.rgba[i + 2];
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (luma < 85) darkDialPx++;
        if (b > 215 && b - r > 25) blueGlowPx++;
      }
      assert.ok(darkDialPx >= 300, `expected crisp dark dial under sapphire (>=300 dark pixels), got ${darkDialPx}`);
      assert.ok(blueGlowPx >= 400, `expected glowing blue LED / frosted acrylic scatter (>=400 blue-glow pixels), got ${blueGlowPx}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('splits paint_face bodies into per-material sub-meshes without leaking base finish (#5959)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-paint-face-5959-'));
    try {
      const podPath = join(tmp, 'two_tone_pod.barocad');
      writeFileSync(podPath, [
        'material mat_top preset=ceramic_ivory',
        'material mat_bot preset=carbon_twill_gloss',
        'part two_tone_pod:',
        '  sketch s0 on yz at=[-50, 0, 0]:',
        '    ellipse rx=16 ry=12',
        '  sketch s1 on yz at=[0, 0, 0]:',
        '    ellipse rx=30 ry=20',
        '  sketch s2 on yz at=[50, 0, 0]:',
        '    ellipse rx=14 ry=10',
        '  loft hull from [s0, s1, s2] smooth=true material=mat_bot',
        '  split_face hull face=all curve=[[-55, -35, 2], [-15, -35, 6], [20, -35, -3], [55, -35, 3]] dir=[0, 1, 0]',
        '  paint_face hull face=all side=+z material=mat_top',
      ].join('\n'));
      const outDir = join(tmp, 'out-pod');
      const report = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, podPath, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light', '--views', 'iso', '--size', '320x240', '--out', outDir, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(report.ok, true, JSON.stringify(report.errors));
      assert.equal(report.bodyCount, 1);
      const img = decodePngToRgba(readFileSync(join(outDir, 'iso.png')));
      let ivoryPx = 0;
      let carbonPx = 0;
      for (let i = 0; i < img.rgba.length; i += 4) {
        const r = img.rgba[i], g = img.rgba[i + 1], b = img.rgba[i + 2];
        // Exclude bright cool studio background (#eef2f6 -> b > r); glossy carbon twill on light studio sits in dark charcoal (<75) once #5980 removes fake curved-surface cavity darkening
        if (r > 180 && g > 175 && b > 165 && r >= b - 2 && Math.max(r, g, b) < 238) ivoryPx++;
        if (r < 75 && g < 75 && b < 80) carbonPx++;
      }
      assert.ok(ivoryPx >= 800, `expected ivory ceramic painted faces (>=800 px), got ${ivoryPx}`);
      assert.ok(carbonPx >= 400, `expected dark carbon unpainted faces (>=400 px), got ${carbonPx}`);

      // Unit-check buildScenePayload sub-mesh split, finish isolation, color-only fallback, and malformed JSON resilience.
      const mockBody = {
        key: 'b1',
        mesh: {
          positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 0, 10, 10]),
          normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
          faceOfVertex: new Float32Array([0, 0, 0, 1, 1, 1]),
          faces: [{ index: 0, name: 'n1.bot' }, { index: 1, name: 'n1.top' }],
          edgeLines: new Float32Array([0, 0, 0, 10, 0, 0]),
        },
      };
      const payload = buildScenePayload(
        {
          render: { bodyAppearances: { b1: { color: '#101215', metallic: 0.18, roughness: 0.12, clearcoat: 1, finish: 'carbon_weave', finishScale: 1.15, finishStrength: 0.95 } } },
          doc: {
            bodies: { b1: { name: 'pod', faces: { 'n1.top': '#e8e4dc' } } },
            render: {
              materials: {
                'barocad:faceMaterial:b1:n1.top': 'mat_top',
                'barocad:faceMatDef:mat_top': JSON.stringify({ base: '#e8e4dc', metalness: 0, roughness: 0.04, clearcoat: 1 }),
              },
            },
          },
        },
        [mockBody],
      );
      assert.equal(payload.bodies.length, 2);
      const topGrp = payload.bodies.find((b) => b.color === '#e8e4dc');
      const botGrp = payload.bodies.find((b) => b.color === '#101215');
      assert.ok(topGrp && botGrp);
      assert.equal(topGrp.finish, undefined, 'painted faceMatDef must not inherit base carbon_weave finish');
      assert.equal(topGrp.metallic, 0);
      assert.equal(topGrp.roughness, 0.04);
      assert.deepEqual(botGrp.finish, { kind: 'carbon_weave', scale: 1.15, strength: 0.95 });
      assert.equal(payload.bodies[0].edgeSegments.length, 6);
      assert.equal(payload.bodies[1].edgeSegments.length, 0);

      // Malformed barocad:faceMatDef JSON falls back safely to color-only override without throwing
      const fallbackPayload = buildScenePayload(
        {
          render: { bodyAppearances: { b1: { color: '#222222', metallic: 0.8, roughness: 0.3 } } },
          doc: {
            bodies: { b1: { name: 'pod', faces: { 'n1.top': '#ff5500' } } },
            render: {
              materials: {
                'barocad:faceMaterial:b1:n1.top': 'broken_mat',
                'barocad:faceMatDef:broken_mat': '{not-json',
              },
            },
          },
        },
        [mockBody],
      );
      assert.equal(fallbackPayload.bodies.length, 2);
      const orange = fallbackPayload.bodies.find((b) => b.color === '#ff5500');
      assert.ok(orange);
      assert.equal(orange.metallic, 0.8);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('#5892 #5893: parses --isolate/--ghost-opacity/--floor/--section-outline, matches target prefixes, projects callouts, and avoids label overlap', async () => {
    const {
      matchesIsolateTarget,
      projectPointToScreen,
      layoutCalloutLabels,
      parseGhostOpacity,
      parseFloorMode,
      parseSectionOutline,
      parseIsolateTargets,
    } = await import('./barocad-callout-overlay.mjs');

    const parsed = parseCliArgs([
      'chamber.barocad',
      '--isolate', 'heater,coil',
      '--ghost-opacity', '0.18',
      '--floor', 'dots',
      '--section-outline', '#3b82f6',
    ]);
    assert.deepEqual(parsed.isolateTargets, ['heater', 'coil']);
    assert.equal(parsed.ghostOpacity, 0.18);
    assert.equal(parsed.floor, 'dots');
    assert.equal(parsed.sectionOutline, '#3b82f6');

    assert.throws(() => parseGhostOpacity('0.01'));
    assert.throws(() => parseGhostOpacity('0.9'));
    assert.throws(() => parseGhostOpacity(''));
    assert.throws(() => parseFloorMode('grid'));
    assert.throws(() => parseSectionOutline('blue'));
    assert.throws(() => parseIsolateTargets(''));

    assert.equal(matchesIsolateTarget('heater', ['heater']), true);
    assert.equal(matchesIsolateTarget('heater_1', ['heater']), true);
    assert.equal(matchesIsolateTarget('heater.coil', ['heater']), true);
    assert.equal(matchesIsolateTarget('heater_shell', ['heater2']), false);
    assert.equal(matchesIsolateTarget('chamber', ['heater']), false);

    const sec = buildSectionClipPlane(
      { section: { axis: 'y', offset: 2, flip: true, outline: '#3b82f6', outlineWidth: 3 } },
      {},
      '#ff0000',
    );
    assert.equal(sec.flip, true);
    assert.deepEqual(sec.normal, [0, 1, 0]);
    assert.equal(sec.offset, 2);
    assert.equal(sec.outline, '#ff0000');
    assert.equal(sec.outlineWidth, 3);

    const payload = buildScenePayload({
      render: { isolate: { targets: ['h1'], ghostOpacity: 0.12 }, floor: 'dots', bodyAppearances: {} },
      callouts: [{ label: 'Heater', at: [0, 0, 10] }],
      doc: { bodies: { b1: { name: 'h1' } }, render: { materials: {} } },
    }, [{ key: 'b1', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } }], 'studio-warm', undefined, { floor: 'none' });
    assert.deepEqual(payload.isolate, { targets: ['h1'], ghostOpacity: 0.12 });
    assert.equal(payload.floor, 'none');
    assert.deepEqual(payload.callouts, [{ label: 'Heater', at: [0, 0, 10] }]);

    // Perspective projection centers target at (width/2, height/2) and rejects points behind camera.
    const camPersp = { projection: 'perspective', position: [0, -100, 0], target: [0, 0, 0], up: [0, 0, 1], fovY: 45 };
    const centerPx = projectPointToScreen([0, 0, 0], camPersp, 800, 600);
    assert.ok(Math.abs(centerPx.x - 400) < 1e-6 && Math.abs(centerPx.y - 300) < 1e-6);
    assert.equal(projectPointToScreen([0, -200, 0], camPersp, 800, 600), null);

    // Orthographic projection maps exact halfHeight bounds.
    const camOrtho = { projection: 'orthographic', position: [0, -100, 0], target: [0, 0, 0], up: [0, 0, 1], orthoHalfHeight: 50 };
    const topPx = projectPointToScreen([0, 0, 25], camOrtho, 800, 600);
    assert.ok(Math.abs(topPx.y - 150) < 1e-6);

    // Bounding-box overlap nudge separates stacked callouts cleanly inside canvas bounds.
    const laid = layoutCalloutLabels([
      { label: 'Alpha', anchor: { x: 400, y: 300 }, preferred: { x: 400, y: 300 } },
      { label: 'Beta', anchor: { x: 400, y: 300 }, preferred: { x: 400, y: 300 } },
      { label: 'Gamma', anchor: { x: 400, y: 300 }, preferred: { x: 400, y: 300 } },
    ], 800, 600);
    assert.equal(laid.length, 3);
    for (let i = 0; i < laid.length; i++) {
      assert.ok(laid[i].x >= 14 && laid[i].x + laid[i].w <= 786);
      assert.ok(laid[i].y >= 14 && laid[i].y + laid[i].h <= 586);
      for (let j = i + 1; j < laid.length; j++) {
        const a = laid[i], b = laid[j];
        const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        assert.equal(overlaps, false, `callout ${a.label} overlaps ${b.label}`);
      }
    }
  });

  it('produces 5 distinct lighting/backdrop/clay rigs for all render: look presets (#5942)', () => {
    const looks = ['dark-rim', 'matte-black', 'warm-hero', 'studio-white', 'cad-clay'];
    const styles = looks.map((look) => resolveStudioStyle({ look }, 'cad'));
    const rigs = styles.map((st) => buildViewerRigConfig(st));
    const bgs = new Set(styles.map((st) => st.background.toLowerCase()));
    assert.equal(bgs.size, 5, `expected 5 unique backgrounds across looks, got ${[...bgs].join(', ')}`);
    const sigs = new Set(styles.map((st, i) => JSON.stringify({
      bg: st.background,
      env: st.envPreset,
      exp: st.exposure,
      clay: st.clayOverride,
      tm: rigs[i].environment.toneMapping,
      amb: rigs[i].environment.ambient,
      lights: rigs[i].lights,
      catcher: rigs[i].shadowCatcher,
    })));
    assert.equal(sigs.size, 5, 'every render: look preset must have a distinct rig configuration');
    assert.equal(styles[4].clayOverride, true);
    assert.equal(styles[0].clayOverride, false);
    assert.equal(styles[1].clayOverride, false);
    assert.equal(styles[2].clayOverride, false);
    assert.equal(styles[3].clayOverride, false);
    assert.equal(resolveStudioStyle({ look: 'cad-clay' }, 'studio-warm').clayOverride, false);
  });

  it('FONT_5X7 covers full A-Z, 0-9, and contact-sheet punctuation without dropping glyphs (#5977)', async () => {
    const { FONT_5X7, stitchMotionContactSheetPng } = await import('./barocad-motion-verify.mjs');
    const required = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.:/=()+% ';
    for (const ch of required) {
      const glyph = FONT_5X7[ch];
      assert.ok(Array.isArray(glyph) && glyph.length === 7, `missing 7-row glyph for "${ch}"`);
      for (const row of glyph) {
        assert.equal(row.length, 5, `glyph "${ch}" row must be 5 bits wide`);
      }
      if (ch !== ' ') {
        assert.ok(glyph.some((r) => r.includes('1')), `glyph "${ch}" must have at least one lit pixel`);
      }
    }
    const dir = mkdtempSync(join(tmpdir(), 'barocad-font-5977-'));
    try {
      const w = 260;
      const h = 80;
      const blank = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        blank[i * 4] = 20;
        blank[i * 4 + 1] = 24;
        blank[i * 4 + 2] = 32;
        blank[i * 4 + 3] = 255;
      }
      const outPath = join(dir, 'sheet.png');
      stitchMotionContactSheetPng(
        [{ width: w, height: h, rgba: blank }, { width: w, height: h, rgba: blank }],
        ['SIDE', 'depth_x=10.5(mm)'],
        outPath,
        [20, 24, 32],
      );
      const decoded = decodePngToRgba(readFileSync(outPath));
      // Check every character slot in "SIDE" (tile 0) and "depth_x=10.5(mm)" (tile 1) has bright white pixels!
      // stitchMotionContactSheetPng places tiles edge-to-edge (ox = col * cellW) and calls drawLabelOnRgba at (ox + 12, oy + 12) with padX=10, padY=6, charW=12.
      const countLitInChar = (tileOx, charIdx) => {
        const x0 = tileOx + 12 + 10 + charIdx * 12;
        const y0 = 12 + 6;
        let lit = 0;
        for (let dy = 0; dy < 14; dy++) {
          for (let dx = 0; dx < 10; dx++) {
            const o = ((y0 + dy) * decoded.width + (x0 + dx)) * 4;
            if (decoded.rgba[o] > 230 && decoded.rgba[o + 1] > 230 && decoded.rgba[o + 2] > 230) lit++;
          }
        }
        return lit;
      };
      for (let ci = 0; ci < 'SIDE'.length; ci++) {
        assert.ok(countLitInChar(0, ci) >= 20, `expected non-blank pixels for SIDE[${ci}] ("${'SIDE'[ci]}")`);
      }
      const tile1Ox = w;
      const label2 = 'depth_x=10.5(mm)';
      for (let ci = 0; ci < label2.length; ci++) {
        assert.ok(countLitInChar(tile1Ox, ci) >= 8, `expected non-blank pixels for "${label2}"[${ci}] ("${label2[ci]}")`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('#5890 & #5910: formats budget-deferred interference pairs honestly (never 0.00 mm^3), exposes JSON flags, and fails manifoldOk on budget errors', () => {
    const clearance = {
      overlappingPairs: [
        { bodyA: 'tube_l.base.cup', bodyB: 'tube_l.scr_0.head', interferenceVolumeMm3: 0.39, minClearanceMm: 0, exactVolumeStatus: 'measured', exactVolumeMm3: 0.39 },
        { bodyA: 'tube_l.base.cup', bodyB: 'tube_l.scr_1.head', interferenceVolumeMm3: 0, minClearanceMm: 0, volumeDeferred: true, exactVolumeStatus: 'deferred_budget', exactVolumeMm3: null },
        { bodyA: 'tube_l.base.cup', bodyB: 'tube_l.scr_2.head', interferenceVolumeMm3: 0, minClearanceMm: 0, volumeDeferred: true, exactVolumeStatus: 'deferred_budget', exactVolumeMm3: null },
      ],
      exactBudgetExceeded: true,
      exactVolumeDeferredCount: 2,
    };
    assert.equal(formatInterferencePairLabel(clearance.overlappingPairs[0]), 'tube_l.base.cup <-> tube_l.scr_0.head (0.39 mm^3)');
    assert.equal(formatInterferencePairLabel(clearance.overlappingPairs[1]), 'tube_l.base.cup <-> tube_l.scr_1.head (deferred: budget exceeded)');

    const warn = formatClearanceInterferenceWarning(clearance, 0.39);
    assert.ok(warn && !warn.includes('(0.00 mm^3)'), `warning must never report deferred pairs as (0.00 mm^3): ${warn}`);
    assert.match(warn, /2 pair\(s\) deferred due to exact Boolean budget/);
    assert.match(warn, /tube_l\.scr_1\.head \(deferred: budget exceeded\)/);

    const summary = summarizeDeferredClearance(clearance);
    assert.equal(summary.exactBudgetExceeded, true);
    assert.equal(summary.deferredInterferencePairCount, 2);
    assert.deepEqual(summary.deferredInterferencePairs, [
      { bodyA: 'tube_l.base.cup', bodyB: 'tube_l.scr_1.head' },
      { bodyA: 'tube_l.base.cup', bodyB: 'tube_l.scr_2.head' },
    ]);

    // Non-budget clearance summary omits exactBudgetExceeded noise.
    assert.deepEqual(summarizeDeferredClearance({ overlappingPairs: [clearance.overlappingPairs[0]] }), {});

    // #5910: FILLET_BUDGET_EXCEEDED and BOOLEAN_BUDGET_EXCEEDED mark manifoldOk=false.
    assert.equal(isManifoldOk({ errors: ['n14: [FILLET_BUDGET_EXCEEDED] fillet exceeded its 12000 ms budget'] }), false);
    assert.equal(isManifoldOk({ errors: ['[BOOLEAN_BUDGET_EXCEEDED] analytic intersection exceeded budget'] }), false);
    assert.equal(isManifoldOk({ errors: [] }), true);
  });

  it('parses --tour/--tour-video, keeps az/el tour cameras upright, biases callout side=, and renders CPU storyboard + manifest (#5894)', () => {
    // 1. CLI flags
    const a1 = parseCliArgs(['demo.barocad', '--tour']);
    assert.equal(a1.tour, true);
    assert.equal(a1.tourName, '');
    const a2 = parseCliArgs(['demo.barocad', '--tour', 'inspection', '--tour-video']);
    assert.equal(a2.tour, true);
    assert.equal(a2.tourName, 'inspection');
    assert.equal(a2.tourVideo, 'auto');
    const a3 = parseCliArgs(['demo.barocad', '--tour=custom_tour', '--tour-video=out.mp4']);
    assert.equal(a3.tourName, 'custom_tour');
    assert.equal(a3.tourVideo, 'out.mp4');
    assert.throws(() => parseCliArgs(['demo.barocad', '--tour=123bad']), /Invalid --tour name/);

    // 2. Tour camera view spec keeps +Z upright (regression guard on orthonormalizeUp arg order) and handles nadir/zenith
    const vAz = resolveTourStepViewSpec({ az: 38, el: 26, zoom: 1.1 });
    assert.ok(vAz.up[2] > 0.5, `expected upright +Z up vector, got ${JSON.stringify(vAz.up)}`);
    assert.ok(Math.abs(vAz.dir[0] * vAz.up[0] + vAz.dir[1] * vAz.up[1] + vAz.dir[2] * vAz.up[2]) < 1e-6);
    const vZenith = resolveTourStepViewSpec({ pos: [0, 0, 100], target: [0, 0, 0] });
    assert.deepEqual(vZenith.up, [1, 0, 0]);
    const vHero = resolveTourStepViewSpec({ view: 'hero-low', zoom: 1.2 });
    assert.equal(vHero.fovY, 32);
    assert.ok(vHero.fill > 0.9);

    // 3. Tour selection & actionable errors
    assert.throws(() => selectTourSpec({ tours: [] }), /No tour: block declared/);
    const tPicked = selectTourSpec({ tours: [{ name: 'a', steps: [] }, { name: 'b', steps: [] }] }, 'b');
    assert.equal(tPicked.name, 'b');
    assert.throws(() => selectTourSpec({ tours: [{ name: 'a', steps: [] }] }, 'missing'), /available tours: a/);

    // 4. Callout side=left|right|top|bottom placement bias
    const placedSides = layoutCalloutLabels([
      { label: 'LeftLbl', anchor: { x: 400, y: 300 }, side: 'left' },
      { label: 'RightLbl', anchor: { x: 400, y: 300 }, side: 'right' },
      { label: 'TopLbl', anchor: { x: 400, y: 300 }, side: 'top' },
      { label: 'BotLbl', anchor: { x: 400, y: 300 }, side: 'bottom' },
    ], 800, 600);
    assert.ok(placedSides[0].x + placedSides[0].w < 400, 'side=left should place label left of anchor');
    assert.ok(placedSides[1].x > 400, 'side=right should place label right of anchor');
    assert.ok(placedSides[2].y + placedSides[2].h < 300, 'side=top should place label above anchor');
    assert.ok(placedSides[3].y > 300, 'side=bottom should place label below anchor');

    // 5. End-to-end CLI --tour CPU studio render -> step-01..03.png, storyboard.png, manifest.json
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-5894-'));
    try {
      const file = join(tmp, 'tour-demo.barocad');
      writeFileSync(file, [
        'param lift = 0 [0..14]',
        'part housing:',
        '  box b size=[40, 30, 24] at=[0, 0, 12]',
        '  anchor rim at=[20, 0, 24]',
        'part pin:',
        '  cylinder p r=5 h=16 axis=z at=[0, 0, 26 + lift]',
        'place housing as h at=[0, 0, 0]',
        'place pin as p at=[0, 0, 0]',
        'tour inspection:',
        '  step "Overview":',
        '    camera az=35 el=25',
        '    callout "Housing Rim" at=h.rim side=right',
        '    caption "Base configuration"',
        '  step "Cutaway":',
        '    camera iso zoom=1.1',
        '    section y offset=0 outline="#3b82f6"',
        '    caption "Y=0 cutaway"',
        '  step "Lifted Pin":',
        '    camera az=40 el=20',
        '    isolate p ghost_opacity=0.14',
        '    param lift=10',
        '    caption "Pin lifted +10 mm"',
      ].join('\n'), 'utf8');
      const outDir = join(tmp, 'out');
      const raw = execFileSync(process.execPath, [
        SCRIPT_PATH, file, '--out', outDir, '--backend', 'cpu', '--cpu-mode', 'studio',
        '--size', '160x120', '--views', 'iso', '--tour', 'inspection', '--json',
      ], { encoding: 'utf8' });
      const report = JSON.parse(raw);
      assert.equal(report.ok, true);
      assert.equal(report.tour.tourName, 'inspection');
      assert.equal(report.tour.stepCount, 3);
      assert.ok(existsSync(report.tour.storyboardPath));
      assert.ok(existsSync(report.tour.manifestPath));
      for (let i = 0; i < 3; i++) {
        assert.ok(existsSync(report.tour.steps[i].imagePath));
        assert.ok(report.tour.steps[i].nonBackgroundRatio > 0.01);
      }
      assert.deepEqual(report.tour.steps[2].params, { lift: 10 });
      const manifest = JSON.parse(readFileSync(report.tour.manifestPath, 'utf8'));
      assert.equal(manifest.tourName, 'inspection');
      assert.equal(manifest.steps.length, 3);

      // 6. R2 blockers (#5894):
      // (a) rewriteBarocadParamValues with { canonicalUnits: true } converts cm/rad back to declared units,
      //     replaces full expression RHS (10 + 5, w / 2), and never touches indented tour step param lines.
      const unitExprSrc = [
        'param stroke_cm = 1 cm [0..5 cm]',
        'param ang_rad = 0.5 rad [0..2 rad]',
        'param expr_lift = 10 + 5',
        'param w = 40',
        'param h = w / 2',
        'part block:',
        '  box b size=[20, 20, h] at=[0, 0, h / 2 + stroke_cm] rot=[0, 0, ang_rad]',
        '  anchor marker at=[stroke_cm, expr_lift, h]',
        'place block as blk at=[0, 0, 0]',
        'tour units_check:',
        '  step "Base":',
        '    camera iso target=[0, 0, h]',
        '    section z offset=expr_lift',
        '    callout "Marker" at=blk.marker',
        '  step "Overridden":',
        '    camera iso target=[0, 0, h]',
        '    section z offset=expr_lift',
        '    callout "Marker" at=blk.marker',
        '    callout "Angle" at=[cos(ang_rad) * 10, sin(ang_rad) * 10, 0]',
        '    param stroke_cm=3 cm',
        '    param ang_rad=1.5 rad',
        '    param expr_lift=35',
        '    param h=42',
      ].join('\n');
      const rewrittenCanon = rewriteBarocadParamValues(unitExprSrc, {
        stroke_cm: 30,
        ang_rad: (1.5 * 180) / Math.PI,
        expr_lift: 35,
        h: 42,
      }, { canonicalUnits: true });
      assert.match(rewrittenCanon, /^param stroke_cm = 3 cm \[0\.\.5 cm\]$/m);
      assert.match(rewrittenCanon, /^param ang_rad = 1\.5 rad \[0\.\.2 rad\]$/m);
      assert.match(rewrittenCanon, /^param expr_lift = 35$/m);
      assert.match(rewrittenCanon, /^param h = 42$/m);
      assert.match(rewrittenCanon, /^ {4}param stroke_cm=3 cm$/m, 'indented tour param must stay untouched');

      // (b) Live CLI --tour + nested --tour-video path with spaces/parens:
      //     re-evaluates step callouts, section offset, and camera target with overridden params + creates parent dirs.
      const unitFile = join(tmp, 'tour-units.barocad');
      writeFileSync(unitFile, unitExprSrc, 'utf8');
      const unitOutDir = join(tmp, 'out-units');
      const nestedVideoDir = join(tmp, 'nested (tour dir)', 'sub');
      const nestedVideoPath = join(nestedVideoDir, 'demo (v2).mp4');
      const unitRaw = execFileSync(process.execPath, [
        SCRIPT_PATH, unitFile, '--out', unitOutDir, '--backend', 'cpu', '--cpu-mode', 'flat',
        '--size', '160x120', '--views', 'iso', '--tour', 'units_check', '--tour-video', nestedVideoPath, '--json',
      ], { encoding: 'utf8' });
      const unitReport = JSON.parse(unitRaw);
      assert.equal(unitReport.ok, true, `unit tour failed: ${JSON.stringify(unitReport.errors)}`);
      assert.equal(unitReport.errors.length, 0);
      assert.ok(existsSync(nestedVideoDir), 'nested --tour-video parent directory must be created');
      if (findFfmpegBinary()) {
        assert.ok(existsSync(nestedVideoPath), 'nested --tour-video MP4 must be written');
      }
      const stepBase = unitReport.tour.steps[0];
      const stepOver = unitReport.tour.steps[1];
      assert.deepEqual(stepBase.callouts[0].at, [10, 15, 20]);
      assert.equal(stepBase.section.offset, 15);
      assert.deepEqual(stepBase.camera.target, [0, 0, 20]);
      assert.deepEqual(stepOver.callouts[0].at, [30, 35, 42], 'step callout at= must re-evaluate with overridden params');
      assert.ok(Math.abs(stepOver.callouts[1].at[0] - Math.cos(1.5) * 10) < 1e-3, 'rad param cos(1.5 rad) must not corrupt by 57.3x');
      assert.ok(Math.abs(stepOver.callouts[1].at[1] - Math.sin(1.5) * 10) < 1e-3, 'rad param sin(1.5 rad) must not corrupt by 57.3x');
      assert.equal(stepOver.section.offset, 35, 'step section offset= must re-evaluate with overridden expr_lift=35');
      assert.deepEqual(stepOver.camera.target, [0, 0, 42], 'step camera target= must re-evaluate with overridden h=42');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('#5807 static vs --motion frame 0 interferenceVolumeMm3 exact parity and zero cross-frame drift when sweptParams is empty', async () => {
    // 1. Unit proof: jittering clearance mock + staticBaseline reuse guarantees exact 1:1 parity across all unchanged frames
    let clearanceCalls = 0;
    const mockCompiled = {
      ok: true,
      doc: { bodies: { b0: { name: 'collar' }, b1: { name: 'column' } } },
      evalResult: {
        ok: true,
        bodies: [
          { key: 'b0', centroid: [0, 0, 5], volume: 1000, mesh: { positions: new Float32Array([0, 0, 0, 10, 10, 10]), indices: new Uint32Array([0, 1, 0]) } },
          { key: 'b1', centroid: [2, 0, 5], volume: 1000, mesh: { positions: new Float32Array([2, 0, 0, 12, 10, 10]), indices: new Uint32Array([0, 1, 0]) } },
        ],
      },
      checks: [],
      kernelErrors: [],
    };
    const staticClearance = {
      overlappingPairs: [{ bodyA: 'collar', bodyB: 'column', interferenceVolumeMm3: 206.486626, minClearanceMm: 0 }],
      totalInterferenceVolumeMm3: 206.486626,
      minClearanceMm: 0,
    };
    const jitterCore = {
      compileBarocad: () => mockCompiled,
      analyzeBarocadAssemblyClearance: () => {
        clearanceCalls++;
        const v = 300 + clearanceCalls * 25.5;
        return {
          overlappingPairs: [{ bodyA: 'collar', bodyB: 'column', interferenceVolumeMm3: v, minClearanceMm: 0 }],
          totalInterferenceVolumeMm3: v,
          minClearanceMm: 0,
        };
      },
      evaluateDoc: () => mockCompiled.evalResult,
    };
    const src = 'param quill_drop = 0  # [0..35]\nbox collar size=[10,10,10] at=[0,0,5]\nbox column size=[10,10,10] at=[2,0,5]\n';
    const withBase = evaluateMotionFrames(jitterCore, src, 'drill.barocad', [], 4, {
      staticBaseline: { compiled: mockCompiled, bodies: mockCompiled.evalResult.bodies, manifoldOk: true, clearance: staticClearance },
    });
    assert.equal(clearanceCalls, 0, 'staticBaseline clearance should be reused with 0 redundant calls');
    for (const f of withBase.frames) {
      assert.equal(f.interferenceCount, 1);
      assert.equal(f.interferenceVolumeMm3, 206.486626);
      assert.deepEqual(f.newInterferencePairs, []);
    }
    // Without staticBaseline, identical frames memoize clearance once (never drifting across frames 0..3)
    const withoutBase = evaluateMotionFrames(jitterCore, src, 'drill.barocad', [], 4);
    assert.equal(clearanceCalls, 1, 'identical frames must compute clearance once');
    for (const f of withoutBase.frames) {
      assert.equal(f.interferenceVolumeMm3, withoutBase.frames[0].interferenceVolumeMm3);
      assert.deepEqual(f.newInterferencePairs, []);
    }

    // 1b. staticBaseline reuse MUST still preserve failed `check` assertions, `kernelErrors`, and `strict checkBrep` failures when manifoldOk=false
    const failingCheckCompiled = {
      ...mockCompiled,
      checks: [{ expr: 'p > 5', lhs: 0, rhs: 5, passed: false }],
      kernelErrors: ['synthetic kernel error'],
    };
    const checkRes = evaluateMotionFrames(
      { ...jitterCore, compileBarocad: () => failingCheckCompiled },
      'param p = 0 [0..10]\ncheck p > 5\nbox a size=[10,10,10] at=[p,0,5]\n',
      'chk.barocad',
      [{ name: 'p', defaultVal: 0, min: 0, max: 10 }],
      2,
      {
        staticBaseline: {
          compiled: failingCheckCompiled,
          bodies: failingCheckCompiled.evalResult.bodies,
          manifoldOk: true,
          clearance: { overlappingPairs: [], totalInterferenceVolumeMm3: 0, minClearanceMm: null },
        },
      },
    );
    assert.equal(checkRes.frames[0].strokeClean, false);
    assert.ok(checkRes.frames[0].errors.some((e) => e.includes('Check failed: p > 5')));
    assert.ok(checkRes.frames[0].errors.some((e) => e.includes('synthetic kernel error')));

    let brepChecksCalled = 0;
    const nonManifoldRes = evaluateMotionFrames(
      {
        ...jitterCore,
        partBreps: () => [{ key: 'b0', brep: {} }],
        checkBrep: () => { brepChecksCalled++; return { valid: false, issues: ['open shell'] }; },
      },
      src,
      'bad.barocad',
      [],
      2,
      {
        staticBaseline: { compiled: mockCompiled, bodies: mockCompiled.evalResult.bodies, manifoldOk: false, clearance: staticClearance },
      },
    );
    assert.equal(brepChecksCalled, 1, 'strict checkBrep must run when staticBaseline.manifoldOk is false');
    assert.equal(nonManifoldRes.frames[0].manifoldOk, false);
    assert.equal(nonManifoldRes.frames[0].strokeClean, false);
    assert.ok(nonManifoldRes.frames[0].errors.some((e) => e.includes('open shell')));

    // 2. End-to-end CLI proof on real compiler + clearance + --motion (param without range + overlapping bodies)
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-motion-5807-'));
    try {
      const drillPath = join(tmp, 'drillpress_mini.barocad');
      writeFileSync(drillPath, [
        'param quill_drop = 0  # [0..35]',
        'box tbl_collar size=[20, 20, 12] at=[0, 0, 6]',
        'box main_col size=[16, 16, 40] at=[6, 0, 20]',
        'box tbl_arm size=[30, 10, 8] at=[18, 0, 10]',
      ].join('\n'));
      const outDir = join(tmp, 'out');
      const report = JSON.parse(execFileSync(
        process.execPath,
        [SCRIPT_PATH, drillPath, '--backend', 'cpu', '--cpu-mode', 'flat', '--size', '200x150', '--views', 'iso', '--motion', '--motion-frames', '4', '--out', outDir, '--json'],
        { encoding: 'utf8', timeout: 120_000 },
      ).trim());
      assert.equal(report.ok, true, JSON.stringify(report.errors));
      assert.deepEqual(report.motion.sweptParams, []);
      assert.equal(report.motion.frames.length, 4);
      assert.ok(report.interferenceCount >= 1);
      assert.ok(report.totalInterferenceVolumeMm3 > 0);
      for (const f of report.motion.frames) {
        assert.equal(f.interferenceCount, report.interferenceCount);
        assert.equal(f.interferenceVolumeMm3, report.totalInterferenceVolumeMm3);
        assert.deepEqual(f.newInterferencePairs, []);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('grounds hub/anchored base in multi-mate --motion sweeps and preserves serial chain FK (#5944)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-5944-'));
    try {
      const makeHubSrc = (order) => `
part base:
  box b size=[100, 30, 12] at=[0, 0, 6]
  box pillar size=[12, 16, 24] at=[-36, 0, 20]
  anchor pivot at=[-36, 0, 26] dir=[0, 1, 0]
  anchor track at=[10, 0, 16] dir=[1, 0, 0]

part arm:
  box link size=[40, 10, 8] at=[-16, 0, 36]

part carriage:
  box sled size=[16, 14, 8] at=[10, 0, 16]

place base as base at=[0, 0, 0]
place arm as arm at=[0, 0, 0]
place carriage as carriage at=[0, 0, 0]
mate m_hinge revolute ${order === 'child-first' ? 'arm base' : 'base arm'} axis=y at=base.pivot limits=[0, 90]
mate m_slide slider ${order === 'child-first' ? 'carriage base' : 'base carriage'} axis=x at=base.track limits=[-20, 32]
`.trim();

      for (const order of ['child-first', 'base-first']) {
        const src = makeHubSrc(order);
        const compiledMock = {
          mates: [
            { id: 'm_hinge', kind: 'revolute', partA: order === 'child-first' ? 'arm' : 'base', partB: order === 'child-first' ? 'base' : 'arm', axis: 'y', at: [-36, 0, 26], limits: [0, 90] },
            { id: 'm_slide', kind: 'slider', partA: order === 'child-first' ? 'carriage' : 'base', partB: order === 'child-first' ? 'base' : 'carriage', axis: 'x', at: [10, 0, 16], limits: [-20, 32] },
          ],
        };
        const limited = extractLimitedMates(src, compiledMock);
        assert.deepEqual(limited[0].at, [-36, 0, 26], `${order}: anchor pivot must resolve from compiled.mates`);
        assert.equal(limited[0].anchorOwner, 'base');
        const kin = resolveMateKinematics(src, compiledMock, limited);
        assert.equal(kin.get('m_hinge').fixedPart, 'base', `${order}: base must stay fixed for m_hinge`);
        assert.equal(kin.get('m_hinge').movingPart, 'arm', `${order}: arm must move for m_hinge`);
        assert.deepEqual(kin.get('m_hinge').movingTargets, ['arm']);
        assert.equal(kin.get('m_slide').fixedPart, 'base', `${order}: base must stay fixed for m_slide`);
        assert.equal(kin.get('m_slide').movingPart, 'carriage', `${order}: carriage must move for m_slide`);
        assert.deepEqual(kin.get('m_slide').movingTargets, ['carriage']);

        const specs = detectMotionSweepParams(src, compiledMock);
        const swept = applyRigidMateSweepsToSource(src, specs, { 'mate:m_hinge': 90, 'mate:m_slide': 32 });
        assert.match(swept, /place base as base at=\[0, 0, 0\]/, `${order}: grounded base must remain untouched`);
        assert.doesNotMatch(swept, /place base as base[^\n]*rot=/, `${order}: grounded base must never be rotated`);
        assert.match(swept, /place arm as arm at=\[-62, 0, -10\] rot=\[0, 90, 0\]/, `${order}: arm must rotate 90 deg about [-36,0,26]`);
        assert.match(swept, /place carriage as carriage at=\[32, 0, 0\]/, `${order}: carriage must slide +32 mm along +X`);
      }

      // Serial 3-link chain: base -> upper -> lower (root stays fixed; j1 moves [upper, lower], j2 moves [lower] first)
      const chainSrc = [
        'part base:',
        '  box b size=[20,20,10]',
        'part upper:',
        '  box u size=[30,8,8] at=[15,0,10]',
        'part lower:',
        '  box l size=[24,6,6] at=[42,0,10]',
        'place base as base at=[0, 0, 0]',
        'place upper as upper at=[0, 0, 0]',
        'place lower as lower at=[0, 0, 0]',
        'mate j1 revolute base upper axis=y at=[0, 0, 10] limits=[0, 45]',
        'mate j2 revolute upper lower axis=y at=[30, 0, 10] limits=[0, 30]',
      ].join('\n');
      const chainLimited = extractLimitedMates(chainSrc, null);
      const chainKin = resolveMateKinematics(chainSrc, null, chainLimited);
      assert.equal(chainKin.get('j1').fixedPart, 'base');
      assert.deepEqual(chainKin.get('j1').movingTargets.sort(), ['lower', 'upper']);
      assert.equal(chainKin.get('j2').fixedPart, 'upper');
      assert.deepEqual(chainKin.get('j2').movingTargets, ['lower']);
      assert.ok(chainKin.get('j2').kinematicDepth > chainKin.get('j1').kinematicDepth);

      // Cross-axis 3-link serial chain (axis=x then axis=z): exact SO(3) composition R_x(90) * R_z(90)
      const crossAxisSrc = [
        'part base:',
        '  box b size=[20, 20, 10]',
        'part link1:',
        '  box l1 size=[30, 8, 8] at=[15, 0, 10]',
        'part link2:',
        '  box l2 size=[24, 6, 6] at=[42, 0, 10]',
        'place base as base at=[0, 0, 0]',
        'place link1 as link1 at=[0, 0, 0]',
        'place link2 as link2 at=[0, 0, 0]',
        'mate j1 revolute base link1 axis=x at=[0, 0, 10] limits=[0, 90]',
        'mate j2 revolute link1 link2 axis=z at=[30, 0, 10] limits=[0, 90]',
      ].join('\n');
      const crossSpecs = detectMotionSweepParams(crossAxisSrc, null);
      const crossSwept = applyRigidMateSweepsToSource(crossAxisSrc, crossSpecs, { 'mate:j1': 90, 'mate:j2': 90 });
      const l2Match = /place link2 as link2 at=\[([^\]]+)\] rot=\[([^\]]+)\]/.exec(crossSwept);
      assert.ok(l2Match, `expected exact SO(3) place transform on link2, got:\n${crossSwept}`);
      const l2At = l2Match[1].split(',').map(Number);
      const l2Rot = l2Match[2].split(',').map(Number);
      // Verify rigid transform of link2 local centroid p=[42, 0, 10]:
      // 1) j2 (+90 deg about z at [30, 0, 10]) -> [30, 12, 10]
      // 2) j1 (+90 deg about x at [0, 0, 10])  -> [30, 0, 22]
      const applyEulerXYZ = (p, rotDeg, at) => {
        const [rx, ry, rz] = rotDeg.map((d) => (d * Math.PI) / 180);
        const cx = Math.cos(rx), sx = Math.sin(rx);
        const cy = Math.cos(ry), sy = Math.sin(ry);
        const cz = Math.cos(rz), sz = Math.sin(rz);
        const [x0, y0, z0] = p;
        const x1 = x0, y1 = y0 * cx - z0 * sx, z1 = y0 * sx + z0 * cx;
        const x2 = x1 * cy + z1 * sy, y2 = y1, z2 = -x1 * sy + z1 * cy;
        return [x2 * cz - y2 * sz + at[0], x2 * sz + y2 * cz + at[1], z2 + at[2]];
      };
      const gotCentroid = applyEulerXYZ([42, 0, 10], l2Rot, l2At);
      const gotTip = applyEulerXYZ([54, 0, 10], l2Rot, l2At);
      const errCentroid = Math.hypot(gotCentroid[0] - 30, gotCentroid[1] - 0, gotCentroid[2] - 22);
      const errTip = Math.hypot(gotTip[0] - 30, gotTip[1] - 0, gotTip[2] - 34);
      assert.ok(errCentroid < 1e-3, `cross-axis FK centroid error ${errCentroid} mm (got ${gotCentroid})`);
      assert.ok(errTip < 1e-3, `cross-axis FK tip error ${errTip} mm (got ${gotTip})`);

      // Live CLI --motion verification on #5944 child-first hub model
      const file = join(tmp, 'hub-5944.barocad');
      writeFileSync(file, makeHubSrc('child-first'), 'utf8');
      const outDir = join(tmp, 'out');
      const raw = execFileSync(process.execPath, [
        SCRIPT_PATH, file, '--out', outDir, '--backend', 'cpu', '--size', '128x128',
        '--motion', '--motion-frames', '3', '--json',
      ], { encoding: 'utf8' });
      const report = JSON.parse(raw);
      assert.equal(report.ok, true);
      assert.deepEqual(report.motion.noOpParams, []);
      assert.equal(report.motion.frames.length, 3);
      assert.ok(report.motion.frames.every((f) => f.manifoldOk));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('forwards PBR finishes in WebGPU --motion renderer and rotates scale_ticks with host rot= (#5921)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-5921-'));
    try {
      // Static guard: WebGPU motion renderer preserves PROCEDURAL_SURFACE_FINISHES + full PBR/optical/warm-studio payload
      const motionSrc = readFileSync(resolve(fileURLToPath(new URL('./barocad-motion-verify.mjs', import.meta.url))), 'utf8');
      assert.match(motionSrc, /PROCEDURAL_SURFACE_FINISHES/);
      assert.match(motionSrc, /surfaceFinish:\s*body\.finish/);
      assert.match(motionSrc, /emissive:\s*body\.emissive/);
      assert.match(motionSrc, /transmission:\s*body\.transmission/);
      assert.match(motionSrc, /renderStyle === 'studio-warm'/);

      // Live CLI --motion --cpu-mode studio on rotated dial with leather_grain + brushed_metal + scale_ticks
      const file = join(tmp, 'dial-5921.barocad');
      writeFileSync(file, [
        'param dial_rot = 0 deg [0..90]',
        'material body_leather base="#1a1a1c" roughness=0.78 finish=leather_grain finish_scale=1.2 finish_strength=0.9',
        'material dial_alu base="#d4d8de" metalness=0.92 roughness=0.28 finish=brushed_metal finish_strength=0.8',
        'box housing size=[60, 30, 40] at=[0, 0, 20] material=body_leather',
        'cylinder dial r=11 h=7 axis=z at=[16, 0, 43.7] rot=[0, 0, dial_rot] material=dial_alu',
        'scale_ticks dial count=24 major_every=6 h=1.8 width=0.25 depth=0.14 mode=decal labels=deg color="#ffffff"',
      ].join('\n'), 'utf8');
      const outDir = join(tmp, 'out');
      const raw = execFileSync(process.execPath, [
        SCRIPT_PATH, file, '--out', outDir, '--backend', 'cpu', '--cpu-mode', 'studio',
        '--size', '160x160', '--motion', '--motion-frames', '3', '--json',
      ], { encoding: 'utf8' });
      const report = JSON.parse(raw);
      assert.equal(report.ok, true);
      assert.deepEqual(report.motion.sweptParams, ['dial_rot']);
      assert.deepEqual(report.motion.noOpParams, [], 'rotated scale_ticks must prevent false motion_no_op');
      assert.equal(report.motion.frames.length, 3);
      assert.ok(report.motion.frames.every((f) => f.manifoldOk && f.interferenceCount === 0));
      assert.ok(existsSync(report.motion.contactSheetPath));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('#6000: resolves unique short body suffixes and disables ghosting on 0-match/ambiguous isolate targets', async () => {
    const {
      matchesIsolateTarget,
      resolveIsolateTargetsAgainstBodies,
      resolveVerifySceneExtras,
    } = await import('./barocad-callout-overlay.mjs');
    const sceneBodies = [
      { id: 'asm_demo.shell_box' },
      { id: 'asm_demo.core__mat0' },
      { id: 'asm_demo.core__mat1' },
    ];
    const rShort = resolveIsolateTargetsAgainstBodies(['core'], sceneBodies);
    assert.deepEqual(rShort, { targets: ['asm_demo.core'], unmatched: [] });
    assert.equal(matchesIsolateTarget('asm_demo.core__mat0', rShort.targets), true);
    assert.equal(matchesIsolateTarget('asm_demo.shell_box', rShort.targets), false);

    assert.deepEqual(resolveIsolateTargetsAgainstBodies(['asm_demo'], sceneBodies), { targets: ['asm_demo'], unmatched: [] });

    const extrasMiss = resolveVerifySceneExtras(
      { doc: { render: { materials: {} } }, render: { isolate: { targets: ['nonexistent'], ghostOpacity: 0.22 } } },
      { sceneBodies },
    );
    assert.equal(extrasMiss.isolate, undefined, '0-match isolate must omit isolate from scene payload');

    const extrasHit = resolveVerifySceneExtras(
      { doc: { render: { materials: {} } }, render: { isolate: { targets: ['core'], ghostOpacity: 0.22 } } },
      { sceneBodies },
    );
    assert.deepEqual(extrasHit.isolate, { targets: ['asm_demo.core'], ghostOpacity: 0.22 });

    const ambigBodies = [{ id: 'left.core' }, { id: 'right.core' }];
    assert.deepEqual(resolveIsolateTargetsAgainstBodies(['core'], ambigBodies), { targets: [], unmatched: ['core'] });
  });

  it('#6002 & #6040: forwards material clearcoat_roughness through buildScenePayload and surfaces warnings on stdout', () => {
    const scene = buildScenePayload(
      {
        render: {
          bodyAppearances: {
            b1: { color: '#7c4222', metallic: 0, roughness: 0.62, clearcoat: 0.35, clearcoatRoughness: 0.38 },
            b2: { color: '#111111', metallic: 0, roughness: 0.4, clearcoat: 0.5 },
          },
        },
        doc: {
          bodies: { b1: { name: 'band' }, b2: { name: 'cap' } },
          render: {
            materials: {
              'barocad:clearcoatRoughness:b1': '0.38',
              'barocad:faceMaterial:b2:top': 'sat_face',
              'barocad:faceMatDef:sat_face': JSON.stringify({ base: '#222222', metalness: 0, roughness: 0.5, clearcoat: 0.4, clearcoat_roughness: 0.44 }),
            },
          },
        },
      },
      [
        { key: 'b1', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], faces: [] } },
        {
          key: 'b2',
          mesh: {
            positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1],
            indices: [0, 1, 2, 3, 4, 5],
            faceOfVertex: [0, 0, 0, 1, 1, 1],
            faces: [{ index: 0, name: 'top' }, { index: 1, name: 'side' }],
          },
        },
      ],
    );
    const band = scene.bodies.find((b) => b.id === 'band');
    assert.equal(band?.clearcoat, 0.35);
    assert.equal(band?.clearcoatRoughness, 0.38);
    const capTop = scene.bodies.find((b) => b.id.startsWith('cap__') && b.clearcoatRoughness === 0.44);
    assert.ok(capTop, 'paint_face clearcoat_roughness must propagate to split sub-mesh');
    const capSide = scene.bodies.find((b) => b.id.startsWith('cap__') && b.clearcoatRoughness === undefined);
    assert.ok(capSide, 'omitted clearcoat_roughness must stay undefined so WebGPU falls back to 0.08');

    const tmp = mkdtempSync(join(tmpdir(), 'barocad-gpu-verify-6040-'));
    try {
      const file = join(tmp, 'warn_stdout.barocad');
      writeFileSync(file, [
        'cylinder c r=20 h=30 axis=z at=[0, 0, 15]',
        'engrave c text="BARO" face=front size=8 depth=0.3 mode=decal color="#111111" at=[0, 0]',
      ].join('\n'), 'utf8');
      const outDir = join(tmp, 'out');
      const stdout = execFileSync(process.execPath, [
        SCRIPT_PATH, file, '--out', outDir, '--backend', 'cpu', '--cpu-mode', 'flat', '--size', '120x90', '--views', 'iso',
      ], { encoding: 'utf8' });
      assert.match(stdout, /\[PASS\].*warnings=1/);
      assert.match(stdout, /warnings:.*surface_emboss(?:\s+face=\w+)?\s+projection=wrap/i);
      assert.equal(/cylindrical_wrap/i.test(stdout), false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('aligns CPU flat/studio --mask and WebGPU default ortho fill (0.78) + explicit fill=0.85 within <= 1% (#6059)', () => {
    assert.equal(DEFAULT_ORTHO_FILL, 0.78);
    assert.equal(DEFAULT_PERSP_FILL, 0.84);
    assert.equal(resolveViewFill({ projection: 'orthographic' }), DEFAULT_ORTHO_FILL);
    assert.equal(resolveViewFill({ projection: 'perspective' }), DEFAULT_PERSP_FILL);
    assert.equal(resolveViewFill({ projection: 'orthographic', fill: 0.85 }), 0.85);
    for (const badFill of [0, -0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(resolveViewFill({ projection: 'orthographic', fill: badFill }), DEFAULT_ORTHO_FILL, `ortho bad fill=${badFill}`);
      assert.equal(resolveViewFill({ projection: 'perspective', fill: badFill }), DEFAULT_PERSP_FILL, `persp bad fill=${badFill}`);
    }

    const tmp = mkdtempSync(join(tmpdir(), 'barocad-ortho-fill-6059-'));
    try {
      const srcPath = join(tmp, 'repro-6059.barocad');
      writeFileSync(srcPath, 'part p:\n  box b size=[100, 180, 260] anchor=base\n', 'utf8');
      const bboxAndMask = (maskPngPath) => {
        const img = decodePngToRgba(readFileSync(maskPngPath));
        const m = new Uint8Array(img.width * img.height);
        let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
        for (let y = 0; y < img.height; y++) {
          for (let x = 0; x < img.width; x++) {
            const on = img.rgba[(y * img.width + x) * 4] >= 128 ? 1 : 0;
            m[y * img.width + x] = on;
            if (on) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
              if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
          }
        }
        return { m, wFrac: (x1 - x0 + 1) / img.width, hFrac: (y1 - y0 + 1) / img.height };
      };
      const maskIoU = (a, b) => {
        let inter = 0, uni = 0;
        for (let i = 0; i < a.length; i++) {
          if (a[i] && b[i]) inter++;
          if (a[i] || b[i]) uni++;
        }
        return inter / Math.max(1, uni);
      };

      for (const [tag, viewArg, expectedFill] of [
        ['default', 'front_v:dir=0/-1/0:up=0/0/1:ortho', DEFAULT_ORTHO_FILL],
        ['fill85', 'front_v:dir=0/-1/0:up=0/0/1:ortho:fill=0.85', 0.85],
      ]) {
        const flatDir = join(tmp, `${tag}-flat`);
        const studioDir = join(tmp, `${tag}-studio`);
        execFileSync(process.execPath, [
          SCRIPT_PATH, srcPath, '--out', flatDir, '--backend', 'cpu', '--cpu-mode', 'flat', '--mask',
          '--views', viewArg, '--size', '800x600',
        ], { encoding: 'utf8', timeout: 120_000 });
        execFileSync(process.execPath, [
          SCRIPT_PATH, srcPath, '--out', studioDir, '--backend', 'cpu', '--cpu-mode', 'studio', '--mask',
          '--views', viewArg, '--size', '800x600',
        ], { encoding: 'utf8', timeout: 120_000 });
        const flat = bboxAndMask(join(flatDir, 'front_v-mask.png'));
        const studio = bboxAndMask(join(studioDir, 'front_v-mask.png'));
        const expectedWFrac = (expectedFill * 600 * (100 / 260)) / 800;
        assert.ok(Math.abs(flat.hFrac - expectedFill) <= 0.01, `${tag} flat hFrac=${flat.hFrac} vs ${expectedFill}`);
        assert.ok(Math.abs(studio.hFrac - expectedFill) <= 0.01, `${tag} studio hFrac=${studio.hFrac} vs ${expectedFill}`);
        assert.ok(Math.abs(flat.wFrac - expectedWFrac) <= 0.01, `${tag} flat wFrac=${flat.wFrac} vs ${expectedWFrac}`);
        assert.ok(Math.abs(studio.wFrac - expectedWFrac) <= 0.01, `${tag} studio wFrac=${studio.wFrac} vs ${expectedWFrac}`);
        const iou = maskIoU(flat.m, studio.m);
        assert.ok(iou >= 0.98, `${tag} flat vs studio mask IoU=${iou.toFixed(4)} expected >= 0.98`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('threads --isolate/--ghost-opacity into CPU studio ghost shells and warns explicitly on CPU flat/shaded (#6063)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'barocad-cpu-isolate-6063-'));
    try {
      const srcPath = join(tmp, 'isolate.barocad');
      writeFileSync(srcPath, [
        'material m_slate preset=gunmetal_satin',
        'material m_brass preset=brass_turned finish=turned finish_axis=x',
        'part net_cap material=m_slate:',
        '  box cap size=[36, 28, 12] anchor=base',
        'part knob_side material=m_brass:',
        '  cylinder k1 r=9 h=14 axis=x at=[26, 0, 8]',
      ].join('\n'), 'utf8');
      const unisoDir = join(tmp, 'studio-uniso');
      const isoDir = join(tmp, 'studio-iso');
      const flatDir = join(tmp, 'flat-iso');
      const repUniso = JSON.parse(execFileSync(process.execPath, [
        SCRIPT_PATH, srcPath, '--out', unisoDir, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light',
        '--views', 'iso', '--size', '320x240', '--json',
      ], { encoding: 'utf8', timeout: 120_000 }).trim());
      const repIso = JSON.parse(execFileSync(process.execPath, [
        SCRIPT_PATH, srcPath, '--out', isoDir, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light',
        '--isolate', 'net_cap.cap', '--ghost-opacity', '0.18', '--views', 'iso', '--size', '320x240', '--json',
      ], { encoding: 'utf8', timeout: 120_000 }).trim());
      const repFlat = JSON.parse(execFileSync(process.execPath, [
        SCRIPT_PATH, srcPath, '--out', flatDir, '--backend', 'cpu', '--cpu-mode', 'flat',
        '--isolate', 'net_cap.cap', '--ghost-opacity', '0.18', '--views', 'iso', '--size', '320x240', '--json',
      ], { encoding: 'utf8', timeout: 120_000 }).trim());

      assert.equal(repUniso.ok, true);
      assert.equal(repIso.ok, true);
      assert.equal(repIso.warnings.length, 0, `expected zero warnings on CPU studio --isolate, got ${JSON.stringify(repIso.warnings)}`);
      const a = decodePngToRgba(readFileSync(join(unisoDir, 'iso.png'))).rgba;
      const b = decodePngToRgba(readFileSync(join(isoDir, 'iso.png'))).rgba;
      let diffPx = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) diffPx++;
      }
      assert.ok(diffPx > 800, `expected CPU studio --isolate to ghost non-target body (diffPx=${diffPx})`);
      assert.equal(repFlat.ok, true);
      assert.ok(
        repFlat.warnings.some((w) => /--isolate ignored on cpu flat backend/i.test(w)),
        `expected explicit --isolate warning on CPU flat mode, got ${JSON.stringify(repFlat.warnings)}`,
      );

      // #6063 R2: unmatched & ambiguous CPU --isolate targets emit canonical unknown_reference diagnostics matching #6000.
      const missDir = join(tmp, 'studio-miss');
      const repMiss = JSON.parse(execFileSync(process.execPath, [
        SCRIPT_PATH, srcPath, '--out', missDir, '--backend', 'cpu', '--cpu-mode', 'studio',
        '--isolate', 'nonexistent_part', '--views', 'iso', '--size', '200x150', '--json',
      ], { encoding: 'utf8', timeout: 120_000 }).trim());
      assert.equal(repMiss.ok, true);
      assert.ok(
        repMiss.warnings.some((w) => /^render: isolate target "nonexistent_part" matched no body/i.test(w)),
        `expected canonical isolate warning, got ${JSON.stringify(repMiss.warnings)}`,
      );
      assert.ok(
        Array.isArray(repMiss.diagnostics) && repMiss.diagnostics.some((d) => d.kind === 'unknown_reference'),
        `expected unknown_reference diagnostic on unmatched CPU --isolate, got ${JSON.stringify(repMiss.diagnostics)}`,
      );

      const ambSrc = join(tmp, 'ambig.barocad');
      writeFileSync(ambSrc, 'part a:\n  box dup size=[10,10,10]\npart b:\n  box dup size=[10,10,10] at=[20,0,0]\n', 'utf8');
      const repAmb = JSON.parse(execFileSync(process.execPath, [
        SCRIPT_PATH, ambSrc, '--out', join(tmp, 'studio-amb'), '--backend', 'cpu', '--cpu-mode', 'studio',
        '--isolate', 'dup', '--views', 'iso', '--size', '200x150', '--json',
      ], { encoding: 'utf8', timeout: 120_000 }).trim());
      assert.equal(repAmb.ok, true);
      assert.ok(
        repAmb.warnings.some((w) => /^render: isolate target "dup" is ambiguous/i.test(w)),
        `expected canonical ambiguous isolate warning, got ${JSON.stringify(repAmb.warnings)}`,
      );
      assert.ok(
        Array.isArray(repAmb.diagnostics) && repAmb.diagnostics.some((d) => d.kind === 'unknown_reference'),
        `expected unknown_reference diagnostic on ambiguous CPU --isolate, got ${JSON.stringify(repAmb.diagnostics)}`,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('forwards clearcoat_roughness into CPU studio meshes (incl. paint_face) and eliminates multi-view stale bloom leak (#6076, #6085)', () => {
    const meshes = buildStudioPreviewMeshes(
      {
        render: {
          bodyAppearances: {
            b1: { color: '#9a1414', metallic: 0.1, roughness: 0.35, clearcoat: 1.0, clearcoatRoughness: 0.35 },
            b2: { color: '#9a1414', metallic: 0.1, roughness: 0.35, clearcoat: 1.0 },
          },
        },
        doc: {
          bodies: { b1: { name: 'satin' }, b2: { name: 'gloss' } },
          render: {
            materials: {
              'barocad:clearcoatRoughness:b1': '0.35',
              'barocad:faceMaterial:b2:top': 'mirror_top',
              'barocad:faceMatDef:mirror_top': JSON.stringify({ base: '#9a1414', metalness: 0.1, roughness: 0.35, clearcoat: 1.0, clearcoat_roughness: 0.04 }),
            },
          },
        },
      },
      [
        { key: 'b1', mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], faces: [] } },
        {
          key: 'b2',
          mesh: {
            positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1],
            indices: [0, 1, 2, 3, 4, 5],
            faceOfVertex: [0, 0, 0, 1, 1, 1],
            faces: [{ index: 0, name: 'top' }, { index: 1, name: 'side' }],
          },
        },
      ],
      ['#888888'],
      hexToRgb,
    );
    assert.equal(meshes[0]?.clearcoatRoughness, 0.35, 'body clearcoat_roughness must forward into StudioPreviewMesh');
    assert.ok(meshes.some((m) => m.bodyId === 2 && m.clearcoatRoughness === 0.04), 'paint_face clearcoat_roughness must forward into StudioPreviewMesh');
    assert.ok(meshes.some((m) => m.bodyId === 2 && m.clearcoatRoughness === undefined), 'omitted clearcoat_roughness must remain undefined');

    const tmp = mkdtempSync(join(tmpdir(), 'barocad-cpu-6076-6085-'));
    try {
      // #6076 end-to-end: clearcoat_roughness=0.35 vs 0.04 side-by-side spheres must render distinct gloss vs satin contrast.
      const src6076 = join(tmp, 'ccr.barocad');
      writeFileSync(src6076, [
        'material coat_satin base="#9a1414" metalness=0.1 roughness=0.35 clearcoat=1.0 clearcoat_roughness=0.35',
        'material coat_gloss base="#9a1414" metalness=0.1 roughness=0.35 clearcoat=1.0 clearcoat_roughness=0.04',
        'part p_satin material=coat_satin:',
        '  sphere s1 r=20 at=[-24, 0, 0]',
        'part p_gloss material=coat_gloss:',
        '  sphere s2 r=20 at=[24, 0, 0]',
      ].join('\n'), 'utf8');
      const out6076 = join(tmp, 'out6076');
      execFileSync(process.execPath, [
        SCRIPT_PATH, src6076, '--out', out6076, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light',
        '--render-style', 'studio-warm', '--size', '320x240', '--views', 'iso',
      ], { encoding: 'utf8', timeout: 120_000 });
      const img = decodePngToRgba(readFileSync(join(out6076, 'iso.png')));
      const meanGradBox = (x0, x1, y0, y1) => {
        let sum = 0;
        let n = 0;
        const isRedBody = (x, y) => {
          const o = (y * img.width + x) * 4;
          const l = 0.2126 * img.rgba[o] + 0.7152 * img.rgba[o + 1] + 0.0722 * img.rgba[o + 2];
          const sat = Math.max(img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]) - Math.min(img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]);
          return !(l > 218 && sat < 14);
        };
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            if (!isRedBody(x, y) || !isRedBody(x + 1, y) || !isRedBody(x, y + 1)) continue;
            const o = (y * img.width + x) * 4;
            const ox = o + 4;
            const oy = o + img.width * 4;
            const l = 0.2126 * img.rgba[o] + 0.7152 * img.rgba[o + 1] + 0.0722 * img.rgba[o + 2];
            const lx = 0.2126 * img.rgba[ox] + 0.7152 * img.rgba[ox + 1] + 0.0722 * img.rgba[ox + 2];
            const ly = 0.2126 * img.rgba[oy] + 0.7152 * img.rgba[oy + 1] + 0.0722 * img.rgba[oy + 2];
            sum += Math.hypot(lx - l, ly - l);
            n++;
          }
        }
        return sum / Math.max(1, n);
      };
      const leftGrad = meanGradBox(60, 165, 45, 165);
      const rightGrad = meanGradBox(155, 265, 80, 200);
      assert.ok(
        rightGrad > leftGrad * 1.3,
        `expected clearcoat_roughness=0.04 right sphere gradient (${rightGrad.toFixed(2)}) > 1.3x satin left (${leftGrad.toFixed(2)}) (#6076)`,
      );

      // #6085 end-to-end: multi-view iso,front must produce byte-identical front.png to single-view front.
      const src6085 = join(tmp, 'bloom.barocad');
      writeFileSync(src6085, [
        'material m_ivory base="#ede7d6" metalness=0.0 roughness=0.58',
        'material m_glow base="#ff9f2e" emissive="#ff9f2e" emissive_strength=3.8 roughness=0.2',
        'material m_dome preset=sapphire_crystal',
        'part p_dial material=m_ivory:',
        '  cylinder dial r=44 h=4 axis=x at=[0, 0, 40]',
        'part p_glow material=m_glow:',
        '  cylinder glow r=12 h=2 axis=x at=[3.5, 0, 40]',
        'part p_dome material=m_dome:',
        '  cylinder dome r=45 h=8 axis=x at=[4.5, 0, 40]',
      ].join('\n'), 'utf8');
      const multiDir = join(tmp, 'multi');
      const singleDir = join(tmp, 'single');
      execFileSync(process.execPath, [
        SCRIPT_PATH, src6085, '--out', multiDir, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light',
        '--render-style', 'studio-warm', '--size', '240x180', '--views', 'iso,front',
      ], { encoding: 'utf8', timeout: 120_000 });
      execFileSync(process.execPath, [
        SCRIPT_PATH, src6085, '--out', singleDir, '--backend', 'cpu', '--cpu-mode', 'studio', '--cpu-theme', 'light',
        '--render-style', 'studio-warm', '--size', '240x180', '--views', 'front',
      ], { encoding: 'utf8', timeout: 120_000 });
      assert.deepEqual(
        readFileSync(join(multiDir, 'front.png')),
        readFileSync(join(singleDir, 'front.png')),
        'expected multi-view iso,front front.png to match single-view front.png byte-for-byte (#6085)',
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('estimates corner backdrop RGB for adaptive nonBackgroundRatio (#5875) and binds rotated body local finishAxis/finishOrigin (#6098)', () => {
    // #5875: product --path-trace solid floor renders as uniform gray (206, 206, 206) vs nominal #ECEFF3 (236, 239, 243).
    const w = 20, h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inSubject = x >= 5 && x < 15 && y >= 5 && y < 15; // 100 / 400 = 0.25
        rgba[i] = inSubject ? 80 : 206;
        rgba[i + 1] = inSubject ? 90 : 206;
        rgba[i + 2] = inSubject ? 100 : 206;
        rgba[i + 3] = 255;
      }
    }
    const est = estimateCornerBackgroundRgb(rgba, w, h, [236, 239, 243]);
    assert.equal(est.consistent, true);
    assert.deepEqual(est.rgb, [206, 206, 206]);
    assert.equal(computeAdaptiveNonBackgroundRatio(rgba, w, h, [236, 239, 243], 8), 0.25);

    // Vignetted studio-warm backdrop: corners slightly darker (240, 239, 235) than nominal center #F4F3EF (244, 243, 239).
    const vig = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inCenter = x >= 4 && x < 16 && y >= 4 && y < 16;
        const inObj = x >= 8 && x < 12 && y >= 8 && y < 12; // 16 / 400 = 0.04
        vig[i] = inObj ? 40 : (inCenter ? 244 : 240);
        vig[i + 1] = inObj ? 40 : (inCenter ? 243 : 239);
        vig[i + 2] = inObj ? 40 : (inCenter ? 239 : 235);
        vig[i + 3] = 255;
      }
    }
    assert.equal(computeAdaptiveNonBackgroundRatio(vig, w, h, [244, 243, 239], 8), 0.04);

    // One occluded corner + 3 uniform corners still resolves the true backdrop.
    rgba[0] = 20; rgba[1] = 20; rgba[2] = 20;
    const est3 = estimateCornerBackgroundRgb(rgba, w, h, [236, 239, 243]);
    assert.equal(est3.consistent, true);
    assert.deepEqual(est3.rgb, [206, 206, 206]);

    // Browser overlay bundle exports computeAdaptiveNonBackgroundRatio.
    assert.match(serializeCalloutOverlaySource(), /export function computeAdaptiveNonBackgroundRatio/);

    // #6098: revolve axis=x rot=[0, -22, 0] at=[10, 0, 50] transforms finish_axis=[1,0,0] -> [cos(22), 0, sin(22)].
    const doc = {
      parameters: [{ name: 'tilt', value: -22 }],
      nodes: [
        { kind: 'sketch' },
        { kind: 'revolve', sketch: 0, axis: 'x', angle: 360 },
        { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'y', angle: { parameter: 'tilt' }, pivot: [0, 0, 0] },
        { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [10, 0, 50] },
        { kind: 'difference', parent: { node: 3, side: 'solid' } },
        { kind: 'rotate', parent: { node: 4, side: 'solid' }, axis: 'z', angle: 90, pivot: [0, 0, 0] },
        { kind: 'mirror', parent: { node: 1, side: 'solid' }, plane: 'yz' },
      ],
      bodies: { b3: { name: 'handle' }, b5: { name: 'handle_z90' }, b6: { name: 'handle_mir' } },
    };
    const tf3 = resolveBodyAccumulatedTransform(doc, 'b3');
    assert.equal(tf3.hasRotation, true);
    assert.deepEqual(tf3.origin, [10, 0, 50]);
    const fin3 = bindFinishToBodyTransform({ kind: 'wood_grain', scale: 1.5, strength: 0.92, axis: [1, 0, 0] }, tf3, [54, 0, 68]);
    const c22 = Math.cos((22 * Math.PI) / 180);
    const s22 = Math.sin((22 * Math.PI) / 180);
    assert.ok(Math.abs(fin3.axis[0] - c22) < 1e-6 && Math.abs(fin3.axis[1]) < 1e-6 && Math.abs(fin3.axis[2] - s22) < 1e-6, `unexpected rotated axis: ${fin3.axis}`);
    assert.deepEqual(fin3.origin, [54, 0, 68]);

    // Chained difference + rotate(z, 90) maps [c22, 0, s22] -> [0, c22, s22].
    const tf5 = resolveBodyAccumulatedTransform(doc, 'b5');
    const fin5 = bindFinishToBodyTransform({ kind: 'brushed_metal', axis: [1, 0, 0] }, tf5);
    assert.ok(Math.abs(fin5.axis[0]) < 1e-6 && Math.abs(fin5.axis[1] - c22) < 1e-6 && Math.abs(fin5.axis[2] - s22) < 1e-6, `unexpected chained axis: ${fin5.axis}`);

    // Mirror across yz flips local X -> -X.
    const tf6 = resolveBodyAccumulatedTransform(doc, 'b6');
    const fin6 = bindFinishToBodyTransform({ kind: 'wood_grain', axis: [1, 0, 0] }, tf6);
    assert.ok(Math.abs(fin6.axis[0] + 1) < 1e-6 && Math.abs(fin6.axis[1]) < 1e-6 && Math.abs(fin6.axis[2]) < 1e-6);

    // Rotational finish without explicit axis (turned) stays unset so @barocss/gpu auto-infers from mesh geometry.
    const finTurned = bindFinishToBodyTransform({ kind: 'turned', scale: 0.3 }, tf3);
    assert.equal(finTurned.axis, undefined);

    // buildScenePayload integrates rotated finishAxis into scene body payload.
    const payload = buildScenePayload(
      { doc, render: { bodyAppearances: { b3: { color: '#381606', metallic: 0, roughness: 0.58, finish: 'wood_grain', finishScale: 1.5, finishStrength: 0.92, finishAxis: [1, 0, 0] } } } },
      [{ key: 'b3', mesh: { positions: [10, -8, 50, 98, 8, 86, 10, 8, 50], indices: [0, 1, 2] } }],
      'studio-warm',
    );
    assert.ok(Math.abs(payload.bodies[0].finish.axis[0] - c22) < 1e-6 && Math.abs(payload.bodies[0].finish.axis[2] - s22) < 1e-6);
    assert.deepEqual(payload.bodies[0].finish.origin, [54, 0, 68]);

    // #6098 R2: paint_face color-only override (col:) inherits baseMat.finish without double-rotating/double-translating,
    // while material override (mat:) with its own finish transforms exactly once.
    const paintedDoc = {
      ...doc,
      bodies: {
        ...doc.bodies,
        b3: { name: 'handle', faces: { f_col: '#ff0000' } },
      },
      render: {
        materials: {
          'barocad:faceMaterial:b3:f_mat': 'brushed_x',
          'barocad:faceMatDef:brushed_x': JSON.stringify({
            base: '#c0c4cc', metalness: 0.9, roughness: 0.25, finish: 'brushed_metal', finish_axis: 'x',
          }),
        },
      },
    };
    const paintedPayload = buildScenePayload(
      { doc: paintedDoc, render: { bodyAppearances: { b3: { color: '#381606', metallic: 0, roughness: 0.58, finish: 'wood_grain', finishScale: 1.5, finishStrength: 0.92, finishAxis: [1, 0, 0] } } } },
      [{
        key: 'b3',
        mesh: {
          positions: [
            10, -8, 50, 98, 8, 86, 10, 8, 50,
            10, -8, 50, 98, -8, 86, 98, 8, 86,
            10, 8, 50, 98, 8, 86, 54, 0, 68,
          ],
          indices: [0, 1, 2, 3, 4, 5, 6, 7, 8],
          faceOfVertex: [0, 0, 0, 1, 1, 1, 2, 2, 2],
          faces: [{ index: 0, name: 'f_base' }, { index: 1, name: 'f_col' }, { index: 2, name: 'f_mat' }],
        },
      }],
      'studio-warm',
    );
    const colGrp = paintedPayload.bodies.find((b) => b.id.includes('col_'));
    const matGrp = paintedPayload.bodies.find((b) => b.id.includes('mat_'));
    assert.ok(colGrp && matGrp, 'expected both col: and mat: paint_face groups');
    assert.ok(Math.abs(colGrp.finish.axis[0] - c22) < 1e-6 && Math.abs(colGrp.finish.axis[2] - s22) < 1e-6, `col: override must NOT double-rotate finishAxis (${colGrp.finish.axis})`);
    assert.deepEqual(colGrp.finish.origin, [54, 0, 68], 'col: override must NOT double-translate finishOrigin');
    assert.ok(Math.abs(matGrp.finish.axis[0] - c22) < 1e-6 && Math.abs(matGrp.finish.axis[2] - s22) < 1e-6, `mat: override must rotate its own finishAxis once (${matGrp.finish.axis})`);

    // #6098 Part 1: --edge-bevel CLI flag, scenePayload & buildViewerRigConfig propagation.
    assert.equal(parseEdgeBevel('0.5'), 0.5);
    assert.equal(parseEdgeBevel('0'), 0);
    assert.equal(parseEdgeBevel('1.5'), 1.5);
    assert.throws(() => parseEdgeBevel('-0.1'), /Invalid --edge-bevel/);
    assert.throws(() => parseEdgeBevel('2.0'), /Invalid --edge-bevel/);
    assert.throws(() => parseEdgeBevel('abc'), /Invalid --edge-bevel/);
    const cliBevel = parseCliArgs(['part.barocad', '--edge-bevel', '0.6']);
    assert.equal(cliBevel.edgeBevelMm, 0.6);
    const bevelPayload = buildScenePayload(
      { doc: {}, render: { edgeBevelMm: 0.4, bodyAppearances: { b0: { color: '#444444', edgeBevelMm: 0.8 } } } },
      [{ key: 'b0', mesh: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2] } }],
      'studio-warm',
      undefined,
      { edgeBevelMm: 0.65 },
    );
    assert.equal(bevelPayload.edgeBevelMm, 0.65);
    assert.equal(bevelPayload.bodies[0].edgeBevelMm, 0.8);
    assert.equal(buildViewerRigConfig(resolveStudioStyle({}, 'studio-warm'), { edgeBevelMm: 0.5 }).environment.edgeBevelMm, 0.5);
    assert.equal(buildViewerRigConfig(resolveStudioStyle({}, 'cad'), { edgeBevelMm: 0.5 }).environment.edgeBevelMm, 0.5);
    assert.equal(buildViewerRigConfig(resolveStudioStyle({}, 'studio-warm'), { edgeBevelMm: 0 }).environment.edgeBevelMm, undefined);
  });

  it('#5908: exposes volumetricInterferenceCount, unresolvedInterferenceCount, touchingCount, and contactPairs in helper and --json report', () => {
    const summary = summarizeClearanceMetrics({
      pairs: [
        { bodyA: 'base.b1', bodyB: 'top.b2', minClearanceMm: 0, interferenceVolumeMm3: 0, status: 'touching' },
        { bodyA: 'a', bodyB: 'b', minClearanceMm: 0, interferenceVolumeMm3: 42.5, status: 'interference' },
        { bodyA: 'c', bodyB: 'd', minClearanceMm: 0, interferenceVolumeMm3: 0, status: 'interference', volumeDeferred: true },
      ],
      overlappingPairs: [
        { bodyA: 'a', bodyB: 'b', minClearanceMm: 0, interferenceVolumeMm3: 42.5, status: 'interference' },
        { bodyA: 'c', bodyB: 'd', minClearanceMm: 0, interferenceVolumeMm3: 0, status: 'interference', volumeDeferred: true },
      ],
    });
    assert.equal(summary.volumetricInterferenceCount, 1);
    assert.equal(summary.unresolvedInterferenceCount, 1);
    assert.equal(summary.touchingCount, 1);
    assert.deepEqual(summary.contactPairs, [{ bodyA: 'base.b1', bodyB: 'top.b2', minClearanceMm: 0 }]);

    // Live CLI --backend cpu --json on exact #5908 touching boxes repro
    const work = mkdtempSync(join(tmpdir(), 'barocad-5908-'));
    try {
      const inp = join(work, 'touch.barocad');
      writeFileSync(inp, [
        'part base:',
        '  box b1 size=[40, 40, 10] at=[0, 0, 5]',
        'part top:',
        '  box b2 size=[20, 20, 10] at=[0, 0, 15]',
      ].join('\n'), 'utf8');
      const outDir = join(work, 'out');
      const raw = execFileSync(
        process.execPath,
        [resolve(fileURLToPath(new URL('./barocad-gpu-verify.mjs', import.meta.url))), inp, '--backend', 'cpu', '--views', 'iso', '--size', '160x120', '--out', outDir, '--json'],
        { encoding: 'utf8' },
      );
      const report = JSON.parse(raw.trim());
      assert.equal(report.ok, true);
      assert.equal(report.interferenceCount, 0);
      assert.equal(report.volumetricInterferenceCount, 0);
      assert.equal(report.unresolvedInterferenceCount, 0);
      assert.equal(report.touchingCount, 1);
      assert.equal(report.contactPairs.length, 1);
      assert.equal(report.contactPairs[0].minClearanceMm, 0);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('#5841: selectRenderMeshBuffers prefers smoothDetail, attachSmoothRenderBodies respects enabled flag, and --json reports skippedBlends with t/2 limit', () => {
    const smoothBuf = {
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
      faceOfVertex: new Float32Array([0, 0, 0, 0]),
    };
    const baseMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      faceOfVertex: new Float32Array([0, 0, 0]),
      faces: [{ index: 0, kind: 'curved', name: 'f0' }],
      smoothDetail: smoothBuf,
    };
    assert.equal(selectRenderMeshBuffers(baseMesh), smoothBuf);
    const payload = buildScenePayload(
      { doc: { bodies: { b0: { name: 'tube' } } } },
      [{ key: 'b0', mesh: baseMesh }],
      'studio-warm',
    );
    assert.equal(payload.bodies[0].indices.length, 6);

    // clipMeshByPlane clips smoothDetail and clears stale detail buffers so selectRenderMeshBuffers stays consistent
    const clipped = clipMeshByPlane(baseMesh, { normal: [1, 0, 0], offset: 1.0 });
    assert.equal(clipped.smoothDetail, undefined);
    assert.equal(selectRenderMeshBuffers(clipped), clipped);
    for (let i = 0; i < clipped.positions.length; i += 3) {
      assert.ok(clipped.positions[i] >= 1.0 - 1e-5, `expected clipped x >= 1.0, got ${clipped.positions[i]}`);
    }

    // attachSmoothRenderBodies skips when disabled (CPU mode) and invokes smoothDisplay when enabled
    let smoothCalls = 0;
    const curvedBodies = [{ key: 'b0', mesh: { ...baseMesh, smoothDetail: undefined } }];
    const mockCore = {
      evaluateDoc: (_doc, _rev, _q, _ref, _sw, opts) => {
        smoothCalls++;
        assert.equal(opts?.smoothDisplay, true);
        return { ok: true, bodies: [{ key: 'b0', mesh: baseMesh }] };
      },
    };
    assert.equal(attachSmoothRenderBodies(mockCore, { doc: {} }, curvedBodies, false), curvedBodies);
    assert.equal(smoothCalls, 0);
    const refined = attachSmoothRenderBodies(mockCore, { doc: {} }, curvedBodies, true);
    assert.equal(smoothCalls, 1);
    assert.equal(refined[0].mesh.smoothDetail, smoothBuf);

    // summarizeSkippedBlends omits keys when empty and emits structured entries when non-empty
    assert.deepEqual(summarizeSkippedBlends({}), {});
    assert.deepEqual(
      summarizeSkippedBlends({ skippedBlends: [{ line: 6, op: 'fillet', bodyId: 'walnut_cheek', shellThickness: 2, maxSafeRadius: 1, suggestedRadius: 0.9 }] }),
      { skippedBlendCount: 1, skippedBlends: [{ line: 6, op: 'fillet', bodyId: 'walnut_cheek', shellThickness: 2, maxSafeRadius: 1, suggestedRadius: 0.9 }] },
    );

    // Live CLI --json on #5841 walnut_cheek repro surfaces skippedBlendCount & shellThickness
    const work = mkdtempSync(join(tmpdir(), 'barocad-5841-'));
    try {
      const inp = join(work, 'walnut.barocad');
      writeFileSync(inp, [
        'sketch cheek_sk on xy:',
        '  rect w=76 h=28 r=3.0',
        'extrude walnut_cheek from cheek_sk depth=8',
        'shell walnut_cheek thickness=2.0 open=top',
        'fillet walnut_cheek r=2.0 edges=top',
      ].join('\n'), 'utf8');
      const outDir = join(work, 'out');
      const raw = execFileSync(
        process.execPath,
        [resolve(fileURLToPath(new URL('./barocad-gpu-verify.mjs', import.meta.url))), inp, '--backend', 'cpu', '--views', 'iso', '--size', '160x120', '--out', outDir, '--json'],
        { encoding: 'utf8' },
      );
      const report = JSON.parse(raw.trim());
      assert.equal(report.ok, true);
      assert.equal(report.skippedBlendCount, 1);
      assert.equal(report.skippedBlends[0].shellThickness, 2);
      assert.equal(report.skippedBlends[0].maxSafeRadius, 1);
      assert.equal(report.skippedBlends[0].suggestedRadius, 0.9);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('#6214 buildScenePayload forwards barocad:alphaCutoff metadata for open-back wire_mesh and omits when absent', () => {
    const payload = buildScenePayload(
      {
        doc: {
          bodies: { b1: { name: 'grille' }, b2: { name: 'solid' } },
          render: {
            appearances: {
              b1: { color: '#8c9096', metallic: 0.86, roughness: 0.26, opacity: 1, finish: { kind: 'wire_mesh', scale: 2.2, strength: 0.95 } },
              b2: { color: '#d4a030', metallic: 0.92, roughness: 0.22, opacity: 1 },
            },
            materials: { 'barocad:alphaCutoff:b1': '0.48' },
          },
        },
        render: {
          bodyAppearances: {
            b1: { color: '#8c9096', metallic: 0.86, roughness: 0.26, finish: 'wire_mesh', finishScale: 2.2, finishStrength: 0.95, alphaCutoff: 0.48 },
            b2: { color: '#d4a030', metallic: 0.92, roughness: 0.22 },
          },
        },
      },
      [
        { key: 'b1', mesh: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2] } },
        { key: 'b2', mesh: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2] } },
      ],
      'studio-warm',
    );
    assert.equal(payload.bodies[0].alphaCutoff, 0.48);
    assert.equal(payload.bodies[1].alphaCutoff, undefined);

    // #6214 R2: paint_face wire_mesh with open_area forwards alphaCutoff into face-split sceneBodies
    // while ignoring out-of-range or non-wire_mesh values.
    const facePayload = buildScenePayload(
      {
        doc: {
          bodies: { b1: { name: 'housing' } },
          render: {
            appearances: {
              b1: { color: '#222428', metallic: 0.2, roughness: 0.5, opacity: 1 },
            },
            materials: {
              'barocad:faceMaterial:b1:top': 'grille_open',
              'barocad:faceMaterial:b1:side': 'grille_bad_range',
              'barocad:faceMaterial:b1:bottom': 'leather_bad_open',
              'barocad:faceMatDef:grille_open': JSON.stringify({
                base: '#8c9096', metalness: 0.86, roughness: 0.26, finish: 'wire_mesh', finish_scale: 2.2, finish_strength: 0.95, open_area: 0.48,
              }),
              'barocad:faceMatDef:grille_bad_range': JSON.stringify({
                base: '#8c9096', metalness: 0.86, roughness: 0.26, finish: 'wire_mesh', open_area: 0.95,
              }),
              'barocad:faceMatDef:leather_bad_open': JSON.stringify({
                base: '#191B1F', metalness: 0.04, roughness: 0.38, finish: 'leather_grain', open_area: 0.48,
              }),
            },
          },
        },
        render: {
          bodyAppearances: {
            b1: { color: '#222428', metallic: 0.2, roughness: 0.5 },
          },
        },
      },
      [
        {
          key: 'b1',
          mesh: {
            positions: [
              0, 0, 0, 10, 0, 0, 0, 10, 0,
              0, 0, 1, 10, 0, 1, 0, 10, 1,
              0, 0, 2, 10, 0, 2, 0, 10, 2,
            ],
            indices: [0, 1, 2, 3, 4, 5, 6, 7, 8],
            faceOfVertex: [0, 0, 0, 1, 1, 1, 2, 2, 2],
            faces: [{ index: 0, name: 'top' }, { index: 1, name: 'side' }, { index: 2, name: 'bottom' }],
          },
        },
      ],
      'studio-warm',
    );
    const topGrp = facePayload.bodies.find((b) => b.id.includes('grille_open'));
    const sideGrp = facePayload.bodies.find((b) => b.id.includes('grille_bad_range'));
    const bottomGrp = facePayload.bodies.find((b) => b.id.includes('leather_bad_open'));
    assert.ok(topGrp, 'expected paint_face wire_mesh group');
    assert.equal(topGrp.alphaCutoff, 0.48, 'paint_face wire_mesh open_area must forward alphaCutoff=0.48');
    assert.equal(sideGrp?.alphaCutoff, undefined, 'out-of-range open_area (> 0.85) must be ignored');
    assert.equal(bottomGrp?.alphaCutoff, undefined, 'non-wire_mesh finish must ignore open_area');
  });
});
