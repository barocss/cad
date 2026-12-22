// Core sketch, solid, face, blend, and transform command definitions.
import { blindDrillPointHeight } from '@barocss/cad';
import { profileCommands } from './profileCommands';
import { deleteFaceCommand } from './deleteFaceCommand';
import { defeatureCommand } from './defeatureCommand';
import { splitLineCommand } from './splitLineCommand';
import { replaceFaceCommand } from './replaceFaceCommand';
import { pivotFaceCommand } from './pivotFaceCommand';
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
import { surfacePatchCommand, surfaceExtrudeCommand, surfaceRevolveCommand, railRevolveCommand, surfaceLoftCommand, surfaceSweepCommand, offsetSurfaceCommand, ruledSurfaceCommand, trimSurfaceCommand, extendSurfaceCommand, capSurfaceCommand, reverseSurfaceCommand, unstitchSurfaceCommand, untrimSurfaceCommand, boundaryFillCommand, splitFaceCommand } from './freeformSurfaceCommands';
import { textReliefCommand } from './textReliefCommand';
import { profileReliefCommand } from './profileReliefCommand';
import { fastenerCommand } from './fasteners';
import { mountCommand } from './mounts';
import { fastenerSizesOf, NO_SIZES, noSizeRow } from '../engine/fastenerSizeRows';
import { HOLE_PLANE, type HolePattern } from '../doc/types';
import { withNode } from '../doc/graph';
import { evaluateDoc } from '../engine/evaluate';
import { shellCommand } from './shellCommand';
import { refOf, selectedBodies } from './bodyRef';
import { roundFaceAxis } from './measure';
import { clampThinWallEdgeSize, smartHoleCenter2D, thinWallThicknessOf } from './commandQualification';
import { coded, refusal } from '../engine/refusal';
import { decodeDraftPullValue, draftAngle2, draftInputs, draftNeutral, draftNeutralDefault, draftNeutralStep, draftPulls, encodeDraftPullVector } from './draftInputs';
import { holeCircleCentreProblem, holeRowSpacingProblem } from './holePatternInput';
import type { Vec3 as V3 } from '../doc/refTypes';
import { type Values, type Command, type HandleSpec, ok, no, r1 } from './commandsTypesAndContext';
import { holeAxis, edgeHandle, clampBodyWideEdgeSize, edgesOfOneBody, ellipseSideRefusal, chainEnds, sectionOf, edgeSteps, inferredTiltedPull, draftOf, selectedDraftEnd, selectedDraftMid, buildDraft, faceFilletOf, buildFaceFillet, fullRoundOf, buildFullRound, threadFaceOf, threadSizeOf, THREAD_CLEARANCE, buildFaceThread, domeFaceOf, buildFaceDome } from './commandsFaceAndBlendBuilders';
import { BOX_FIELDS, CYLINDER_FIELDS, FACE_FILLET_FIELDS, FULL_ROUND_FIELDS, DECIMATE_FIELDS, CONVERT_MESH_TO_CAD_FIELDS, FIT_MESH_SECTION_FIELDS, FACE_FILLET_DEFAULTS, FULL_ROUND_DEFAULTS, CHAMFER_DEFAULTS, FILLET_DEFAULTS, CONVERT_MESH_TO_CAD_DEFAULTS, FACE_THREAD_FALLBACK_DEFAULTS, FACE_KNURL_FIELDS, FACE_KNURL_DEFAULTS, knurlFaceOf, buildFaceKnurl, FACE_DOME_FIELDS, FACE_DOME_DEFAULTS, CRUSH_RIB_FIELDS, CRUSH_RIB_DEFAULTS, crushRibFaceOf, buildCrushRib, HOLE_TYPE_BASE_OPTIONS, HOLE_TYPE_WITH_DRILL_OPTIONS, HOLE_TEND_OPTIONS, HOLE_PAT_OPTIONS, FACE_THREAD_EXTERNAL_FIELDS, FACE_THREAD_INTERNAL_FIELDS, CHAMFER_EQUAL_FIELDS, CHAMFER_TWO_DIST_FIELDS, FILLET_STATION_MODE_OPTIONS, FILLET_TAIL_FIELDS, FILLET_SIMPLE_FIELDS, NO_MESH_BODY, NO_SLICE_BODY, NO_HOLE_NO_FACE, NO_HOLE_MULTI_FACE, NO_HOLE_SHEET, NO_HOLE_NOT_FLAT, NO_HOLE_TILTED, NO_CHAMFER_EDGES, NO_CHAMFER_SHEET, NO_FILLET_EDGES, NO_FILLET_SHEET } from './commandsFieldSchemas';
import { evaluateCurvedHoleFrame, projectPointToCurvedHoleValues, resolveCurvedFaceHoleSupport } from './tangentPlaneHole';

