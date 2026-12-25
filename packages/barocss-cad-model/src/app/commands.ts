import { eligibleFillPatternRegions, fillFeaturePatternProblem, fillRegionSnapshot } from '../engine/fillFeaturePattern';
import { appendMirrorRecipe, mirrorRecipeValues } from './mirrorRecipe';
import { bodyPatternCommands } from './bodyPatternCommands';
import { splitOutputSide } from '../engine/splitOutput';
import { blindDrillPointHeight } from '@barocss/cad';
import { curveFeaturePatternProblem, eligibleCurvePatternPaths, parseCurvePatternPathChoice } from '../engine/curveFeaturePattern';
import { profileCommands } from './profileCommands';
import { deleteFaceCommand } from './deleteFaceCommand';
import { defeatureCommand } from './defeatureCommand';
import { splitLineCommand } from './splitLineCommand';
import { replaceFaceCommand } from './replaceFaceCommand';
import { pivotFaceCommand } from './pivotFaceCommand';
import { transformFaceCommand } from './transformFaceCommand';
import { directMoveEdgeCommand } from './directMoveEdgeCommand';
import { removeHistoryCommand } from './removeHistoryCommand';
import { rotateCommand } from './rotateCommand';
import { moveCommand } from './moveCommand';
import { sheetCommands } from './sheetCommands';
import { joineryCommands } from './joineryCommands';
import { frameCommands } from './frameCommands';
import { primitives, puck } from './primitives';
import { fitCommands } from './fitCommands';
import { shaftCommands } from './shaftCommands';
import { glandCommands } from './glandCommands';
import { driveCommands } from './driveCommands';
import { connectorCommands } from './connectorCommands';
import { weldmentCommands } from './weldmentCommands';
import { sewCommand } from './sewCommand';
import { thickenCommand } from './thickenCommand';
import { textCommand } from './textCommand';
import { explodeTextCommand } from './explodeTextCommand';
import { cylindricalWrapCommand } from './cylindricalWrapCommand';
import { bandSurfaceCommand } from './bandSurfaceCommand';
import { blendSurfaceCommand } from './blendSurfaceCommand';
import { networkSurfaceCommand } from './networkSurfaceCommand';
import { projectCurveCommand } from './projectCurveCommand';
import { surfaceEmbossCommand } from './surfaceEmbossCommand';
import { convertToSubdCommand } from './subdConvertCommand';
import { cellGridCommand } from './cellGridCommand';
import { surfacePatchCommand, surfaceExtrudeCommand, surfaceRevolveCommand, railRevolveCommand, surfaceLoftCommand, surfaceSweepCommand, offsetSurfaceCommand, ruledSurfaceCommand, trimSurfaceCommand, extendSurfaceCommand, capSurfaceCommand, reverseSurfaceCommand, unstitchSurfaceCommand, untrimSurfaceCommand, boundaryFillCommand, splitFaceCommand } from './freeformSurfaceCommands';
import { textReliefCommand } from './textReliefCommand';
import { profileReliefCommand } from './profileReliefCommand';
import { alignCommand, bindSnapCopyDuplicator, centerBetweenFacesCommand, distributeCommand, snapMoveCommand } from './alignCommand';
import { selectEdgeLoopCommand, selectBoundaryEdgesCommand, selectSharpEdgesCommand, invertSelectionCommand } from './selectionTools';
import { placeOnFaceCommand } from './placeOnFaceCommand';
import { planeAlongPathCommand } from './planeAlongPathCommand';
import { extendedConstructionPlaneCommands } from './constructionPlaneCommands';
import { fastenerCommand } from './fasteners';
import { mountCommand } from './mounts';
import { fastenerSizesOf, NO_SIZES, noSizeRow } from '../engine/fastenerSizeRows';
import { duplicateBody } from '../engine/featureDuplicate';
import { HOLE_PLANE, type Axis, type HolePattern, type ModelNode } from '../doc/types';
import { withNode } from '../doc/graph';
import { isEarlierFeaturePatternSource } from '../doc/validate';
import { planeText } from '../doc/labels';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { shellCommand } from './shellCommand';
import { ATTACHED_RIB } from './attachedRibCommand';
import { enclosureCommands } from './enclosureCommands';
import { centreOf, oneBody, refOf, selectedBodies } from './bodyRef';
import { roundFaceAxis } from './measure';
import { clampThinWallEdgeSize, smartHoleCenter2D, thinWallThicknessOf } from './commandQualification';
import { planBedSplit } from '../print/splitBed';
import { planHollow } from '../print/hollow';
import { isHollowed, planLattice, type TpmsKind } from '../print/lattice';
import { allPrinterProfiles, printerProfile, processProfile } from '../doc/materials';
import { coded, refusal } from '../engine/refusal';
import { mirrorReplacementPlane } from '../engine/mirrorReplacement';
import { decodeDraftPullValue, draftAngle2, draftInputs, draftNeutral, draftNeutralDefault, draftNeutralStep, draftPulls, encodeDraftPullVector } from './draftInputs';
import { splitPlaneHandle } from './splitPlaneHandle';
import { holeCircleCentreProblem, holeRowSpacingProblem } from './holePatternInput';
import type { Vec3 as V3 } from '../doc/refTypes';
import { type Ctx, type Values, type Command, type HandleSpec, ok, singlePrintTargetBody, no, r1, rectangularCutSource } from './commandsTypesAndContext';
import { priorRectangularCutProblem, resolvedFeaturePatternSource, holeAxis, MIRROR_AXIS, edgeHandle, clampBodyWideEdgeSize, edgesOfOneBody, ellipseSideRefusal, chainEnds, sectionOf, edgeSteps, oriented, remembered, splitNormal, splitPlaneOfPick, inferredTiltedPull, draftOf, selectedDraftEnd, selectedDraftMid, buildDraft, faceFilletOf, buildFaceFillet, fullRoundOf, buildFullRound, threadFaceOf, threadSizeOf, THREAD_CLEARANCE, buildFaceThread, domeFaceOf, buildFaceDome, boundsOverlap3D, areBodyBoundsConnected, oneModelBody } from './commandsFaceAndBlendBuilders';
import { BOX_FIELDS, CYLINDER_FIELDS, FACE_FILLET_FIELDS, FULL_ROUND_FIELDS, DECIMATE_FIELDS, CONVERT_MESH_TO_CAD_FIELDS, FIT_MESH_SECTION_FIELDS, SCALE_FIELDS, DUPLICATE_FIELDS, SPLIT_FIELDS, HOLLOW_FIELDS, LATTICE_FIELDS, FACE_FILLET_DEFAULTS, FULL_ROUND_DEFAULTS, CHAMFER_DEFAULTS, FILLET_DEFAULTS, CONVERT_MESH_TO_CAD_DEFAULTS, LINEAR_FEATURE_PATTERN_DEFAULTS, RECT_FEATURE_PATTERN_DEFAULTS, HOLLOW_DEFAULTS, LATTICE_DEFAULTS, FACE_THREAD_FALLBACK_DEFAULTS, FACE_KNURL_FIELDS, FACE_KNURL_DEFAULTS, knurlFaceOf, buildFaceKnurl, FACE_DOME_FIELDS, FACE_DOME_DEFAULTS, CRUSH_RIB_FIELDS, CRUSH_RIB_DEFAULTS, crushRibFaceOf, buildCrushRib, HOLE_TYPE_BASE_OPTIONS, HOLE_TYPE_WITH_DRILL_OPTIONS, HOLE_TEND_OPTIONS, HOLE_PAT_OPTIONS, FACE_THREAD_EXTERNAL_FIELDS, FACE_THREAD_INTERNAL_FIELDS, CHAMFER_EQUAL_FIELDS, CHAMFER_TWO_DIST_FIELDS, FILLET_STATION_MODE_OPTIONS, FILLET_TAIL_FIELDS, FILLET_SIMPLE_FIELDS, MIRROR_SOLID_FIELDS, MIRROR_SHEET_FIELDS, SPLIT_BED_TAIL_FIELDS, NO_MESH_BODY, NO_SLICE_BODY, NO_SCALE_BODY, NO_MIRROR_BODY, NO_COPY_BODY, NO_HOLLOW_SELECT, NO_HOLLOW_EMPTY, NO_LATTICE_MULTI, NO_LATTICE_EMPTY, NO_LATTICE_NOT_HOLLOW, NO_SPLIT_BED_SELECT, NO_SPLIT_BED_EMPTY, NO_INTERFERENCE, NO_ASSEMBLY_CUT, NO_SUBD_BODY, NO_HOLE_NO_FACE, NO_HOLE_MULTI_FACE, NO_HOLE_SHEET, NO_HOLE_NOT_FLAT, NO_HOLE_TILTED, NO_CHAMFER_EDGES, NO_CHAMFER_SHEET, NO_FILLET_EDGES, NO_FILLET_SHEET, NO_SPLIT_BODY, NO_SPLIT_SHEET, SPLIT_PLANE_PICK_ERROR, NO_BOOLEAN_UNION_BODIES, NO_BOOLEAN_PAIR_BODIES, NO_BOOLEAN_SHEET, NO_INTERSECT_OVERLAP, NO_UNION_DISJOINT, NO_SUBTRACT_KEEP_TOOL_BODIES } from './commandsFieldSchemas';
export { type FaceSel, type EdgeSel, type VertexSel, type Selection, type Ctx, type Values, type Field, shownFields, type Command, patchValues, givenValues, type HandleSpec, carrySelection, type PlacedHole } from './commandsTypesAndContext';
export { buildDraft, buildFaceFillet, buildFullRound, buildFaceThread, buildFaceDome } from './commandsFaceAndBlendBuilders';
export { centreOf, refOf, selectedBodies };
export { cornerOf } from './moveCommand';

