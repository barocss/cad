// Sheet-metal, SubD, connector, and frame node lowering.
import { scale } from './vec3';
import { mirrorCage } from '@barocss/cad';
import type { CadPartFeature } from '@barocss/cad';
import { frameGeometry } from '../doc/graph';
import { type ModelNode } from '../doc/types';
import { shellCornerNodeProblem } from './shellCornerPolicy';
import { shellWallFieldsProblem } from './shellWalls';
import { keyClasses } from './fits';
import { refusal } from './refusal';
import { current, library, bearingRows, fitTables, fitFaces, ringRows, oringRows, connectorRows, params, partsNow, id, ref, sheetK, kernelSection, kernelOverride, expectOf, associationError, meshArrays, repaired, pressureAngleOf } from './partConversionState';

export function lowerSheetAndFrameFeature(node: ModelNode, index: number, at: { readonly id: string }): CadPartFeature | undefined {
  switch (node.kind) {
    case 'base-feature': return { ...at, kind: 'base-feature', ...(node.name ? { name: node.name } : {}), brep: node.brep, ...(node.units ? { units: node.units } : {}) };
    case 'mesh': return { ...at, kind: 'mesh', ...meshArrays(node.repair ? { blob: node.repair.result } : node), ...(node.repair ? repaired(node.repair) : {}), ...(node.representation ? { representation: node.representation } : {}), ...(node.open ? { open: true } : {}), ...((node.pieces !== undefined ? node.pieces > 1 : node.representation === 'facets') ? { each: true } : {}) };
    case 'thread': return { ...at, kind: 'thread', diameter: node.diameter, pitch: node.pitch, center: node.center, seat: node.seat, ...(node.length !== undefined ? { length: node.length } : {}), ...(node.hex ? { hex: node.hex } : {}), ...(node.form ? { form: node.form } : {}), ...(node.flankAngle !== undefined ? { flankAngle: node.flankAngle } : {}), ...(node.toleranceClass !== undefined ? { toleranceClass: node.toleranceClass } : {}), ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}) };
    case 'shell-corner': {
      const problem = shellCornerNodeProblem(node);
      if (problem) throw refusal('VALUE', problem);
      return { ...at, kind: 'shell', target: ref(node.parent), thickness: node.thickness, open: node.open,
        join: node.join,
        ...(node.floorThickness === undefined ? {} : { floorThickness: node.floorThickness }),
        ...(node.ceilingThickness === undefined ? {} : { ceilingThickness: node.ceilingThickness }), ...expectOf(node, node.open) };
    }
    case 'shell': return { ...at, kind: 'shell', target: ref(node.parent), thickness: node.thickness, open: node.open,
      ...(node.join === undefined ? {} : { join: node.join }),
      ...(node.floorThickness === undefined ? {} : { floorThickness: node.floorThickness }),
      ...(node.ceilingThickness === undefined ? {} : { ceilingThickness: node.ceilingThickness }), ...expectOf(node, node.open) };
    case 'shell-walls': {
      const problem = shellWallFieldsProblem(node);
      if (problem) throw refusal('VALUE', problem);
      if ('version' in node && node.version === 2) {
        return {
          ...at,
          kind: 'shell-walls',
          target: ref(node.parent),
          open: [...node.open],
          walls: { ...node.walls },
          ...(node.join === undefined ? {} : { join: node.join }),
          ...expectOf(node, [...node.open, ...Object.keys(node.walls)]),
        };
      }
      return { ...at, kind: 'shell-walls', target: ref(node.parent), opening: node.opening, walls: node.walls,
        ...(node.secondOpening === undefined ? {} : { secondOpening: node.secondOpening }),
        ...(node.thirdOpening === undefined ? {} : { thirdOpening: node.thirdOpening }),
        ...(node.fourthOpening === undefined ? {} : { fourthOpening: node.fourthOpening }),
        ...expectOf(node, [...[node.opening, node.secondOpening, node.thirdOpening, node.fourthOpening].filter((name): name is string => typeof name === 'string'),
          ...Object.keys(node.walls)]) };
    }
    case 'chamfer': return {
      ...at, kind: 'chamfer', target: ref(node.parent), edges: node.edges, distance: node.distance,
      ...(node.distance2 !== undefined ? { distance2: node.distance2 } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.flip ? { flip: true } : {}),
      ...(node.overflow ? { overflow: node.overflow } : {}),
      ...expectOf(node, node.edges),
    };
    case 'sheet-base': return { ...at, kind: 'sheet-base', sketch: id(node.sketch), thickness: node.thickness, bendRadius: node.bendRadius, ...sheetK(node), ...(node.reverse ? { reverse: true } : {}) };
    case 'sheet-corner-relief': return { ...at, kind: 'sheet-corner-relief', target: ref(node.parent), corner: node.edges[0], shape: node.shape, size: node.size };
    case 'sheet-flange': {
      const angle = node.angle ?? node.angleDegrees;
      return {
        ...at,
        kind: 'sheet-flange',
        target: ref(node.parent),
        edge: node.edges[0],
        length: node.length,
        ...(angle !== undefined ? { angle } : {}),
        ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
        ...(node.measure ? { measure: node.measure } : {}),
        ...(node.position ? { position: node.position } : {}),
        ...(node.offsets ? { offsets: node.offsets } : {}),
        ...(node.relief ? { relief: node.relief } : {}),
        ...(node.cornerOverlap !== undefined ? { cornerOverlap: node.cornerOverlap } : {}),
        ...(node.cornerGap !== undefined ? { cornerGap: node.cornerGap } : {}),
        ...(node.gap !== undefined ? { gap: node.gap } : {}),
        ...(node.overlapRatio !== undefined ? { overlapRatio: node.overlapRatio } : {}),
        ...(node.flip ? { flip: true } : {}),
      };
    }
    case 'sheet-hem': return {
      ...at,
      kind: 'sheet-hem',
      target: ref(node.parent),
      edge: node.edges[0],
      ...(node.hemType ? { hemType: node.hemType } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.gap !== undefined ? { gap: node.gap } : {}),
      ...(node.radius !== undefined ? { radius: node.radius } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.offsets ? { offsets: node.offsets } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'sheet-jog': return {
      ...at,
      kind: 'sheet-jog',
      target: ref(node.parent),
      edge: node.edges[0],
      ...(node.offset !== undefined ? { offset: node.offset } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
      ...(node.offsets ? { offsets: node.offsets } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'sheet-bend': return {
      ...at,
      kind: 'sheet-bend',
      target: ref(node.parent),
      edge: node.edges[0],
      ...(node.distance !== undefined ? { distance: node.distance } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
      ...(node.offsets ? { offsets: node.offsets } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'sheet-path-flange': {
      const angle = node.angle ?? node.angleDegrees;
      return {
        ...at,
        kind: 'sheet-path-flange',
        ...(node.parent ? { target: ref(node.parent) } : {}),
        ...(node.edges ? { edges: [...node.edges] } : {}),
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.segments ? { segments: structuredClone(node.segments) } : {}),
        ...(node.path ? { path: structuredClone(node.path) } : {}),
        ...(node.closed !== undefined ? { closed: node.closed } : {}),
        ...(node.plane ? { plane: structuredClone(node.plane) } : {}),
        ...(node.side ? { side: node.side } : {}),
        ...(node.direction ? { direction: node.direction } : {}),
        ...(node.width !== undefined ? { width: node.width } : {}),
        ...(node.height !== undefined ? { height: node.height } : {}),
        ...(node.length !== undefined ? { length: node.length } : {}),
        ...(angle !== undefined ? { angle } : {}),
        ...(node.thickness !== undefined ? { thickness: node.thickness } : {}),
        ...(node.bendRadius !== undefined ? { bendRadius: node.bendRadius } : {}),
        ...(node.kFactor !== undefined ? { kFactor: node.kFactor } : {}),
        ...(node.bendTable !== undefined ? { bendTable: structuredClone(node.bendTable) } : {}),
        ...(node.measure ? { measure: node.measure } : {}),
        ...(node.position ? { position: node.position } : {}),
      };
    }
    case 'sheet-bead': return {
      ...at,
      kind: 'sheet-bead',
      target: ref(node.parent),
      face: node.face,
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.segments ? { segments: structuredClone(node.segments) } : {}),
      ...(node.path ? { path: structuredClone(node.path) } : {}),
      ...(node.closed !== undefined ? { closed: node.closed } : {}),
      width: node.width,
      depth: node.depth,
      ...(node.draftAngle !== undefined ? { draftAngle: node.draftAngle } : {}),
      ...(node.filletRadius !== undefined ? { filletRadius: node.filletRadius } : {}),
      ...(node.endCondition ? { endCondition: node.endCondition } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-louver': return {
      ...at,
      kind: 'sheet-louver',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      length: node.length,
      width: node.width,
      height: node.height,
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-extruded-hole': return {
      ...at,
      kind: 'sheet-extruded-hole',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      innerDiameter: node.innerDiameter,
      height: node.height,
      ...(node.wallThickness !== undefined ? { wallThickness: node.wallThickness } : {}),
      ...(node.flare !== undefined ? { flare: node.flare } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-bridge-lance': return {
      ...at,
      kind: 'sheet-bridge-lance',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      length: node.length,
      width: node.width,
      height: node.height,
      ...(node.legAngle !== undefined ? { legAngle: node.legAngle } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-knockout': return {
      ...at,
      kind: 'sheet-knockout',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      diameter: structuredClone(node.diameter),
      ...(node.outerDiameter !== undefined ? { outerDiameter: structuredClone(node.outerDiameter) } : {}),
      ...(node.kerfWidth !== undefined ? { kerfWidth: structuredClone(node.kerfWidth) } : {}),
      ...(node.tabCount !== undefined ? { tabCount: node.tabCount } : {}),
      ...(node.tabWidth !== undefined ? { tabWidth: structuredClone(node.tabWidth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
    };
    case 'sheet-card-guide': return {
      ...at,
      kind: 'sheet-card-guide',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      ...(node.style !== undefined ? { style: node.style } : {}),
      length: structuredClone(node.length),
      slotWidth: structuredClone(node.slotWidth),
      railHeight: structuredClone(node.railHeight),
      ...(node.railWidth !== undefined ? { railWidth: structuredClone(node.railWidth) } : {}),
      ...(node.leadIn !== undefined ? { leadIn: structuredClone(node.leadIn) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
    };
    case 'sheet-half-shear': return {
      ...at,
      kind: 'sheet-half-shear',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      ...(node.shape !== undefined ? { shape: node.shape } : {}),
      diameter: structuredClone(node.diameter),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      depth: structuredClone(node.depth),
      ...(node.chamfer !== undefined ? { chamfer: structuredClone(node.chamfer) } : {}),
      ...(node.recess !== undefined ? { recess: node.recess } : {}),
      ...(node.direction !== undefined ? { direction: node.direction } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
    };
    case 'sheet-lance-tab': return {
      ...at,
      kind: 'sheet-lance-tab',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      length: structuredClone(node.length),
      width: structuredClone(node.width),
      ...(node.bendAngle !== undefined ? { bendAngle: node.bendAngle } : {}),
      ...(node.holeDiameter !== undefined ? { holeDiameter: structuredClone(node.holeDiameter) } : {}),
      ...(node.direction !== undefined ? { direction: node.direction } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
    };
    case 'sheet-flat-cut': {
      const center = structuredClone(node.center);
      const cut = node.shape === 'rectangle'
        ? {
            kind: 'rectangle' as const,
            center,
            width: structuredClone(node.width ?? 12),
            height: structuredClone(node.height ?? 8),
            ...(node.angleDeg !== undefined ? { angleDeg: node.angleDeg } : {}),
          }
        : node.shape === 'slot'
          ? {
              kind: 'slot' as const,
              center,
              length: structuredClone(node.length ?? 16),
              width: structuredClone(node.width ?? 8),
              ...(node.angleDeg !== undefined ? { angleDeg: node.angleDeg } : {}),
            }
          : {
              kind: 'circle' as const,
              center,
              radius: node.diameter === undefined
                ? 5
                : typeof node.diameter === 'number'
                  ? node.diameter / 2
                  : 'expr' in node.diameter
                    ? { expr: `(${node.diameter.expr}) / 2` }
                    : {
                        parameter: node.diameter.parameter,
                        scale: (node.diameter.scale ?? 1) / 2,
                        ...(node.diameter.offset !== undefined ? { offset: node.diameter.offset / 2 } : {}),
                      },
            };
      return {
        ...at,
        kind: 'sheet-flat-cut',
        target: ref(node.parent),
        cut,
        ...(node.fixedFace ? { fixedFace: node.fixedFace } : {}),
      };
    }
    case 'sheet-dimple': return {
      ...at,
      kind: 'sheet-dimple',
      target: ref(node.parent),
      face: node.face,
      center: structuredClone(node.center),
      ...(node.shape ? { shape: node.shape } : {}),
      size: node.size,
      ...(node.length !== undefined ? { length: node.length } : {}),
      depth: node.depth,
      ...(node.draftAngle !== undefined ? { draftAngle: node.draftAngle } : {}),
      ...(node.holeDiameter !== undefined ? { holeDiameter: node.holeDiameter } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
    };
    case 'sheet-convert': return {
      ...at,
      kind: 'sheet-convert',
      target: ref(node.parent),
      face: node.face,
      ...(node.thickness !== undefined ? { thickness: node.thickness } : {}),
      bendRadius: node.bendRadius,
      ...(node.bendTable ? { bendTable: structuredClone(node.bendTable) } : { kFactor: node.kFactor ?? 0.5 }),
    };
    case 'sheet-gusset': return {
      ...at,
      kind: 'sheet-gusset',
      target: ref(node.parent),
      face: node.face,
      width: node.width,
      leg1: node.leg1,
      ...(node.leg2 !== undefined ? { leg2: node.leg2 } : {}),
      ...(node.profile ? { profile: node.profile } : {}),
      ...(node.stamped !== undefined ? { stamped: node.stamped } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
      ...(node.offset !== undefined ? { offset: node.offset } : {}),
    };
    case 'sheet-lofted-flange': return {
      ...at,
      kind: 'sheet-lofted-flange',
      sketchA: id(node.sketchA),
      sketchB: id(node.sketchB),
      thickness: node.thickness,
      bendRadius: node.bendRadius,
      ...(node.bendTable ? { bendTable: structuredClone(node.bendTable) } : { kFactor: node.kFactor ?? 0.5 }),
      ...(node.forming ? { forming: node.forming } : {}),
      ...(node.facetsPerQuarter !== undefined ? { facetsPerQuarter: node.facetsPerQuarter } : {}),
      ...(node.side ? { side: node.side } : {}),
      ...(node.seamGap !== undefined ? { seamGap: node.seamGap } : {}),
    };
    case 'sheet-perforate': {
      const angle = node.angle ?? node.angleDegrees;
      return {
        ...at,
        kind: 'sheet-perforate',
        target: ref(node.parent),
        face: node.face,
        ...(node.boundarySketch !== undefined ? { boundarySketch: id(node.boundarySketch) } : {}),
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.profiles ? { profiles: structuredClone(node.profiles) } : {}),
        ...(node.plane ? { plane: structuredClone(node.plane) } : {}),
        pattern: node.pattern,
        holeSize: node.holeSize,
        ...(node.slotLength !== undefined ? { slotLength: node.slotLength } : {}),
        pitch: node.pitch,
        ...(node.pitchY !== undefined ? { pitchY: node.pitchY } : {}),
        ...(node.margin !== undefined ? { margin: node.margin } : {}),
        ...(node.bendMargin !== undefined ? { bendMargin: node.bendMargin } : {}),
        ...(angle !== undefined ? { angle } : {}),
      };
    }
    case 'tab-and-slot': return { ...at, kind: 'tab-and-slot', plateA: ref(node.plateA), edge: node.edges[0], plateB: ref(node.plateB), face: node.faces[0], length: node.length, height: node.height, ...(node.count !== undefined ? { count: node.count } : {}), ...(node.pitch !== undefined ? { pitch: node.pitch } : {}), ...(node.edgeOffset !== undefined ? { edgeOffset: node.edgeOffset } : {}), ...(node.clearance !== undefined ? { clearance: node.clearance } : {}), ...(node.through !== undefined ? { through: node.through } : {}), ...(node.slotDepth !== undefined ? { slotDepth: node.slotDepth } : {}) };
    case 'finger-joint': return { ...at, kind: 'finger-joint', plateA: ref(node.plateA), plateB: ref(node.plateB), ...(node.fingerCount !== undefined ? { fingerCount: node.fingerCount } : {}), ...(node.fingerWidth !== undefined ? { fingerWidth: node.fingerWidth } : {}), ...(node.clearance !== undefined ? { clearance: node.clearance } : {}), ...(node.startWithTab !== undefined ? { startWithTab: node.startWithTab } : {}) };
    case 'dogbone': return { ...at, kind: 'dogbone', target: ref(node.parent), ...(node.edges?.length ? { edges: [...node.edges] } : {}), ...(node.faces?.length ? { faces: [...node.faces] } : {}), bitDiameter: node.bitDiameter, ...(node.style ? { style: node.style } : {}), ...(node.flip !== undefined ? { flip: node.flip } : {}) };
    case 'frame': {
      const follows = node.follows, followed = follows && !('part' in follows) && 'sketch' in follows ? current[follows.sketch] : undefined;
      if (followed?.kind === 'sketch' && followed.association !== undefined) throw associationError('frames following linked sketches are not supported.');
      const g = frameGeometry(current, node, params, partsNow); if ('code' in g) throw refusal(g.code, g.error);
      return { ...at, kind: 'frame', points: g.points, segments: g.segments, ...(node.bends !== undefined ? { bends: node.bends } : {}), section: kernelSection(node.section, id),
      ...(node.anchor ? { anchor: node.anchor } : {}), ...(node.offset ? { offset: node.offset } : {}), ...(node.roll ? { roll: node.roll } : {}), ...(node.mirror ? { mirror: true } : {}), ...(node.up ? { up: node.up } : {}),
      ...(node.overrides?.length ? { overrides: node.overrides.map(kernelOverride) } : {}), ...(node.corners ? { corners: node.corners } : {}), ...(node.trims?.length ? { trims: node.trims.map(t => 'body' in t ? { member: t.member, end: t.end, body: ref(t.body) } : t) } : {}) }; }
    case 'frame-member': return { ...at, kind: 'frame-member', section: kernelSection(node.section, id), start: node.start, end: node.end,
      ...(node.anchor ? { anchor: node.anchor } : {}), ...(node.offset ? { offset: node.offset } : {}), ...(node.roll ? { roll: node.roll } : {}), ...(node.up ? { up: node.up } : {}) };
    case 'sheet-contour': return { ...at, kind: 'sheet-contour', path: node.path, ...(node.plane ? { plane: node.plane } : {}), side: node.side, width: node.width, thickness: node.thickness, bendRadius: node.bendRadius, ...sheetK(node) };
    case 'thicken': {
      if (node.parent) return { ...at, kind: 'thicken', target: ref(node.parent), thickness: node.thickness, ...(node.side ? { side: node.side } : {}) };
      if (!node.surface) throw refusal('VALUE', 'Thicken requires a target sheet body or NURBS surface.');
      return { ...at, kind: 'thicken', surface: node.surface, thickness: node.thickness, ...(node.side ? { side: node.side } : {}), ...(node.mode !== undefined ? { mode: node.mode } : {}) };
    }
    case 'subd': {
      let cage = node.cage;
      if (node.mirror) {
        const mirrored = mirrorCage(node.cage, node.mirror);
        let weightedCreases: { edge: [number, number]; sharpness: number }[] | undefined;
        if (node.cage.weightedCreases?.length) {
          const k = node.mirror === 'x' ? 0 : node.mirror === 'y' ? 1 : 2;
          const nv = Math.floor(node.cage.positions.length / 3);
          const copy = new Int32Array(nv);
          let next = nv;
          for (let v = 0; v < nv; v++) {
            if (Math.abs(node.cage.positions[3 * v + k]) <= 1e-9) copy[v] = v;
            else copy[v] = next++;
          }
          weightedCreases = [];
          for (const wc of node.cage.weightedCreases) {
            const [a, b] = wc.edge;
            weightedCreases.push({ edge: [a, b], sharpness: wc.sharpness });
            if (copy[a] !== a || copy[b] !== b) weightedCreases.push({ edge: [copy[a], copy[b]], sharpness: wc.sharpness });
          }
        }
        cage = {
          positions: [...mirrored.positions],
          faces: mirrored.faces.map(f => [...f]),
          ...(mirrored.creases?.length ? { creases: mirrored.creases.map(([a, b]) => [a, b] as [number, number]) } : {}),
          ...(weightedCreases?.length ? { weightedCreases } : {}),
        };
      }
      return {
        ...at,
        kind: 'subd',
        cage,
        ...(node.steps !== undefined ? { steps: node.steps } : {}),
      };
    }
    // (A library part's own feature: its output passed on under the node's id; its features come before it, featuresOf.)
    case 'library': {
      // (Placed: its output turned and moved, `<prefix>_placed`; added to a body: united with it, as one step.)
      const out = node.placement ? `${node.prefix}_placed` : node.outputs[0];
      return node.addTo ? { ...at, kind: node.cut ? 'difference' : 'union', target: ref(node.addTo), tool: out } : { ...at, kind: 'translate', target: out, offset: [0, 0, 0] };
    }
    case 'rack': {
      const own = node.mesh ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction !== undefined ? { direction: node.mesh.direction } : {}), ...(node.mesh.centerDistance !== undefined ? { centerDistance: node.mesh.centerDistance } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : { origin: node.origin, ...(node.from ? { from: node.from } : {}), ...(node.angle ? { angle: node.angle } : {}) };
      const pa = pressureAngleOf(node, current);
      // (Meshing: the module, helix angle, hand (opposite) and pressure angle from the gear; the kernel derives them.)
      return { ...at, kind: 'spur-rack', ...(node.mesh ? {} : { module: node.module }), teeth: node.teeth, faceWidth: node.faceWidth, height: node.height, ...(pa !== undefined ? { pressureAngle: pa } : {}), generator: node.generator, ...own, ...(node.rootFillet !== undefined ? { rootFillet: node.rootFillet } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'internal-gear': {
      // (R12b.2a, D132: an internal gear; a helical one's `module` the normal module.)
      const own = { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      const modules = node.helixAngle ? { normalModule: node.module, helixAngle: node.helixAngle, hand: node.hand ?? 'right' } : { module: node.module };
      return { ...at, kind: 'internal-gear', ...modules, teeth: node.teeth, faceWidth: node.faceWidth, rim: node.rim, ...(node.pressureAngle !== undefined ? { pressureAngle: node.pressureAngle } : {}), generator: node.generator, ...(node.cutter ? { cutter: node.cutter } : {}), ...own, ...(node.profileShift ? { profileShift: node.profileShift } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'worm-wheel': {
      // (R12b.6, D137: the throated wheel; its worm by the worm's mesh.)
      return { ...at, kind: 'worm-wheel', worm: { axialModule: node.module, starts: node.starts, diameter: node.diameter, hand: node.hand }, teeth: node.teeth, faceWidth: node.faceWidth, generator: node.generator, center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}),
        ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'oring-gland': {
      const row = oringRows.get(node.ring);
      if (!row) throw refusal('ORING_ROW_UNKNOWN', `a gland names the O-ring row "${node.ring}", which the document's O-ring rows do not hold (rows: ${[...oringRows.keys()].join(', ') || 'none'})`);
      const fit = node.sealClass || node.grooveClass ? { fit: { tables: fitTables, ...(node.sealClass ? { seal: node.sealClass } : {}), ...(node.grooveClass ? { groove: node.grooveClass } : {}) } } : {};
      return { ...at, kind: 'oring-gland', target: ref(node.parent), face: node.face, gland: node.gland, ring: { id: row.id, ...(row.dash ? { dash: row.dash } : {}), insideDiameter: row.insideDiameter, crossSection: row.crossSection, ...(row.source ? { source: row.source } : {}), ...(row.estimate ? { estimate: true } : {}) },
        groove: { diameter: node.diameter, width: node.width, ...(node.at !== undefined ? { at: node.at } : {}), ...(node.depth !== undefined ? { depth: node.depth } : {}), ...(node.center ? { center: node.center } : {}) }, ...(node.seal !== undefined ? { seal: node.seal } : {}), ...fit };
    }
    case 'oring': return { ...at, kind: 'oring', gland: id(node.gland) };
    case 'connector-opening': {
      // (R12c.7, D162: the connector row inline.)
      const row = connectorRows.get(node.row);
      if (!row) throw refusal('CONNECTOR_ROW_UNKNOWN', `an opening names the connector row "${node.row}", which the document's connector rows do not hold (rows: ${[...connectorRows.keys()].join(', ') || 'none'})`);
      return { ...at, kind: 'connector-opening', target: ref(node.parent), face: node.face, row, center: node.center, ...(node.rotation ? { rotation: node.rotation } : {}) };
    }
    case 'connector-body': return { ...at, kind: 'connector-body', opening: id(node.opening) };
    // (FRk1, D165: plates on a frame's members.)
    case 'gusset': return { ...at, kind: 'gusset', frame: id(node.frame), point: node.point, ...(node.members ? { members: node.members } : {}), ...(node.along !== undefined ? { along: node.along } : {}), legs: node.legs, thickness: node.thickness, ...(node.clip ? { clip: node.clip } : {}), ...(node.offset ? { offset: node.offset } : {}) };
    case 'end-cap': return { ...at, kind: 'end-cap', frame: id(node.frame), member: node.member, end: node.end, fit: node.fit, thickness: node.thickness };
    case 'frame-base-plate': return {
      ...at, kind: 'frame-base-plate', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      width: structuredClone(node.width),
      length: structuredClone(node.length),
      thickness: structuredClone(node.thickness),
      ...(node.cornerRadius !== undefined ? { cornerRadius: structuredClone(node.cornerRadius) } : {}),
      ...(node.boltPattern !== undefined ? { boltPattern: node.boltPattern } : {}),
      ...(node.boltHoleDiameter !== undefined ? { boltHoleDiameter: structuredClone(node.boltHoleDiameter) } : {}),
      ...(node.boltMargin !== undefined ? { boltMargin: structuredClone(node.boltMargin) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'frame-lug': return {
      ...at, kind: 'frame-lug', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      width: structuredClone(node.width),
      height: structuredClone(node.height),
      thickness: structuredClone(node.thickness),
      holeDiameter: structuredClone(node.holeDiameter),
      ...(node.clevisGap !== undefined ? { clevisGap: structuredClone(node.clevisGap) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'frame-clamp': return {
      ...at, kind: 'frame-clamp', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      ...(node.style !== undefined ? { style: node.style } : {}),
      tubeDiameter: structuredClone(node.tubeDiameter),
      bandWidth: structuredClone(node.bandWidth),
      thickness: structuredClone(node.thickness),
      earLength: structuredClone(node.earLength),
      ...(node.boltHoleDiameter !== undefined ? { boltHoleDiameter: structuredClone(node.boltHoleDiameter) } : {}),
      ...(node.standoff !== undefined ? { standoff: structuredClone(node.standoff) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'frame-splice': return {
      ...at, kind: 'frame-splice', target: ref(node.parent), face: node.face,
      center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
      length: structuredClone(node.length),
      width: structuredClone(node.width),
      thickness: structuredClone(node.thickness),
      ...(node.chamfer !== undefined ? { chamfer: structuredClone(node.chamfer) } : {}),
      boltDiameter: structuredClone(node.boltDiameter),
      ...(node.boltsPerSide !== undefined ? { boltsPerSide: node.boltsPerSide } : {}),
      ...(node.boltRows !== undefined ? { boltRows: node.boltRows } : {}),
      ...(node.seamSpan !== undefined ? { seamSpan: structuredClone(node.seamSpan) } : {}),
      ...(node.boltPitch !== undefined ? { boltPitch: structuredClone(node.boltPitch) } : {}),
      ...(node.rowGauge !== undefined ? { rowGauge: structuredClone(node.rowGauge) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.join === true ? { join: true } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'weld-bead': {
      const on = 'member' in node.on
        ? { member: node.on.member, end: node.on.end }
        : 'gusset' in node.on
          ? { gusset: id(node.on.gusset) }
          : { cap: id(node.on.cap) };
      return {
        ...at,
        kind: 'weld-bead',
        frame: id(node.frame),
        on,
        leg: structuredClone(node.leg),
        ...(node.inner !== undefined ? { inner: node.inner } : {}),
      };
    }
    case 'bearing': {
      // (A row the document does not hold is refused, typed — never a fallback.)
      const row = bearingRows.get(node.row);
      if (!row) throw refusal('BEARING_ROW_UNKNOWN', `a bearing names the row "${node.row}", which the document's bearing rows do not hold (rows: ${[...bearingRows.keys()].join(', ') || 'none'})`);
      const fit = node.shaftClass || node.housingClass ? { fit: { tables: fitTables, ...(node.shaftClass ? { shaft: node.shaftClass } : {}), ...(node.housingClass ? { housing: node.housingClass } : {}) } } : {};
      return { ...at, kind: 'bearing', row, shaft: id(node.shaft), step: node.step, against: node.against, ...(node.housing !== undefined ? { housing: id(node.housing) } : {}), ...fit };
    }
    case 'key': {
      // (O138: the key's width fit from the classes on its sides, its keyseat's and its hub keyway's — the user's tables.)
      const c = keyClasses(fitFaces, { key: id(index), shaft: id(node.shaft), keyseat: node.keyseat, ...(node.hub !== undefined ? { hub: id(node.hub) } : {}) });
      if (!c.key && (c.seat || c.hub)) throw refusal('FIT_FACE', `the ${c.seat ? `keyseat (${c.seat})` : `hub's keyway (${c.hub})`} carries a class but the key does not: give one of the key's sides a shaft's class (h9)`);
      const fit = c.key ? { fit: { tables: fitTables, key: c.key, ...(c.seat ? { seat: c.seat } : {}), ...(c.hub ? { hub: c.hub } : {}) } } : {};
      return { ...at, kind: 'key', shaft: id(node.shaft), keyseat: node.keyseat, height: node.height, ...(node.width !== undefined ? { width: node.width } : {}), ...(node.length !== undefined ? { length: node.length } : {}), ...(node.ends ? { ends: node.ends } : {}), ...(node.hub !== undefined ? { hub: id(node.hub) } : {}), ...fit };
    }
    case 'keyway': return { ...at, kind: 'keyway', target: ref(node.parent), face: node.face, width: node.width, depth: node.depth, ...(node.angle ? { angle: node.angle } : {}) };
    case 'retaining-ring': {
      // (O139: the user's row it names, checked by the kernel — never a fallback; none named: an estimate.)
      const r = node.row === undefined ? null : ringRows.get(node.row);
      if (node.row !== undefined && !r) throw refusal('RING_ROW_UNKNOWN', `a retaining ring names the row "${node.row}", which the document's ring rows do not hold (rows: ${[...ringRows.keys()].join(', ') || 'none'})`);
      const row = r ? { shaftDiameter: r.shaftDiameter, grooveDiameter: r.grooveDiameter, grooveWidth: r.grooveWidth, ...(r.source ? { source: r.source } : { estimate: true }) } : { estimate: true };
      return { ...at, kind: 'retaining-ring', shaft: id(node.shaft), groove: node.groove, thickness: node.thickness, outerDiameter: node.outerDiameter, row };
    }
    case 'pin': return { ...at, kind: 'pin', shaft: id(node.shaft), hole: node.hole, ...(node.diameter !== undefined ? { diameter: node.diameter } : {}), ...(node.length !== undefined ? { length: node.length } : {}), ...(node.fit ? { fit: true } : {}) };
    default:
      return undefined;
  }
}
