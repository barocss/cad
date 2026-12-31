// Modeling, sketch, datum-plane, surface, plastic, and pattern node lowering.
import { linearSpanPatternInput } from './linearSpanPattern';
import { resolveCurveFeaturePatternPath } from './curveFeaturePattern';
import { resolveCurveBodyPatternGuide } from './curveBodyPattern';
import { explodeSketchTextItemsToLoops } from './font/explode';
import type { CadPartFeature } from '@barocss/cad';
import { type Dim, type ModelNode, resolveDim } from '../doc/types';
import { skeletonPathToPatchCurves } from './sketch3dCurves';
import { blindDrillHoleFieldsProblem } from './blindDrillHole';
import { plasticFeatureFieldsProblem } from './plasticFeatureValidate';
import { coded, refusal } from './refusal';
import { mirrorReplacementProblem } from './mirrorReplacement';
import { current, curvePathDoc, params, id, ref, expectOf, lowerTerminationBoundary, associationError } from './partConversionState';

export function lowerModelingFeature(node: ModelNode, index: number, at: { readonly id: string }): CadPartFeature | undefined {
  switch (node.kind) {
    case 'text': throw refusal('BAD_REFERENCE', 'Text solid: a text node requires complete feature expansion.', { source: 'text-solid' });
    case 'text-relief': throw refusal('BAD_REFERENCE', 'Text relief: a text modifier requires complete feature expansion.', { source: 'text-relief' });
    // (FRf: a skeleton makes no feature — toPartDocument leaves it out; frames on it take its points.)
    case 'skeleton': throw new Error('a skeleton makes no kernel feature');
    case 'point-cloud': throw new Error('a point cloud makes no kernel feature');
    case 'plane-along-path':
    case 'tangent-plane':
    case 'plane-at-angle':
    case 'three-point-plane':
    case 'midplane':
    case 'offset-plane':
      throw refusal('BAD_REFERENCE', 'Construction plane requires document context for kernel conversion.');
    // The drawn outline and its constraints are the studio's own (the kernel takes the solved profile).
    case 'driven-sketch': throw refusal('BAD_REFERENCE', 'Driven sketch requires document parameter resolution before kernel conversion.');
    case 'rounded-rectangle-inset': throw refusal('BAD_REFERENCE', 'Rounded inset requires source resolution before kernel conversion.');
    case 'sketch': {
      if (node.pocketFloor !== undefined) throw refusal('BAD_REFERENCE', 'Pocket floor sketch requires the current native document prefix.');
      if (node.association !== undefined) throw associationError('linked sketches require document-prefix resolution before kernel conversion.');
      if (node.profile === 'band') throw refusal('VALUE', 'A band sketch must be resolved first (bandProfile).');
      if (node.profile === 'text') {
        const { segments, regions, holes } = explodeSketchTextItemsToLoops(node.texts, params);
        const planeFields = node.planeRef !== undefined
          ? { planeRef: id(node.planeRef) }
          : node.plane ? { plane: node.plane } : {};
        return {
          ...at,
          kind: 'sketch',
          profile: 'loop',
          segments,
          ...(regions.length ? { regions } : {}),
          ...(holes.length ? { holes } : {}),
          ...planeFields,
        } as CadPartFeature;
      }
      const profile: Record<string, unknown> = { ...node };
      delete profile.outline; delete profile.regionLengths; delete profile.holeOutlines; delete profile.on; delete profile.construction; delete profile.association; delete profile.derivedLink; delete profile.projectedRefs; delete profile.references; delete profile.texts; delete profile.offsets; delete profile.offsetSeq; delete profile.patterns;
      if (node.planeRef !== undefined) profile.planeRef = id(node.planeRef);
      if (profile.profile === 'loop') delete profile.slot;
      return { ...at, ...profile } as CadPartFeature;
    }
    case 'extrude':
      if (node.cutDepth !== undefined) throw coded('BAD_REFERENCE', 'Through all requires the current native document prefix.');
      return {
        ...at,
        kind: 'extrude',
        sketch: id(node.sketch),
        ...(node.height === undefined ? {} : { height: node.height }),
        ...(node.from === undefined ? {} : { from: node.from }),
        ...(node.fromObject ? { fromObject: lowerTerminationBoundary(node.fromObject, 'extrude.fromObject') } : {}),
        ...(node.to !== undefined ? {
          to: node.to === 'next'
            ? 'next'
            : 'target' in node.to
              ? { target: ref(node.to.target), ...(node.to.faces?.length ? { faces: [...node.to.faces] } : {}) }
              : lowerTerminationBoundary(node.to, 'extrude.to'),
        } : {}),
        ...(node.direction !== undefined ? { direction: node.direction } : {}),
        ...(node.op !== undefined ? { op: node.op } : {}),
        ...(node.target !== undefined ? { target: ref(node.target) } : {}),
        ...(node.draft ? { draft: node.draft } : {}),
        ...(node.thin ? { thin: structuredClone(node.thin) } : {}),
      } as CadPartFeature;
    case 'thin-extrude': return {
      ...at,
      kind: 'thin-extrude',
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.curves !== undefined ? { curves: structuredClone(node.curves) } : {}),
      ...(node.path !== undefined ? { path: structuredClone(node.path) } : {}),
      ...(node.planeRef !== undefined ? { planeRef: id(node.planeRef) } : node.plane !== undefined ? { plane: node.plane } : {}),
      ...(node.closed !== undefined ? { closed: node.closed } : {}),
      wallThickness: node.wallThickness,
      ...(node.wallSide !== undefined ? { wallSide: node.wallSide } : {}),
      ...(node.endCap !== undefined ? { endCap: node.endCap } : {}),
      ...(node.extent !== undefined ? { extent: node.extent } : {}),
      ...(node.height !== undefined ? { height: node.height } : {}),
      ...(node.height2 !== undefined ? { height2: node.height2 } : {}),
      ...(node.from !== undefined ? { from: node.from } : {}),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.draft2 !== undefined ? { draft2: node.draft2 } : {}),
      ...(node.op !== undefined ? { op: node.op } : {}),
      ...(node.target !== undefined ? { target: ref(node.target) } : {}),
      ...(node.toObject ? {
        toObject: node.toObject.kind === 'body'
          ? (node.toObject.faces?.length
            ? { target: ref(node.toObject.target), faces: [...node.toObject.faces] }
            : ref(node.toObject.target))
          : node.toObject.kind === 'plane'
            ? { planeRef: id(node.toObject.planeRef) }
            : { plane: node.toObject.plane },
        ...(node.toObject.kind === 'body' && node.toObject.faces?.length ? expectOf(node, node.toObject.faces) : {}),
      } : {}),
    } as unknown as CadPartFeature;
    case 'region-extrude': throw coded('BAD_REFERENCE', 'Extrude region requires the current source sketch.');
    case 'align': throw coded('BAD_REFERENCE', 'Align requires the current native document prefix.');
    case 'place-on-face': throw coded('BAD_REFERENCE', 'Place on face requires the current native document prefix.');
    case 'face-end-extrude': throw coded('BAD_REFERENCE', 'Extrude to face requires the current native document prefix.');
    case 'revolve': {
      if (node.axisRef !== undefined) throw refusal('BAD_REFERENCE', 'A linked Revolve axis requires the current native document prefix.');
      if (node.fromObject !== undefined || node.to !== undefined) {
        return {
          ...at,
          kind: 'revolve',
          sketch: id(node.sketch),
          axis: { origin: node.origin ?? [0, 0], direction: node.dir ?? node.axis },
          ...(node.angle !== undefined ? { angle: node.angle } : {}),
          ...(node.fromObject ? { fromObject: lowerTerminationBoundary(node.fromObject, 'revolve.fromObject') } : {}),
          ...(node.to ? { to: lowerTerminationBoundary(node.to, 'revolve.to') } : {}),
          ...(node.direction === 1 || node.direction === -1 ? { direction: node.direction } : {}),
        } as CadPartFeature;
      }
      let angle = node.angle ?? 360;
      let startAngle = 0;
      if (node.direction === 'symmetric') {
        if (!(angle > 0 && angle <= 360)) throw refusal('VALUE', 'Revolve angle must be between 1° and 360°.');
        startAngle = angle < 360 ? -angle / 2 : 0;
      } else if (node.direction === 'two-sided') {
        const a1 = angle, a2 = node.angle2 ?? 0;
        if (!(a1 > 0 && a2 > 0 && a1 + a2 <= 360)) throw refusal('VALUE', 'Two-sided Revolve angles must each be > 0° and total at most 360°.');
        angle = a1 + a2;
        startAngle = angle < 360 ? -a2 : 0;
      }
      return { ...at, kind: 'revolve', sketch: id(node.sketch), axis: { origin: node.origin ?? [0, 0], direction: node.dir ?? node.axis }, angle, ...(startAngle !== 0 ? { startAngle } : {}) };
    }
    case 'union': return { ...at, kind: 'union', target: ref(node.left), tool: ref(node.right) };
    case 'intersect': return { ...at, kind: 'intersect', target: ref(node.left), tool: ref(node.right), ...(node.keepTool ? { keepTool: true } : {}) };
    case 'difference': return {
      ...at,
      kind: 'difference',
      target: ref(node.parent),
      tool: ref(node.tool),
      ...(node.keepTool ? { keepTool: true } : {}),
      ...(node.offset !== undefined ? { offset: structuredClone(node.offset) } : {}),
      ...(node.offsetFaces !== undefined ? { offsetFaces: node.offsetFaces } : {}),
      ...(node.facesToOffset !== undefined ? { facesToOffset: [...node.facesToOffset] } : {}),
      ...(node.offsetEdges !== undefined ? { offsetEdges: node.offsetEdges } : {}),
      ...(node.roundRadius !== undefined ? { roundRadius: structuredClone(node.roundRadius) } : {}),
    };
    case 'rib': return {
      ...at,
      kind: 'rib',
      target: ref(node.parent),
      min: structuredClone(node.min),
      max: structuredClone(node.max),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.to !== undefined ? { to: structuredClone(node.to) } : {}),
      ...(node.thickness !== undefined ? { thickness: structuredClone(node.thickness) } : {}),
      ...(node.height !== undefined ? { height: structuredClone(node.height) } : {}),
      ...(node.normal !== undefined ? { normal: [...node.normal] as [number, number, number] } : {}),
    };
    case 'cylindrical-wrap': {
      const name = node.faces[0], signature = node.sigs?.[name];
      if (!signature || (signature.n ?? 1) !== 1) throw refusal('BAD_REFERENCE', 'Cylindrical wrap: the selected face needs its stored individual signature.');
      return { ...at, kind: 'cylindrical-wrap', target: ref(node.parent), faces: [name], rectangle: structuredClone(node.rectangle), height: structuredClone(node.height), ...expectOf(node, node.faces) };
    }
    case 'delete-face': return {
      ...at,
      kind: 'delete-face',
      target: ref(node.parent),
      face: node.faces[0],
      ...(node.generalized
        ? {
            generalized: true,
            faces: [...node.faces],
            ...(node.expandCoaxial !== undefined ? { expandCoaxial: node.expandCoaxial } : {}),
          }
        : {}),
      ...expectOf(node, node.faces),
    };
    case 'defeature': return {
      ...at,
      kind: 'defeature',
      target: ref(node.parent),
      ...(node.removeHoles !== undefined ? { removeHoles: structuredClone(node.removeHoles) } : {}),
      ...(node.removeFillets !== undefined ? { removeFillets: structuredClone(node.removeFillets) } : {}),
      ...(node.removeChamfers !== undefined ? { removeChamfers: structuredClone(node.removeChamfers) } : {}),
      ...(node.removePockets !== undefined ? { removePockets: structuredClone(node.removePockets) } : {}),
      ...(node.removeBosses !== undefined ? { removeBosses: structuredClone(node.removeBosses) } : {}),
      ...(node.keepFaces?.length ? { keepFaces: [...node.keepFaces] } : {}),
    };
    case 'split-line': {
      const axisVec = (ax: 'x' | 'y' | 'z' | undefined): [number, number, number] =>
        ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : [0, 0, 1];
      if (node.mode === 'silhouette') {
        return {
          ...at,
          kind: 'split-line',
          target: ref(node.parent),
          faces: [...node.faces],
          mode: 'silhouette',
          pull: axisVec(node.pullAxis ?? 'z'),
        };
      }
      if (node.mode === 'projection') {
        const skId = node.sketch !== undefined ? id(node.sketch) : undefined;
        if (!skId) throw refusal('NO_REFERENCE', 'Split line projection mode requires a valid sketch reference.');
        return {
          ...at,
          kind: 'split-line',
          target: ref(node.parent),
          faces: [...node.faces],
          mode: 'projection',
          sketch: skId,
          ...(node.pullAxis ? { direction: axisVec(node.pullAxis) } : {}),
        };
      }
      const ax = node.planeAxis ?? 'x';
      const off = structuredClone(node.planeOffset ?? 0);
      const origin: [Dim, Dim, Dim] =
        ax === 'x' ? [off, 0, 0] : ax === 'y' ? [0, off, 0] : [0, 0, off];
      return {
        ...at,
        kind: 'split-line',
        target: ref(node.parent),
        faces: [...node.faces],
        mode: 'intersection',
        plane: { origin, normal: axisVec(ax) },
      };
    }
    case 'transform-face': return {
      ...at,
      kind: 'transform-face',
      target: ref(node.parent),
      faces: [...node.faces],
      mode: node.mode,
      ...(node.distance !== undefined ? { distance: node.distance } : {}),
      ...(node.offset !== undefined ? { offset: [...node.offset] as [Dim, Dim, Dim] } : {}),
      ...(node.pivot !== undefined ? { pivot: [...node.pivot] as [Dim, Dim, Dim] } : {}),
      ...(node.axis !== undefined ? { axis: Array.isArray(node.axis) ? [...node.axis] as [Dim, Dim, Dim] : node.axis } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.radius !== undefined ? { radius: node.radius } : {}),
      ...expectOf(node, node.faces),
    };
    case 'direct-move-edge': return {
      ...at,
      kind: 'direct-move-edge',
      target: ref(node.parent),
      edges: [...node.edges],
      mode: node.mode,
      ...(node.offset !== undefined ? { offset: [...node.offset] as [Dim, Dim, Dim] } : {}),
      ...(node.distance !== undefined ? { distance: node.distance } : {}),
      ...(node.distance2 !== undefined ? { distance2: node.distance2 } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.radius !== undefined ? { radius: node.radius } : {}),
      ...(node.targetFace !== undefined ? { targetFace: node.targetFace } : {}),
      ...(node.along !== undefined ? { along: [...node.along] as [Dim, Dim, Dim] } : {}),
      ...(node.pivot !== undefined ? { pivot: [...node.pivot] as [Dim, Dim, Dim] } : {}),
      ...(node.axis !== undefined ? { axis: [...node.axis] as [Dim, Dim, Dim] } : {}),
      ...(node.propagation !== undefined ? { propagation: node.propagation } : {}),
      ...(node.autoReblend ? { autoReblend: true } : {}),
      ...(node.shape ? { shape: { ...node.shape } } : {}),
    } as unknown as CadPartFeature;
    case 'replace-face': throw refusal('BAD_REFERENCE', 'Replace face requires the current native document prefix.');
    case 'offset-face': {
      if (node.target) throw refusal('BAD_REFERENCE', 'Offset face to plane requires the current native document prefix.');
      const face = node.faces[0];
      if (!Object.hasOwn(node.sigs ?? {}, face)) throw refusal('BAD_REFERENCE', 'Offset face: the selected face needs its stored individual signature.');
      return { ...at, kind: 'offset-face', target: ref(node.parent), face, distance: node.distance, ...expectOf(node, node.faces) };
    }
    // (B2: both sides' targets are read, not consumed; the stored signatures of both sides' names go as the kernel's `expect`.)
    case 'band-surface': return { ...at, kind: 'band-surface', a: { target: ref(node.a.parent), edges: [...node.a.edges] }, b: { target: ref(node.b.parent), edges: [...node.b.edges] }, ...(node.flip ? { flip: true } : {}), ...expectOf(node, [...node.a.edges, ...node.b.edges]) };
    case 'blend-surface': return {
      ...at,
      kind: 'blend-surface',
      a: { target: ref(node.a.parent), edges: [...node.a.edges] },
      b: { target: ref(node.b.parent), edges: [...node.b.edges] },
      ...(node.continuity ? { continuity: node.continuity } : {}),
      ...(node.bulge1 !== undefined ? { bulge1: node.bulge1 } : {}),
      ...(node.bulge2 !== undefined ? { bulge2: node.bulge2 } : {}),
      ...(node.flipA ? { flipA: true } : {}),
      ...(node.flipB ? { flipB: true } : {}),
      ...(node.reverse ? { reverse: true } : {}),
      ...expectOf(node, [...node.a.edges, ...node.b.edges]),
    };
    case 'network-surface': return {
      ...at,
      kind: 'network-surface',
      ...(node.uCurves ? { uCurves: structuredClone(node.uCurves) } : {}),
      ...(node.vCurves ? { vCurves: structuredClone(node.vCurves) } : {}),
      ...(node.uSides ? { uSides: node.uSides.map(s => ({ target: ref(s.parent), edges: [...s.edges] })) } : {}),
      ...(node.vSides ? { vSides: node.vSides.map(s => ({ target: ref(s.parent), edges: [...s.edges] })) } : {}),
      ...(node.intersectionTolerance !== undefined ? { intersectionTolerance: node.intersectionTolerance } : {}),
      ...(node.width !== undefined ? { width: node.width } : {}),
      ...(node.depth !== undefined ? { depth: node.depth } : {}),
      ...(node.uCrown !== undefined ? { uCrown: node.uCrown } : {}),
      ...(node.vCrown !== undefined ? { vCrown: node.vCrown } : {}),
      ...(node.centerHeight !== undefined ? { centerHeight: node.centerHeight } : {}),
      ...(node.twist !== undefined ? { twist: node.twist } : {}),
      ...(node.origin ? { origin: [...node.origin] as [number, number, number] } : {}),
      ...(node.xAxis ? { xAxis: [...node.xAxis] as [number, number, number] } : {}),
      ...(node.normal ? { normal: [...node.normal] as [number, number, number] } : {}),
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.uSamples !== undefined ? { uSamples: node.uSamples } : {}),
      ...(node.vSamples !== undefined ? { vSamples: node.vSamples } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'surface-patch': {
      let liveCurves = node.curves ? structuredClone(node.curves) : undefined;
      if (node.skeleton !== undefined) {
        const skel = current[node.skeleton];
        if (!skel || skel.kind !== 'skeleton') {
          throw refusal('BAD_REFERENCE', `Surface patch: feature ${node.skeleton} is not a 3D skeleton.`);
        }
        const dimNum = (d: Dim): number => {
          const v = resolveDim(d, params);
          if (v === null || !Number.isFinite(v)) throw refusal('VALUE', 'Surface patch: 3D skeleton coordinate must be a finite number.');
          return v;
        };
        const resolvedPts: [number, number, number][] = skel.points.map(p => [
          dimNum(p[0]),
          dimNum(p[1]),
          dimNum(p[2]),
        ]);
        const patchRes = skeletonPathToPatchCurves(
          { points: resolvedPts, segments: skel.segments, curves: skel.curves },
          { idPrefix: `${at.id}_sk` },
        );
        if (!patchRes.ok) throw refusal('VALUE', `Surface patch: ${patchRes.reason}`);
        liveCurves = patchRes.curves;
      }
      return {
        ...at,
        kind: 'surface-patch',
        ...(node.sides ? { sides: node.sides.map(s => ({ target: ref(s.parent), edges: [...s.edges], ...(s.face ? { face: s.face } : {}) })) } : {}),
        ...(liveCurves ? { curves: liveCurves } : {}),
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.continuity ? { continuity: node.continuity } : {}),
        ...(node.bulge !== undefined ? { bulge: node.bulge } : {}),
        ...(node.sides ? expectOf(node, node.sides.flatMap(s => s.edges)) : {}),
      };
    }
    case 'surface-extrude': {
      if (node.parent && node.edges?.length) {
        const dirVec = node.directionAxis === 'x'
          ? [1, 0, 0] as [number, number, number]
          : node.directionAxis === 'y'
            ? [0, 1, 0] as [number, number, number]
            : node.directionAxis === 'z'
              ? [0, 0, 1] as [number, number, number]
              : Array.isArray(node.directionAxis)
                ? [...node.directionAxis] as [number, number, number]
                : undefined;
        return {
          ...at,
          kind: 'ruled-surface',
          target: ref(node.parent),
          edges: [...node.edges],
          ...(node.referenceFace ? { referenceFace: node.referenceFace } : {}),
          directionMode: dirVec ? 'direction' : 'normal',
          ...(dirVec ? { direction: dirVec } : {}),
          length: node.distance,
          ...(node.draftAngle ? { draftAngle: node.draftAngle } : {}),
          ...(node.flip ? { flip: true } : {}),
          ...expectOf(node, node.edges),
        };
      }
      if (node.sketch === undefined) {
        throw refusal('BAD_REFERENCE', 'Surface extrude requires a sketch or 3D body edges.');
      }
      return {
        ...at,
        kind: 'surface-extrude',
        sketch: id(node.sketch),
        distance: node.distance,
        ...(node.direction && node.direction !== 'one' ? { direction: node.direction } : {}),
        ...(node.direction === 'two' && node.distance2 !== undefined ? { distance2: node.distance2 } : {}),
        ...(node.draftAngle ? { draftAngle: node.draftAngle } : {}),
        ...(node.flip ? { flip: true } : {}),
      };
    }
    case 'surface-revolve': return {
      ...at,
      kind: 'surface-revolve',
      sketch: id(node.sketch),
      ...(node.axis ? { axis: structuredClone(node.axis) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.direction && node.direction !== 'one' ? { direction: node.direction } : {}),
      ...(node.direction === 'two' && node.angle2 !== undefined ? { angle2: node.angle2 } : {}),
      ...(node.flip ? { flip: true } : {}),
    };
    case 'rail-revolve': return {
      ...at,
      kind: 'rail-revolve',
      profile: id(node.profile),
      rail: id(node.rail),
      ...(node.axis ? { axis: structuredClone(node.axis) } : {}),
      ...(node.scaleMode && node.scaleMode !== 'radial-proportional' ? { scaleMode: node.scaleMode } : {}),
      ...(node.referenceRadius !== undefined ? { referenceRadius: node.referenceRadius } : {}),
      ...(node.capEnds === false ? { capEnds: false } : {}),
      ...(node.solid === false ? { solid: false } : {}),
    };
    case 'surface-loft': return {
      ...at,
      kind: 'surface-loft',
      sections: node.sections.map(s => id(s)),
      ...(node.smooth ? { smooth: true } : {}),
      ...(node.closed ? { closed: true } : {}),
      ...(Object.hasOwn(node, 'guide') ? { guide: structuredClone(node.guide) } : {}),
      ...(Object.hasOwn(node, 'guides') ? { guides: structuredClone(node.guides) } : {}),
    };
    case 'surface-sweep': return {
      ...at,
      kind: 'surface-sweep',
      profile: id(node.profile),
      path: id(node.path),
      ...(node.orientation && node.orientation !== 'perpendicular' ? { orientation: node.orientation } : {}),
      ...(node.twistAngle ? { twistAngle: node.twistAngle } : {}),
      ...(node.endScale !== undefined && Math.abs(node.endScale - 1) > 1e-9 ? { endScale: node.endScale } : {}),
    };
    case 'offset-surface': return {
      ...at,
      kind: 'offset-surface',
      target: ref(node.parent),
      faces: [...node.faces],
      distance: node.distance,
      ...(node.flip ? { flip: true } : {}),
      ...expectOf(node, node.faces),
    };
    case 'ruled-surface': return {
      ...at,
      kind: 'ruled-surface',
      ...(node.parent ? { target: ref(node.parent), edges: [...(node.edges ?? [])] } : {}),
      ...(node.referenceFace ? { referenceFace: node.referenceFace } : {}),
      ...(node.curves ? { curves: structuredClone(node.curves) } : {}),
      ...(node.referenceNormal ? { referenceNormal: [...node.referenceNormal] as [number, number, number] } : {}),
      ...(node.directionMode ? { directionMode: node.directionMode } : {}),
      length: node.length,
      ...(node.draftAngle !== undefined ? { draftAngle: node.draftAngle } : {}),
      ...(node.direction ? { direction: [...node.direction] as [number, number, number] } : {}),
      ...(node.flip !== undefined ? { flip: node.flip } : {}),
      ...(node.cornerMode ? { cornerMode: node.cornerMode } : {}),
      ...(node.edges ? expectOf(node, node.edges) : {}),
    };
    case 'trim-surface': return {
      ...at,
      kind: 'trim-surface',
      target: ref(node.parent),
      tool: node.tool.kind === 'plane'
        ? { kind: 'plane', origin: [...node.tool.origin] as [number, number, number], normal: [...node.tool.normal] as [number, number, number] }
        : node.tool.kind === 'body'
          ? { kind: 'target', target: ref(node.tool.target) }
          : { kind: 'curves', curves: structuredClone(node.tool.curves) },
      ...(node.keep !== undefined ? { keep: structuredClone(node.keep) } : {}),
    };
    case 'extend-surface': return {
      ...at,
      kind: 'extend-surface',
      target: ref(node.parent),
      ...(node.edges ? { edges: [...node.edges] } : {}),
      ...(node.side ? { side: node.side } : {}),
      distance: node.distance,
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.edges ? expectOf(node, node.edges) : {}),
    };
    case 'cap-surface': return {
      ...at,
      kind: 'cap-surface',
      target: ref(node.parent),
      ...(node.mode && node.mode !== 'solid' ? { mode: node.mode } : {}),
    };
    case 'reverse-surface': return {
      ...at,
      kind: 'reverse-surface',
      target: ref(node.parent),
    };
    case 'unstitch-surface': return {
      ...at,
      kind: 'unstitch-surface',
      target: ref(node.parent),
      ...(node.faces?.length ? { faces: node.faces } : {}),
    };
    case 'untrim-surface': return {
      ...at,
      kind: 'untrim-surface',
      target: ref(node.parent),
      ...(node.faces?.length ? { faces: node.faces } : {}),
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.keepParent ? { keepParent: true } : {}),
    };
    case 'boundary-fill': return {
      ...at,
      kind: 'boundary-fill',
      tools: node.tools.map(t => t.kind === 'body'
        ? { kind: 'target' as const, target: ref(t.target) }
        : { kind: 'plane' as const, ...(t.id ? { id: t.id } : {}), origin: [...t.origin] as [number, number, number], normal: [...t.normal] as [number, number, number] }),
      ...(node.select !== undefined ? { select: structuredClone(node.select) } : {}),
      ...(node.consume !== undefined ? { consume: node.consume } : {}),
    };
    case 'rectangular-relief': return { ...at, kind: 'rectangular-relief', target: ref(node.parent), min: structuredClone(node.min), max: structuredClone(node.max), depth: structuredClone(node.depth), mode: node.mode };
    case 'profile-relief': return {
      ...at,
      kind: 'profile-relief',
      target: ref(node.parent),
      faces: [...node.faces],
      sketches: node.sketches.map(s => id(s)),
      depth: structuredClone(node.depth),
      mode: node.mode,
      ...(node.clearance !== undefined ? { clearance: node.clearance } : {}),
      ...expectOf(node, node.faces),
    };
    case 'mounting-boss': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'mounting-boss', target: ref(node.parent), face: node.face,
        center: structuredClone(node.center), outerDiameter: structuredClone(node.outerDiameter), height: structuredClone(node.height),
        ...(node.holeDiameter !== undefined ? { holeDiameter: structuredClone(node.holeDiameter) } : {}),
        ...(node.holeDepth !== undefined ? { holeDepth: structuredClone(node.holeDepth) } : {}),
        ...(node.draft !== undefined ? { draft: node.draft } : {}),
        ...(node.ribCount !== undefined ? { ribCount: node.ribCount } : {}),
        ...(node.ribThickness !== undefined ? { ribThickness: structuredClone(node.ribThickness) } : {}),
        ...(node.ribHeight !== undefined ? { ribHeight: structuredClone(node.ribHeight) } : {}),
        ...(node.ribLength !== undefined ? { ribLength: structuredClone(node.ribLength) } : {}),
        ...(node.ribAngle !== undefined ? { ribAngle: node.ribAngle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'lip-groove': return {
      ...at, kind: 'lip-groove', target: ref(node.parent), face: node.face,
      lipHeight: structuredClone(node.lipHeight), lipThickness: structuredClone(node.lipThickness),
      ...(node.clearance !== undefined ? { clearance: structuredClone(node.clearance) } : {}),
      ...(node.side !== undefined ? { side: node.side } : {}),
      ...(node.mode !== undefined ? { mode: node.mode } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'snap-fit': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'snap-fit', target: ref(node.parent), face: node.face,
        position: structuredClone(node.position),
        ...(node.direction !== undefined ? { direction: node.direction } : {}),
        baseThickness: structuredClone(node.baseThickness), tipThickness: structuredClone(node.tipThickness),
        beamLength: structuredClone(node.beamLength), width: structuredClone(node.width),
        hookUndercut: structuredClone(node.hookUndercut),
        ...(node.entryAngle !== undefined ? { entryAngle: node.entryAngle } : {}),
        ...(node.retentionAngle !== undefined ? { retentionAngle: node.retentionAngle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'vent': return {
      ...at, kind: 'vent', target: ref(node.parent), face: node.face,
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.boundary !== undefined ? { boundary: node.boundary } : {}),
      ...(node.center !== undefined ? { center: structuredClone(node.center) } : {}),
      ...(node.width !== undefined ? { width: structuredClone(node.width) } : {}),
      ...(node.height !== undefined ? { height: structuredClone(node.height) } : {}),
      pattern: node.pattern,
      ...(node.rimWidth !== undefined ? { rimWidth: structuredClone(node.rimWidth) } : {}),
      sparWidth: structuredClone(node.sparWidth), slotWidth: structuredClone(node.slotWidth),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.spokeCount !== undefined ? { spokeCount: node.spokeCount } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'web': return {
      ...at, kind: 'web', target: ref(node.parent), face: node.face,
      pattern: node.pattern,
      ...(node.rows !== undefined ? { rows: node.rows } : {}),
      ...(node.columns !== undefined ? { columns: node.columns } : {}),
      ...(node.spokeCount !== undefined ? { spokeCount: node.spokeCount } : {}),
      ribThickness: structuredClone(node.ribThickness),
      height: structuredClone(node.height),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.margin !== undefined ? { margin: structuredClone(node.margin) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'plastic-rest': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'plastic-rest', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.shape !== undefined ? { shape: node.shape } : {}),
        ...(node.mode !== undefined ? { mode: node.mode } : {}),
        width: structuredClone(node.width),
        ...(node.length !== undefined ? { length: structuredClone(node.length) } : {}),
        height: structuredClone(node.height),
        ...(node.cornerRadius !== undefined ? { cornerRadius: structuredClone(node.cornerRadius) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...(node.draft !== undefined ? { draft: node.draft } : {}),
        ...(node.rimWidth !== undefined ? { rimWidth: structuredClone(node.rimWidth) } : {}),
        ...(node.recessDepth !== undefined ? { recessDepth: structuredClone(node.recessDepth) } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'living-hinge': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'living-hinge', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.pattern !== undefined ? { pattern: node.pattern } : {}),
        hingeLength: structuredClone(node.hingeLength),
        hingeWidth: structuredClone(node.hingeWidth),
        slitWidth: structuredClone(node.slitWidth),
        slitPitch: structuredClone(node.slitPitch),
        bridgeWidth: structuredClone(node.bridgeWidth),
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'snap-groove': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'snap-groove', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.style !== undefined ? { style: node.style } : {}),
        width: structuredClone(node.width),
        height: structuredClone(node.height),
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.wallThickness !== undefined ? { wallThickness: structuredClone(node.wallThickness) } : {}),
        ...(node.leadIn !== undefined ? { leadIn: structuredClone(node.leadIn) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'keyhole-slot': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'keyhole-slot', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.style !== undefined ? { style: node.style } : {}),
        headDiameter: structuredClone(node.headDiameter),
        neckWidth: structuredClone(node.neckWidth),
        slotLength: structuredClone(node.slotLength),
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.ledgeThickness !== undefined ? { ledgeThickness: structuredClone(node.ledgeThickness) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'captive-nut-slot': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'captive-nut-slot', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.entry !== undefined ? { entry: node.entry } : {}),
        acrossFlats: structuredClone(node.acrossFlats),
        nutDepth: structuredClone(node.nutDepth),
        ...(node.boltDiameter !== undefined ? { boltDiameter: structuredClone(node.boltDiameter) } : {}),
        ...(node.seatDepth !== undefined ? { seatDepth: structuredClone(node.seatDepth) } : {}),
        ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'panel-cutout': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'panel-cutout', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.style !== undefined ? { style: node.style } : {}),
        diameter: structuredClone(node.diameter),
        ...(node.flatSpan !== undefined ? { flatSpan: structuredClone(node.flatSpan) } : {}),
        ...(node.keyWidth !== undefined ? { keyWidth: structuredClone(node.keyWidth) } : {}),
        ...(node.keyDepth !== undefined ? { keyDepth: structuredClone(node.keyDepth) } : {}),
        ...(node.mountHoleDiameter !== undefined ? { mountHoleDiameter: structuredClone(node.mountHoleDiameter) } : {}),
        ...(node.mountHoleSpacing !== undefined ? { mountHoleSpacing: structuredClone(node.mountHoleSpacing) } : {}),
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'cable-grommet': {
      const problem = plasticFeatureFieldsProblem(node as unknown as Record<string, unknown>);
      if (problem) throw refusal('BAD_VALUE', problem);
      return {
        ...at, kind: 'cable-grommet', target: ref(node.parent), face: node.face,
        center: [structuredClone(node.center[0]), structuredClone(node.center[1])],
        ...(node.style !== undefined ? { style: node.style } : {}),
        boreDiameter: structuredClone(node.boreDiameter),
        ...(node.span !== undefined ? { span: structuredClone(node.span) } : {}),
        ...(node.flangeDiameter !== undefined ? { flangeDiameter: structuredClone(node.flangeDiameter) } : {}),
        ...(node.flangeDepth !== undefined ? { flangeDepth: structuredClone(node.flangeDepth) } : {}),
        ...(node.collarHeight !== undefined ? { collarHeight: structuredClone(node.collarHeight) } : {}),
        ...(node.collarWall !== undefined ? { collarWall: structuredClone(node.collarWall) } : {}),
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.angle !== undefined ? { angle: node.angle } : {}),
        ...expectOf(node, [node.face]),
      };
    }
    case 'cell-grid': return {
      ...at, kind: 'cell-grid', target: ref(node.parent), face: node.face,
      mode: node.mode,
      cellShape: node.cellShape,
      ...(node.cellSketch !== undefined ? { cellSketch: id(node.cellSketch) } : {}),
      ...(node.pitch !== undefined ? { pitch: structuredClone(node.pitch) } : {}),
      ...(node.pitchX !== undefined ? { pitchX: structuredClone(node.pitchX) } : {}),
      ...(node.pitchY !== undefined ? { pitchY: structuredClone(node.pitchY) } : {}),
      ...(node.cellSize !== undefined ? { cellSize: structuredClone(node.cellSize) } : {}),
      ...(node.wallWidth !== undefined ? { wallWidth: structuredClone(node.wallWidth) } : {}),
      ...(node.ribWidth !== undefined ? { ribWidth: structuredClone(node.ribWidth) } : {}),
      ...(node.web !== undefined ? { web: structuredClone(node.web) } : {}),
      ...(node.stagger !== undefined ? { stagger: node.stagger } : {}),
      ...(node.cellAngle !== undefined ? { cellAngle: node.cellAngle } : {}),
      ...(node.flip !== undefined ? { flip: node.flip } : {}),
      ...(node.cellOrigin !== undefined ? { cellOrigin: structuredClone(node.cellOrigin) } : {}),
      ...(node.clip !== undefined ? { clip: node.clip } : {}),
      ...(node.minClippedAreaRatio !== undefined ? { minClippedAreaRatio: node.minClippedAreaRatio } : {}),
      ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
      ...(node.through !== undefined ? { through: node.through } : {}),
      ...(node.draft !== undefined ? { draft: node.draft } : {}),
      ...(node.margin !== undefined ? { margin: structuredClone(node.margin) } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.boundary !== undefined ? { boundary: node.boundary } : {}),
      ...(node.center !== undefined ? { center: structuredClone(node.center) } : {}),
      ...(node.width !== undefined ? { width: structuredClone(node.width) } : {}),
      ...(node.height !== undefined ? { height: structuredClone(node.height) } : {}),
      ...(node.maxCells !== undefined ? { maxCells: node.maxCells } : {}),
      ...expectOf(node, [node.face]),
    };
    case 'blind-drill-hole': {
      const problem = blindDrillHoleFieldsProblem(node);
      if (problem) throw refusal('VALUE', problem);
      return { ...at, kind: 'blind-drill-hole', target: ref(node.parent), center: node.center, radius: node.radius, depth: node.depth, face: node.face, ...(node.pointAngle !== undefined && node.pointAngle !== 118 ? { pointAngle: node.pointAngle } : {}) };
    }
    case 'hole': return {
      ...at,
      kind: 'hole',
      target: ref(node.parent),
      center: node.center,
      radius: node.radius,
      ...(node.axis ? { axis: node.axis } : {}),
      ...(node.side ? { side: node.side } : {}),
      ...(node.depth === undefined ? {} : { depth: node.depth }),
      ...(node.counterbore ? { counterbore: structuredClone(node.counterbore) } : {}),
      ...(node.countersink ? { countersink: node.countersink } : {}),
      ...(node.countersinkAngle !== undefined ? { countersinkAngle: node.countersinkAngle } : {}),
      ...(node.face ? { face: node.face } : {}),
      ...(node.planeRef !== undefined ? { planeRef: id(node.planeRef) } : node.plane ? { plane: node.plane } : {}),
      ...(node.fromObject ? { fromObject: lowerTerminationBoundary(node.fromObject, 'hole.fromObject') } : {}),
      ...(node.to !== undefined ? { to: node.to === 'through' ? 'through' : lowerTerminationBoundary(node.to, 'hole.to') } : {}),
      ...(node.far !== undefined ? { far: structuredClone(node.far) } : {}),
    } as CadPartFeature;
    case 'translate': return { ...at, kind: 'translate', target: ref(node.parent), offset: node.offset };
    case 'rotate': return { ...at, kind: 'rotate', target: ref(node.parent), ...(node.axisVector ? { axisVector: node.axisVector } : { axis: node.axis }), angle: node.angle, ...(node.pivot ? { pivot: node.pivot } : {}) };
    case 'mirror': {
      const problem = mirrorReplacementProblem(node);
      if (problem) throw refusal('SHEET_VALUE', problem);
      return {
        ...at,
        kind: 'mirror',
        target: ref(node.parent),
        ...(node.planeRef !== undefined
          ? { planeRef: id(node.planeRef) }
          : node.planeFace
            ? { planeFace: node.planeFace }
            : { plane: node.plane ?? 'yz' }),
        keep: node.keep ?? true,
      } as CadPartFeature;
    }
    case 'scale': return { ...at, kind: 'scale', target: ref(node.parent), factor: node.factor,
      ...(node.scaleX !== undefined ? { scaleX: node.scaleX } : {}),
      ...(node.scaleY !== undefined ? { scaleY: node.scaleY } : {}),
      ...(node.scaleZ !== undefined ? { scaleZ: node.scaleZ } : {}),
      ...(node.pivot ? { pivot: node.pivot } : {}) };
    case 'linear-pattern': return { ...at, kind: 'linear-pattern', target: ref(node.parent), ...(node.direction ? { direction: node.direction } : { axis: node.axis }), spacing: node.spacing, count: node.count, ...(node.result !== undefined ? { result: node.result } : {}) } as CadPartFeature;
    case 'linear-span-pattern': {
      const result = linearSpanPatternInput(node, index);
      if ('code' in result) throw coded(result.code, result.message);
      return { ...at, kind: 'linear-pattern', target: ref(node.parent), ...(node.direction ? { direction: node.direction } : { axis: node.axis }), spacing: result.spacing, count: node.count } as CadPartFeature;
    }
    case 'linear-feature-pattern': return { ...at, kind: 'linear-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), axis: node.axis, spacing: node.spacing, count: node.count };
    case 'circular-feature-pattern': return { ...at, kind: 'circular-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}),
      axis: node.axis,
      ...(node.axisVector ? { axisVector: node.axisVector } : {}),
      ...(node.pivot ? { pivot: node.pivot } : {}),
      count: node.count,
      ...(node.span !== undefined ? { span: node.span } : {}),
      ...(node.full !== undefined ? { full: node.full } : {}) };
    case 'fill-feature-pattern': return { ...at, kind: 'fill-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), region: node.region, anchor: node.anchor, spacing: node.spacing, count: node.count, spacing2: node.spacing2, count2: node.count2, ...(node.margin !== undefined ? { margin: node.margin } : {}) };
    case 'curve-feature-pattern': return { ...at, kind: 'curve-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), path: resolveCurveFeaturePatternPath({ direct: curvePathDoc.direct, nodes: current, parameters: params }, node.path), spacing: node.spacing, count: node.count };
    case 'curve-body-pattern': {
      const guide = resolveCurveBodyPatternGuide(curvePathDoc, current, node.path, ref, params);
      return {
        ...at,
        kind: 'curve-body-pattern',
        target: ref(node.parent),
        ...(guide.path !== undefined ? { path: guide.path } : {}),
        ...(guide.edgeRef !== undefined ? { edgeRef: guide.edgeRef } : {}),
        ...(guide.referenceNormal !== undefined ? { referenceNormal: guide.referenceNormal } : {}),
        spacingMode: node.spacingMode,
        ...(node.count !== undefined ? { count: node.count } : {}),
        ...(node.spacing !== undefined ? { spacing: node.spacing } : {}),
        ...(node.ratios !== undefined ? { ratios: [...node.ratios] } : {}),
        ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}),
        ...(node.endOffset !== undefined ? { endOffset: node.endOffset } : {}),
        orientation: node.orientation,
        ...(node.bankDeg !== undefined ? { bank: node.bankDeg } : {}),
        ...(node.anchor !== undefined ? { anchor: node.anchor } : {}),
        ...(node.result !== undefined ? { result: node.result } : {}),
      };
    }
    case 'rectangular-feature-pattern': return { ...at, kind: 'rectangular-feature-pattern', target: ref(node.parent),
      ...(node.source ? { source: ref(node.source) } : {}), axis: node.axis, spacing: node.spacing, count: node.count, axis2: node.axis2, spacing2: node.spacing2, count2: node.count2 };
    case 'circular-pattern': return { ...at, kind: 'circular-pattern', target: ref(node.parent), ...(node.axisVector ? { axisVector: node.axisVector } : { axis: node.axis }), angle: node.angle, count: node.count, ...(node.pivot ? { pivot: node.pivot } : {}), ...(node.result ? { result: node.result } : {}) } as CadPartFeature;
    case 'split': {
      const toolKind = node.toolKind ?? (node.toolSketch !== undefined ? 'sketch' : node.toolSurface !== undefined ? 'surface' : 'plane');
      if (toolKind === 'sketch' && node.toolSketch !== undefined) {
        return { ...at, kind: 'split', target: ref(node.parent), toolKind: 'sketch', toolSketch: id(node.toolSketch), ...(node.outputSide ? { outputSide: node.outputSide } : {}) };
      }
      if (toolKind === 'surface' && node.toolSurface !== undefined) {
        return { ...at, kind: 'split', target: ref(node.parent), toolKind: 'surface', toolSurface: ref(node.toolSurface), ...(node.outputSide ? { outputSide: node.outputSide } : {}) };
      }
      return { ...at, kind: 'split', target: ref(node.parent), ...(node.normal ? { normal: node.normal } : { axis: node.axis }), at: node.at, ...(node.outputSide ? { outputSide: node.outputSide } : {}) };
    }
    case 'carve-views': return {
      ...at,
      kind: 'carve-views',
      views: node.views.map(id),
      ...(node.autoAlignCenters ? { autoAlignCenters: true } : {}),
      ...(node.extrusionMarginMM !== undefined ? { extrusionMarginMM: node.extrusionMarginMM } : {}),
      ...(node.softFilletRadius !== undefined ? { softFilletRadius: node.softFilletRadius } : {}),
    };
    case 'separate': return { ...at, kind: 'separate', target: ref(node.parent) };
    case 'decimate': return { ...at, kind: 'decimate', target: ref(node.parent), ...(node.ratio !== undefined ? { ratio: node.ratio } : {}), ...(node.triangles !== undefined ? { triangles: node.triangles } : {}), ...(node.maxError !== undefined ? { maxError: node.maxError } : {}), ...(node.featureAngle !== undefined ? { featureAngle: node.featureAngle } : {}) };
    case 'convert-mesh-to-cad': return {
      ...at,
      kind: 'convert-mesh-to-cad',
      target: ref(node.parent),
      ...(node.planarAngle !== undefined ? { planarAngle: node.planarAngle } : {}),
      ...(node.smoothAngle !== undefined ? { smoothAngle: node.smoothAngle } : {}),
      ...(node.residualTolerance !== undefined ? { residualTolerance: node.residualTolerance } : {}),
      ...(node.keepUnrecognizedFacets !== undefined ? { keepUnrecognizedFacets: node.keepUnrecognizedFacets } : {}),
    };
    case 'fit-mesh-section': return {
      ...at,
      kind: 'fit-mesh-section',
      target: ref(node.target),
      ...(node.planeRef !== undefined ? { planeRef: id(node.planeRef) } : node.plane !== undefined ? { plane: node.plane } : {}),
      ...(node.offset !== undefined ? { offset: node.offset } : {}),
      ...(node.lineTolerance !== undefined ? { lineTolerance: node.lineTolerance } : {}),
      ...(node.arcTolerance !== undefined ? { arcTolerance: node.arcTolerance } : {}),
      ...(node.minCircleVertices !== undefined ? { minCircleVertices: node.minCircleVertices } : {}),
    };
    case 'sweep': return {
      ...at,
      kind: 'sweep',
      sketch: id(node.sketch),
      path: node.path.map(st => st.kind === 'straight'
        ? { kind: 'straight' as const, length: st.length }
        : { kind: 'bend' as const, radius: st.radius, angle: st.angle, toward: st.toward }),
    };
    case 'sweep-curve': return { ...at, kind: 'sweep-curve', sketch: id(node.sketch),
      ...(node.pathNode !== undefined
        ? { pathCurve: node.pathPiece !== undefined ? `${id(node.pathNode)}/${node.pathPiece}` : id(node.pathNode) }
        : { path: node.path }),
      ...(node.guide !== undefined ? { guide: node.guide?.path ?? node.guide } : {}),
      ...(node.sectionLaw !== undefined ? { sectionLaw: node.sectionLaw } : {}),
      ...(node.frameLaw !== undefined ? { frameLaw: node.frameLaw } : {}),
      ...(node.corrugation !== undefined ? { corrugation: node.corrugation } : {}),
      ...(node.mode !== undefined ? { mode: node.mode } : {}) };
    case 'project-curve': return { ...at, kind: 'project-curve', target: ref(node.parent), faces: [...node.faces],
      ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
      ...(node.curves !== undefined ? { curves: structuredClone(node.curves) } : {}),
      mode: node.mode,
      ...(node.direction !== undefined ? { direction: [...node.direction] } : {}),
      ...(node.trimToFace !== undefined ? { trimToFace: node.trimToFace } : {}),
      ...expectOf(node, node.faces) };
    case 'surface-emboss': {
      if (node.text !== undefined) {
        throw refusal('BAD_REFERENCE', 'Surface emboss: a text surface-emboss requires complete feature expansion.', { source: 'surface-emboss' });
      }
      return {
        ...at,
        kind: 'surface-emboss',
        target: ref(node.parent),
        faces: [...node.faces],
        ...(node.sketch !== undefined ? { sketch: id(node.sketch) } : {}),
        ...(node.sketches?.length ? { sketches: node.sketches.map(id) } : {}),
        mode: node.mode,
        ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
        ...(node.projection !== undefined ? { projection: node.projection } : {}),
        ...(node.direction !== undefined ? { direction: [...node.direction] as [number, number, number] } : {}),
        ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}),
        ...(node.tangentChain ? { tangentChain: true } : {}),
        ...(node.offsetX !== undefined && node.offsetX !== 0 ? { offsetX: node.offsetX } : {}),
        ...(node.offsetY !== undefined && node.offsetY !== 0 ? { offsetY: node.offsetY } : {}),
        ...(node.rotationDeg !== undefined && node.rotationDeg !== 0 ? { rotation: node.rotationDeg } : {}),
        ...expectOf(node, node.faces),
      };
    }
    case 'loft': {
      const guidedOrFramed = Object.hasOwn(node, 'guide') || Object.hasOwn(node, 'guides') || node.sections.some(s => Object.hasOwn(s, 'frame'));
      return { ...at, kind: 'loft',
        // Preserve authored values for guided, framed, and sketch-plane 3D kernel admission.
        sections: node.sections.map(s => ({ ...structuredClone(s), sketch: id(s.sketch) })),
        ...(guidedOrFramed ? (Object.hasOwn(node, 'smooth') ? { smooth: structuredClone(node.smooth) } : {}) : (node.smooth ? { smooth: true } : {})),
        ...(node.closed ? { closed: true } : {}),
        ...(Object.hasOwn(node, 'guide') ? { guide: structuredClone(node.guide) } : {}),
        ...(Object.hasOwn(node, 'guides') ? { guides: structuredClone(node.guides) } : {}),
        ...(node.startContinuity !== undefined ? { startContinuity: node.startContinuity } : {}),
        ...(node.endContinuity !== undefined ? { endContinuity: node.endContinuity } : {}),
      };
    }
    case 'import': return { ...at, kind: 'import', step: node.step, ...((node.solids ?? 1) > 1 ? { each: true } : {}) };
    default:
      return undefined;
  }
}