import { coreModelingAndBlendCommands } from './commandsCoreCatalog';
const allCommands: Command[] = [
  ...coreModelingAndBlendCommands,
  {
    id: 'scale', label: 'Scale', icon: 'cad-scale', hint: 'Grow or shrink a body uniformly or per axis (X / Y / Z) about a pivot', group: 'modify', keywords: 'resize enlarge shrink factor nonuniform stretch',
    available: ctx => oneModelBody(ctx) ? ok : NO_SCALE_BODY,
    fields: () => SCALE_FIELDS,
    defaults: ctx => { const c = centreOf(oneBody(ctx)); return { mode: 'uniform', factor: 1, sx: 1, sy: 1, sz: 1, px: c[0], py: c[1], pz: c[2] }; },
    handles: (ctx, v) => {
      if (v.mode !== 'non-uniform') return [];
      const b = oneBody(ctx); if (!b) return [];
      const { min, max } = b.mesh.bounds;
      const p: [number, number, number] = [Number(v.px), Number(v.py), Number(v.pz)];
      const factors = [Number(v.sx), Number(v.sy), Number(v.sz)];
      const keys = ['sx', 'sy', 'sz'] as const;
      const dirs: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const out: HandleSpec[] = [];
      for (let k = 0; k < 3; k++) {
        const half = Math.max(1, (max[k] - min[k]) / 2);
        const at: [number, number, number] = [...p];
        at[k] = p[k] + half * (Number.isFinite(factors[k]) && factors[k] > 0 ? factors[k] : 1);
        out.push({ key: keys[k], at, dir: dirs[k], scale: 1 / half, min: 0.05, max: 1000, step: 0.05, unit: '×' });
      }
      return out;
    },
    build: (ctx, v) => {
      const pivot: [number, number, number] = [Number(v.px), Number(v.py), Number(v.pz)];
      if (v.mode === 'non-uniform') {
        const sx = Number(v.sx), sy = Number(v.sy), sz = Number(v.sz);
        for (const [label, val] of [['Scale X', sx], ['Scale Y', sy], ['Scale Z', sz]] as const) {
          if (!Number.isFinite(val) || val <= 0 || val > 1000) {
            throw refusal('VALUE', `${label} must be a positive number at most 1000.`);
          }
        }
        return withNode(ctx.doc, { kind: 'scale', parent: refOf(oneBody(ctx)!), factor: 1, scaleX: sx, scaleY: sy, scaleZ: sz, pivot });
      }
      return withNode(ctx.doc, { kind: 'scale', parent: refOf(oneBody(ctx)!), factor: Number(v.factor), pivot });
    },
  },
  alignCommand,
  distributeCommand,
  centerBetweenFacesCommand,
  snapMoveCommand,
  placeOnFaceCommand,
  {
    id: 'mirror', label: 'Mirror', icon: 'cad-mirror', hint: 'A mirrored copy across a plane: click any flat face or construction plane, or drag the arrow', shortcut: 'M', group: 'pattern', keywords: 'symmetry reflect oblique associative',
    available: ctx => oneModelBody(ctx) ? ok : NO_MIRROR_BODY,
    fields: ctx => (oneBody(ctx)?.sheet ? MIRROR_SHEET_FIELDS : MIRROR_SOLID_FIELDS),
    // Across its own +X face by default: the copy lands beside it, touching.
    defaults: (ctx): Values => {
      const b = oneBody(ctx);
      return b?.sheet
        ? { plane: 'yz', at: r1(b.mesh.bounds.max[0]), result: 'combined' }
        : { plane: 'yz', nx: 1, ny: 1, nz: 0, at: b ? r1(b.mesh.bounds.max[0]) : 0, planeMode: 'fixed', result: 'combined' };
    },
    derive: (ctx, v, changed) => {
      if (changed.some(k => ['plane', 'at', 'nx', 'ny', 'nz'].includes(k))) {
        const next: Values = { ...v, planeFace: '' };
        delete next.planeRef;
        if (next.planeMode !== undefined) next.planeMode = 'fixed';
        v = next;
      }
      const b = oneBody(ctx);
      if (!b || !changed.some(k => ['plane', 'nx', 'ny', 'nz'].includes(k))) return v;
      if (v.plane === 'n') {
        const c = centreOf(b), n = splitNormal(v);
        return n ? { ...v, at: r1(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) } : v;
      }
      const axisIdx = MIRROR_AXIS[String(v.plane)];
      return axisIdx === undefined ? v : { ...v, at: r1(b.mesh.bounds.max[axisIdx]) };
    },
    steps: (ctx, v) => [...(v.pickPlane === 'yes'
      ? [{ label: 'Pick plane', text: 'Click any planar face (including tilted faces). Cancel plane pick restores the previous preview.', done: false },
        ...(v.planeFace ? [{ label: 'Previous face', text: String(v.planeFace), done: false }] : [])]
      : v.planeFace
        ? [{ label: 'Plane face', text: String(v.planeFace), done: true },
          v.planeMode === 'associative'
            ? { label: 'Associative plane', text: 'Follows this face when earlier features move or tilt it.', done: true }
            : { label: 'Fixed plane', text: 'Uses this face’s current plane position. Later face changes do not move the mirror plane.', done: true }]
        : v.planeRef !== undefined && v.planeMode === 'associative'
          ? [{ label: 'Associative plane', text: 'Follows the referenced construction plane when earlier features change.', done: true }]
          : v.plane === 'n' && splitNormal(v)
            ? [{ label: 'Plane', text: `${planeText(splitNormal(v)!)} = ${Number(v.at)}`, done: true }]
            : []),
      ...(oneBody(ctx)?.sheet ? [{ label: 'Flat pattern', text: v.result === 'reflected'
        ? `${mirrorReplacementPlane} Flat-pattern availability depends on the evaluated result.`
        : 'Original and reflection creates a solid result without a sheet-metal flat pattern.', done: false }] : []),
    ],
    onPick: (ctx, v, hit): Values | { error: string } => {
      const face = hit.face && ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face];
      if (!face || face.kind !== 'plane') return { error: 'Pick a planar face on a solid body.' };
      if (oneBody(ctx)?.sheet) {
        if (!face.nativePlaneName || !face.nativeAxisPlane) return { error: 'Pick an original planar face normal to X, Y or Z.' };
        const { axis, at } = face.nativeAxisPlane;
        return { ...v, plane: { x: 'yz', y: 'xz', z: 'xy' }[axis], at, planeFace: face.nativePlaneName };
      }
      if (face.nativePlaneName && face.nativeAxisPlane) {
        const { axis, at } = face.nativeAxisPlane;
        return { ...v, plane: { x: 'yz', y: 'xz', z: 'xy' }[axis], at, planeFace: face.nativePlaneName };
      }
      const n = splitNormal({ nx: face.normal[0], ny: face.normal[1], nz: face.normal[2] });
      if (!n) return { error: 'Selected planar face has a degenerate normal.' };
      const at = Math.round((n[0] * face.centroid[0] + n[1] * face.centroid[1] + n[2] * face.centroid[2]) * 1000) / 1000;
      const faceName = face.nativePlaneName || face.name.split('+')[0];
      const roundComp = (x: number) => Math.round(x * 1e6) / 1e6;
      return {
        ...v,
        plane: 'n',
        nx: roundComp(n[0]),
        ny: roundComp(n[1]),
        nz: roundComp(n[2]),
        at,
        ...(faceName ? { planeFace: faceName } : {}),
      };
    },
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b || v.planeMode === 'associative') return [];
      if (v.plane === 'n') {
        const normal = splitNormal(v);
        return normal ? splitPlaneHandle(b.mesh.bounds, normal, Number(v.at)) : [];
      }
      const k = MIRROR_AXIS[String(v.plane)];
      if (k === undefined) return [];
      const at = centreOf(b), dir: [number, number, number] = [0, 0, 0]; dir[k] = 1; at[k] = Number(v.at);
      return [{ key: 'at', at, dir, step: 0.5 }];
    },
    // The kernel mirrors across planes through the origin or { origin, normal }, or associatively across planeFace / planeRef.
    build: (ctx, v) => {
      const selected = oneBody(ctx)!;
      const body = refOf(selected);
      const hasAssocRef = !selected.sheet && v.planeMode === 'associative' && (
        (typeof v.planeRef === 'number' && Number.isInteger(v.planeRef) && v.planeRef >= 0) ||
        (typeof v.planeFace === 'string' && v.planeFace.length > 0)
      );
      if (hasAssocRef) {
        const assoc = typeof v.planeRef === 'number' && Number.isInteger(v.planeRef) && v.planeRef >= 0
          ? { planeRef: v.planeRef }
          : { planeFace: String(v.planeFace) };
        if (v.result === 'separate') {
          return duplicateBody(ctx.doc, body, copy => ({ kind: 'mirror', parent: copy, ...assoc, keep: false })).doc;
        }
        return withNode(ctx.doc, { kind: 'mirror', parent: body, ...assoc, keep: v.result === 'reflected' ? false : true });
      }
      if (!selected.sheet && v.plane === 'n') {
        const n = splitNormal(v);
        if (!n) throw refusal('VALUE', 'Give the mirror plane a direction: its normal must not be zero.');
        const atNum = Number(v.at);
        if (!Number.isFinite(atNum)) throw refusal('VALUE', 'Enter a finite number for Plane at.');
        const customPlane = {
          origin: [n[0] * atNum, n[1] * atNum, n[2] * atNum] as [number, number, number],
          normal: n,
        };
        if (v.result === 'separate') {
          return duplicateBody(ctx.doc, body, copy => ({ kind: 'mirror', parent: copy, plane: customPlane, keep: false })).doc;
        }
        return withNode(ctx.doc, { kind: 'mirror', parent: body, plane: customPlane, keep: v.result === 'reflected' ? false : true });
      }
      if (v.result === 'separate') {
        if (selected.sheet) throw refusal('SHEET_PICK', 'Select a non-sheet body for Separate bodies.');
        const { plane, at } = mirrorRecipeValues(v);
        const axis = { yz: 0, xz: 1, xy: 2 }[plane];
        const shift = (d: number): [number, number, number] => { const o: [number, number, number] = [0, 0, 0]; o[axis] = d; return o; };
        if (at === 0) {
          return duplicateBody(ctx.doc, body, copy => ({ kind: 'mirror', parent: copy, plane, keep: false })).doc;
        }
        const dup = duplicateBody(ctx.doc, body, shift(-at));
        const mirrored = withNode(dup.doc, { kind: 'mirror', parent: { node: dup.top, side: 'solid' }, plane, keep: false });
        return withNode(mirrored, { kind: 'translate', parent: { node: mirrored.nodes.length - 1, side: 'solid' }, offset: shift(at) });
      }
      if (v.result === 'reflected') {
        const { plane, at } = mirrorRecipeValues(v);
        if (selected.sheet) {
          if (at !== 0) throw refusal('SHEET_VALUE', mirrorReplacementPlane);
          return withNode(ctx.doc, { kind: 'mirror', parent: body, plane, keep: false });
        }
        return appendMirrorRecipe(ctx.doc, body, v, false, false);
      }
      return appendMirrorRecipe(ctx.doc, body, v, !selected.sheet);
    },
  },
  {
    id: 'duplicate', label: 'Duplicate', icon: 'cad-duplicate', hint: 'A copy of a body as a body of its own (⌘D): slide it with the puck or the arrow', group: 'pattern', keywords: 'copy clone paste duplicate',
    available: ctx => oneModelBody(ctx) ? ok : NO_COPY_BODY,
    fields: () => DUPLICATE_FIELDS,
    defaults: ctx => { const b = oneBody(ctx); return { dx: b ? r1(b.mesh.bounds.max[0] - b.mesh.bounds.min[0] + 10) : 20, dy: 0, dz: 0 }; },
    // Where the copy stands: a puck under it, an arrow up.
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const c = centreOf(b), [dx, dy, dz] = ['dx', 'dy', 'dz'].map(k => Number(v[k])), base: [number, number, number] = [c[0] + dx, c[1] + dy, b.mesh.bounds.min[2] + dz];
      return [{ key: 'dx', at: base, dir: [1, 0, 0], pair: { key: 'dy', dir: [0, 1, 0] } }, { key: 'dz', at: [base[0], base[1], b.mesh.bounds.max[2] + dz], dir: [0, 0, 1] }];
    },
    build: (ctx, v) => duplicateBody(ctx.doc, refOf(oneBody(ctx)!), [Number(v.dx), Number(v.dy), Number(v.dz)]).doc,
  },
  {
    id: 'linear-feature-pattern', label: 'Linear cut pattern', icon: 'cad-pattern-linear', hint: 'Repeat the cut along an axis', group: 'pattern', keywords: 'feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Linear cut pattern', true); return why ? no(why.message) : ok; },
    fields: ctx => {
      const body = oneBody(ctx), earlier = body && resolvedFeaturePatternSource(ctx, refOf(body), true);
      const earlierGeneral = !!(earlier && body && isEarlierFeaturePatternSource(earlier, refOf(body), ctx.doc.nodes));
      const options = [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }];
      if (!earlier || earlierGeneral) options.push({ value: 'z', label: 'Z' });
      return [{ key: 'axis', label: 'Direction', kind: 'choice', options },
        { key: 'spacing', label: 'Spacing', kind: 'mm', min: earlier ? -10000 : 0, max: 10000 },
        { key: 'count', label: 'Count', kind: 'count', min: 2, max: 64 }];
    },
    defaults: () => LINEAR_FEATURE_PATTERN_DEFAULTS,
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const dir: V3 = v.axis === 'y' ? [0, 1, 0] : v.axis === 'z' ? [0, 0, 1] : [1, 0, 0];
      const sp = Number(v.spacing ?? 20);
      const c = centreOf(b);
      const earlier = resolvedFeaturePatternSource(ctx, refOf(b), true);
      return [{
        key: 'spacing',
        at: [c[0] + dir[0] * sp, c[1] + dir[1] * sp, b.mesh.bounds.max[2] + dir[2] * sp],
        dir,
        min: earlier ? -10000 : 1,
        max: 10000,
        step: 1,
      }];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Linear cut pattern', true); if (why) throw why;
      const parent = refOf(oneBody(ctx)!), source = resolvedFeaturePatternSource(ctx, parent, true);
      const earlierGeneral = !!(source && isEarlierFeaturePatternSource(source, parent, ctx.doc.nodes));
      const axis = v.axis, spacing = Number(v.spacing), count = Number(v.count);
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw refusal('VALUE', 'Direction must be X, Y or Z.');
      if (source && !earlierGeneral && axis === 'z') throw refusal('VALUE', 'An earlier Linear cut pattern source needs direction X or Y.');
      if (!Number.isFinite(spacing) || spacing === 0 || Math.abs(spacing) > 10000 || !source && spacing < 0)
        throw refusal('VALUE', source ? 'Spacing must be nonzero with magnitude at most 10000 mm.' : 'Spacing must be positive and at most 10000 mm.');
      if (!Number.isInteger(count) || count < 2 || count > 64) throw refusal('VALUE', 'Count must be a whole number from 2 to 64, including the original cut.');
      return withNode(ctx.doc, { kind: 'linear-feature-pattern', parent, ...(source ? { source: { ...source } } : {}), axis, spacing, count });
    },
  },
  {
    id: 'circular-feature-pattern', label: 'Circular feature pattern', icon: 'cad-pattern-circular', hint: 'Repeat a hole, cut, or boss radially around an axis', group: 'pattern', keywords: 'circular polar radial feature cut hole boss pattern repeat',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Circular feature pattern', true); return why ? no(why.message) : ok; },
    fields: () => [
      { key: 'axis', label: 'Axis', kind: 'choice', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }] },
      { key: 'count', label: 'Count', kind: 'count', min: 2, max: 64 },
      { key: 'span', label: 'Span', kind: 'deg', min: 1, max: 360, step: 15 },
      { key: 'px', label: 'Pivot X', kind: 'mm' },
      { key: 'py', label: 'Pivot Y', kind: 'mm' },
      { key: 'pz', label: 'Pivot Z', kind: 'mm' },
    ],
    defaults: ctx => {
      const b = oneBody(ctx);
      const c = b ? centreOf(b) : [0, 0, 0] as V3;
      return { axis: 'z', count: 6, span: 360, px: r1(c[0]), py: r1(c[1]), pz: 0 };
    },
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const px = Number(v.px ?? 0), py = Number(v.py ?? 0), pz = Number(v.pz ?? 0);
      const axis: V3 = v.axis === 'x' ? [1, 0, 0] : v.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      const radius = Math.max(8, Math.hypot(b.mesh.bounds.max[0] - b.mesh.bounds.min[0], b.mesh.bounds.max[1] - b.mesh.bounds.min[1]) * 0.35);
      const from: V3 = v.axis === 'x' ? [px, py + radius, pz] : [px + radius, py, pz];
      return [{ key: 'span', at: from, dir: axis, min: 1, max: 360, step: 15, unit: '°', arc: { centre: [px, py, pz], axis, from } }];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Circular feature pattern', true); if (why) throw why;
      const parent = refOf(oneBody(ctx)!), source = resolvedFeaturePatternSource(ctx, parent, true);
      const axis = v.axis;
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw refusal('VALUE', 'Axis must be X, Y or Z.');
      const count = Number(v.count);
      if (!Number.isInteger(count) || count < 2 || count > 64) throw refusal('VALUE', 'Count must be a whole number from 2 to 64, including the original feature.');
      const span = v.span === undefined ? 360 : Number(v.span);
      if (!Number.isFinite(span) || span <= 0 || span > 360) throw refusal('VALUE', 'Span must be between 1° and 360°.');
      const px = Number(v.px ?? 0), py = Number(v.py ?? 0), pz = Number(v.pz ?? 0);
      const hasPivot = (Number.isFinite(px) && px !== 0) || (Number.isFinite(py) && py !== 0) || (Number.isFinite(pz) && pz !== 0);
      return withNode(ctx.doc, {
        kind: 'circular-feature-pattern',
        parent,
        ...(source ? { source: { ...source } } : {}),
        axis,
        ...(hasPivot ? { pivot: [px, py, pz] as [number, number, number] } : {}),
        count,
        span,
        full: span >= 360,
      });
    },
  },
  {
    id: 'fill-feature-pattern', label: 'Fill cut pattern', icon: 'cad-pattern-linear', hint: 'Capture a straight world XY mask with at most 16 total vertices. Later sketch edits do not change it. The original cut stays; added reference points inside or on holes are skipped. Cuts may cross boundaries.', group: 'pattern', keywords: 'fill region feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Fill cut pattern'); return why ? no(why.message) : ok; },
    fields: ctx => [...(ctx.fillPatternRegion ? [] : [{ key: 'region', label: 'Region snapshot', kind: 'choice' as const, options: eligibleFillPatternRegions(ctx.doc), empty: 'Add a closed straight world XY sketch with at most 16 outer and hole vertices in total.' }]),
      { key: 'anchorX', label: 'Reference X', kind: 'number', min: -10000, max: 10000 }, { key: 'anchorY', label: 'Reference Y', kind: 'number', min: -10000, max: 10000 },
      { key: 'spacing', label: 'X spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count', label: 'Columns', kind: 'count', min: 1, max: 64 },
      { key: 'spacing2', label: 'Y spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count2', label: 'Rows', kind: 'count', min: 1, max: 64 },
      { key: 'margin', label: 'Border margin', kind: 'mm', min: 0, max: 10000 }],
    defaults: ctx => ({ region: eligibleFillPatternRegions(ctx.doc)[0]?.value ?? '', anchorX: ctx.fillPatternAnchor?.[0] ?? 0, anchorY: ctx.fillPatternAnchor?.[1] ?? 0, spacing: 12, count: 4, spacing2: 10, count2: 3, margin: 0 }),
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const ax = Number(v.anchorX ?? 0), ay = Number(v.anchorY ?? 0);
      const s1 = Number(v.spacing ?? 12), s2 = Number(v.spacing2 ?? 10);
      const zTop = b.mesh.bounds.max[2];
      return [
        { key: 'anchorX', at: [ax, ay, zTop], dir: [1, 0, 0], pair: { key: 'anchorY', dir: [0, 1, 0] }, step: 1 },
        { key: 'spacing', at: [ax + s1, ay, zTop], dir: [1, 0, 0], min: 1, max: 10000, step: 1 },
        { key: 'spacing2', at: [ax, ay + s2, zTop], dir: [0, 1, 0], min: 1, max: 10000, step: 1 },
      ];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Fill cut pattern'); if (why) throw why;
      if (!ctx.fillPatternRegion && (typeof v.region !== 'string' || !/^(0|[1-9][0-9]*)$/.test(v.region))) throw refusal('VALUE', 'Select a region snapshot.');
      const parent = refOf(oneBody(ctx)!), source = rectangularCutSource(ctx, parent);
      const margin = v.margin === undefined ? 0 : Number(v.margin);
      if (!Number.isFinite(margin) || margin < 0 || margin > 10000) throw refusal('VALUE', 'Fill cut pattern: border margin must be between 0 and 10000 mm.');
      const node = { kind: 'fill-feature-pattern' as const, parent, ...(source ? { source } : {}),
        region: ctx.fillPatternRegion ?? fillRegionSnapshot(ctx.doc, Number(v.region)), anchor: ctx.fillPatternAnchor ?? [Number(v.anchorX), Number(v.anchorY)] as const,
        spacing: Number(v.spacing), count: Number(v.count), spacing2: Number(v.spacing2), count2: Number(v.count2), ...(margin > 0 ? { margin } : {}) };
      const problem = fillFeaturePatternProblem(node, ctx.doc.nodes, ctx.doc.parameters);
      if (problem) throw coded(problem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', problem);
      return withNode(ctx.doc, structuredClone(node));
    },
  },
  {
    id: 'curve-feature-pattern', label: 'Path cut pattern', icon: 'cad-pattern-linear', hint: 'Repeat a cut on an open polyline or one planar quadratic span with fixed orientation', group: 'pattern', keywords: 'curve path feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Path cut pattern'); return why ? no(why.message) : ok; },
    fields: ctx => [...(ctx.curvePatternPath ? [] : [{ key: 'path', label: 'Path', kind: 'choice' as const, options: eligibleCurvePatternPaths(ctx.doc), empty: 'Add an open polyline, straight quadratic path, or one planar quadratic span.' }]),
      { key: 'spacing', label: 'Spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count', label: 'Count', kind: 'count', min: 1, max: 64 }],
    defaults: ctx => ({ path: eligibleCurvePatternPaths(ctx.doc)[0]?.value ?? '', spacing: 8, count: 3 }),
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Path cut pattern'); if (why) throw why;
      if (!ctx.curvePatternPath && (typeof v.path !== 'string' || !v.path.trim())) {
        throw refusal('VALUE', 'Path cut pattern: draw or select an open polyline or planar quadratic curve first.');
      }
      const parent = refOf(oneBody(ctx)!), source = rectangularCutSource(ctx, parent);
      const node = { kind: 'curve-feature-pattern' as const, parent, ...(source ? { source } : {}),
        path: ctx.curvePatternPath ?? parseCurvePatternPathChoice(String(v.path)), spacing: Number(v.spacing), count: Number(v.count) };
      const problem = curveFeaturePatternProblem(node, ctx.doc.nodes, ctx.doc.parameters, ctx.doc);
      if (problem) throw coded(problem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', problem);
      return withNode(ctx.doc, structuredClone(node));
    },
  },
  {
    id: 'rectangular-feature-pattern', label: 'Rectangular cut pattern', icon: 'cad-pattern-linear', hint: 'Repeat the cut along two global axes', group: 'pattern', keywords: 'feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Rectangular cut pattern', true); return why ? no(why.message) : ok; },
    fields: ctx => {
      const body = oneBody(ctx), earlier = body && resolvedFeaturePatternSource(ctx, refOf(body), true);
      const earlierGeneral = !!(earlier && body && isEarlierFeaturePatternSource(earlier, refOf(body), ctx.doc.nodes));
      const options = [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }];
      if (!earlier || earlierGeneral) options.push({ value: 'z', label: 'Z' });
      return [
        { key: 'axis', label: 'First direction', kind: 'choice', options },
        { key: 'spacing', label: 'First spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count', label: 'First count', kind: 'count', min: 1, max: 64 },
        { key: 'axis2', label: 'Second direction', kind: 'choice', options },
        { key: 'spacing2', label: 'Second spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count2', label: 'Second count', kind: 'count', min: 1, max: 64 },
      ];
    },
    defaults: () => RECT_FEATURE_PATTERN_DEFAULTS,
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const axisDir = (a: unknown): V3 => a === 'y' ? [0, 1, 0] : a === 'z' ? [0, 0, 1] : [1, 0, 0];
      const d1 = axisDir(v.axis), d2 = axisDir(v.axis2);
      const s1 = Number(v.spacing ?? 16), s2 = Number(v.spacing2 ?? 16);
      const c = centreOf(b), zTop = b.mesh.bounds.max[2];
      return [
        { key: 'spacing', at: [c[0] + d1[0] * s1, c[1] + d1[1] * s1, zTop + d1[2] * s1], dir: d1, min: 1, max: 10000, step: 1 },
        { key: 'spacing2', at: [c[0] + d2[0] * s2, c[1] + d2[1] * s2, zTop + d2[2] * s2], dir: d2, min: 1, max: 10000, step: 1 },
      ];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Rectangular cut pattern', true); if (why) throw why;
      const axis = v.axis, spacing = Number(v.spacing), count = Number(v.count);
      const axis2 = v.axis2, spacing2 = Number(v.spacing2), count2 = Number(v.count2);
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw refusal('VALUE', 'Direction must be X, Y or Z.');
      if (!Number.isFinite(spacing) || spacing <= 0 || spacing > 10000) throw refusal('VALUE', 'Spacing must be positive and at most 10000 mm.');
      if (!Number.isInteger(count) || count < 1 || count > 64) throw refusal('VALUE', 'Count must be a whole number from 1 to 64, including the original cut.');
      if (axis2 !== 'x' && axis2 !== 'y' && axis2 !== 'z' || axis === axis2) throw refusal('VALUE', 'Select two different global directions X, Y or Z.');
      if (!Number.isFinite(spacing2) || spacing2 <= 0 || spacing2 > 10000) throw refusal('VALUE', 'Second spacing must be positive and at most 10000 mm.');
      if (!Number.isInteger(count2) || count2 < 1 || count2 > 64 || !Number.isSafeInteger(count * count2) || count * count2 > 64) throw refusal('VALUE', 'Each count must be from 1 to 64, and their product must be at most 64, including the original cut.');
      const parent = refOf(oneBody(ctx)!), source = resolvedFeaturePatternSource(ctx, parent, true);
      const earlierGeneral = !!(source && isEarlierFeaturePatternSource(source, parent, ctx.doc.nodes));
      if (source && !earlierGeneral && (axis === 'z' || axis2 === 'z')) throw refusal('VALUE', 'An earlier Rectangular cut pattern source needs both X and Y directions.');
      return withNode(ctx.doc, { kind: 'rectangular-feature-pattern', parent, ...(source ? { source: { ...source } } : {}), axis, spacing, count, axis2, spacing2, count2 });
    },
  },
  ...bodyPatternCommands,
  {
    id: 'split', label: 'Split', icon: 'cad-split', hint: 'Cut a body in two along a plane: across X, Y or Z, or any plane (a mitre: normal 1, 1, 0)', group: 'modify', keywords: 'cut plane divide mitre miter oblique tilted angled diagonal',
    available: ctx => {
      const body = oneModelBody(ctx);
      if (!body) return NO_SPLIT_BODY;
      if (body.topology?.kind === 'sheet') return NO_SPLIT_SHEET;
      return ok;
    },
    fields: () => SPLIT_FIELDS,
    defaults: ctx => {
      const b = oneBody(ctx);
      return { toolKind: 'plane', axis: 'x', nx: 1, ny: 1, nz: 0, outputSide: 'both', at: b ? r1((b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2) : 0,
        ...splitPlaneOfPick(ctx, ctx.splitPlanePick) };
    },
    onPick: (ctx, v, hit) => {
      const plane = splitPlaneOfPick(ctx, hit.face ?? undefined);
      return plane ? { ...v, ...plane } : SPLIT_PLANE_PICK_ERROR;
    },
    // A manual normal starts the plane through the body's middle: at = n·centre.
    derive: (ctx, v, changed) => {
      if (v.toolKind && v.toolKind !== 'plane') return v;
      if (changed.includes('at') || changed.some(k => ['axis', 'nx', 'ny', 'nz'].includes(k))) v = { ...v, planeFace: '' };
      const b = oneBody(ctx); if (!b || !changed.some(k => ['axis', 'nx', 'ny', 'nz'].includes(k))) return v;
      if (v.axis === 'n') { const c = centreOf(b), n = splitNormal(v); return n ? { ...v, at: r1(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) } : v; }
      const k = 'xyz'.indexOf(String(v.axis)); return { ...v, at: r1((b.mesh.bounds.min[k] + b.mesh.bounds.max[k]) / 2) };
    },
    // The cutting plane: an arrow through the body's middle along the normal, held inside the body.
    handles: (ctx, v) => {
      if (v.toolKind && v.toolKind !== 'plane') return [];
      const b = oneBody(ctx); if (!b) return [];
      if (v.axis === 'n') {
        const normal = splitNormal(v);
        return normal ? splitPlaneHandle(b.mesh.bounds, normal, Number(v.at)) : [];
      }
      const k = 'xyz'.indexOf(String(v.axis)), at = centreOf(b), dir: [number, number, number] = [0, 0, 0]; dir[k] = 1; at[k] = Number(v.at);
      return [{ key: 'at', at, dir, min: Math.ceil((b.mesh.bounds.min[k] + 0.5) * 2) / 2, max: Math.floor((b.mesh.bounds.max[k] - 0.5) * 2) / 2, step: 0.5 }];
    },
    steps: (_ctx, v) => [
      ...(v.toolKind === 'sketch'
        ? [{ label: 'Sketch curve', text: `Sketch #${Number(v.toolSketch ?? 0)}`, done: Number.isInteger(Number(v.toolSketch)) }]
        : v.toolKind === 'surface'
          ? [{ label: 'Surface', text: String(v.toolSurface || 'Select a surface body'), done: Boolean(v.toolSurface) }]
          : v.axis === 'n' ? (splitNormal(v) ? [{ label: 'Plane', text: `${planeText(splitNormal(v)!)} = ${Number(v.at)}`, done: true }] : [])
            : typeof v.planeFace === 'string' && v.planeFace ? [{ label: 'Plane face', text: v.planeFace, done: true }] : []),
      { label: 'Output side', text: 'Negative and Positive follow the plane normal; reversing it swaps sides. Restore Both in History before adding later features if you need both sides.', done: true },
    ],
    build: (ctx, v) => {
      const body = oneBody(ctx);
      if (!body || body.topology?.kind === 'sheet') throw refusal('ONE_BODY', 'Select a solid or mesh body to split: use Trim for open surfaces.');
      const side = splitOutputSide(v.outputSide), output = side ? { outputSide: side } : {};
      const toolKind = v.toolKind === 'sketch' || v.toolKind === 'surface' ? v.toolKind : 'plane';
      if (toolKind === 'sketch') {
        const sketchIdx = Number(v.toolSketch);
        if (!Number.isInteger(sketchIdx) || ctx.doc.nodes[sketchIdx]?.kind !== 'sketch') {
          throw refusal('BAD_REFERENCE', 'Select a valid sketch feature to split the body.');
        }
        return withNode(ctx.doc, { kind: 'split', parent: refOf(body), axis: 'x', at: 0, toolKind: 'sketch', toolSketch: sketchIdx, ...output });
      }
      if (toolKind === 'surface') {
        const key = typeof v.toolSurface === 'string' ? v.toolSurface.trim() : '';
        const surfBody = ctx.bodies.find(b => b.key === key && b.key !== body.key);
        if (!surfBody) {
          throw refusal('BAD_REFERENCE', 'Select a valid cutting surface body distinct from the target solid.');
        }
        return withNode(ctx.doc, { kind: 'split', parent: refOf(body), axis: 'x', at: 0, toolKind: 'surface', toolSurface: refOf(surfBody), ...output });
      }
      if (v.axis !== 'n') return withNode(ctx.doc, { kind: 'split', parent: refOf(body), axis: v.axis as Axis, at: Number(v.at), ...output });
      const n = splitNormal(v); if (!n) throw refusal('SPLIT_PLANE', 'Give the plane a direction: its normal must not be zero.');
      return withNode(ctx.doc, { kind: 'split', parent: refOf(body), axis: 'x', normal: n, at: Number(v.at), ...output });
    },
  },
  {
    // AM7a (O53, O56): a part hollowed for printing — the kernel's exact closed shell, else an SDF voxel cavity — drained from the bottom.
    id: 'hollow', label: 'Hollow for printing', icon: 'cad-shell', hint: 'Hollow a solid part to a wall thickness, its outside kept exact, with a drain hole into each cavity', group: 'modify', keywords: 'print hollow shell wall cavity drain resin save material voxel sdf',
    available: ctx => singlePrintTargetBody(ctx) ? ok : (ctx.bodies.length ? NO_HOLLOW_SELECT : NO_HOLLOW_EMPTY),
    fields: () => HOLLOW_FIELDS,
    defaults: () => HOLLOW_DEFAULTS,
    handles: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) return [];
      const { min, max } = target.mesh.bounds;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      const drain = Number(v.drain ?? 0);
      return [
        { key: 't', at: [cx, cy, max[2]], dir: [0, 0, -1], min: 0.2, step: 0.5 },
        ...(Number.isFinite(drain) && drain >= 0
          ? [{ key: 'drain', at: [cx + drain / 2, cy, min[2]] as V3, dir: [1, 0, 0] as V3, scale: 2, min: 0, step: 0.5 }]
          : []),
      ];
    },
    build: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) throw refusal('ONE_BODY', 'Select one solid body to hollow for printing.');
      return planHollow(ctx.doc, [target], { t: Number(v.t), h: Number(v.h), drain: Number(v.drain) }).doc;
    },
  },
  {
    // AM7b (O57): a gyroid lattice inside a part hollowed for printing — a separate mesh body, the shell's B-rep exact, drains for each empty region.
    id: 'lattice', label: 'Fill with a lattice', icon: 'cad-shell', hint: 'Fill a hollowed part with a TPMS lattice (Gyroid, Schwarz-P, Diamond, or Lidinoid): a separate mesh body inside the exact wall, with a drain into each empty region', group: 'modify', keywords: 'print lattice infill gyroid schwarz diamond lidinoid tpms hollow cavity strength light weight',
    available: ctx => ctx.bodies.length !== 1 ? (ctx.bodies.length ? NO_LATTICE_MULTI : NO_LATTICE_EMPTY) : isHollowed(ctx.doc) ? ok : NO_LATTICE_NOT_HOLLOW,
    fields: () => LATTICE_FIELDS,
    defaults: () => LATTICE_DEFAULTS,
    handles: (ctx, v) => {
      const target = ctx.bodies[0];
      const cell = Number(v.cell);
      if (!target || !Number.isFinite(cell)) return [];
      const { min, max } = target.mesh.bounds;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      return [{ key: 'cell', at: [cx + cell, cy, max[2]], dir: [1, 0, 0], min: 2, step: 1 }];
    },
    build: (ctx, v) => planLattice(ctx.doc, ctx.bodies, {
      kind: (v.kind === 'schwarz-p' || v.kind === 'schwarz-d' || v.kind === 'lidinoid' ? v.kind : 'gyroid') as TpmsKind,
      cell: Number(v.cell),
      k: Number(v.thickness),
      h: Number(v.h),
    }).doc,
  },
  {
    // AM6 (O51): a part too big for the printer's bed, cut into the fewest even pieces that fit, with dowels or plugs.
    id: 'split-bed', label: 'Split to fit the bed', icon: 'cad-split', hint: 'Cut a part too big for the printer into pieces that fit, joined by dowels or plugs at the printing fit', group: 'modify', keywords: 'print bed build volume too big pieces dowel plug pin connector join large',
    available: ctx => singlePrintTargetBody(ctx) ? ok : (ctx.bodies.length ? NO_SPLIT_BED_SELECT : NO_SPLIT_BED_EMPTY),
    fields: ctx => {
      const printers = allPrinterProfiles(ctx.printers);
      return [
        { key: 'printer', label: 'Printer', kind: 'choice', options: printers.map(p => ({ value: p.id, label: `${p.label} (${p.buildVolume.join('×')})` })) },
        ...SPLIT_BED_TAIL_FIELDS,
      ];
    },
    defaults: ctx => {
      const printers = allPrinterProfiles(ctx.printers);
      const target = singlePrintTargetBody(ctx);
      let ext: [number, number, number] | null = null;
      if (target) {
        const { min, max } = target.mesh.bounds;
        ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      }
      let chosen = printerProfile(ctx.doc.printer, ctx.printers);
      if (!chosen) {
        if (ext) {
          chosen = printers.find(p => ext[0] > p.buildVolume[0] + 1e-6 || ext[1] > p.buildVolume[1] + 1e-6 || ext[2] > p.buildVolume[2] + 1e-6);
        }
        chosen ??= printers[0];
      }
      const fit = processProfile(ctx.doc.process ?? chosen?.process)?.thresholds.fitGap?.value ?? 0.3;
      let d = 6;
      let wall = 2;
      let length = 20;
      if (ext) {
        const minDim = Math.min(ext[0], ext[1], ext[2]);
        const maxDim = Math.max(ext[0], ext[1], ext[2]);
        if (minDim > 0 && minDim < 12) {
          wall = Math.max(0.8, Math.min(2, Math.floor((minDim * 0.14) * 2) / 2));
          const maxD = minDim - 2 * (wall + fit) - 1;
          d = Math.max(1.5, Math.min(6, Math.floor(maxD * 2) / 2));
        }
        if (maxDim > 0 && maxDim < 50) {
          length = Math.max(4, Math.min(20, Math.floor(maxDim * 0.4)));
        }
      }
      return {
        printer: chosen?.id ?? '',
        connector: 'dowel',
        d,
        length,
        count: 2,
        fit,
        wall,
      };
    },
    handles: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) return [];
      const { min, max } = target.mesh.bounds;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      const length = Number(v.length), d = Number(v.d);
      return [
        ...(Number.isFinite(length) ? [{ key: 'length', at: [cx, cy, max[2] + length] as V3, dir: [0, 0, 1] as V3, min: 2, step: 1 }] : []),
        ...(Number.isFinite(d) ? [{ key: 'd', at: [cx + d / 2, cy, max[2]] as V3, dir: [1, 0, 0] as V3, scale: 2, min: 1, step: 0.5 }] : []),
      ];
    },
    build: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) throw refusal('ONE_BODY', 'Select one solid body to split for the print bed.');
      const printerId = typeof v.printer === 'string' && v.printer.trim() ? v.printer.trim() : ctx.doc.printer;
      const profile = printerProfile(printerId, ctx.printers);
      const docForSplit = printerId && printerId !== ctx.doc.printer
        ? { ...ctx.doc, printer: printerId, ...(profile?.process && !ctx.doc.process ? { process: profile.process } : {}) }
        : ctx.doc;
      return planBedSplit(docForSplit, [target], { connector: v.connector === 'plug' ? 'plug' : 'dowel', d: Number(v.d), length: Number(v.length), count: Number(v.count), fit: Number(v.fit), wall: Number(v.wall) }, { printers: ctx.printers }).doc;
    },
  },
  ...(['union', 'difference', 'intersect'] as const).map((kind): Command => ({
    id: kind, label: kind === 'union' ? 'Union' : kind === 'difference' ? 'Subtract' : 'Intersect',
    icon: kind === 'union' ? 'cad-union' : kind === 'difference' ? 'cad-subtract' : 'cad-intersect',
    hint: kind === 'union' ? 'Join two or more bodies into one' : kind === 'difference' ? 'Cut the second body out of the first' : 'Keep only where two bodies overlap',
    shortcut: kind === 'union' ? 'U' : kind === 'difference' ? 'D' : 'I', group: 'combine', keywords: 'boolean combine merge cut',
    available: ctx => {
      const picked = selectedBodies(ctx.selection);
      if (kind === 'union' ? picked.length < 2 : picked.length !== 2) {
        return kind === 'union' ? NO_BOOLEAN_UNION_BODIES : NO_BOOLEAN_PAIR_BODIES;
      }
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        return NO_BOOLEAN_SHEET;
      }
      if (kind === 'union') {
        const pickedBodies = picked.map(i => ctx.bodies[i]).filter((b): b is BodyResult => Boolean(b));
        if (pickedBodies.length === picked.length && !areBodyBoundsConnected(pickedBodies)) {
          return NO_UNION_DISJOINT;
        }
      }
      if (kind === 'intersect') {
        const a = ctx.bodies[picked[0]], b = ctx.bodies[picked[1]];
        if (a && b && !boundsOverlap3D(a.mesh.bounds, b.mesh.bounds)) {
          return NO_INTERSECT_OVERLAP;
        }
      }
      return ok;
    },
    ...(kind === 'intersect' ? {
      steps: (ctx: Ctx) => {
        const picked = selectedBodies(ctx.selection);
        if (picked.length !== 2) return [{ label: 'Bodies', text: 'Select two solid bodies that overlap in 3D.', done: false }];
        const a = ctx.bodies[picked[0]], b = ctx.bodies[picked[1]];
        if (a?.topology?.kind === 'sheet' || b?.topology?.kind === 'sheet') {
          return [{ label: 'Bodies', text: 'Select solid bodies (open surfaces cannot use solid Intersect).', done: false }];
        }
        if (a && b && !boundsOverlap3D(a.mesh.bounds, b.mesh.bounds)) {
          return [{ label: 'Bodies', text: 'The two bodies do not overlap in 3D — move them into overlap first.', done: false }];
        }
        return [{ label: 'Bodies', text: a && b ? `${a.key} ∩ ${b.key}` : 'Two bodies selected', done: true }];
      },
    } : {}),
    build: (ctx, v) => {
      const picked = selectedBodies(ctx.selection);
      if (kind === 'union' ? picked.length < 2 : picked.length !== 2) {
        throw refusal('VALUE', kind === 'union' ? 'Select two or more solid bodies before running Union.' : 'Select two solid bodies before running this boolean operation.');
      }
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        throw refusal('VALUE', 'Select solid bodies to combine: open surfaces cannot use solid booleans (use Sew or Thicken first).');
      }
      const pickedBodies = picked.map(i => ctx.bodies[i]).filter((b): b is BodyResult => Boolean(b));
      if (kind === 'union' && pickedBodies.length === picked.length && !areBodyBoundsConnected(pickedBodies)) {
        throw refusal('VALUE', 'The selected bodies do not touch or overlap in 3D: Union requires touching or overlapping solids (keep them separate or move them into contact first).');
      }
      const refs = picked.map(i => refOf(ctx.bodies[i]));
      if (kind === 'union' && refs.length > 2) {
        let doc = ctx.doc;
        let acc = refs[0];
        for (let idx = 1; idx < refs.length; idx++) {
          const nextIndex = doc.nodes.length;
          doc = withNode(doc, { kind: 'union', left: acc, right: refs[idx] });
          acc = { node: nextIndex, side: 'solid' };
        }
        const lastIndex = doc.nodes.length - 1;
        const evaluated = evaluateDoc(doc, 0);
        const merged = evaluated.ok ? evaluated.bodies.find(body => refOf(body).node === lastIndex) : undefined;
        if (merged && (merged.pieces ?? 1) > 1) {
          throw refusal('VALUE', `The selected bodies do not form a single connected solid (${merged.pieces} separate pieces): move them so their faces or volumes overlap before running Union.`);
        }
        return doc;
      }
      if (kind === 'intersect') {
        const bodyA = ctx.bodies[picked[0]], bodyB = ctx.bodies[picked[1]];
        if (bodyA && bodyB && !boundsOverlap3D(bodyA.mesh.bounds, bodyB.mesh.bounds)) {
          throw refusal('VALUE', 'The two bodies do not overlap in 3D: Intersect would delete both bodies. Move them so their volumes overlap first.');
        }
      }
      if (kind === 'difference') {
        const bodyA = ctx.bodies[picked[0]], bodyB = ctx.bodies[picked[1]];
        const rawOff = v?.offset === undefined || v?.offset === '' ? 0 : Number(v.offset);
        const pad = Number.isFinite(rawOff) && rawOff > 0 ? rawOff : 0;
        const paddedTool = bodyB && pad > 0
          ? {
              min: [bodyB.mesh.bounds.min[0] - pad, bodyB.mesh.bounds.min[1] - pad, bodyB.mesh.bounds.min[2] - pad] as [number, number, number],
              max: [bodyB.mesh.bounds.max[0] + pad, bodyB.mesh.bounds.max[1] + pad, bodyB.mesh.bounds.max[2] + pad] as [number, number, number],
            }
          : bodyB?.mesh.bounds;
        if (bodyA && paddedTool && !boundsOverlap3D(bodyA.mesh.bounds, paddedTool)) {
          throw refusal('VALUE', 'The tool body does not overlap the target body in 3D: Subtract would remove the tool body without cutting. Move them so their volumes overlap first.');
        }
      }
      const [a, b] = refs;
      const rawKeep: unknown = v?.keepTool;
      const keepTool = kind !== 'union' && (rawKeep === true || rawKeep === 'yes' || rawKeep === 'keep');
      const node: ModelNode = kind === 'difference'
        ? { kind, parent: a, tool: b, ...(keepTool ? { keepTool: true } : {}) }
        : kind === 'intersect'
          ? { kind, left: a, right: b, ...(keepTool ? { keepTool: true } : {}) }
          : { kind, left: a, right: b };
      const nextIndex = ctx.doc.nodes.length;
      const nextDoc = withNode(ctx.doc, node);
      if (kind === 'union') {
        const evaluated = evaluateDoc(nextDoc, 0);
        const merged = evaluated.ok ? evaluated.bodies.find(body => refOf(body).node === nextIndex) : undefined;
        if (merged && (merged.pieces ?? 1) > 1) {
          throw refusal('VALUE', `The selected bodies do not form a single connected solid (${merged.pieces} separate pieces): move them so their faces or volumes overlap before running Union.`);
        }
      }
      if (kind === 'intersect') {
        const evaluated = evaluateDoc(nextDoc, 0);
        if (!evaluated.ok) {
          throw refusal('VALUE', evaluated.error.hint ? `${evaluated.error.title}: ${evaluated.error.hint}` : evaluated.error.title || 'Intersect failed: the two bodies do not have a valid 3D overlap.');
        }
        const hit = evaluated.bodies.find(body => refOf(body).node === nextIndex);
        if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
          throw refusal('VALUE', 'The two bodies have no 3D overlap: Intersect would delete both bodies. Move them so their volumes overlap first.');
        }
      }
      if (kind === 'difference') {
        const targetVol = ctx.bodies[picked[0]]?.volume;
        if (typeof targetVol === 'number' && targetVol > 1e-9) {
          const evaluated = evaluateDoc(nextDoc, 0);
          if (evaluated.ok) {
            const hit = evaluated.bodies.find(body => refOf(body).node === nextIndex);
            if (hit && typeof hit.volume === 'number' && Math.abs(hit.volume - targetVol) <= 1e-6 * Math.max(1, targetVol)) {
              throw refusal('VALUE', 'The tool body does not overlap the target body in 3D: Subtract would remove the tool body without cutting. Move them so their volumes overlap first.');
            }
          }
        }
      }
      return nextDoc;
    },
  })),
  {
    id: 'subtract-keep-tool',
    label: 'Subtract (keep tool)',
    icon: 'cad-subtract',
    hint: 'Cut the second body out of the first while keeping the tool body in the part',
    group: 'combine',
    keywords: 'boolean subtract cut keep tool cutter cavity mold',
    available: ctx => {
      const picked = selectedBodies(ctx.selection);
      if (picked.length !== 2) return NO_SUBTRACT_KEEP_TOOL_BODIES;
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        return NO_BOOLEAN_SHEET;
      }
      return ok;
    },
    build: ctx => {
      const picked = selectedBodies(ctx.selection);
      if (picked.length !== 2) throw refusal('VALUE', 'Select two solid bodies: target first, cutter second.');
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        throw refusal('VALUE', 'Select solid bodies to combine: open surfaces cannot use solid booleans (use Sew or Thicken first).');
      }
      const [a, b] = picked.map(i => refOf(ctx.bodies[i]));
      return withNode(ctx.doc, { kind: 'difference', parent: a, tool: b, keepTool: true });
    },
  },
  { id: 'interference', label: 'Interference', icon: 'cad-interference', hint: 'Where bodies overlap, and by how much (the picked bodies, or all of them)', group: 'inspect', keywords: 'clash collision overlap check',
    available: ctx => (ctx.bodies.length + (ctx.placedPartCount ?? ctx.doc.instances?.length ?? 0)) > 1 ? ok : NO_INTERFERENCE, action: 'interference' },
  // (Roadmap 10 ⑤: a hole or pocket across placed parts, made in the assembly; the HUD is the studio's, the cut the model's, assembly/cuts.ts.)
  { id: 'assembly-cut', label: 'Assembly cut', icon: 'cad-hole', hint: 'A hole or pocket across placed parts, cut in the assembly: each part keeps its own definition', group: 'modify', keywords: 'cut hole pocket through across parts assembly occurrence',
    available: ctx => (ctx.placedPartCount ?? ctx.doc.instances?.length ?? 0) > 0 ? ok : NO_ASSEMBLY_CUT, action: 'assembly-cut' },
  // (R8.2, D81: the picked SubD body's cage, or the part's only SubD.)
  { id: 'subd-edit', label: 'Edit cage', icon: 'cad-subd', hint: 'Edit a SubD body\u2019s cage: pick vertices, edges or faces; move, extrude, insert loops, bridge, fill, weld, crease, mirror', group: 'modify', keywords: 'subd subdivision cage edit vertex edge face loop extrude crease mirror',
    available: ctx => subdNodeOf(ctx) !== null ? ok : NO_SUBD_BODY, action: 'cage' },
  { id: 'measure', label: 'Measure', icon: 'cad-measure', hint: 'Distances, angles and sizes between picked faces and edges', shortcut: 'Shift M', group: 'inspect', keywords: 'distance dimension', available: () => ok, action: 'measure' },
  selectEdgeLoopCommand,
  selectBoundaryEdgesCommand,
  selectSharpEdgesCommand,
  invertSelectionCommand,
  ATTACHED_RIB,
  ...enclosureCommands,
  cellGridCommand,
  planeAlongPathCommand,
  ...extendedConstructionPlaneCommands,
  transformFaceCommand,
  directMoveEdgeCommand,
  removeHistoryCommand,
];
/** The subd node the picked body comes from (its own output), or the part's only one; null when neither. */
export function subdNodeOf(ctx: Ctx): number | null {
  const picked = [...ctx.selection.bodies, ...ctx.selection.faces.map(f => f.body), ...ctx.selection.edges.map(e => e.body)].map(i => ctx.bodies[i]).filter(Boolean);
  for (const b of picked) { const n = refOf(b).node; if (ctx.doc.nodes[n]?.kind === 'subd') return n; }
  const all = ctx.doc.nodes.flatMap((n, i) => n.kind === 'subd' ? [i] : []);
  return all.length === 1 ? all[0] : null;
}
bindSnapCopyDuplicator(duplicateBody);
export const commands: Command[] = allCommands.map(c => c.place && c.build ? remembered(oriented(c)) : c);

export const commandById = (id: string) => commands.find(c => c.id === id);
