// Part evaluator operation dispatcher for injection-molded enclosure DFM features (#1195):
// mounting-boss, lip-groove, snap-fit, and vent.
import { checkBrep, type Brep } from '../brep/brep-core.js';
import type { CurveSegment2 } from '../brep/curved-arrangement.js';
import {
  buildCableGrommetTools,
  buildCaptiveNutSlotTools,
  buildEnclosureWebTools,
  buildKeyholeSlotTools,
  buildLipGrooveTool,
  buildLivingHingeTools,
  buildMountingBossTools,
  buildPanelCutoutTools,
  buildPlasticRestTools,
  buildSnapFitTool,
  buildSnapGrooveTools,
  buildVentBoundaryRing,
  buildVentCutoutTools,
  resolveEnclosureFaceFrame,
  worldToFrame2D,
  type CableGrommetStyle,
  type CaptiveNutEntry,
  type KeyholeSlotStyle,
  type LipGrooveMode,
  type LipGrooveSide,
  type LivingHingePattern,
  type PanelCutoutStyle,
  type PlasticRestMode,
  type PlasticRestShape,
  type SnapGrooveStyle,
  type VentPattern,
  type WebPattern,
} from '../features/enclosure-features.js';
import {
  buildHostFaceSafeEnvelopeBreps,
  ENCLOSURE_PINCH_RELIEF_SCHEDULE_MM,
  relieveUprightCutoutTool,
} from '../features/enclosure-pinch-relief.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import { booleanPrismatic } from '../features/prismatic-solid.js';
import type { Point } from '../types.js';
import type { Tools } from './part-model.js';
import { CadPartError } from './part-runtime.js';
import type { CadPartDim, CadPartFeature, CadPartPoint2, Frame, Part, PatternStep, Result, Solid } from './part-types.js';

export interface EnclosureHelpers {
  readonly brepOf: (part: Part, id: string) => Brep;
  readonly boolean: (a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number) => Solid;
  readonly empty: (s: Solid) => boolean;
  readonly exactVolume: (s: Solid) => number;
}

function isStrictSingleSolid(
  solid: Solid,
  brepOf: EnclosureHelpers['brepOf'],
  empty: EnclosureHelpers['empty'],
  exactVolume: EnclosureHelpers['exactVolume'],
  at: string,
): boolean {
  if (empty(solid)) return false;
  const brep = brepOf({ solid }, at);
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') return false;
  if (!checkBrep(brep, { strict: true }).valid) return false;
  const vol = exactVolume(solid);
  return Number.isFinite(vol) && vol > 0;
}

function runWithPinchRelief(
  attempt: (reliefMM: number) => { result: Solid; patternSteps: PatternStep[] } | null,
  brepOf: EnclosureHelpers['brepOf'],
  empty: EnclosureHelpers['empty'],
  exactVolume: EnclosureHelpers['exactVolume'],
  at: string,
): { result: Solid; patternSteps: PatternStep[] } {
  let nominalOut: { result: Solid; patternSteps: PatternStep[] } | null = null;
  let nominalErr: unknown;

  for (let i = 0; i < ENCLOSURE_PINCH_RELIEF_SCHEDULE_MM.length; i++) {
    const reliefMM = ENCLOSURE_PINCH_RELIEF_SCHEDULE_MM[i];
    try {
      const out = attempt(reliefMM);
      if (!out) continue;
      if (reliefMM === 0) nominalOut = out;
      if (isStrictSingleSolid(out.result, brepOf, empty, exactVolume, at)) {
        return out;
      }
      if (!nominalOut) nominalOut = out;
    } catch (err) {
      if (reliefMM === 0) {
        if (err instanceof CadPartError && err.details?.category !== 'GEOMETRY') {
          throw err;
        }
        nominalErr = err;
      }
    }
  }

  if (nominalOut) return nominalOut;
  throw nominalErr;
}