export const coreModelingAndBlendCommands: Command[] = [
  {
    id: 'sketch', label: 'Sketch', icon: 'cad-sketch', hint: 'Draw a profile on a plane or a flat face', shortcut: 'S', group: 'create', keywords: 'profile draw rectangle circle polygon',
    available: () => ok, action: 'sketch',
  },
  ...profileCommands,
  deleteFaceCommand,
  defeatureCommand,
  splitLineCommand,
  replaceFaceCommand,
  pivotFaceCommand,
  ...sheetCommands,
  ...joineryCommands,
  ...frameCommands,
  ...fitCommands,
  ...shaftCommands,
  ...glandCommands,
  ...driveCommands,
  ...connectorCommands,
  ...weldmentCommands,
  textCommand,
  explodeTextCommand,
  thickenCommand,
  sewCommand,
  textReliefCommand,
  profileReliefCommand,
  cylindricalWrapCommand,
  bandSurfaceCommand,
  blendSurfaceCommand,
  networkSurfaceCommand,
  projectCurveCommand,
  surfaceEmbossCommand,
  surfacePatchCommand,
  surfaceExtrudeCommand,
  surfaceRevolveCommand,
  railRevolveCommand,
  surfaceLoftCommand,
  surfaceSweepCommand,
  offsetSurfaceCommand,
  ruledSurfaceCommand,
  trimSurfaceCommand,
  extendSurfaceCommand,
  capSurfaceCommand,
  reverseSurfaceCommand,
  unstitchSurfaceCommand,
  untrimSurfaceCommand,
  boundaryFillCommand,
  convertToSubdCommand,
  splitFaceCommand,
  {
    id: 'box', label: 'Box', icon: 'cad-box', hint: 'A block by width, depth and height', shortcut: 'B', group: 'create', keywords: 'cube block plate',
    available: () => ok,
    fields: () => BOX_FIELDS,
    defaults: ctx => {
      const top = ctx.selection.faces[0] && ctx.bodies[ctx.selection.faces[0].body]?.mesh.faces[ctx.selection.faces[0].face];
      if (top && top.normal[2] > 0.99) return { w: 16, d: 16, h: 16, x: r1(top.centroid[0] - 8), y: r1(top.centroid[1] - 8), z: r1(top.centroid[2]) };
      const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity);
      return { w: 32, d: 32, h: 16, x: Number.isFinite(right) ? r1(right + 16) : 0, y: 0, z: 0 };
    },
    // Centred on the pointer.
    place: (v, [px, py, pz]) => ({ ...v, x: r1(px - Number(v.w) / 2), y: r1(py - Number(v.d) / 2), z: pz }),
    // A puck under it to slide it; width, depth and height: an arrow on the +X, +Y and +Z faces.
    handles: (_, v) => {
      const [w, d, h, x, y, z] = ['w', 'd', 'h', 'x', 'y', 'z'].map(k => Number(v[k]));
      return [puck([x + w / 2, y + d / 2, z]), { key: 'w', at: [x + w, y + d / 2, z + h / 2], dir: [1, 0, 0], min: 1 }, { key: 'd', at: [x + w / 2, y + d, z + h / 2], dir: [0, 1, 0], min: 1 }, { key: 'h', at: [x + w / 2, y + d / 2, z + h], dir: [0, 0, 1], min: 1 }];
    },
    build: (ctx, v) => {
      const x = Number(v.x), y = Number(v.y), z = Number(v.z);
      const doc = withNode(ctx.doc, { kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + Number(v.w), y + Number(v.d)] });
      return withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: Number(v.h), ...(z ? { from: z } : {}) });
    },
  },
  {
    id: 'cylinder', label: 'Cylinder', icon: 'cad-cylinder', hint: 'A round bar by radius and height', shortcut: 'Y', group: 'create', keywords: 'rod shaft round boss',
    available: () => ok,
    fields: () => CYLINDER_FIELDS,
    defaults: ctx => {
      const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity);
      return { r: 8, h: 24, x: Number.isFinite(right) ? r1(right + 24) : 0, y: 16, z: 0 };
    },
    place: (v, [x, y, z]) => ({ ...v, x, y, z }),
    handles: (_, v) => { const [r, h, x, y, z] = ['r', 'h', 'x', 'y', 'z'].map(k => Number(v[k])); return [puck([x, y, z]), { key: 'r', at: [x + r, y, z + h / 2], dir: [1, 0, 0], min: 0.5, step: 0.5 }, { key: 'h', at: [x, y, z + h], dir: [0, 0, 1], min: 1 }]; },
    build: (ctx, v) => {
      const doc = withNode(ctx.doc, { kind: 'sketch', profile: 'circle', center: [Number(v.x), Number(v.y)], radius: Number(v.r) });
      return withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: Number(v.h), ...(Number(v.z) ? { from: Number(v.z) } : {}) });
    },
  },
  ...primitives,
  fastenerCommand,
  mountCommand,
  {
    id: 'hole', label: 'Hole', icon: 'cad-hole', hint: 'A round hole into a flat or curved (cylindrical, conical, spherical) face: through, to a depth, counterbored, countersunk or tapped', shortcut: 'H', group: 'create', keywords: 'drill bore through side cross radial cylinder cone sphere tangent counterbore blind countersink countersunk csk tapped thread tap',
    available: ctx => {
      if (ctx.selection.faces.length === 0) return NO_HOLE_NO_FACE;
      if (ctx.selection.faces.length > 1) return NO_HOLE_MULTI_FACE;
      const f = ctx.selection.faces[0], body = ctx.bodies[f.body], face = body.mesh.faces[f.face];
      if (body.topology?.kind === 'sheet') return NO_HOLE_SHEET;
      if (face.kind !== 'plane') return resolveCurvedFaceHoleSupport(ctx) ? ok : NO_HOLE_NOT_FLAT;
      if (!holeAxis(face.normal)) return NO_HOLE_TILTED;
      return ok;
    },
    fields: ctx => {
      const f = ctx.selection.faces[0], face = ctx.bodies[f.body].mesh.faces[f.face];
      if (face.kind !== 'plane') {
        const curved = resolveCurvedFaceHoleSupport(ctx);
        const cKind = curved?.carrier.kind ?? 'cylinder';
        const angleLabel = cKind === 'sphere' ? 'Azimuth' : 'Angular position';
        const xLabel = cKind === 'sphere' ? 'Offset U' : 'Tangential offset';
        const yLabel = cKind === 'cylinder' ? 'Axial offset' : cKind === 'cone' ? 'Slant offset' : 'Offset V';
        return [
          { key: 'type', label: 'Type', kind: 'choice', options: HOLE_TYPE_WITH_DRILL_OPTIONS },
          { key: 'd', label: 'Diameter', kind: 'mm', min: 0.5 },
          { key: 'thread', label: 'Thread', kind: 'choice', options: Object.entries(fastenerSizesOf(ctx.doc)).map(([m, s]) => ({ value: m, label: `${m} × ${s.pitch} (drill Ø${s.tap})` })), empty: NO_SIZES, when: v => v.type === 'tapped' },
          { key: 'tend', label: 'Ends', kind: 'choice', options: HOLE_TEND_OPTIONS, when: v => v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink' },
          { key: 'depth', label: 'Depth', kind: 'mm', min: 0.5, when: v => v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind') },
          { key: 'drillDepth', label: 'Cylindrical depth', kind: 'mm', min: 0.5, when: v => v.type === 'blind-drill' },
          { key: 'pointAngle', label: 'Drill point angle', kind: 'deg', min: 60, max: 170, step: 1, when: v => v.type === 'blind-drill' },
          { key: 'csd', label: 'Countersink Ø', kind: 'mm', min: 1, when: v => v.type === 'countersink' },
          { key: 'csa', label: 'Countersink angle', kind: 'deg', min: 30, max: 150, step: 1, when: v => v.type === 'countersink' },
          { key: 'cd', label: 'Counterbore Ø', kind: 'mm', min: 1, when: v => v.type === 'counterbore' },
          { key: 'ch', label: 'Counterbore depth', kind: 'mm', min: 0.5, when: v => v.type === 'counterbore' },
          { key: 'pat', label: 'Copies', kind: 'choice', options: HOLE_PAT_OPTIONS, when: v => v.type !== 'blind-drill' },
          { key: 'pn', label: 'Count', kind: 'count', min: 2, max: 64, when: v => v.type !== 'blind-drill' && v.pat !== 'one' && v.pat !== undefined },
          { key: 'pa', label: 'Step U', kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'row' },
          { key: 'pb', label: 'Step V', kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'row' },
          { key: 'qa', label: 'Circle centre U', kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'circle' },
          { key: 'qb', label: 'Circle centre V', kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'circle' },
          { key: 'angleDeg', label: angleLabel, kind: 'deg', min: -360, max: 360, step: 5 },
          ...(cKind === 'sphere' ? [{ key: 'elevationDeg', label: 'Elevation', kind: 'deg' as const, min: -90, max: 90, step: 5 }] : []),
          { key: 'y', label: yLabel, kind: 'mm' },
          { key: 'x', label: xLabel, kind: 'mm' },
        ];
      }
      const { axis, side } = holeAxis(face.normal)!, [a, b] = HOLE_PLANE[axis];
      return [{ key: 'type', label: 'Type', kind: 'choice', options: axis === 'z' && side === 'max' ? HOLE_TYPE_WITH_DRILL_OPTIONS : HOLE_TYPE_BASE_OPTIONS },
        { key: 'd', label: 'Diameter', kind: 'mm', min: 0.5 },
        { key: 'thread', label: 'Thread', kind: 'choice', options: Object.entries(fastenerSizesOf(ctx.doc)).map(([m, s]) => ({ value: m, label: `${m} × ${s.pitch} (drill Ø${s.tap})` })), empty: NO_SIZES, when: v => v.type === 'tapped' },
        { key: 'tend', label: 'Ends', kind: 'choice', options: HOLE_TEND_OPTIONS, when: v => v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink' },
        { key: 'depth', label: 'Depth', kind: 'mm', min: 0.5, when: v => v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind') },
        { key: 'drillDepth', label: 'Cylindrical depth', kind: 'mm', min: 0.5, when: v => v.type === 'blind-drill' },
        { key: 'pointAngle', label: 'Drill point angle', kind: 'deg', min: 60, max: 170, step: 1, when: v => v.type === 'blind-drill' },
        { key: 'csd', label: 'Countersink Ø', kind: 'mm', min: 1, when: v => v.type === 'countersink' },
        { key: 'csa', label: 'Countersink angle', kind: 'deg', min: 30, max: 150, step: 1, when: v => v.type === 'countersink' },
        { key: 'pat', label: 'Copies', kind: 'choice', options: HOLE_PAT_OPTIONS, when: v => v.type !== 'blind-drill' },
        { key: 'pn', label: 'Count', kind: 'count', min: 2, max: 64, when: v => v.type !== 'blind-drill' && v.pat !== 'one' && v.pat !== undefined },
        { key: 'pa', label: 'Step ' + a.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'row' }, { key: 'pb', label: 'Step ' + b.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'row' },
        { key: 'qa', label: 'Circle centre ' + a.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'circle' }, { key: 'qb', label: 'Circle centre ' + b.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'circle' },
        { key: 'cd', label: 'Counterbore Ø', kind: 'mm', min: 1, when: v => v.type === 'counterbore' }, { key: 'ch', label: 'Counterbore depth', kind: 'mm', min: 0.5, when: v => v.type === 'counterbore' },
        { key: 'x', label: 'Centre ' + a.toUpperCase(), kind: 'mm' }, { key: 'y', label: 'Centre ' + b.toUpperCase(), kind: 'mm' }];
    },
    defaults: (ctx): Values => {
      const f = ctx.selection.faces[0]; const body = ctx.bodies[f.body]; const face = body.mesh.faces[f.face];
      if (face.kind !== 'plane') {
        const curved = resolveCurvedFaceHoleSupport(ctx);
        const refR = curved
          ? (curved.carrier.kind === 'cone'
              ? Math.max(2, curved.carrier.radius + curved.carrier.sMid * Math.tan(curved.carrier.halfAngle))
              : curved.carrier.radius)
          : 10;
        const d = refR >= 10 ? 8 : Math.max(1, Math.min(8, r1(refR * 0.75)));
        const depth = refR >= 8 ? 6 : Math.max(1, Math.min(6, r1(refR * 0.85)));
        const cd = d === 8 ? 14 : Math.max(d + 2, r1(d * 1.6));
        const csd = d === 8 ? 16 : Math.max(d + 2, r1(d * 1.8));
        const ch = depth >= 6 ? 4 : Math.max(0.5, r1(depth * 0.45));
        return {
          type: 'through',
          d,
          depth,
          drillDepth: depth,
          pointAngle: 118,
          cd,
          ch,
          csd,
          csa: 90,
          thread: 'M6',
          tend: 'through',
          angleDeg: curved?.initial.angleDeg ?? 0,
          elevationDeg: curved?.initial.elevationDeg ?? 0,
          x: curved?.initial.x ?? 0,
          y: curved?.initial.y ?? 0,
          pat: 'one',
          pn: 4,
          pa: 10,
          pb: 0,
          qa: 0,
          qb: 0,
        };
      }
      const [a, b] = HOLE_PLANE[holeAxis(face.normal)!.axis].map(k => 'xyz'.indexOf(k));
      const [px, py] = ctx.pick ? [ctx.pick[a], ctx.pick[b]] : smartHoleCenter2D(body.mesh, f.face, a, b);
      const snap = ctx.pick && typeof ctx.holeSnapStep === 'number' && Number.isFinite(ctx.holeSnapStep) && ctx.holeSnapStep >= 0
        ? ctx.holeSnapStep : 1;
      const coordinate = (value: number) => snap === 0 ? value : Math.round(value / snap) * snap;
      // (A bolt circle about the face's middle, a row along its first axis.)
      return { type: 'through', d: 8, depth: 6, drillDepth: 6, pointAngle: 118, cd: 14, ch: 4, csd: 16, csa: 90, thread: 'M6', tend: 'through', x: coordinate(px), y: coordinate(py), pat: 'one', pn: 4, pa: 10, pb: 0, qa: r1(face.centroid[a]), qb: r1(face.centroid[b]) };
    },
    onPick: (ctx, v, hit) => {
      const curved = resolveCurvedFaceHoleSupport(ctx);
      if (!curved) return null;
      let pt: [number, number, number] | null = null;
      if (hit.vertex) pt = [hit.vertex.at[0], hit.vertex.at[1], hit.vertex.at[2]];
      else if (hit.edge) {
        const edge = ctx.bodies[hit.edge.body]?.mesh.edges[hit.edge.edge];
        if (edge) pt = edge.nativeCircle ? [...edge.nativeCircle.centre] : [0.5 * (edge.a[0] + edge.b[0]), 0.5 * (edge.a[1] + edge.b[1]), 0.5 * (edge.a[2] + edge.b[2])];
      } else if (hit.face) {
        const pf = ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face];
        if (pf) pt = [pf.centroid[0], pf.centroid[1], pf.centroid[2]];
      }
      if (!pt) return null;
      const snap = typeof ctx.holeSnapStep === 'number' && Number.isFinite(ctx.holeSnapStep) && ctx.holeSnapStep >= 0 ? ctx.holeSnapStep : 0;
      const projected = projectPointToCurvedHoleValues(curved.carrier, pt, curved.face.normal, snap);
      return { ...v, angleDeg: projected.angleDeg, elevationDeg: projected.elevationDeg, x: projected.x, y: projected.y };
    },
    // Tapped: the diameter is the thread's tap drill.
    derive: (ctx, v, changed) => {
      if (v.type === 'blind-drill' && changed.includes('type')) return { ...v, pat: 'one' };
      const size = fastenerSizesOf(ctx.doc)[String(v.thread)];
      return v.type === 'tapped' && (changed.includes('thread') || changed.includes('type')) && size ? { ...v, d: size.tap } : v;
    },
    steps: (ctx, v) => {
      const pick = ctx.selection.faces[0], face = ctx.bodies[pick.body].mesh.faces[pick.face];
      const curved = face.kind !== 'plane' ? resolveCurvedFaceHoleSupport(ctx) : null;
      const size = fastenerSizesOf(ctx.doc)[String(v.thread)];
      const radius = Number(v.d) / 2, drillDepth = Number(v.drillDepth), pointAngle = v.pointAngle === undefined ? 118 : Number(v.pointAngle);
      const validPoint = Number.isFinite(pointAngle) && pointAngle >= 60 && pointAngle <= 170;
      const totalDepth = v.type === 'blind-drill' && radius > 0 && drillDepth > 0 && Number.isFinite(radius) && Number.isFinite(drillDepth) && validPoint
        ? drillDepth + blindDrillPointHeight(radius, pointAngle) : NaN;
      const details = v.type === 'blind-drill' && Number.isFinite(totalDepth) && totalDepth > 0
        ? [{ label: 'Total depth', text: `${totalDepth.toFixed(3)} mm including the ${pointAngle}° point`, done: true }]
        : v.type === 'tapped' && !size ? [{ label: 'Thread', text: noSizeRow(String(v.thread)), done: false }]
        : v.type === 'tapped' && size ? [{ label: 'Thread', text: `${v.thread}×${size.pitch} right-hand, internal, cosmetic — drilled Ø${v.d}${Number(v.d) !== size.tap ? ` (the tap drill is Ø${size.tap})` : ''}`, done: Number(v.d) === size.tap }]
        : v.type === 'counterbore' ? [{ label: 'Counterbore', text: `Ø${v.cd} × ${v.ch} deep on a Ø${v.d}${v.tend === 'blind' ? ` × ${v.depth} deep` : ' through'} hole`, done: Number(v.cd) > Number(v.d) && (v.tend !== 'blind' || Number(v.depth) > Number(v.ch)) }]
        : v.type === 'countersink' ? (() => {
          const csa = v.csa === undefined ? 90 : Number(v.csa);
          const validAngle = Number.isFinite(csa) && csa > 0 && csa < 180;
          const cskDepth = validAngle ? (Number(v.csd) - Number(v.d)) / (2 * Math.tan((csa * Math.PI) / 360)) : Infinity;
          return [{ label: 'Countersink', text: `Ø${v.csd} × ${validAngle ? csa : '?'}° on a Ø${v.d}${v.tend === 'blind' ? ` × ${v.depth} deep` : ''} hole`, done: validAngle && Number(v.csd) > Number(v.d) && (v.tend !== 'blind' || Number(v.depth) > cskDepth) }];
        })() : [];
      const entryText = curved
        ? `${face.name.split('+')[0]} (auto-tangent plane on ${curved.carrier.kind})`
        : face.name.split('+')[0];
      return [{ label: 'Entry face', text: entryText, done: true }, ...details];
    },
    // The centre (a puck that slides it on the face) and the diameter, at the rim along the face's first axis.
    handles: (ctx, v) => {
      const f = ctx.selection.faces[0], face = ctx.bodies[f.body].mesh.faces[f.face];
      if (face.kind !== 'plane') {
        const curved = resolveCurvedFaceHoleSupport(ctx);
        if (!curved) return [];
        const frame = evaluateCurvedHoleFrame(curved, v);
        const u = Number(v.x ?? 0), w = Number(v.y ?? 0), d = Number(v.d ?? 8);
        const centre: [number, number, number] = [
          frame.origin[0] + frame.uAxis[0] * u + frame.vAxis[0] * w,
          frame.origin[1] + frame.uAxis[1] * u + frame.vAxis[1] * w,
          frame.origin[2] + frame.uAxis[2] * u + frame.vAxis[2] * w,
        ];
        const rim: [number, number, number] = [
          centre[0] + frame.uAxis[0] * (d / 2),
          centre[1] + frame.uAxis[1] * (d / 2),
          centre[2] + frame.uAxis[2] * (d / 2),
        ];
        const down: [number, number, number] = [-frame.normal[0], -frame.normal[1], -frame.normal[2]];
        const negU: [number, number, number] = [-frame.uAxis[0], -frame.uAxis[1], -frame.uAxis[2]];
        const out: HandleSpec[] = [
          { key: 'x', at: centre, dir: [...frame.uAxis], pair: { key: 'y', dir: [...frame.vAxis] } },
          { key: 'd', at: rim, dir: [...frame.uAxis], scale: 2, min: 0.5, step: 0.5 },
        ];
        const deep = (key: string, by: number, off: number): HandleSpec => ({
          key,
          at: [
            centre[0] + down[0] * by + frame.uAxis[0] * off,
            centre[1] + down[1] * by + frame.uAxis[1] * off,
            centre[2] + down[2] * by + frame.uAxis[2] * off,
          ],
          dir: [...down],
          min: 0.5,
          step: 0.5,
        });
        if (v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind')) {
          out.push(deep('depth', Number(v.depth), 0));
        }
        if (v.type === 'blind-drill') out.push(deep('drillDepth', Number(v.drillDepth), 0));
        if (v.type === 'countersink') {
          const cskRim: [number, number, number] = [
            centre[0] - frame.uAxis[0] * (Number(v.csd) / 2),
            centre[1] - frame.uAxis[1] * (Number(v.csd) / 2),
            centre[2] - frame.uAxis[2] * (Number(v.csd) / 2),
          ];
          out.push({ key: 'csd', at: cskRim, dir: negU, scale: 2, min: 1, step: 0.5 });
        }
        if (v.type === 'counterbore') {
          const cbRim: [number, number, number] = [
            centre[0] - frame.uAxis[0] * (Number(v.cd) / 2),
            centre[1] - frame.uAxis[1] * (Number(v.cd) / 2),
            centre[2] - frame.uAxis[2] * (Number(v.cd) / 2),
          ];
          out.push(
            { key: 'cd', at: cbRim, dir: negU, scale: 2, min: 1, step: 0.5 },
            deep('ch', Number(v.ch), -(Number(v.cd) + d) / 4),
          );
        }
        if (curved.carrier.kind === 'cylinder' || curved.carrier.kind === 'cone') {
          const zeroFrame = evaluateCurvedHoleFrame(curved, { ...v, angleDeg: 0 });
          const ax: [number, number, number] = [curved.carrier.axis[0], curved.carrier.axis[1], curved.carrier.axis[2]];
          const axisCentre: [number, number, number] = [
            curved.carrier.origin[0] + ax[0] * curved.carrier.sMid,
            curved.carrier.origin[1] + ax[1] * curved.carrier.sMid,
            curved.carrier.origin[2] + ax[2] * curved.carrier.sMid,
          ];
          const rArc = Math.max(12, Math.hypot(
            zeroFrame.origin[0] - axisCentre[0],
            zeroFrame.origin[1] - axisCentre[1],
            zeroFrame.origin[2] - axisCentre[2],
          ) + 4);
          const radDir = curved.carrier.outward === -1
            ? [-zeroFrame.normal[0], -zeroFrame.normal[1], -zeroFrame.normal[2]]
            : [zeroFrame.normal[0], zeroFrame.normal[1], zeroFrame.normal[2]];
          const rLen = Math.hypot(radDir[0], radDir[1], radDir[2]) || 1;
          const from: [number, number, number] = [
            axisCentre[0] + (radDir[0] / rLen) * rArc,
            axisCentre[1] + (radDir[1] / rLen) * rArc,
            axisCentre[2] + (radDir[2] / rLen) * rArc,
          ];
          out.push({
            key: 'angleDeg',
            at: from,
            dir: ax,
            min: -360,
            max: 360,
            step: 5,
            arc: { centre: axisCentre, axis: ax, from, worldPlane: true },
          });
        }
        return out;
      }
      const h = holeAxis(face.normal); if (!h) return [];
      const [a, b] = HOLE_PLANE[h.axis].map(k => 'xyz'.indexOf(k)), at: [number, number, number] = [...face.centroid] as [number, number, number], dir: [number, number, number] = [0, 0, 0];
      at[a] = Number(v.x) + Number(v.d) / 2; at[b] = Number(v.y); dir[a] = 1;
      const centre: [number, number, number] = [...at], dir2: [number, number, number] = [0, 0, 0]; centre[a] = Number(v.x); dir2[b] = 1;
      const out: HandleSpec[] = [{ key: 'x', at: centre, dir: [...dir], pair: { key: 'y', dir: dir2 } }, { key: 'd', at, dir, scale: 2, min: 0.5, step: 0.5 }];
      // Depths: arrows down the bore from the face (deeper is further in); the counterbore's size on its rim, the other way.
      const k = 'xyz'.indexOf(h.axis), down: [number, number, number] = [0, 0, 0]; down[k] = h.side === 'max' ? -1 : 1;
      const deep = (key: string, by: number, off: number): HandleSpec => { const p: [number, number, number] = [...centre]; p[k] += down[k] * by; p[a] += off; return { key, at: p, dir: [...down], min: 0.5, step: 0.5 }; };
      if (v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind')) out.push(deep('depth', Number(v.depth), 0));
      if (v.type === 'blind-drill') out.push(deep('drillDepth', Number(v.drillDepth), 0));
      if (v.type === 'countersink') { const rim: [number, number, number] = [...centre]; rim[a] -= Number(v.csd) / 2; out.push({ key: 'csd', at: rim, dir: [-dir[0], -dir[1], -dir[2]], scale: 2, min: 1, step: 0.5 }); }
      if (v.type === 'counterbore') {
        const rim: [number, number, number] = [...centre]; rim[a] -= Number(v.cd) / 2;
        out.push({ key: 'cd', at: rim, dir: [-dir[0], -dir[1], -dir[2]], scale: 2, min: 1, step: 0.5 }, deep('ch', Number(v.ch), -(Number(v.cd) + Number(v.d)) / 4));
      }
      return out;
    },
    build: (ctx, v) => {
      const f = ctx.selection.faces[0], body = ctx.bodies[f.body], picked = body.mesh.faces[f.face];
      const verifyHole = (nextDoc: typeof ctx.doc, holeNodeIndex: number): typeof ctx.doc => {
        if (ctx.preview) return nextDoc;
        const evaluated = evaluateDoc(nextDoc, 0);
        if (!evaluated.ok && evaluated.error.code === 'HOLE_SIZE') {
          throw refusal('HOLE_SIZE', evaluated.error.detail.replace(/^\[HOLE_SIZE\]\s*/, '') || evaluated.error.title);
        }
        if (evaluated.ok) {
          const hit = evaluated.bodies.find(b => refOf(b).node === holeNodeIndex);
          if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
            throw refusal('HOLE_SIZE', 'The hole removes the entire solid body: reduce the hole diameter so solid material remains.');
          }
          const sourcePieces = body.pieces ?? 1;
          if ((hit.pieces ?? 1) > sourcePieces) {
            throw refusal('HOLE_SIZE', `The hole diameter splits the solid into ${hit.pieces} disconnected pieces: reduce the diameter or use Split / Extrude Cut to create separate bodies.`);
          }
        }
        return nextDoc;
      };
      if (picked.kind !== 'plane') {
        const curved = resolveCurvedFaceHoleSupport(ctx);
        if (!curved) throw refusal('VALUE', 'Select a flat, cylindrical, conical, or spherical face for the hole.');
        const dia = Number(v.d);
        if (!Number.isFinite(dia) || dia <= 0) throw refusal('VALUE', 'Hole diameter must be greater than 0 mm.');
        if (v.type === 'counterbore' && !(Number(v.cd) > dia)) throw refusal('HOLE_SIZE', 'The counterbore must be wider than the hole.');
        if (v.type === 'countersink' && !(Number(v.csd) > dia)) throw refusal('HOLE_SIZE', 'The countersink must be wider than the hole.');
        const csa = v.csa === undefined ? 90 : Number(v.csa);
        if (v.type === 'countersink' && !(Number.isFinite(csa) && csa > 0 && csa < 180)) throw refusal('HOLE_SIZE', 'The countersink angle must be strictly between 0° and 180°.');
        const cskDepth = v.type === 'countersink' ? (Number(v.csd) - dia) / (2 * Math.tan((csa * Math.PI) / 360)) : 0;
        if (v.type === 'tapped' && !fastenerSizesOf(ctx.doc)[String(v.thread)]) throw coded('FASTENER_SIZE_ROW', noSizeRow(String(v.thread)));
        const tapped = v.type === 'tapped' && fastenerSizesOf(ctx.doc)[String(v.thread)];
        const blind = v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind');
        if (v.type === 'counterbore') {
          const ch = Number(v.ch);
          if (!Number.isFinite(ch) || ch <= 0) throw refusal('VALUE', 'Counterbore depth must be greater than 0 mm.');
          if (blind && !(Number(v.depth) > ch)) throw refusal('HOLE_SIZE', 'The hole depth must be greater than the counterbore depth.');
        }
        if (v.type === 'countersink' && blind && !(Number(v.depth) > cskDepth)) {
          throw refusal('HOLE_SIZE', `The hole depth must be greater than the ${csa}° countersink depth.`);
        }
        let holeDepth: number | undefined;
        if (v.type === 'blind-drill') {
          if (v.pat !== undefined && v.pat !== 'one') throw refusal('VALUE', 'A blind drill point supports one hole.');
          const drillDepth = Number(v.drillDepth);
          if (!Number.isFinite(drillDepth) || drillDepth <= 0) throw refusal('VALUE', 'Cylindrical depth must be greater than 0 mm.');
          const pointAngle = v.pointAngle === undefined ? 118 : Number(v.pointAngle);
          if (!Number.isFinite(pointAngle) || pointAngle < 60 || pointAngle > 170) {
            throw refusal('VALUE', 'Drill point angle must be between 60° and 170°.');
          }
          holeDepth = Math.round((drillDepth + blindDrillPointHeight(dia / 2, pointAngle)) * 1e6) / 1e6;
        } else if (blind) {
          const dVal = Number(v.depth);
          if (!Number.isFinite(dVal) || dVal <= 0) throw refusal('VALUE', 'Hole depth must be greater than 0 mm.');
          holeDepth = dVal;
        }
        const count = Number(v.pn);
        if (v.type !== 'blind-drill' && v.pat !== 'one' && v.pat !== undefined && !(Number.isInteger(count) && count >= 2 && count <= 64)) {
          throw refusal('HOLE_PATTERN', 'Count must be a whole number from 2 to 64. Choose One hole for a single hole.');
        }
        const pattern: HolePattern | undefined = v.type !== 'blind-drill' && v.pat === 'row'
          ? { count, step: [Number(v.pa), Number(v.pb)] }
          : v.type !== 'blind-drill' && v.pat === 'circle'
            ? { count, about: [Number(v.qa), Number(v.qb)] }
            : undefined;
        const rowProblem = pattern && 'step' in pattern && holeRowSpacingProblem(pattern.step, dia);
        if (rowProblem) throw refusal('HOLE_PATTERN', rowProblem);
        const circleProblem = pattern && 'about' in pattern && holeCircleCentreProblem([Number(v.x), Number(v.y)], pattern.about);
        if (circleProblem) throw refusal('HOLE_PATTERN', circleProblem);
        const pat = pattern ? { pattern } : {};
        const frame = evaluateCurvedHoleFrame(curved, v);
        const center: [number, number] = [Number(v.x ?? 0), Number(v.y ?? 0)];
        let baseDoc = ctx.doc;
        let planeFields: { planeRef: number; fromObject: { planeRef: number } } | { plane: typeof frame.plane; fromObject: { plane: typeof frame.plane } };
        if (curved.associativeReady && body.ref && curved.faceNames.length > 0) {
          baseDoc = withNode(baseDoc, {
            kind: 'tangent-plane',
            source: { parent: refOf(body), faces: [...curved.faceNames] },
            angleDeg: frame.angleDeg,
            ...(curved.carrier.kind === 'sphere' && Math.abs(frame.elevationDeg) > 1e-9 ? { elevationDeg: frame.elevationDeg } : {}),
          });
          const tpIdx = baseDoc.nodes.length - 1;
          planeFields = { planeRef: tpIdx, fromObject: { planeRef: tpIdx } };
        } else {
          planeFields = { plane: frame.plane, fromObject: { plane: frame.plane } };
        }
        const holeDoc = withNode(baseDoc, {
          kind: 'hole',
          parent: refOf(body),
          center,
          radius: dia / 2,
          ...planeFields,
          ...(holeDepth !== undefined ? { depth: holeDepth } : {}),
          ...(v.type === 'counterbore' ? { counterbore: { diameter: Number(v.cd), depth: Number(v.ch) } } : {}),
          ...(v.type === 'countersink' ? { countersink: Number(v.csd), ...(csa !== 90 ? { countersinkAngle: csa } : {}) } : {}),
          ...(tapped ? { thread: `${v.thread}×${tapped.pitch}` } : {}),
          ...pat,
        });
        return verifyHole(holeDoc, holeDoc.nodes.length - 1);
      }
      const { axis, side } = holeAxis(picked.normal)!;
      // Through by default; the side, and the picked face by name (D148: depths and countersinks from its plane, wherever it
      // sits in the body — a boss's top inside a shell), are kept so a later depth edit drills in from that face. A
      // counterbore is a second, wider hole to its depth on the same centre.
      const at = { center: [Number(v.x), Number(v.y)] as [number, number], ...(axis === 'z' ? {} : { axis }), ...(side === 'min' ? { side } : {}), face: picked.name.split('+')[0] };
      if (v.type === 'blind-drill') {
        if (axis !== 'z' || side !== 'max') throw refusal('VALUE', 'Select a flat +Z top face.');
        if (v.pat !== undefined && v.pat !== 'one') throw refusal('VALUE', 'A blind drill point supports one hole.');
        const pointAngle = v.pointAngle === undefined ? 118 : Number(v.pointAngle);
        if (!Number.isFinite(pointAngle) || pointAngle < 60 || pointAngle > 170) {
          throw refusal('VALUE', 'Drill point angle must be between 60° and 170°.');
        }
        const drillDoc = withNode(ctx.doc, { kind: 'blind-drill-hole', parent: refOf(body), center: at.center, radius: Number(v.d) / 2, depth: Number(v.drillDepth), face: at.face, ...(pointAngle !== 118 ? { pointAngle } : {}) });
        return verifyHole(drillDoc, drillDoc.nodes.length - 1);
      }
      if (v.type === 'counterbore' && !(Number(v.cd) > Number(v.d))) throw refusal('HOLE_SIZE', 'The counterbore must be wider than the hole.');
      if (v.type === 'countersink' && !(Number(v.csd) > Number(v.d))) throw refusal('HOLE_SIZE', 'The countersink must be wider than the hole.');
      const csa = v.csa === undefined ? 90 : Number(v.csa);
      if (v.type === 'countersink' && !(Number.isFinite(csa) && csa > 0 && csa < 180)) throw refusal('HOLE_SIZE', 'The countersink angle must be strictly between 0° and 180°.');
      const cskDepth = v.type === 'countersink' ? (Number(v.csd) - Number(v.d)) / (2 * Math.tan((csa * Math.PI) / 360)) : 0;
      if (v.type === 'tapped' && !fastenerSizesOf(ctx.doc)[String(v.thread)]) throw coded('FASTENER_SIZE_ROW', noSizeRow(String(v.thread)));
      const tapped = v.type === 'tapped' && fastenerSizesOf(ctx.doc)[String(v.thread)], blind = v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind');
      if (v.type === 'counterbore' && blind && !(Number(v.depth) > Number(v.ch))) throw refusal('HOLE_SIZE', 'The hole depth must be greater than the counterbore depth.');
      if (v.type === 'countersink' && blind && !(Number(v.depth) > cskDepth)) throw refusal('HOLE_SIZE', `The hole depth must be greater than the ${csa}° countersink depth.`);
      // Copies on the face: a row or a bolt circle (each a hole of the kernel's, one step in the history).
      const count = Number(v.pn);
      if (v.pat !== 'one' && v.pat !== undefined && !(Number.isInteger(count) && count >= 2 && count <= 64)) throw refusal('HOLE_PATTERN', 'Count must be a whole number from 2 to 64. Choose One hole for a single hole.');
      const pattern: HolePattern | undefined = v.pat === 'row' ? { count, step: [Number(v.pa), Number(v.pb)] } : v.pat === 'circle' ? { count, about: [Number(v.qa), Number(v.qb)] } : undefined;
      const rowProblem = pattern && 'step' in pattern && holeRowSpacingProblem(pattern.step, Number(v.d));
      if (rowProblem) throw refusal('HOLE_PATTERN', rowProblem);
      const circleProblem = pattern && 'about' in pattern && holeCircleCentreProblem([Number(v.x), Number(v.y)], pattern.about);
      if (circleProblem) throw refusal('HOLE_PATTERN', circleProblem);
      const pat = pattern ? { pattern } : {};
      const doc = withNode(ctx.doc, { kind: 'hole', parent: refOf(body), radius: Number(v.d) / 2, ...at, ...(blind ? { depth: Number(v.depth) } : {}), ...(tapped ? { thread: `${v.thread}×${tapped.pitch}` } : {}), ...(v.type === 'countersink' ? { countersink: Number(v.csd), ...(csa !== 90 ? { countersinkAngle: csa } : {}) } : {}), ...pat });
      if (v.type === 'counterbore') {
        const cbDoc = withNode(doc, { kind: 'hole', parent: { node: doc.nodes.length - 1, side: 'solid' }, radius: Number(v.cd) / 2, depth: Number(v.ch), ...at, ...pat });
        return verifyHole(cbDoc, cbDoc.nodes.length - 1);
      }
      return verifyHole(doc, doc.nodes.length - 1);
    },
  },
  {
    id: 'draft', label: 'Draft', icon: 'cad-draft', hint: 'Taper the picked side faces for a pull along an axis (+Z unless you choose another): each turns about the body\'s end facing away from the pull (every side of an extrusion, pulled along +Z: its own draft)', group: 'modify', keywords: 'taper draft angle mould mold release pull',
    // (A face square to some pull axis or tilted plane normal can be drafted; +Z keeps the extrusion's own draft and legacy node.)
    available: ctx => {
      const d = draftOf(ctx, 'z', true, true);
      if (typeof d !== 'string') return ok;
      if (draftPulls.some(p => typeof draftOf(ctx, p, false, true) !== 'string')) return ok;
      const tilted = inferredTiltedPull(ctx);
      if (tilted !== undefined && typeof draftOf(ctx, tilted, false, true) !== 'string') return ok;
      return no(d);
    },
    fields: ctx => {
      const cardinal = draftPulls.some(p => typeof draftOf(ctx, p, false) !== 'string');
      return draftInputs(cardinal ? undefined : inferredTiltedPull(ctx));
    },
    defaults: ctx => {
      const cardinal = draftPulls.find(p => typeof draftOf(ctx, p, false) !== 'string');
      if (cardinal) return { sides: 'one', deg: 5, deg2: 5, pull: cardinal, neutralMode: 'auto' };
      const tilted = inferredTiltedPull(ctx);
      return { sides: 'one', deg: 5, deg2: 5, pull: tilted ? encodeDraftPullVector(tilted) : 'z', neutralMode: 'auto' };
    },
    derive: (ctx, values, changed) => draftNeutralDefault(values, changed, pull => selectedDraftEnd(ctx, pull), pull => selectedDraftMid(ctx, pull)),
    steps: (ctx, v) => {
      const pull = decodeDraftPullValue(v.pull) ?? 'z';
      const twoSided = (v.sides ?? 'one') !== 'one';
      const d = draftOf(ctx, pull, pull === 'z' && v.neutralMode !== 'fixed' && !twoSided);
      if (typeof d === 'string') return [{ label: 'Faces', text: d, done: false }];
      if (d.extrude !== null && !twoSided) return [{ label: 'Faces', text: "Every side of the extrusion", done: true }];
      return [{ label: 'Faces', text: d.faces.join(', '), done: true }, draftNeutralStep(v, axis => selectedDraftEnd(ctx, axis))];
    },
    handles: (ctx, v) => {
      const pull = decodeDraftPullValue(v.pull) ?? 'z', twoSided = (v.sides ?? 'one') !== 'one';
      const d = draftOf(ctx, pull, pull === 'z' && v.neutralMode !== 'fixed' && !twoSided);
      if (typeof d === 'string') return [];
      const pick = ctx.selection.faces[0], face = pick ? d.body.mesh.faces[pick.face] : undefined;
      if (!face) return [];
      const at: [number, number, number] = [face.centroid[0], face.centroid[1], face.centroid[2]];
      const n = face.normal ?? [1, 0, 0];
      return [{ key: 'deg', at, dir: [n[0], n[1], n[2]], scale: 0.5, step: 1, min: -45, max: 45, unit: '°' }];
    },
    build: (ctx, v) => {
      const pull = decodeDraftPullValue(v.pull) ?? 'z', neutral = draftNeutral(v), angle2 = draftAngle2(v);
      const pullValue: string = typeof pull === 'string' ? pull : encodeDraftPullVector(pull);
      return buildDraft(ctx, {
        deg: v.deg,
        ...(angle2 !== undefined ? { angle2 } : {}),
        ...(pull !== 'z' ? { pull: pullValue } : {}),
        ...(neutral !== undefined ? { neutral } : {}),
      });
    },
  },
  {
    id: 'face-fillet', label: 'Face fillet', icon: 'cad-face-fillet', hint: 'Round between two picked faces that need not touch — two flat ones, a flat one and a round one across or along its axis (a boss on a plate, a rim, a hole\'s edge, a tube on a plate), two parallel round ones, cones, spheres and tori about one axis (a tapered boss, a countersink, a ball on a stem, a dome, a bead), or round faces at an angle (a pipe tee, a tilted pin or hole, by the rolling ball): a chamfer, step or groove between them is replaced by one round tangent to both (at each corner they make)', group: 'modify', keywords: 'face fillet blend round corner between faces',
    available: ctx => { const d = faceFilletOf(ctx); return typeof d === 'string' ? no(d) : ok; },
    fields: () => FACE_FILLET_FIELDS,
    defaults: () => FACE_FILLET_DEFAULTS,
    handles: (ctx, v) => {
      const d = faceFilletOf(ctx); if (typeof d === 'string') return [];
      const [p0, p1] = ctx.selection.faces;
      const f0 = d.body.mesh.faces[p0.face], f1 = d.body.mesh.faces[p1.face];
      if (!f0 || !f1) return [];
      const mid: V3 = [
        (f0.centroid[0] + f1.centroid[0]) / 2,
        (f0.centroid[1] + f1.centroid[1]) / 2,
        (f0.centroid[2] + f1.centroid[2]) / 2,
      ];
      const nx = f0.normal[0] + f1.normal[0], ny = f0.normal[1] + f1.normal[1], nz = f0.normal[2] + f1.normal[2];
      const nLen = Math.hypot(nx, ny, nz);
      const dir: V3 = nLen > 1e-4 ? [nx / nLen, ny / nLen, nz / nLen] : [0, 0, 1];
      const r = Math.max(0.1, Number(v.r) || 2);
      return [{ key: 'r', at: [mid[0] + dir[0] * r, mid[1] + dir[1] * r, mid[2] + dir[2] * r], dir, min: 0.1, step: 0.5 }];
    },
    steps: ctx => { const d = faceFilletOf(ctx); return typeof d === 'string' ? [{ label: 'Faces', text: d, done: false }] : [{ label: 'Faces', text: `${d.faces[0]} and ${d.faces[1]}: the round tangent to both, filled at an inside corner, cut at an outside one`, done: true }]; },
    build: buildFaceFillet,
  },
  {
    id: 'face-thread', label: 'Thread', icon: 'cad-thread', hint: 'Cut a modelled ISO metric thread (right or left hand) on a picked round face: a shaft at its diameter, a hole (its tap drill) at the nominal size, 0.04 mm clear of a bolt like a modelled nut; a relief groove where a shaft\'s thread stops at a shoulder', group: 'modify', keywords: 'thread screw tap tapped helix modelled real external internal',
    available: ctx => { const t = threadFaceOf(ctx); return typeof t === 'string' ? no(t) : ok; },
    fields: ctx => {
      const t = threadFaceOf(ctx);
      return typeof t !== 'string' && t.external ? FACE_THREAD_EXTERNAL_FIELDS : FACE_THREAD_INTERNAL_FIELDS;
    },
    defaults: ctx => {
      const t = threadFaceOf(ctx); if (typeof t === 'string') return FACE_THREAD_FALLBACK_DEFAULTS;
      // The person's size row when one fits; else a 1 mm pitch, and a hole's nominal its drill plus a pitch (d − P ≈ the tap drill).
      const s = threadSizeOf(ctx, t), pitch = s?.pitch ?? 1;
      return { pitch, d: t.external ? 2 * t.radius : s?.d ?? +(2 * t.radius + pitch).toFixed(3), len: 0, end: '+', relief: pitch, hand: 'right', flankAngle: 60, startOffset: 0, toleranceClass: '', ...(t.external ? {} : { clear: THREAD_CLEARANCE }) };
    },
    handles: (ctx, v) => {
      const t = threadFaceOf(ctx); if (typeof t === 'string') return [];
      const pick = ctx.selection.faces[0];
      const ax = roundFaceAxis(t.body.mesh, pick.face);
      if (!ax) return [];
      const m = t.body.mesh, P = m.positions;
      let tMin = Infinity, tMax = -Infinity;
      for (let i = 0; i < m.faceOfVertex.length; i++) {
        if (m.faceOfVertex[i] !== pick.face) continue;
        const s = (P[3 * i] - ax.point[0]) * ax.dir[0] + (P[3 * i + 1] - ax.point[1]) * ax.dir[1] + (P[3 * i + 2] - ax.point[2]) * ax.dir[2];
        if (s < tMin) tMin = s;
        if (s > tMax) tMax = s;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
      const fromPlus = v.end !== '-';
      const rawLen = Number(v.len ?? 0);
      const faceSpan = Math.max(0, tMax - tMin);
      const shownLen = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(rawLen, faceSpan) : faceSpan;
      const sAt = fromPlus ? tMax - shownLen : tMin + shownLen;
      const dir: V3 = fromPlus ? [-ax.dir[0], -ax.dir[1], -ax.dir[2]] : [ax.dir[0], ax.dir[1], ax.dir[2]];
      const ref: V3 = Math.abs(ax.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = ref[1] * ax.dir[2] - ref[2] * ax.dir[1];
      const ry = ref[2] * ax.dir[0] - ref[0] * ax.dir[2];
      const rz = ref[0] * ax.dir[1] - ref[1] * ax.dir[0];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const at: V3 = [
        ax.point[0] + ax.dir[0] * sAt + (rx / rLen) * t.radius,
        ax.point[1] + ax.dir[1] * sAt + (ry / rLen) * t.radius,
        ax.point[2] + ax.dir[2] * sAt + (rz / rLen) * t.radius,
      ];
      return [{ key: 'len', at, dir, min: 0, max: faceSpan > 0 ? r1(faceSpan) : undefined, step: 0.5 }];
    },
    steps: (ctx, v) => { const t = threadFaceOf(ctx); if (typeof t === 'string') return [{ label: 'Face', text: t, done: false }];
      const d = t.external ? 2 * t.radius : Number(v.d), s = threadSizeOf(ctx, t);
      return [{ label: 'Face', text: `${t.external ? 'a shaft' : 'a hole'} Ø${+(2 * t.radius).toFixed(3)}`, done: true },
        { label: 'Thread', text: `M${+d.toFixed(3)}×${v.pitch} ${v.hand === 'left' ? 'left' : 'right'}-hand, ${t.external ? 'external' : `internal, ${v.clear ?? THREAD_CLEARANCE} mm clear of a bolt`}, modelled: ISO 68-1 basic profile as helical B-spline faces${s && Math.abs(s.pitch - Number(v.pitch)) > 1e-9 ? ` (the size row says ×${s.pitch})` : !s ? ' (no size row: the pitch is yours)' : ''}`, done: true }]; },
    build: buildFaceThread,
  },
  {
    id: 'face-dome',
    label: 'Dome',
    icon: 'cad-dome',
    hint: 'Raise a smooth elliptical or spherical dome (or cut a concave dish) on a picked planar face with optional rim inset',
    group: 'modify',
    keywords: 'dome dish pillow cap crown convex concave spherical elliptical face',
    available: ctx => { const d = domeFaceOf(ctx); return typeof d === 'string' ? no(d) : ok; },
    fields: () => FACE_DOME_FIELDS,
    defaults: () => FACE_DOME_DEFAULTS,
    handles: (ctx, v) => {
      const d = domeFaceOf(ctx);
      if (typeof d === 'string') return [];
      const sign = v.direction === 'concave' ? -1 : 1;
      const h = Math.max(0.2, Number(v.height) || 5);
      const dir: V3 = [d.normal[0] * sign, d.normal[1] * sign, d.normal[2] * sign];
      const at: V3 = [
        d.centroid[0] + dir[0] * h,
        d.centroid[1] + dir[1] * h,
        d.centroid[2] + dir[2] * h,
      ];
      return [{
        key: 'height',
        at,
        dir,
        min: 0.2,
        step: 0.5,
        flipOnZero: { key: 'direction', normal: 'convex', flipped: 'concave', minAbs: 0.5 },
      }];
    },
    steps: (ctx, v) => {
      const d = domeFaceOf(ctx);
      if (typeof d === 'string') return [{ label: 'Face', text: d, done: false }];
      const dirLabel = v.direction === 'concave' ? 'concave dish' : 'convex dome';
      const shapeLabel = v.shape === 'spherical' ? 'spherical' : 'elliptical';
      const insetVal = Number(v.inset ?? 0);
      return [
        { label: 'Face', text: `${d.face} (planar face)`, done: true },
        { label: 'Dome', text: `${shapeLabel} ${dirLabel}, height ${v.height} mm${insetVal > 0 ? `, rim inset ${insetVal} mm` : ''}`, done: true },
      ];
    },
    build: buildFaceDome,
  },
  {
    id: 'crush-rib', label: 'Crush rib', icon: 'cad-crush-rib',
    hint: 'Add 3–12 equally spaced press-fit retention crush ribs (with entry lead-in ramps) inside a picked cylindrical bore',
    group: 'modify', keywords: 'crush rib plastic press fit bore boss pin bearing retention interference mold',
    available: ctx => { const t = crushRibFaceOf(ctx); return typeof t === 'string' ? no(t) : ok; },
    fields: () => CRUSH_RIB_FIELDS,
    defaults: () => ({ ...CRUSH_RIB_DEFAULTS }),
    handles: (ctx, v) => {
      const t = crushRibFaceOf(ctx); if (typeof t === 'string') return [];
      const pick = ctx.selection.faces[0];
      const ax = roundFaceAxis(t.body.mesh, pick.face);
      if (!ax) return [];
      const m = t.body.mesh, P = m.positions;
      let tMin = Infinity, tMax = -Infinity;
      for (let i = 0; i < m.faceOfVertex.length; i++) {
        if (m.faceOfVertex[i] !== pick.face) continue;
        const s = (P[3 * i] - ax.point[0]) * ax.dir[0] + (P[3 * i + 1] - ax.point[1]) * ax.dir[1] + (P[3 * i + 2] - ax.point[2]) * ax.dir[2];
        if (s < tMin) tMin = s;
        if (s > tMax) tMax = s;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
      const fromPlus = v.end !== '-';
      const faceSpan = Math.max(0, tMax - tMin);
      const rawLen = Number(v.len ?? 0);
      const startOff = Math.max(0, Number(v.startOffset ?? 0.5));
      const shownLen = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(rawLen, Math.max(0, faceSpan - startOff)) : Math.max(0, faceSpan - startOff);
      const sAt = fromPlus ? tMax - startOff - shownLen : tMin + startOff + shownLen;
      const dir: V3 = fromPlus ? [-ax.dir[0], -ax.dir[1], -ax.dir[2]] : [ax.dir[0], ax.dir[1], ax.dir[2]];
      const ref: V3 = Math.abs(ax.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = ref[1] * ax.dir[2] - ref[2] * ax.dir[1];
      const ry = ref[2] * ax.dir[0] - ref[0] * ax.dir[2];
      const rz = ref[0] * ax.dir[1] - ref[1] * ax.dir[0];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const er: V3 = [rx / rLen, ry / rLen, rz / rLen];
      const h = Number(v.height ?? 0.5);
      const midS = (tMin + tMax) * 0.5;
      const atLen: V3 = [
        ax.point[0] + ax.dir[0] * sAt + er[0] * (t.radius - h),
        ax.point[1] + ax.dir[1] * sAt + er[1] * (t.radius - h),
        ax.point[2] + ax.dir[2] * sAt + er[2] * (t.radius - h),
      ];
      const atH: V3 = [
        ax.point[0] + ax.dir[0] * midS + er[0] * (t.radius - h),
        ax.point[1] + ax.dir[1] * midS + er[1] * (t.radius - h),
        ax.point[2] + ax.dir[2] * midS + er[2] * (t.radius - h),
      ];
      return [
        { key: 'height', at: atH, dir: [-er[0], -er[1], -er[2]], min: 0.1, max: r1(t.radius * 0.45), step: 0.1 },
        { key: 'len', at: atLen, dir, min: 0, max: faceSpan > 0 ? r1(faceSpan) : undefined, step: 0.5 },
      ];
    },
    steps: (ctx, v) => {
      const t = crushRibFaceOf(ctx);
      if (typeof t === 'string') return [{ label: 'Bore', text: t, done: false }];
      const h = Number(v.height ?? 0.5);
      const effId = Math.max(0, 2 * (t.radius - h));
      return [
        { label: 'Bore', text: `Internal bore Ø${+(2 * t.radius).toFixed(2)} mm`, done: true },
        { label: 'Crush ribs', text: `${v.count ?? 3} × ${v.profile === 'flat' ? 'flat' : 'pointed'} · effective pin Ø${+effId.toFixed(2)} mm`, done: true },
      ];
    },
    build: buildCrushRib,
  },
  {
    id: 'face-knurl', label: 'Knurl', icon: 'cad-knurl',
    hint: 'Machine a DIN 82 diamond, straight, or diagonal helical knurling pattern on a picked external cylindrical face',
    group: 'modify', keywords: 'knurl knurling diamond straight diagonal grip texture knob thumbscrew din 82',
    available: ctx => { const t = knurlFaceOf(ctx); return typeof t === 'string' ? no(t) : ok; },
    fields: () => FACE_KNURL_FIELDS,
    defaults: () => ({ ...FACE_KNURL_DEFAULTS }),
    handles: (ctx, v) => {
      const t = knurlFaceOf(ctx); if (typeof t === 'string') return [];
      const pick = ctx.selection.faces[0];
      const ax = roundFaceAxis(t.body.mesh, pick.face);
      if (!ax) return [];
      const m = t.body.mesh, P = m.positions;
      let tMin = Infinity, tMax = -Infinity;
      for (let i = 0; i < m.faceOfVertex.length; i++) {
        if (m.faceOfVertex[i] !== pick.face) continue;
        const s = (P[3 * i] - ax.point[0]) * ax.dir[0] + (P[3 * i + 1] - ax.point[1]) * ax.dir[1] + (P[3 * i + 2] - ax.point[2]) * ax.dir[2];
        if (s < tMin) tMin = s;
        if (s > tMax) tMax = s;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
      const fromPlus = v.end !== '-';
      const faceSpan = Math.max(0, tMax - tMin);
      const rawLen = Number(v.len ?? 0);
      const startOff = Math.max(0, Number(v.startOffset ?? 1));
      const shownLen = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(rawLen, Math.max(0, faceSpan - startOff)) : Math.max(0, faceSpan - 2 * startOff);
      const sAt = fromPlus ? tMax - startOff - shownLen : tMin + startOff + shownLen;
      const dir: V3 = fromPlus ? [-ax.dir[0], -ax.dir[1], -ax.dir[2]] : [ax.dir[0], ax.dir[1], ax.dir[2]];
      const ref: V3 = Math.abs(ax.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = ref[1] * ax.dir[2] - ref[2] * ax.dir[1];
      const ry = ref[2] * ax.dir[0] - ref[0] * ax.dir[2];
      const rz = ref[0] * ax.dir[1] - ref[1] * ax.dir[0];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const at: V3 = [
        ax.point[0] + ax.dir[0] * sAt + (rx / rLen) * t.radius,
        ax.point[1] + ax.dir[1] * sAt + (ry / rLen) * t.radius,
        ax.point[2] + ax.dir[2] * sAt + (rz / rLen) * t.radius,
      ];
      return [{ key: 'len', at, dir, min: 0, max: faceSpan > 0 ? r1(faceSpan) : undefined, step: 0.5 }];
    },
    steps: (ctx, v) => {
      const t = knurlFaceOf(ctx);
      if (typeof t === 'string') return [{ label: 'Face', text: t, done: false }];
      return [
        { label: 'Face', text: `External cylinder Ø${+(2 * t.radius).toFixed(2)} mm`, done: true },
        { label: 'Knurl', text: `${String(v.pattern ?? 'diamond')} · ${v.count ?? 24} teeth · ${v.depth ?? 0.6} mm (${v.mode === 'cut' ? 'cut' : 'raised'})`, done: true },
      ];
    },
    build: buildFaceKnurl,
  },
  {
    id: 'full-round', label: 'Full round', icon: 'cad-full-round', hint: 'Round the picked flat top of a rib or wall side to side: one half cylinder, its radius half the width', group: 'modify', keywords: 'face fillet round top rib',
    available: ctx => { const d = fullRoundOf(ctx); return typeof d === 'string' ? no(d) : ok; },
    fields: () => FULL_ROUND_FIELDS,
    defaults: () => FULL_ROUND_DEFAULTS,
    steps: ctx => { const d = fullRoundOf(ctx); return typeof d === 'string' ? [{ label: 'Faces', text: d, done: false }] : [{ label: 'Faces', text: `${d.faces.length} top face${d.faces.length === 1 ? '' : 's'}, each rounded across its width`, done: true }]; },
    build: buildFullRound,
  },
  {
    id: 'chamfer', label: 'Chamfer', icon: 'cad-chamfer', hint: 'Bevel the picked edges — equal 45°, two distances, or distance & angle (a picked face: all its edges)', shortcut: 'C', group: 'modify', keywords: 'bevel edge chamfer asymmetric distance angle',
    available: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return NO_CHAMFER_EDGES;
      if (sel.body.topology?.kind === 'sheet') return NO_CHAMFER_SHEET;
      const why = ellipseSideRefusal(ctx, sel.edges); return why ? no(why) : ok;
    },
    fields: (_ctx, values) => (values?.profile === 'two-distance' ? CHAMFER_TWO_DIST_FIELDS : CHAMFER_EQUAL_FIELDS),
    defaults: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return CHAMFER_DEFAULTS;
      const t = thinWallThicknessOf(ctx.doc, refOf(sel.body));
      const d = sel.fromBody
        ? clampBodyWideEdgeSize(Number(CHAMFER_DEFAULTS.distance), sel.edges, t)
        : clampThinWallEdgeSize(Number(CHAMFER_DEFAULTS.distance), t);
      if (d === Number(CHAMFER_DEFAULTS.distance)) return CHAMFER_DEFAULTS;
      const rawD2 = t !== null ? Math.round(t * 0.45 * 10) / 10 : d;
      const d2 = t !== null
        ? Math.min(Number(CHAMFER_DEFAULTS.distance2), rawD2 >= d && 2 * rawD2 < t ? rawD2 : d)
        : Math.min(Number(CHAMFER_DEFAULTS.distance2), d);
      return { ...CHAMFER_DEFAULTS, distance: d, distance2: d2 };
    },
    steps: edgeSteps,
    handles: (ctx, v) => edgeHandle(ctx, 'distance', Number(v.distance), 'chamfer'),
    build: (ctx, v) => {
      const { body, edges } = edgesOfOneBody(ctx)!, why = ellipseSideRefusal(ctx, edges);
      if (body.topology?.kind === 'sheet') throw refusal('VALUE', 'Select edges on a solid body: open surfaces cannot be chamfered (use Thicken first).');
      if (why) throw refusal('VALUE', why);
      const profile = v.profile === 'two-distance' || v.profile === 'distance-angle' ? v.profile : 'equal';
      const distance = Number(v.distance);
      if (!(Number.isFinite(distance) && distance > 0)) throw refusal('VALUE', 'Chamfer distance must be greater than 0 mm.');
      const overflow = v.overflow === 'auto' ? ({ overflow: 'auto' as const }) : {};
      if (profile === 'two-distance') {
        const distance2 = Number(v.distance2);
        if (!(Number.isFinite(distance2) && distance2 > 0)) throw refusal('VALUE', 'Chamfer distance 2 must be greater than 0 mm.');
        return withNode(ctx.doc, { kind: 'chamfer', parent: refOf(body), edges: edges.flatMap(e => e.names), distance, distance2, ...(v.flip === 'yes' ? { flip: true } : {}), ...overflow });
      }
      if (profile === 'distance-angle') {
        const angle = Number(v.angle);
        if (!(Number.isFinite(angle) && angle > 0 && angle < 90)) throw refusal('VALUE', 'Chamfer angle must be strictly between 0° and 90°.');
        return withNode(ctx.doc, { kind: 'chamfer', parent: refOf(body), edges: edges.flatMap(e => e.names), distance, angle, ...(v.flip === 'yes' ? { flip: true } : {}), ...overflow });
      }
      return withNode(ctx.doc, { kind: 'chamfer', parent: refOf(body), edges: edges.flatMap(e => e.names), distance, ...overflow });
    },
  },
  {
    id: 'fillet', label: 'Fillet', icon: 'cad-fillet', hint: 'Round the picked edges (a picked face: all its edges)', shortcut: 'Shift F', group: 'modify', keywords: 'round edge blend',
    available: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return NO_FILLET_EDGES;
      if (sel.body.topology?.kind === 'sheet') return NO_FILLET_SHEET;
      const why = ellipseSideRefusal(ctx, sel.edges); return why ? no(why) : ok;
    },
    fields: (ctx, values) => {
      const picked = ctx.selection.edges[0];
      const edge = picked && ctx.bodies[picked.body]?.mesh.edges[picked.edge];
      const supportsStation = ctx.selection.edges.length === 1 && (edge?.nativeLine || edge?.nativeFinishLine);
      const hasInterior = (v: Values) => v.stationMode === 'interior' || v.stationMode === 'two-interior';
      if (!supportsStation && !(values && hasInterior(values))) return FILLET_SIMPLE_FIELDS;
      const two = values?.stationMode === 'two-interior';
      return [
        FILLET_SIMPLE_FIELDS[0],
        FILLET_SIMPLE_FIELDS[1],
        { key: 'stationMode', label: 'Radius controls', kind: 'choice' as const,
          options: FILLET_STATION_MODE_OPTIONS,
          when: (v: Values) => !!supportsStation || hasInterior(v) },
        { key: 'stationAt', label: two ? 'Interior 1 position (%)' : 'Interior position (%)', kind: 'number' as const, min: 0, max: 100,
          when: hasInterior },
        { key: 'stationRadius', label: two ? 'Interior 1 radius' : 'Interior radius', kind: 'mm' as const, min: 0.1,
          when: hasInterior },
        { key: 'station2At', label: 'Interior 2 position (%)', kind: 'number' as const, min: 0, max: 100,
          when: (v: Values) => v.stationMode === 'two-interior' },
        { key: 'station2Radius', label: 'Interior 2 radius', kind: 'mm' as const, min: 0.1,
          when: (v: Values) => v.stationMode === 'two-interior' },
        ...FILLET_TAIL_FIELDS,
      ];
    },
    defaults: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return FILLET_DEFAULTS;
      const t = thinWallThicknessOf(ctx.doc, refOf(sel.body));
      const r = sel.fromBody
        ? clampBodyWideEdgeSize(Number(FILLET_DEFAULTS.radius), sel.edges, t)
        : clampThinWallEdgeSize(Number(FILLET_DEFAULTS.radius), t);
      if (r === Number(FILLET_DEFAULTS.radius)) return FILLET_DEFAULTS;
      return { ...FILLET_DEFAULTS, radius: r, stationRadius: r, station2Radius: r };
    },
    steps: edgeSteps,
    handles: (ctx, v) => edgeHandle(ctx, 'radius', Number(v.radius), 'fillet',
      Number(v.endRadius ?? 0) === 0 && (!v.stationMode || v.stationMode === 'ends') && (!v.shape || v.shape === 'circular')),
    build: (ctx, v) => {
      const { body, edges } = edgesOfOneBody(ctx)!, why = ellipseSideRefusal(ctx, edges);
      if (body.topology?.kind === 'sheet') throw refusal('VALUE', 'Select edges on a solid body: open surfaces cannot be filleted (use Thicken first).');
      if (why) throw refusal('VALUE', why);
      const r = Number(v.radius), endRadius = Number(v.endRadius ?? 0), r1 = endRadius || 0, names = edges.flatMap(e => e.names);
      if (!Number.isFinite(endRadius) || endRadius < 0)
        throw refusal('VALUE', 'Set an end radius of 0 or greater. Use 0 for the same radius.');
      const section = sectionOf(v), shaped = section ? { section } : {};
      const keepTopEdge = (v as Record<string, unknown>).keepTopEdge === true || v.keepTopEdge === 'yes';
      const rollOver = (v as Record<string, unknown>).rollOver === true || v.rollOver === 'yes';
      const overflow = v.overflow === 'auto' ? 'auto' as const : undefined;
      const cliff = { ...(keepTopEdge ? { keepTopEdge: true } : {}), ...(rollOver ? { rollOver: true } : {}), ...(overflow ? { overflow } : {}) };
      if (v.stationMode === 'interior' || v.stationMode === 'two-interior') {
        const [edge] = edges;
        if (ctx.selection.edges.length !== 1 || edges.length !== 1 || names.length !== 1 || !(edge.nativeLine || edge.nativeFinishLine))
          throw refusal('FILLET_CHAIN', 'An interior radius needs one original straight edge.');
        const controls = [{ fraction: Number(v.stationAt) / 100, radius: Number(v.stationRadius) }];
        if (v.stationMode === 'two-interior')
          controls.push({ fraction: Number(v.station2At) / 100, radius: Number(v.station2Radius) });
        if (controls.some(({ fraction }) => !(fraction > 1e-9 && fraction < 1 - 1e-9)))
          throw refusal('VALUE', 'Set each interior position above 0% and below 100%.');
        if (controls.length === 2 && controls[1].fraction - controls[0].fraction <= 1e-9)
          throw refusal('VALUE', 'Set interior position 2 after interior position 1.');
        if (controls.some(({ radius }) => !(Number.isFinite(radius) && radius > 0)) || !Number.isFinite(endRadius) || endRadius < 0)
          throw refusal('VALUE', 'Set positive interior radii and a nonnegative end radius.');
        const a: V3 = [...edge.a], b: V3 = [...edge.b];
        const stations = controls.map(control => ({ ...control, at: a.map((x, i) => x + (b[i] - x) * control.fraction) as V3 }));
        return withNode(ctx.doc, { kind: 'fillet', parent: refOf(body), edges: names, radius: r, radii: [
          { at: a, radius: r, atEnd: true }, ...stations, { at: b, radius: r1 || r, atEnd: true },
        ], ...shaped, ...cliff });
      }
      // (An end radius: the radius varies along the picked chain from its start to its end, R10.5, D100.)
      if (r1 > 0) {
        const ends = chainEnds(edges);
        if (!ends) throw refusal('FILLET_CHAIN', 'A varying radius needs the picked edges to form one open chain: its two ends take the two radii.');
        return withNode(ctx.doc, { kind: 'fillet', parent: refOf(body), edges: names, radius: r, radii: [{ at: ends[0], radius: r, atEnd: true }, { at: ends[1], radius: r1, atEnd: true }], ...shaped, ...cliff });
      }
      return withNode(ctx.doc, { kind: 'fillet', parent: refOf(body), edges: names, radius: r, ...shaped, ...cliff });
    },
  },
  // (R9, D85: a mesh body simplified; its faces keep their regions and names, its report in the body's notes.)
  {
    id: 'decimate', label: 'Simplify mesh', icon: 'cad-decimate', hint: 'Fewer triangles on a mesh body (an STL, a scan): target a keep percentage or exact triangle count while keeping region boundaries and open edges', group: 'modify', keywords: 'decimate reduce simplify triangles polygons lod mesh scan stl qem',
    available: ctx => { const b = selectedBodies(ctx.selection); return b.length === 1 && ctx.bodies[b[0]]?.family === 'faceted' ? ok : NO_MESH_BODY; },
    fields: () => DECIMATE_FIELDS,
    defaults: ctx => {
      const b = selectedBodies(ctx.selection);
      const tris = b.length === 1 && ctx.bodies[b[0]] ? Math.floor(ctx.bodies[b[0]].mesh.indices.length / 3) : 400;
      return { target: 'ratio', keep: 25, triangles: Math.max(4, Math.round(tris * 0.25)), maxError: 0, crease: 0 };
    },
    build: (ctx, v) => {
      const body = ctx.bodies[selectedBodies(ctx.selection)[0]], maxError = Number(v.maxError), crease = Number(v.crease);
      if (v.target === 'triangles') {
        const triangles = Math.round(Number(v.triangles));
        if (!(Number.isFinite(triangles) && triangles >= 4)) throw refusal('DECIMATE_KEEP', 'Target triangle count must be at least 4.');
        return withNode(ctx.doc, { kind: 'decimate', parent: refOf(body), triangles, ...(maxError > 0 ? { maxError } : {}), ...(crease > 0 ? { featureAngle: crease } : {}) });
      }
      const keep = Math.round(Number(v.keep));
      if (!(keep >= 1 && keep <= 99)) throw refusal('DECIMATE_KEEP', 'Keep between 1 and 99% of the triangles.');
      return withNode(ctx.doc, { kind: 'decimate', parent: refOf(body), ratio: keep / 100, ...(maxError > 0 ? { maxError } : {}), ...(crease > 0 ? { featureAngle: crease } : {}) });
    },
  },
  {
    id: 'convert-mesh-to-cad', label: 'Convert to B-Rep', icon: 'cad-solid', hint: 'Recognize planar, cylindrical, conical, and spherical faces from a mesh body into a watertight editable B-rep solid exportable to STEP', group: 'modify', keywords: 'convert mesh to cad brep stl reverse engineer analytic cylinder plane step',
    available: ctx => { const b = selectedBodies(ctx.selection); return b.length === 1 && ctx.bodies[b[0]]?.family === 'faceted' ? ok : NO_MESH_BODY; },
    fields: () => CONVERT_MESH_TO_CAD_FIELDS,
    defaults: () => CONVERT_MESH_TO_CAD_DEFAULTS,
    build: (ctx, v) => {
      const body = ctx.bodies[selectedBodies(ctx.selection)[0]];
      const planarAngle = Number(v.planarAngle);
      const smoothAngle = Number(v.smoothAngle);
      return withNode(ctx.doc, {
        kind: 'convert-mesh-to-cad',
        parent: refOf(body),
        ...(Number.isFinite(planarAngle) && planarAngle > 0 ? { planarAngle } : {}),
        ...(Number.isFinite(smoothAngle) && smoothAngle > 0 ? { smoothAngle } : {}),
        keepUnrecognizedFacets: v.keepUnrecognizedFacets !== 'planar',
      });
    },
  },
  {
    id: 'fit-mesh-section', label: 'Fit section curves', icon: 'cad-sketch', hint: 'Slice a mesh body with a plane and fit closed 2D lines, circular arcs, and circles ready for Extrude or Revolve', group: 'create', keywords: 'fit curves mesh section slice stl sketch profile extrude revolve',
    available: ctx => { const b = selectedBodies(ctx.selection); const body = ctx.bodies[b[0]]; return b.length === 1 && Boolean(body) && body.family !== 'point-cloud' ? ok : NO_SLICE_BODY; },
    fields: () => FIT_MESH_SECTION_FIELDS,
    defaults: ctx => {
      const b = ctx.bodies[selectedBodies(ctx.selection)[0]];
      const cz = b ? Math.round(((b.mesh.bounds.min[2] + b.mesh.bounds.max[2]) * 0.5) * 100) / 100 : 0;
      return { plane: 'xy', offset: cz };
    },
    build: (ctx, v) => {
      const body = ctx.bodies[selectedBodies(ctx.selection)[0]];
      const pl = v.plane === 'xz' || v.plane === 'yz' ? v.plane : 'xy';
      return withNode(ctx.doc, {
        kind: 'fit-mesh-section',
        target: refOf(body),
        plane: pl,
        offset: Number(v.offset) || 0,
      });
    },
  },
  shellCommand,
  // Sketch a profile beside the axis; finishing it offers the revolve (about the sketch's Y axis by default).
  // Sketch the bottom section; finishing it lofts it to a top section above.
  // Sketch a section; finishing it sweeps it along a run, a bend and a run.
  moveCommand,
  rotateCommand,
];
