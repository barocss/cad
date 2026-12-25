// Extensions for sheet-flat.ts:
// - Swept curved path flange unfolding (toroidal bends + cylindrical/conical legs -> curved FlatBend + annular FlatLoop)
// - Formed stiffening bead handling (suppress internal non-pierced hole loops, project centerlines/outlines -> FlatFormFeature)
// - DXF layer/entity augmentation (ARC bends + FORM_UP / FORM_DOWN / FORM_NOTES when forms exist)
import { booleanCurveRegions, regionArea, type CurveRegion2, type CurveSegment2, type XY } from '@barocss/cad/plugin';
import type { DxfDocument, DxfEntity, DxfLayer } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';
import { add } from '@barocss/cad/plugin';
import {
  bendAllowance,
  bendTableProblem,
  lookupBend,
  type BendTable,
  type SheetBendReport,
  type SheetCurvedBendReport,
  type SheetFormFeature,
  type SheetFormKind,
  type SheetFormSegment,
} from './sheet-metal.js';
import type { FlatBend, FlatLoop, FlatPatternErrorCode, FlatSegment } from './sheet-flat.js';

export interface FlatFormFeature {
  readonly id: string;
  readonly kind: SheetFormKind;
  readonly endCondition: 'rounded' | 'lance' | 'flat';
  readonly direction: 'up' | 'down';
  readonly width: number;
  readonly depth: number;
  readonly closed: boolean;
  readonly centerline: readonly FlatSegment[];
  readonly outline: readonly (readonly FlatSegment[])[];
  readonly lanceCuts?: readonly (readonly FlatSegment[])[];
  readonly labelAt: XY;
  /** Pre-pierced pilot hole diameter in mm for burring / extruded-hole forms (#5312). */
  readonly pilotHoleDiameter?: number;
  /** Finished outer collar diameter in mm for burring / extruded-hole forms (#5312). */
  readonly outerDiameter?: number;
}

export interface PlanarDevTransform {
  readonly origin: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly mapOrigin2D: XY;
  readonly mapX2D: XY;
  readonly mapY2D: XY;
  readonly flipped: boolean;
}

const normDeg360 = (d: number) => {
  const x = ((d % 360) + 360) % 360;
  return Math.abs(x - 360) < 1e-9 ? 0 : +x.toFixed(12);
};

function projectTo2D(dev: PlanarDevTransform, p3: readonly [number, number, number]): XY {
  const dx = p3[0] - dev.origin[0], dy = p3[1] - dev.origin[1], dz = p3[2] - dev.origin[2];
  const u = dx * dev.xAxis[0] + dy * dev.xAxis[1] + dz * dev.xAxis[2];
  const v = dx * dev.yAxis[0] + dy * dev.yAxis[1] + dz * dev.yAxis[2];
  return [
    dev.mapOrigin2D[0] + u * dev.mapX2D[0] + v * dev.mapY2D[0],
    dev.mapOrigin2D[1] + u * dev.mapX2D[1] + v * dev.mapY2D[1],
  ];
}

function projectFormSegments(segs: readonly SheetFormSegment[], dev: PlanarDevTransform): FlatSegment[] {
  return segs.map(s => {
    if (s.kind === 'line') {
      return { kind: 'line', a: projectTo2D(dev, s.from), b: projectTo2D(dev, s.to) };
    }
    const start = projectTo2D(dev, s.from);
    const end = projectTo2D(dev, s.to);
    const center = projectTo2D(dev, s.center);
    const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
    return { kind: 'arc', center, radius, start, end, ccw: dev.flipped ? !s.ccw : s.ccw };
  });
}

export function shiftFlatSegment(s: FlatSegment, dx: number, dy: number): FlatSegment {
  if (s.kind === 'line') return { kind: 'line', a: [s.a[0] + dx, s.a[1] + dy], b: [s.b[0] + dx, s.b[1] + dy] };
  if (s.kind === 'arc') return { ...s, center: [s.center[0] + dx, s.center[1] + dy], start: [s.start[0] + dx, s.start[1] + dy], end: [s.end[0] + dx, s.end[1] + dy] };
  return { ...s, control: s.control.map(p => [p[0] + dx, p[1] + dy]) };
}