function subtractCuttersWithRelief(
  sourceSolid: Solid,
  hostBrep: Brep,
  frame: ReturnType<typeof resolveEnclosureFaceFrame>,
  cutters: readonly Brep[],
  reliefMM: number,
  booleanOp: EnclosureHelpers['boolean'],
  empty: EnclosureHelpers['empty'],
  tagPrefix: string,
): { result: Solid; patternSteps: PatternStep[] } | null {
  let effectiveCutters: Solid[] = cutters.map(brep => ({ kind: 'brep', brep }));
  if (reliefMM > 1e-6) {
    const envelopes = buildHostFaceSafeEnvelopeBreps(hostBrep, frame, reliefMM, `${tagPrefix}_rel`);
    if (!envelopes.length) return null;
    const clippedCutters: Solid[] = [];
    for (let i = 0; i < effectiveCutters.length; i++) {
      for (let e = 0; e < envelopes.length; e++) {
        const envSolid: Solid = { kind: 'brep', brep: envelopes[e] };
        const clipped = booleanOp(effectiveCutters[i], envSolid, 'intersection', `${tagPrefix}_clip_${i}_${e}`);
        if (!empty(clipped)) clippedCutters.push(clipped);
      }
    }
    if (!clippedCutters.length) return null;
    effectiveCutters = clippedCutters;
  }
  let acc: Solid = sourceSolid;
  const patternSteps: PatternStep[] = [];
  for (let i = 0; i < effectiveCutters.length; i++) {
    acc = booleanOp(acc, effectiveCutters[i], 'difference', `${tagPrefix}${i}`);
    patternSteps.push({ op: 'difference', solid: effectiveCutters[i] });
  }
  return { result: acc, patternSteps };
}

function verifyStrictSolid(
  solid: Solid,
  brepOf: EnclosureHelpers['brepOf'],
  empty: EnclosureHelpers['empty'],
  exactVolume: EnclosureHelpers['exactVolume'],
  at: string,
  label: string,
  fail: Tools['fail'],
): Solid {
  if (empty(solid)) fail('GEOMETRY', `${label} produced an empty solid`);
  const brep = brepOf({ solid }, at);
  const report = checkBrep(brep, { strict: true });
  const vol = exactVolume(solid);
  if (!report.valid || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || !(Number.isFinite(vol) && vol > 0)) {
    fail('GEOMETRY', `${label} did not produce one strict manifold solid${report.issues.length ? `: ${report.issues[0]}` : ''}`);
  }
  return solid;
}

function sketchOuterToFaceRing(
  outer: readonly ProfileSegmentInput[],
  sketchFrame: Frame | undefined,
  faceFrame: ReturnType<typeof resolveEnclosureFaceFrame>,
  fail: Tools['fail'],
): CurveSegment2[] {
  const built = buildProfileLoop(outer, { maximumSegments: 1024 });
  const map2D = (p: readonly [number, number]): [number, number] => {
    if (!sketchFrame) return [p[0], p[1]];
    const m = sketchFrame.m, o = sketchFrame.o;
    const world: Point = [
      m[0] * p[0] + m[1] * p[1] + o[0],
      m[3] * p[0] + m[4] * p[1] + o[1],
      m[6] * p[0] + m[7] * p[1] + o[2],
    ];
    return worldToFrame2D(faceFrame, world);
  };
  const segs: CurveSegment2[] = [];
  for (const s of built.segments) {
    if (s.kind === 'line') {
      segs.push({ kind: 'line', a: map2D(s.start), b: map2D(s.end) });
    } else if (s.kind === 'arc') {
      const c = map2D(s.center);
      const p0 = map2D(s.start);
      const r = Math.hypot(p0[0] - c[0], p0[1] - c[1]);
      if (!(r > 1e-6)) fail('GEOMETRY', 'vent sketch arc degenerated on target face');
      const a0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]);
      // Preserve arc orientation after projection onto face frame.
      const midAng = s.startAngle + s.sweep / 2;
      const pMid = map2D([s.center[0] + s.radius * Math.cos(midAng), s.center[1] + s.radius * Math.sin(midAng)]);
      const aMid = Math.atan2(pMid[1] - c[1], pMid[0] - c[0]);
      let d = aMid - a0;
      while (d <= -Math.PI) d += 2 * Math.PI;
      while (d > Math.PI) d -= 2 * Math.PI;
      const sign = d >= 0 ? 1 : -1;
      segs.push({ kind: 'arc', c, r, t0: a0, sweep: sign * Math.abs(s.sweep) });
    } else {
      fail('CAPABILITY', 'vent opening supports only line and circular arc sketch loops');
    }
  }
  return segs;
}