/** Build a DevTransform on a planar face mapped into unshifted flat pattern coordinates. */
export function makeFaceDevTransform(
  faceOrigin: Point,
  faceX: Point,
  faceY: Point,
  mapPt2D: (p3: Point) => XY,
): PlanarDevTransform {
  const o2 = mapPt2D(faceOrigin);
  const px = mapPt2D(add(faceOrigin, faceX));
  const py = mapPt2D(add(faceOrigin, faceY));
  const mx: XY = [px[0] - o2[0], px[1] - o2[1]];
  const my: XY = [py[0] - o2[0], py[1] - o2[1]];
  const flipped = mx[0] * my[1] - mx[1] * my[0] < 0;
  return {
    origin: faceOrigin,
    xAxis: faceX,
    yAxis: faceY,
    mapOrigin2D: o2,
    mapX2D: mx,
    mapY2D: my,
    flipped,
  };
}

/** Project formed features onto their unfolded planar faces or bend lines in unshifted flat coordinates. */
export function projectSheetForms(
  forms: readonly SheetFormFeature[],
  faceDevByFaceName: ReadonlyMap<string, PlanarDevTransform>,
  bends: readonly FlatBend[] = [],
): FlatFormFeature[] {
  const stripSuffix = (n: string) => n.replace(/#\d+$/, '');
  const out: FlatFormFeature[] = [];
  for (const form of forms) {
    const dev = faceDevByFaceName.get(form.face);
    if (!dev) {
      // Bend gussets sit on cylindrical bend faces rather than planar skins: project onto matching FlatBend (#5312).
      if (form.kind === 'gusset' && bends.length > 0) {
        const targetBase = stripSuffix(form.face);
        const match =
          bends.find(b => b.name === form.face || b.name === targetBase || b.faces.some(bf => bf === form.face || stripSuffix(bf) === targetBase))
          ?? (bends.length === 1 ? bends[0] : undefined);
        if (match) {
          const [p0, p1] = match.centre;
          const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
          const L = Math.hypot(dx, dy);
          const ux = L > 1e-9 ? dx / L : 1, uy = L > 1e-9 ? dy / L : 0;
          const vx = -uy, vy = ux;
          const mid: XY = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
          const hw = Math.max(0.5, form.width * 0.5);
          const hd = Math.max(0.5, form.depth * 0.5);
          const pt = (au: number, av: number): XY => [mid[0] + au * ux + av * vx, mid[1] + au * uy + av * vy];
          const c0 = pt(-hw, -hd), c1 = pt(hw, -hd), c2 = pt(hw, hd), c3 = pt(-hw, hd);
          out.push({
            id: form.id,
            kind: form.kind,
            endCondition: form.endCondition,
            direction: form.direction,
            width: form.width,
            depth: form.depth,
            closed: form.closed,
            centerline: [{ kind: 'line', a: pt(0, -hd), b: pt(0, hd) }],
            outline: [[
              { kind: 'line', a: c0, b: c1 },
              { kind: 'line', a: c1, b: c2 },
              { kind: 'line', a: c2, b: c3 },
              { kind: 'line', a: c3, b: c0 },
            ]],
            labelAt: mid,
          });
        }
      }
      continue;
    }
    const centerline = projectFormSegments(form.centerline3D, dev);
    const outline = form.footprint3D.map(loop => projectFormSegments(loop, dev));
    const lanceCuts = form.lanceCuts3D?.map(loop => projectFormSegments(loop, dev));
    const first = centerline[0];
    let labelAt: XY = [0, 0];
    if (first?.kind === 'line') labelAt = [(first.a[0] + first.b[0]) / 2, (first.a[1] + first.b[1]) / 2];
    else if (first?.kind === 'arc') labelAt = [first.start[0], first.start[1]];
    out.push({
      id: form.id,
      kind: form.kind,
      endCondition: form.endCondition,
      direction: form.direction,
      width: form.width,
      depth: form.depth,
      closed: form.closed,
      centerline,
      outline,
      ...(lanceCuts?.length ? { lanceCuts } : {}),
      labelAt,
      ...(form.pilotHoleDiameter !== undefined ? { pilotHoleDiameter: form.pilotHoleDiameter } : {}),
      ...(form.outerDiameter !== undefined ? { outerDiameter: form.outerDiameter } : {}),
    });
  }
  return out;
}

export function shiftFormFeature(f: FlatFormFeature, dx: number, dy: number): FlatFormFeature {
  return {
    ...f,
    centerline: f.centerline.map(s => shiftFlatSegment(s, dx, dy)),
    outline: f.outline.map(loop => loop.map(s => shiftFlatSegment(s, dx, dy))),
    ...(f.lanceCuts ? { lanceCuts: f.lanceCuts.map(loop => loop.map(s => shiftFlatSegment(s, dx, dy))) } : {}),
    labelAt: [f.labelAt[0] + dx, f.labelAt[1] + dy],
  };
}

function flatToCurveSeg2(s: FlatSegment): CurveSegment2 {
  if (s.kind === 'line') return { kind: 'line', a: s.a, b: s.b };
  if (s.kind === 'spline') throw new Error('spline segment not supported in curved flange union');
  const a0 = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
  const a1 = Math.atan2(s.end[1] - s.center[1], s.end[0] - s.center[0]);
  let sweep = a1 - a0;
  if (s.ccw) {
    while (sweep <= 1e-9) sweep += 2 * Math.PI;
  } else {
    while (sweep >= -1e-9) sweep -= 2 * Math.PI;
  }
  return { kind: 'arc', c: s.center, r: s.radius, t0: a0, sweep };
}

function curveSeg2ToFlat(s: CurveSegment2): FlatSegment {
  if (s.kind === 'line') return { kind: 'line', a: s.a, b: s.b };
  if (s.kind === 'curve') {
    return { kind: 'line', a: s.f(s.t0), b: s.f(s.t1) };
  }
  const start: XY = [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)];
  const end: XY = [s.c[0] + s.r * Math.cos(s.t0 + s.sweep), s.c[1] + s.r * Math.sin(s.t0 + s.sweep)];
  return { kind: 'arc', center: s.c, radius: s.r, start, end, ccw: s.sweep >= 0 };
}

/** Develop curved path flange bends & annular flat regions on their base skin plane and merge with planar loops. */
export function unfoldCurvedPathFlanges(params: {
  readonly baseLoops: readonly FlatLoop[];
  readonly bends: readonly SheetBendReport[];
  readonly curvedBends: readonly SheetCurvedBendReport[];
  readonly thickness: number;
  readonly kFactor?: number;
  readonly bendTable?: BendTable;
  readonly baseDev: PlanarDevTransform;
  readonly fail: (code: FlatPatternErrorCode, msg: string) => never;
}): {
  readonly loops: FlatLoop[];
  readonly curvedFlatBends: FlatBend[];
} {
  const { baseLoops, bends, curvedBends, thickness: T, kFactor, bendTable, baseDev, fail } = params;
  if (!curvedBends.length) return { loops: [...baseLoops], curvedFlatBends: [] };

  const stripRegions: CurveRegion2[] = [];
  const curvedFlatBends: FlatBend[] = [];

  for (const cb of curvedBends) {
    const bReport = bends.find(b => b.name === cb.name);
    if (!bReport) continue;
    let k = kFactor;
    let tableUse = bReport.table;
    const angleRad = (bReport.angle * Math.PI) / 180;
    if (bendTable) {
      const p = bendTableProblem(bendTable);
      if (p) fail('NOT_A_SHEET', p);
      const res = lookupBend(bendTable, T, bReport.radius, angleRad);
      if ('miss' in res) return fail('BEND_TABLE_MISS', res.miss);
      k = res.kFactor;
      tableUse = res.use;
    }
    const useK = k ?? bReport.kFactor;
    const ba = bendAllowance(angleRad, bReport.radius, T, useK);

    const c2 = projectTo2D(baseDev, cb.center);
    const s2 = projectTo2D(baseDev, cb.spanStart);
    const e2 = projectTo2D(baseDev, cb.spanEnd);
    const r0 = Math.hypot(s2[0] - c2[0], s2[1] - c2[1]);
    const a0 = Math.atan2(s2[1] - c2[1], s2[0] - c2[0]);
    const sweep2D = baseDev.flipped ? -cb.sweepRad : cb.sweepRad;
    const totalExt = ba + cb.straightLength;
    const rMid = r0 + cb.radialSign * (ba / 2);
    const rTan1 = r0 + cb.radialSign * ba;
    const rTip = r0 + cb.radialSign * totalExt;
    if (!(rMid > 1e-3 && rTip > 1e-3)) {
      fail('FLAT_OVERLAPS', 'unfolded curved path flange collapses past arc center');
    }

    const ptAt = (r: number, a: number): XY => [c2[0] + r * Math.cos(a), c2[1] + r * Math.sin(a)];
    const arcFrom = ptAt(rMid, a0), arcTo = ptAt(rMid, a0 + sweep2D);
    const ccw = sweep2D >= 0;
    curvedFlatBends.push({
      name: cb.name,
      direction: cb.direction,
      angle: bReport.angle,
      includedAngle: 180 - bReport.angle,
      radius: bReport.radius,
      kFactor: useK,
      allowance: ba,
      centre: [arcFrom, arcTo],
      tangents: [
        [ptAt(r0, a0), ptAt(r0, a0 + sweep2D)],
        [ptAt(rTan1, a0), ptAt(rTan1, a0 + sweep2D)],
      ],
      faces: [bReport.inner, bReport.outer].sort(),
      arc: { center: c2, radius: rMid, start: arcFrom, end: arcTo, ccw },
      ...(tableUse ? { table: tableUse } : {}),
    });

    const innerP0 = s2, innerP1 = e2;
    const outerP0 = ptAt(rTip, a0), outerP1 = ptAt(rTip, a0 + sweep2D);
    const segs: CurveSegment2[] = [
      { kind: 'arc', c: c2, r: r0, t0: a0 + sweep2D, sweep: -sweep2D },
      { kind: 'line', a: innerP0, b: outerP0 },
      { kind: 'arc', c: c2, r: rTip, t0: a0, sweep: sweep2D },
      { kind: 'line', a: outerP1, b: innerP1 },
    ];
    const normalizedArea = regionArea({ outer: segs, holes: [] });
    const orientedOuter = normalizedArea >= 0
      ? segs
      : [...segs].reverse().map(s =>
          s.kind === 'line'
            ? { kind: 'line' as const, a: s.b, b: s.a }
            : s.kind === 'arc'
              ? { kind: 'arc' as const, c: s.c, r: s.r, t0: s.t0 + s.sweep, sweep: -s.sweep }
              : s,
        );
    stripRegions.push({ outer: orientedOuter, holes: [] });
  }

  const outers = baseLoops.filter(l => l.outer).map(l => l.segments.map(flatToCurveSeg2));
  const holes = baseLoops.filter(l => !l.outer).map(l => l.segments.map(flatToCurveSeg2));
  let acc: CurveRegion2[] = outers.map((outer, idx) => ({ outer, holes: idx === 0 ? holes : [] }));
  const tol = 1e-4;
  for (const sr of stripRegions) {
    const accRings: readonly (readonly CurveSegment2[])[] = acc.flatMap(r => [r.outer, ...r.holes]);
    acc = booleanCurveRegions(accRings, [sr.outer, ...sr.holes], 'union', tol);
  }

  const mergedLoops: FlatLoop[] = [];
  for (const reg of acc) {
    mergedLoops.push({
      outer: true,
      segments: reg.outer.map(curveSeg2ToFlat),
      area: regionArea({ outer: reg.outer, holes: [] }),
    });
    for (const h of reg.holes) {
      mergedLoops.push({
        outer: false,
        segments: h.map(curveSeg2ToFlat),
        area: regionArea({ outer: h, holes: [] }),
      });
    }
  }
  return { loops: mergedLoops, curvedFlatBends };
}