/** Resolve inputs and return the deferred evaluation thunk for enclosure DFM feature kinds. */
export function enclosureOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: EnclosureHelpers): () => Result {
  const { dim, xy, solids, ref, fail, at } = t;
  const { brepOf, boolean, empty, exactVolume } = k;

  switch (f.kind) {
    case 'mounting-boss': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'mounting-boss target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'mounting-boss requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const holeDiameter = f.holeDiameter === undefined ? 0 : dim(f.holeDiameter as CadPartDim, 'holeDiameter');
      const holeDepth = f.holeDepth === undefined ? (holeDiameter > 0 ? height : 0) : dim(f.holeDepth as CadPartDim, 'holeDepth', holeDiameter > 0);
      const draftDeg = f.draft === undefined ? 0 : Number(f.draft);
      if (!Number.isFinite(draftDeg)) fail('PARAMETER', 'mounting-boss draft must be a finite number');
      const ribCount = f.ribCount === undefined ? 0 : Number(f.ribCount);
      if (!Number.isInteger(ribCount)) fail('PARAMETER', 'mounting-boss ribCount must be an integer');
      const ribThickness = f.ribThickness === undefined ? Math.max(0.8, outerDiameter * 0.18) : dim(f.ribThickness as CadPartDim, 'ribThickness', ribCount > 0);
      const ribHeight = f.ribHeight === undefined ? height * 0.75 : dim(f.ribHeight as CadPartDim, 'ribHeight', ribCount > 0);
      const ribLength = f.ribLength === undefined ? outerDiameter * 0.5 : dim(f.ribLength as CadPartDim, 'ribLength', ribCount > 0);
      const ribAngleDeg = f.ribAngle === undefined ? 0 : Number(f.ribAngle);
      if (!Number.isFinite(ribAngleDeg)) fail('PARAMETER', 'mounting-boss ribAngle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'mounting-boss target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const tools = buildMountingBossTools(
          brep,
          source.solid.kind === 'upright',
          frame,
          {
            center,
            outerDiameter,
            height,
            holeDiameter,
            holeDepth,
            draftDeg,
            ribCount,
            ribThickness,
            ribHeight,
            ribLength,
            ribAngleDeg,
          },
          at,
          fail,
        );
        let result: Solid;
        let patternSteps: PatternStep[];
        if (tools.upright && source.solid.kind === 'upright') {
          let prism = booleanPrismatic(source.solid.solid, tools.upright.additive, 'union');
          patternSteps = [{ op: 'union', solid: { kind: 'upright', solid: tools.upright.additive } }];
          if (tools.upright.hole) {
            prism = booleanPrismatic(prism, tools.upright.hole, 'difference');
            patternSteps.push({ op: 'difference', solid: { kind: 'upright', solid: tools.upright.hole } });
          }
          result = { kind: 'upright', solid: prism };
        } else {
          const gen = tools.general!;
          // Assemble boss + radial ribs (+ pilot hole when contained inside boss height) before unioning onto target
          // so complex enclosures pay only a single Boolean against the full target solid.
          let bossUnit: Solid = { kind: 'brep', brep: gen.boss };
          for (let i = 0; i < gen.ribs.length; i++) {
            bossUnit = boolean(bossUnit, { kind: 'brep', brep: gen.ribs[i] }, 'union', `${at}_rib${i}`);
          }
          const holeInsideBoss = gen.hole !== null && holeDepth <= height - 0.1;
          if (gen.hole && holeInsideBoss) {
            bossUnit = boolean(bossUnit, { kind: 'brep', brep: gen.hole }, 'difference', `${at}_hole`);
          }
          patternSteps = [{ op: 'union', solid: bossUnit }];
          let acc: Solid = boolean(source.solid, bossUnit, 'union', `${at}_boss`);
          if (gen.hole && !holeInsideBoss) {
            const holeSolid: Solid = { kind: 'brep', brep: gen.hole };
            acc = boolean(acc, holeSolid, 'difference', `${at}_hole`);
            patternSteps.push({ op: 'difference', solid: holeSolid });
          }
          result = acc;
        }
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(result, brepOf, empty, exactVolume, at, 'mounting-boss', fail), patternSteps }] };
      };
    }

    case 'lip-groove': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'lip-groove target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'lip-groove requires a planar rim face name');
      const lipHeight = dim(f.lipHeight as CadPartDim, 'lipHeight', true);
      const lipThickness = dim(f.lipThickness as CadPartDim, 'lipThickness', true);
      const clearance = f.clearance === undefined ? 0 : dim(f.clearance as CadPartDim, 'clearance');
      const side = (f.side ?? 'inner') as LipGrooveSide;
      if (side !== 'outer' && side !== 'inner') fail('INPUT', 'lip-groove side must be "outer" or "inner"');
      const mode = (f.mode ?? 'lip') as LipGrooveMode;
      if (mode !== 'lip' && mode !== 'groove') fail('INPUT', 'lip-groove mode must be "lip" or "groove"');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'lip-groove target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const tool = buildLipGrooveTool(
          brep,
          source.solid.kind === 'upright',
          frame,
          { lipHeight, lipThickness, clearance, side, mode },
          at,
          fail,
        );
        let result: Solid;
        let toolSolid: Solid;
        if (tool.upright && source.solid.kind === 'upright') {
          toolSolid = { kind: 'upright', solid: tool.upright };
          result = { kind: 'upright', solid: booleanPrismatic(source.solid.solid, tool.upright, tool.operation) };
        } else {
          toolSolid = { kind: 'brep', brep: tool.general! };
          result = boolean(source.solid, toolSolid, tool.operation, at);
        }
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(result, brepOf, empty, exactVolume, at, 'lip-groove', fail), patternSteps: [{ op: tool.operation, solid: toolSolid }] }] };
      };
    }

    case 'snap-fit': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'snap-fit target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'snap-fit requires a planar face name');
      const position = xy(f.position as CadPartPoint2, 'position');
      const directionDeg = f.direction === undefined ? 0 : Number(f.direction);
      if (!Number.isFinite(directionDeg)) fail('PARAMETER', 'snap-fit direction must be a finite number');
      const baseThickness = dim(f.baseThickness as CadPartDim, 'baseThickness', true);
      const tipThickness = dim(f.tipThickness as CadPartDim, 'tipThickness', true);
      const beamLength = dim(f.beamLength as CadPartDim, 'beamLength', true);
      const width = dim(f.width as CadPartDim, 'width', true);
      const hookUndercut = dim(f.hookUndercut as CadPartDim, 'hookUndercut', true);
      const entryAngleDeg = f.entryAngle === undefined ? 30 : Number(f.entryAngle);
      const retentionAngleDeg = f.retentionAngle === undefined ? 85 : Number(f.retentionAngle);
      if (!Number.isFinite(entryAngleDeg) || !Number.isFinite(retentionAngleDeg)) {
        fail('PARAMETER', 'snap-fit entryAngle and retentionAngle must be finite numbers');
      }

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'snap-fit target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const hookBrep = buildSnapFitTool(
          brep,
          frame,
          {
            position,
            directionDeg,
            baseThickness,
            tipThickness,
            beamLength,
            width,
            hookUndercut,
            entryAngleDeg,
            retentionAngleDeg,
          },
          at,
          fail,
        );
        const hookSolid: Solid = { kind: 'brep', brep: hookBrep };
        const result = boolean(source.solid, hookSolid, 'union', at);
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(result, brepOf, empty, exactVolume, at, 'snap-fit', fail), patternSteps: [{ op: 'union', solid: hookSolid }] }] };
      };
    }

    case 'vent': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'vent target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'vent requires a planar face name');
      const pattern = f.pattern as VentPattern;
      if (pattern !== 'linear' && pattern !== 'honeycomb' && pattern !== 'radial') {
        fail('INPUT', 'vent pattern must be "linear", "honeycomb", or "radial"');
      }
      const rimWidth = f.rimWidth === undefined ? 1.5 : dim(f.rimWidth as CadPartDim, 'rimWidth');
      const sparWidth = dim(f.sparWidth as CadPartDim, 'sparWidth', true);
      const slotWidth = dim(f.slotWidth as CadPartDim, 'slotWidth', true);
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'vent angle must be a finite number');
      const spokeCount = f.spokeCount === undefined ? 6 : Number(f.spokeCount);
      if (!Number.isInteger(spokeCount)) fail('PARAMETER', 'vent spokeCount must be an integer');

      let sketchRef: Extract<Result, { kind: 'sketch' }> | null = null;
      let explicitBoundary: { kind: 'rectangle' | 'circle'; center: [number, number]; width: number; height: number } | null = null;
      if (f.sketch !== undefined) {
        const looked = ref(f.sketch, 'vent sketch').result;
        if (looked.kind !== 'sketch') return fail('REFERENCE', 'vent sketch must reference a sketch feature');
        sketchRef = looked;
      } else {
        const boundaryKind = (f.boundary ?? (pattern === 'radial' && f.height === undefined ? 'circle' : 'rectangle')) as 'rectangle' | 'circle';
        if (boundaryKind !== 'rectangle' && boundaryKind !== 'circle') {
          fail('INPUT', 'vent boundary must be "rectangle" or "circle"');
        }
        const center = xy(f.center as CadPartPoint2, 'center');
        const width = dim(f.width as CadPartDim, 'width', true);
        const height = boundaryKind === 'circle'
          ? width
          : dim((f.height ?? f.width) as CadPartDim, 'height', true);
        explicitBoundary = { kind: boundaryKind, center, width, height };
      }

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'vent target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const boundaryRing = sketchRef
          ? sketchOuterToFaceRing(sketchRef.outer, sketchRef.frame, frame, fail)
          : buildVentBoundaryRing(explicitBoundary!.kind, explicitBoundary!.center, explicitBoundary!.width, explicitBoundary!.height);

        const final = runWithPinchRelief(
          (pinchReliefMM) => {
            const tools = buildVentCutoutTools(
              brep, source.solid.kind === 'upright', frame,
              { boundaryRing, pattern, rimWidth, sparWidth, slotWidth, depth, angleDeg, spokeCount, pinchReliefMM },
              at, fail,
            );
            if (tools.upright && source.solid.kind === 'upright') {
              const cutter: Solid = { kind: 'upright', solid: tools.upright };
              return { result: { kind: 'upright', solid: booleanPrismatic(source.solid.solid, tools.upright, 'difference') }, patternSteps: [{ op: 'difference', solid: cutter }] };
            }
            let acc: Solid = source.solid;
            const patternSteps: PatternStep[] = [];
            for (let i = 0; i < tools.general!.length; i++) {
              const cutter: Solid = { kind: 'brep', brep: tools.general![i] };
              acc = boolean(acc, cutter, 'difference', `${at}_c${i}`);
              patternSteps.push({ op: 'difference', solid: cutter });
            }
            return { result: acc, patternSteps };
          },
          brepOf,
          empty,
          exactVolume,
          at,
        );
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(final.result, brepOf, empty, exactVolume, at, 'vent', fail), patternSteps: final.patternSteps }] };
      };
    }

    case 'web': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'web target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'web requires a planar face name');
      const pattern = f.pattern as WebPattern;
      if (pattern !== 'grid' && pattern !== 'cross' && pattern !== 'diagonal' && pattern !== 'radial') {
        fail('INPUT', 'web pattern must be "grid", "cross", "diagonal", or "radial"');
      }
      const rows = f.rows === undefined ? 2 : Number(f.rows);
      const columns = f.columns === undefined ? 2 : Number(f.columns);
      const spokeCount = f.spokeCount === undefined ? 6 : Number(f.spokeCount);
      if (!Number.isInteger(rows) || !Number.isInteger(columns) || !Number.isInteger(spokeCount)) {
        fail('PARAMETER', 'web rows, columns, and spokeCount must be integers');
      }
      const ribThickness = dim(f.ribThickness as CadPartDim, 'ribThickness', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const draftDeg = f.draft === undefined ? 0 : Number(f.draft);
      if (!Number.isFinite(draftDeg)) fail('PARAMETER', 'web draft must be a finite number');
      const margin = f.margin === undefined ? 0 : dim(f.margin as CadPartDim, 'margin');
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'web angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'web target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const tools = buildEnclosureWebTools(
          brep,
          source.solid.kind === 'upright',
          frame,
          { pattern, rows, columns, spokeCount, ribThickness, height, draftDeg, margin, angleDeg },
          at,
          fail,
        );
        let result: Solid;
        let patternSteps: PatternStep[];
        if (tools.upright && source.solid.kind === 'upright') {
          const ribSolid: Solid = { kind: 'upright', solid: tools.upright };
          result = { kind: 'upright', solid: booleanPrismatic(source.solid.solid, tools.upright, 'union') };
          patternSteps = [{ op: 'union', solid: ribSolid }];
        } else {
          let acc: Solid = source.solid;
          const ribs = tools.general!;
          patternSteps = [];
          for (let i = 0; i < ribs.length; i++) {
            const ribSolid: Solid = { kind: 'brep', brep: ribs[i] };
            acc = boolean(acc, ribSolid, 'union', `${at}_w${i}`);
            patternSteps.push({ op: 'union', solid: ribSolid });
          }
          result = acc;
        }
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(result, brepOf, empty, exactVolume, at, 'web', fail), patternSteps }] };
      };
    }

    case 'plastic-rest': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'plastic-rest target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'plastic-rest requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const shape = (f.shape ?? 'rectangle') as PlasticRestShape;
      if (shape !== 'rectangle' && shape !== 'stadium' && shape !== 'circle') {
        fail('PARAMETER', `plastic-rest shape must be rectangle, stadium, or circle (got ${String(shape)})`);
      }
      const mode = (f.mode ?? 'raised') as PlasticRestMode;
      if (mode !== 'raised' && mode !== 'recessed' && mode !== 'stepped') {
        fail('PARAMETER', `plastic-rest mode must be raised, recessed, or stepped (got ${String(mode)})`);
      }
      const width = dim(f.width as CadPartDim, 'width', true);
      const length = f.length === undefined ? width : dim(f.length as CadPartDim, 'length', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const cornerRadius = f.cornerRadius === undefined ? 0 : dim(f.cornerRadius as CadPartDim, 'cornerRadius');
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'plastic-rest angle must be a finite number');
      const draftDeg = f.draft === undefined ? 0 : Number(f.draft);
      if (!Number.isFinite(draftDeg)) fail('PARAMETER', 'plastic-rest draft must be a finite number');
      const rimWidth = f.rimWidth === undefined ? 2 : dim(f.rimWidth as CadPartDim, 'rimWidth', mode === 'stepped');
      const recessDepth = f.recessDepth === undefined ? Math.min(height * 0.6, 2) : dim(f.recessDepth as CadPartDim, 'recessDepth', mode === 'stepped');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'plastic-rest target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const tools = buildPlasticRestTools(
          brep,
          frame,
          { center, shape, mode, width, length, height, cornerRadius, angleDeg, draftDeg, rimWidth, recessDepth },
          at,
          fail,
        );
        let acc: Solid = source.solid;
        const patternSteps: PatternStep[] = [];
        if (tools.additive) {
          const padSolid: Solid = { kind: 'brep', brep: tools.additive };
          acc = boolean(acc, padSolid, 'union', `${at}_rest_pad`);
          patternSteps.push({ op: 'union', solid: padSolid });
        }
        if (tools.subtractive) {
          const cutSolid: Solid = { kind: 'brep', brep: tools.subtractive };
          acc = boolean(acc, cutSolid, 'difference', `${at}_rest_cut`);
          patternSteps.push({ op: 'difference', solid: cutSolid });
        }
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(acc, brepOf, empty, exactVolume, at, 'plastic-rest', fail), patternSteps }] };
      };
    }

    case 'living-hinge': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'living-hinge target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'living-hinge requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const pattern = (f.pattern ?? 'staggered') as LivingHingePattern;
      if (pattern !== 'staggered' && pattern !== 'straight' && pattern !== 'lattice') {
        fail('PARAMETER', `living-hinge pattern must be staggered, straight, or lattice (got ${String(pattern)})`);
      }
      const hingeLength = dim(f.hingeLength as CadPartDim, 'hingeLength', true);
      const hingeWidth = dim(f.hingeWidth as CadPartDim, 'hingeWidth', true);
      const slitWidth = dim(f.slitWidth as CadPartDim, 'slitWidth', true);
      const slitPitch = dim(f.slitPitch as CadPartDim, 'slitPitch', true);
      const bridgeWidth = dim(f.bridgeWidth as CadPartDim, 'bridgeWidth', true);
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'living-hinge angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'living-hinge target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const tools = buildLivingHingeTools(
          brep,
          source.solid.kind === 'upright',
          frame,
          { center, pattern, hingeLength, hingeWidth, slitWidth, slitPitch, bridgeWidth, depth, angleDeg },
          at,
          fail,
        );
        const minSlitArea = Math.max(1e-3, 0.05 * slitWidth * slitWidth);
        const final = runWithPinchRelief(
          (reliefMM) => {
            if (tools.upright && source.solid.kind === 'upright') {
              const uprightTool = relieveUprightCutoutTool(brep, frame, tools.upright, reliefMM, minSlitArea, `${at}.hinge`);
              if (!uprightTool) return null;
              const cutterSolid: Solid = { kind: 'upright', solid: uprightTool };
              return {
                result: { kind: 'upright', solid: booleanPrismatic(source.solid.solid, uprightTool, 'difference') },
                patternSteps: [{ op: 'difference', solid: cutterSolid }],
              };
            }
            return subtractCuttersWithRelief(source.solid, brep, frame, tools.general!, reliefMM, boolean, empty, `${at}_h`);
          },
          brepOf,
          empty,
          exactVolume,
          at,
        );
        return { kind: 'solid', parts: [{ solid: verifyStrictSolid(final.result, brepOf, empty, exactVolume, at, 'living-hinge', fail), patternSteps: final.patternSteps }] };
      };
    }

    case 'snap-groove': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'snap-groove target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'snap-groove requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const style = (f.style ?? 'pocket') as SnapGrooveStyle;
      if (style !== 'pocket' && style !== 'window' && style !== 'loop') {
        fail('PARAMETER', `snap-groove style must be pocket, window, or loop (got ${String(style)})`);
      }
      const width = dim(f.width as CadPartDim, 'width', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const depth = f.depth === undefined ? 2.5 : dim(f.depth as CadPartDim, 'depth', true);
      const wallThickness = f.wallThickness === undefined ? 2 : dim(f.wallThickness as CadPartDim, 'wallThickness', style === 'loop');
      const leadIn = f.leadIn === undefined ? 1.5 : dim(f.leadIn as CadPartDim, 'leadIn');
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'snap-groove angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'snap-groove target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const built = buildSnapGrooveTools(
          brep,
          frame,
          { center, style, width, height, depth, wallThickness, leadIn, angleDeg },
          at,
          fail,
        );
        if (built.operation === 'difference') {
          const final = runWithPinchRelief(
            (reliefMM) => subtractCuttersWithRelief(source.solid, brep, frame, [built.tool], reliefMM, boolean, empty, `${at}_sg`),
            brepOf,
            empty,
            exactVolume,
            at,
          );
          return {
            kind: 'solid',
            parts: [{
              solid: verifyStrictSolid(final.result, brepOf, empty, exactVolume, at, 'snap-groove', fail),
              patternSteps: final.patternSteps,
            }],
          };
        }
        const toolSolid: Solid = { kind: 'brep', brep: built.tool };
        const result = boolean(source.solid, toolSolid, built.operation, at);
        return {
          kind: 'solid',
          parts: [{
            solid: verifyStrictSolid(result, brepOf, empty, exactVolume, at, 'snap-groove', fail),
            patternSteps: [{ op: built.operation, solid: toolSolid }],
          }],
        };
      };
    }

    case 'keyhole-slot': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'keyhole-slot target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'keyhole-slot requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const style = (f.style ?? 'through') as KeyholeSlotStyle;
      if (style !== 'through' && style !== 'stepped') {
        fail('PARAMETER', `keyhole-slot style must be through or stepped (got ${String(style)})`);
      }
      const headDiameter = dim(f.headDiameter as CadPartDim, 'headDiameter', true);
      const neckWidth = dim(f.neckWidth as CadPartDim, 'neckWidth', true);
      const slotLength = dim(f.slotLength as CadPartDim, 'slotLength', true);
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const ledgeThickness = f.ledgeThickness === undefined ? 2 : dim(f.ledgeThickness as CadPartDim, 'ledgeThickness', style === 'stepped');
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'keyhole-slot angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'keyhole-slot target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const built = buildKeyholeSlotTools(
          brep,
          frame,
          { center, style, headDiameter, neckWidth, slotLength, depth, ledgeThickness, angleDeg },
          at,
          fail,
        );
        const final = runWithPinchRelief(
          (reliefMM) => subtractCuttersWithRelief(source.solid, brep, frame, built.cutters, reliefMM, boolean, empty, `${at}_kh`),
          brepOf,
          empty,
          exactVolume,
          at,
        );
        return {
          kind: 'solid',
          parts: [{
            solid: verifyStrictSolid(final.result, brepOf, empty, exactVolume, at, 'keyhole-slot', fail),
            patternSteps: final.patternSteps,
          }],
        };
      };
    }

    case 'captive-nut-slot': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'captive-nut-slot target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'captive-nut-slot requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const entry = (f.entry ?? 'top') as CaptiveNutEntry;
      if (entry !== 'top' && entry !== 'side') {
        fail('PARAMETER', `captive-nut-slot entry must be top or side (got ${String(entry)})`);
      }
      const acrossFlats = dim(f.acrossFlats as CadPartDim, 'acrossFlats', true);
      const nutDepth = dim(f.nutDepth as CadPartDim, 'nutDepth', true);
      const boltDiameter = f.boltDiameter === undefined ? 0 : dim(f.boltDiameter as CadPartDim, 'boltDiameter');
      const seatDepth = f.seatDepth === undefined ? 2.0 : dim(f.seatDepth as CadPartDim, 'seatDepth', entry === 'side');
      const slotLength = f.slotLength === undefined ? 18 : dim(f.slotLength as CadPartDim, 'slotLength', entry === 'side');
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'captive-nut-slot angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'captive-nut-slot target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const built = buildCaptiveNutSlotTools(
          brep,
          frame,
          { center, entry, acrossFlats, nutDepth, boltDiameter, seatDepth, slotLength, depth, angleDeg },
          at,
          fail,
        );
        const final = runWithPinchRelief(
          (reliefMM) => subtractCuttersWithRelief(source.solid, brep, frame, built.cutters, reliefMM, boolean, empty, `${at}_cn`),
          brepOf,
          empty,
          exactVolume,
          at,
        );
        return {
          kind: 'solid',
          parts: [{
            solid: verifyStrictSolid(final.result, brepOf, empty, exactVolume, at, 'captive-nut-slot', fail),
            patternSteps: final.patternSteps,
          }],
        };
      };
    }

    case 'panel-cutout': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'panel-cutout target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'panel-cutout requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const style = (f.style ?? 'double-d') as PanelCutoutStyle;
      if (style !== 'double-d' && style !== 'd-flat' && style !== 'keyed') {
        fail('PARAMETER', `panel-cutout style must be double-d, d-flat, or keyed (got ${String(style)})`);
      }
      const diameter = dim(f.diameter as CadPartDim, 'diameter', true);
      const flatSpan = f.flatSpan === undefined ? diameter * 0.85 : dim(f.flatSpan as CadPartDim, 'flatSpan', style !== 'keyed');
      const keyWidth = f.keyWidth === undefined ? 3.2 : dim(f.keyWidth as CadPartDim, 'keyWidth', style === 'keyed');
      const keyDepth = f.keyDepth === undefined ? 1.8 : dim(f.keyDepth as CadPartDim, 'keyDepth', style === 'keyed');
      const mountHoleDiameter = f.mountHoleDiameter === undefined ? 0 : dim(f.mountHoleDiameter as CadPartDim, 'mountHoleDiameter');
      const mountHoleSpacing = f.mountHoleSpacing === undefined ? diameter + 10 : dim(f.mountHoleSpacing as CadPartDim, 'mountHoleSpacing', mountHoleDiameter > 0);
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'panel-cutout angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'panel-cutout target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const built = buildPanelCutoutTools(
          brep,
          frame,
          { center, style, diameter, flatSpan, keyWidth, keyDepth, mountHoleDiameter, mountHoleSpacing, depth, angleDeg },
          at,
          fail,
        );
        const final = runWithPinchRelief(
          (reliefMM) => subtractCuttersWithRelief(source.solid, brep, frame, built.cutters, reliefMM, boolean, empty, `${at}_pc`),
          brepOf,
          empty,
          exactVolume,
          at,
        );
        return {
          kind: 'solid',
          parts: [{
            solid: verifyStrictSolid(final.result, brepOf, empty, exactVolume, at, 'panel-cutout', fail),
            patternSteps: final.patternSteps,
          }],
        };
      };
    }

    case 'cable-grommet': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'cable-grommet target must be one nonempty solid');
      const faceName = f.face;
      if (typeof faceName !== 'string' || !faceName.trim()) fail('INPUT', 'cable-grommet requires a planar face name');
      const center = xy(f.center as CadPartPoint2, 'center');
      const style = (f.style ?? 'round') as CableGrommetStyle;
      if (style !== 'round' && style !== 'slot' && style !== 'twin') {
        fail('PARAMETER', `cable-grommet style must be round, slot, or twin (got ${String(style)})`);
      }
      const boreDiameter = dim(f.boreDiameter as CadPartDim, 'boreDiameter', true);
      const span = f.span === undefined
        ? (style === 'slot' ? boreDiameter * 2.2 : boreDiameter + 6)
        : dim(f.span as CadPartDim, 'span', style !== 'round');
      const flangeDiameter = f.flangeDiameter === undefined ? 0 : dim(f.flangeDiameter as CadPartDim, 'flangeDiameter');
      const flangeDepth = f.flangeDepth === undefined ? 0 : dim(f.flangeDepth as CadPartDim, 'flangeDepth');
      const collarHeight = f.collarHeight === undefined ? 6 : dim(f.collarHeight as CadPartDim, 'collarHeight');
      const collarWall = f.collarWall === undefined ? 2.2 : dim(f.collarWall as CadPartDim, 'collarWall', collarHeight > 0);
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'cable-grommet angle must be a finite number');

      const source = target[0];
      return () => {
        const brep = brepOf({ solid: source.solid }, at);
        if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid') {
          fail('REFERENCE', 'cable-grommet target must be one closed solid');
        }
        const frame = resolveEnclosureFaceFrame(brep, faceName, fail);
        const built = buildCableGrommetTools(
          brep,
          frame,
          { center, style, boreDiameter, span, flangeDiameter, flangeDepth, collarHeight, collarWall, depth, angleDeg },
          at,
          fail,
        );
        let acc: Solid = source.solid;
        const patternSteps: PatternStep[] = [];
        for (let i = 0; i < built.preCutters.length; i++) {
          const cutterSolid: Solid = { kind: 'brep', brep: built.preCutters[i] };
          acc = boolean(acc, cutterSolid, 'difference', `${at}_cg_pre${i}`);
          patternSteps.push({ op: 'difference', solid: cutterSolid });
        }
        for (let i = 0; i < built.additions.length; i++) {
          const addSolid: Solid = { kind: 'brep', brep: built.additions[i] };
          acc = boolean(acc, addSolid, 'union', `${at}_cg_add${i}`);
          patternSteps.push({ op: 'union', solid: addSolid });
        }
        for (let i = 0; i < built.postCutters.length; i++) {
          const cutterSolid: Solid = { kind: 'brep', brep: built.postCutters[i] };
          acc = boolean(acc, cutterSolid, 'difference', `${at}_cg_post${i}`);
          patternSteps.push({ op: 'difference', solid: cutterSolid });
        }
        return {
          kind: 'solid',
          parts: [{
            solid: verifyStrictSolid(acc, brepOf, empty, exactVolume, at, 'cable-grommet', fail),
            patternSteps,
          }],
        };
      };
    }

    default:
      return fail('INPUT', `unknown enclosure feature kind ${String(f.kind)}`);
  }
}