/** Augment a FlatPattern DXF document with curved bend ARCs and formed bead FORM_UP / FORM_DOWN / FORM_NOTES layers. */
export function augmentFlatPatternDxf(params: {
  readonly doc: DxfDocument;
  readonly bends: readonly FlatBend[];
  readonly forms: readonly FlatFormFeature[] | undefined;
  readonly includeBendLines: boolean;
  readonly includeBendNotes: boolean;
  readonly profile: string;
  readonly textHeight: number;
}): DxfDocument {
  const { doc, bends, forms, includeBendLines, includeBendNotes, profile, textHeight } = params;
  const curvedBends = bends.filter(b => b.arc !== undefined);
  const hasForms = (forms?.length ?? 0) > 0;
  if (!curvedBends.length && !hasForms) return doc;

  const layers: DxfLayer[] = [...(doc.layers ?? [])];
  const layerNames = new Set(layers.map(l => l.name));
  let entities: DxfEntity[] = [...doc.entities];

  if (curvedBends.length && includeBendLines) {
    const chordKeys = new Set(
      curvedBends.map(b => `${+b.centre[0][0].toFixed(4)},${+b.centre[0][1].toFixed(4)}|${+b.centre[1][0].toFixed(4)},${+b.centre[1][1].toFixed(4)}`),
    );
    entities = entities.filter(e => {
      if (e.type !== 'line' || (e.layer !== 'BEND_UP' && e.layer !== 'BEND_DOWN')) return true;
      const k = `${+e.a[0].toFixed(4)},${+e.a[1].toFixed(4)}|${+e.b[0].toFixed(4)},${+e.b[1].toFixed(4)}`;
      return !chordKeys.has(k);
    });
    for (const b of curvedBends) {
      const a = b.arc!;
      const layer = b.direction === 'up' ? 'BEND_UP' : 'BEND_DOWN';
      const deg = (p: XY) => (Math.atan2(p[1] - a.center[1], p[0] - a.center[0]) * 180) / Math.PI;
      const [pStart, pEnd] = a.ccw ? [a.start, a.end] : [a.end, a.start];
      entities.push({
        type: 'arc',
        layer,
        center: a.center,
        radius: a.radius,
        start: normDeg360(deg(pStart)),
        end: normDeg360(deg(pEnd)),
      });
    }
  }

  if (hasForms && profile !== 'cut-only') {
    for (const [name, color] of [
      ['FORM_UP', 6],
      ['FORM_DOWN', 4],
      ['FORM_NOTES', 7],
    ] as const) {
      if (!layerNames.has(name)) {
        layers.push({ name, color });
        layerNames.add(name);
      }
    }
    const pushSegs = (layer: string, segs: readonly FlatSegment[]) => {
      for (const s of segs) {
        if (s.kind === 'line') {
          entities.push({ type: 'line', a: s.a, b: s.b, layer });
        } else if (s.kind === 'arc') {
          const deg = (p: XY) => (Math.atan2(p[1] - s.center[1], p[0] - s.center[0]) * 180) / Math.PI;
          const closed = Math.hypot(s.start[0] - s.end[0], s.start[1] - s.end[1]) < 1e-7;
          if (closed) entities.push({ type: 'circle', center: s.center, radius: s.radius, layer });
          else {
            const [pStart, pEnd] = s.ccw ? [s.start, s.end] : [s.end, s.start];
            entities.push({ type: 'arc', center: s.center, radius: s.radius, start: normDeg360(deg(pStart)), end: normDeg360(deg(pEnd)), layer });
          }
        }
      }
    };
    for (const form of forms!) {
      const layer = form.direction === 'up' ? 'FORM_UP' : 'FORM_DOWN';
      pushSegs(layer, form.centerline);
      for (const fp of form.outline) pushSegs(layer, fp);
      if (includeBendNotes) {
        let label: string;
        if (form.kind === 'extruded-hole') {
          const pilot = form.pilotHoleDiameter !== undefined ? ` PILOT Ø${+form.pilotHoleDiameter.toFixed(2)}` : '';
          label = `BURRING Ø${+form.width.toFixed(2)}×${+form.depth.toFixed(2)}${pilot} ${form.direction.toUpperCase()}`;
        } else if (form.kind === 'gusset') {
          label = `GUSSET ${+form.width.toFixed(2)}×${+form.depth.toFixed(2)}`;
        } else {
          const kindTag = form.kind.toUpperCase().replace(/-/g, ' ');
          label = `${kindTag} ${form.direction.toUpperCase()} ${form.endCondition.toUpperCase()} W${+form.width.toFixed(2)} D${+form.depth.toFixed(2)}`;
        }
        entities.push({
          type: 'text',
          layer: 'FORM_NOTES',
          at: form.labelAt,
          height: textHeight,
          text: label,
          align: 'center',
        });
      }
    }
  }

  return { ...doc, layers, entities };
}
