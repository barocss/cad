// Internal NURBS surface construction and watertight analytic/mesh solid B-Rep synthesis (#3498, #4401, #4211, #4608).
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepFromTriangles,
  brepMassProperties,
  mergeBreps,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
  type Curve,
  type Point,
  type Surface,
} from '@barocss/cad';
import {
  add,
  buildBrep,
  checkBrep,
  cross,
  dist,
  dot,
  scale,
  weldPoints27,
  type Brep,
} from '@barocss/cad/plugin';
import {
  CONV_CIRCLE_KNOTS_9,
  CONV_CIRCLE_WEIGHTS_9,
  CONV_CIRCLE_XY_9,
  CONV_HALF_ARC_KNOTS_5,
  CONV_HALF_ARC_WEIGHTS_5,
  convOrthoBasis,
  convUnitSafe,
  type ConvTriInfo,
  type FittedAnalyticPrimitive,
  type FittedCylinderParams,
  type FittedPlaneParams,
  type FittedSphereParams,
  type FittedTorusParams,
  type ScanTriangleMesh,
} from './convergent-mesh-fit-internal.js';

export interface SegmentedMeshPrimitiveRegion {
  readonly regionId: string;
  readonly primitive: FittedAnalyticPrimitive;
  readonly triangleIndices: readonly number[];
  readonly vertexCount: number;
  readonly rmsDeviationMM: number;
  readonly maxDeviationMM: number;
  readonly surface: Surface;
}


export interface ConvMeshEdgeTopology {
  readonly openBoundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly reversedEdgeCount: number;
  readonly watertight: boolean;
}

/**
 * Analyze welded mesh edge topology: requires strictly 2 opposite-sense half-edges on every
 * shared edge (rejecting open cnt === 1, non-manifold cnt > 2, and reversed orientation) (#3814).
 */
export function convAnalyzeMeshTopology(positions: readonly Point[], indices: readonly number[]): ConvMeshEdgeTopology {
  // Weld vertices within 1e-4 mm via 27-neighbor spatial hash so clipped/capped shared edges match accurately
  const { remap } = weldPoints27(positions, 1e-4);
  const edgeHalfCounts = new Map<string, [number, number]>();
  let validTriangles = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]];
    const b = remap[indices[i + 1]];
    const c = remap[indices[i + 2]];
    if (a === b || b === c || c === a) continue;
    validTriangles++;
    const pairs: readonly (readonly [number, number])[] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0];
      const v = pairs[k][1];
      const forward = u < v;
      const ek = forward ? `${u}|${v}` : `${v}|${u}`;
      let counts = edgeHalfCounts.get(ek);
      if (!counts) {
        counts = [0, 0];
        edgeHalfCounts.set(ek, counts);
      }
      if (forward) counts[0]++;
      else counts[1]++;
    }
  }
  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let reversedEdgeCount = 0;
  for (const [fwd, rev] of edgeHalfCounts.values()) {
    const total = fwd + rev;
    if (total === 1) {
      openBoundaryEdgeCount++;
    } else if (total > 2) {
      nonManifoldEdgeCount++;
    } else if (fwd !== 1 || rev !== 1) {
      reversedEdgeCount++;
    }
  }
  const watertight =
    validTriangles > 0
    && openBoundaryEdgeCount === 0
    && nonManifoldEdgeCount === 0
    && reversedEdgeCount === 0;
  return { openBoundaryEdgeCount, nonManifoldEdgeCount, reversedEdgeCount, watertight };
}

/** Build exact rational degree-2 unit circle (or partial arc) poles, weights, and clamped knots. */
function convBuildCircleArc(range?: readonly [number, number]): {
  readonly xy: readonly (readonly [number, number])[];
  readonly weights: readonly number[];
  readonly knots: readonly number[];
} {
  if (!range) {
    return { xy: CONV_CIRCLE_XY_9, weights: CONV_CIRCLE_WEIGHTS_9, knots: CONV_CIRCLE_KNOTS_9 };
  }
  const [a0, a1] = range;
  const sweep = a1 - a0;
  if (sweep >= 2 * Math.PI - 1e-4) {
    return { xy: CONV_CIRCLE_XY_9, weights: CONV_CIRCLE_WEIGHTS_9, knots: CONV_CIRCLE_KNOTS_9 };
  }
  const spans = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
  const dTheta = sweep / spans;
  const wMid = Math.cos(dTheta / 2);
  const xy: Array<readonly [number, number]> = [];
  const weights: number[] = [];
  const knots: number[] = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const tA = a0 + s * dTheta;
    const tM = tA + dTheta / 2;
    if (s === 0) {
      xy.push([Math.cos(tA), Math.sin(tA)]);
      weights.push(1);
    }
    xy.push([Math.cos(tM) / wMid, Math.sin(tM) / wMid]);
    weights.push(wMid);
    const tB = a0 + (s + 1) * dTheta;
    xy.push([Math.cos(tB), Math.sin(tB)]);
    weights.push(1);
    if (s + 1 < spans) {
      const k = (s + 1) / spans;
      knots.push(k, k);
    }
  }
  knots.push(1, 1, 1);
  return { xy, weights, knots };
}

export function convBuildSurfaceForPrimitive(id: string, prim: FittedAnalyticPrimitive): Surface {
  if (prim.kind === 'plane') {
    const pad = 1e-4;
    const u0 = prim.minU - pad;
    const u1 = prim.maxU + pad;
    const v0 = prim.minV - pad;
    const v1 = prim.maxV + pad;
    const p00 = add(add(prim.origin, scale(prim.uAxis, u0)), scale(prim.vAxis, v0));
    const p01 = add(add(prim.origin, scale(prim.uAxis, u0)), scale(prim.vAxis, v1));
    const p10 = add(add(prim.origin, scale(prim.uAxis, u1)), scale(prim.vAxis, v0));
    const p11 = add(add(prim.origin, scale(prim.uAxis, u1)), scale(prim.vAxis, v1));
    return {
      kind: 'surface',
      id,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [p00, p01],
        [p10, p11],
      ],
      weights: [
        [1, 1],
        [1, 1],
      ],
    };
  }

  if (prim.kind === 'cylinder') {
    // Exact degree-2x1 rational NURBS cylinder (9-CP full circle with cos(pi/4) weights)
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const botCenter = add(prim.origin, scale(prim.axis, prim.minHeight));
    const topCenter = add(prim.origin, scale(prim.axis, prim.maxHeight));
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i < CONV_CIRCLE_XY_9.length; i++) {
      const [cx, cy] = CONV_CIRCLE_XY_9[i];
      const w = CONV_CIRCLE_WEIGHTS_9[i];
      const radial = add(scale(uAxis, cx * prim.radius), scale(vAxis, cy * prim.radius));
      controlPoints.push([add(botCenter, radial), add(topCenter, radial)]);
      weights.push([w, w]);
    }
    return {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU: [...CONV_CIRCLE_KNOTS_9],
      knotsV: [0, 0, 1, 1],
      controlPoints,
      weights,
    };
  }

  if (prim.kind === 'cone') {
    // Exact degree-2x1 rational NURBS cone surface matching (apex, axis, halfAngleRad, minHeight, maxHeight)
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const hApex = dot(prim.apex, prim.axis);
    const h0 = prim.minHeight;
    const h1 = prim.maxHeight;
    const tanA = Math.tan(prim.halfAngleRad);
    const r0 = Math.max(0, Math.abs(hApex - h0) * tanA);
    const r1 = Math.max(0, Math.abs(hApex - h1) * tanA);
    const c0 = add(prim.apex, scale(prim.axis, h0 - hApex));
    const c1 = add(prim.apex, scale(prim.axis, h1 - hApex));
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i < CONV_CIRCLE_XY_9.length; i++) {
      const [cx, cy] = CONV_CIRCLE_XY_9[i];
      const w = CONV_CIRCLE_WEIGHTS_9[i];
      const unitRad = add(scale(uAxis, cx), scale(vAxis, cy));
      controlPoints.push([add(c0, scale(unitRad, r0)), add(c1, scale(unitRad, r1))]);
      weights.push([w, w]);
    }
    return {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU: [...CONV_CIRCLE_KNOTS_9],
      knotsV: [0, 0, 1, 1],
      controlPoints,
      weights,
    };
  }

  if (prim.kind === 'torus') {
    // Exact degree-2x2 rational NURBS torus (full 360°x360° or partial uRange/vRange patch, #4401)
    const { u: uAxis, v: vAxis } = convOrthoBasis(prim.axis);
    const R = prim.majorRadius;
    const r = prim.minorRadius;
    const uArc = convBuildCircleArc(prim.uRange);
    const vArc = convBuildCircleArc(prim.vRange);
    const controlPoints: Point[][] = [];
    const weights: number[][] = [];
    for (let i = 0; i < uArc.xy.length; i++) {
      const [ux, uy] = uArc.xy[i];
      const wu = uArc.weights[i];
      const radialDir = add(scale(uAxis, ux), scale(vAxis, uy));
      const row: Point[] = [];
      const wRow: number[] = [];
      for (let j = 0; j < vArc.xy.length; j++) {
        const [vx, vy] = vArc.xy[j];
        const wv = vArc.weights[j];
        const rho = R + r * vx;
        const z = r * vy;
        row.push(add(add(prim.center, scale(radialDir, rho)), scale(prim.axis, z)));
        wRow.push(wu * wv);
      }
      controlPoints.push(row);
      weights.push(wRow);
    }
    return {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 2,
      knotsU: [...uArc.knots],
      knotsV: [...vArc.knots],
      controlPoints,
      weights,
    };
  }

  // Exact degree-2x2 rational NURBS sphere (9-CP equator x 5-CP meridian arc [-pi/2, +pi/2])
  const r = prim.radius;
  const meridianRZ: readonly (readonly [number, number])[] = [
    [0, -r],
    [r, -r],
    [r, 0],
    [r, r],
    [0, r],
  ];
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (let i = 0; i < CONV_CIRCLE_XY_9.length; i++) {
    const [ux, uy] = CONV_CIRCLE_XY_9[i];
    const wu = CONV_CIRCLE_WEIGHTS_9[i];
    const row: Point[] = [];
    const wRow: number[] = [];
    for (let j = 0; j < meridianRZ.length; j++) {
      const [rho, z] = meridianRZ[j];
      const wv = CONV_HALF_ARC_WEIGHTS_5[j];
      row.push([prim.center[0] + rho * ux, prim.center[1] + rho * uy, prim.center[2] + z]);
      wRow.push(wu * wv);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [...CONV_CIRCLE_KNOTS_9],
    knotsV: [...CONV_HALF_ARC_KNOTS_5],
    controlPoints,
    weights,
  };
}

function convBoundaryIsoCurve(s: Surface, side: 'v0' | 'v1' | 'u0' | 'u1', id: string): Curve {
  const nu = s.controlPoints.length;
  const nv = s.controlPoints[0].length;
  if (side === 'v0' || side === 'v1') {
    const j = side === 'v0' ? 0 : nv - 1;
    return {
      kind: 'curve',
      id,
      degree: s.degreeU,
      knots: [...s.knotsU],
      controlPoints: s.controlPoints.map((row) => [row[j][0], row[j][1], row[j][2]] as Point),
      weights: s.weights.map((row) => row[j]),
    };
  }
  const i = side === 'u0' ? 0 : nu - 1;
  return {
    kind: 'curve',
    id,
    degree: s.degreeV,
    knots: [...s.knotsV],
    controlPoints: s.controlPoints[i].map((pt) => [pt[0], pt[1], pt[2]] as Point),
    weights: [...s.weights[i]],
  };
}

function convCurveIsCollapsed(c: Curve, tol = 1e-6): boolean {
  const p0 = c.controlPoints[0];
  for (let i = 1; i < c.controlPoints.length; i++) {
    if (dist(p0, c.controlPoints[i]) > tol) return false;
  }
  return true;
}

function convCurvesCoincide(a: Curve, b: Curve, tol = 1e-5): boolean {
  if (a.controlPoints.length !== b.controlPoints.length || a.degree !== b.degree) return false;
  for (let i = 0; i < a.controlPoints.length; i++) {
    if (dist(a.controlPoints[i], b.controlPoints[i]) > tol) return false;
    if (Math.abs(a.weights[i] - b.weights[i]) > 1e-5) return false;
  }
  return true;
}

export function convBuildBrepFromRegions(id: string, regions: readonly SegmentedMeshPrimitiveRegion[]): Brep {
  const vertices: Array<{ id: string; point: Point }> = [];
  const edges: Array<{ id: string; curve: Curve; vertices: readonly [string, string] }> = [];
  const shells: Array<{
    id: string;
    closed: boolean;
    faces: Array<{
      id: string;
      surface: Surface;
      sense: 'forward';
      loops: readonly {
        kind: 'outer';
        uses: readonly { edge: string; sense: 'forward' | 'reversed' }[];
      }[];
    }>;
  }> = [];

  for (let ri = 0; ri < regions.length; ri++) {
    const s = regions[ri].surface;
    const nu = s.controlPoints.length;
    const nv = s.controlPoints[0].length;
    const localVerts: Array<{ id: string; point: Point }> = [];
    const getOrAddCornerVertex = (pt: Point): string => {
      for (const existing of localVerts) {
        if (dist(existing.point, pt) <= 1e-5) return existing.id;
      }
      const vid = `${id}_v_${ri}_${localVerts.length}`;
      const entry = { id: vid, point: pt };
      localVerts.push(entry);
      vertices.push(entry);
      return vid;
    };

    // Deduplicate periodic seam corner vertices (u=0/u=1 and/or v=0/v=1)
    const v0 = getOrAddCornerVertex(s.controlPoints[0][0]);
    const v1 = getOrAddCornerVertex(s.controlPoints[nu - 1][0]);
    const v2 = getOrAddCornerVertex(s.controlPoints[nu - 1][nv - 1]);
    const v3 = getOrAddCornerVertex(s.controlPoints[0][nv - 1]);

    const cV0 = convBoundaryIsoCurve(s, 'v0', `${id}_e_${ri}_0`);
    const cU1 = convBoundaryIsoCurve(s, 'u1', `${id}_e_${ri}_1`);
    const cV1 = convBoundaryIsoCurve(s, 'v1', `${id}_e_${ri}_2`);
    const cU0 = convBoundaryIsoCurve(s, 'u0', `${id}_e_${ri}_3`);

    const v0Collapsed = convCurveIsCollapsed(cV0);
    const v1Collapsed = convCurveIsCollapsed(cV1);
    const u0Collapsed = convCurveIsCollapsed(cU0);
    const u1Collapsed = convCurveIsCollapsed(cU1);

    const periodicU = !u0Collapsed && !u1Collapsed && convCurvesCoincide(cU0, cU1);
    const periodicV = !v0Collapsed && !v1Collapsed && convCurvesCoincide(cV0, cV1);

    const uses: Array<{ edge: string; sense: 'forward' | 'reversed' }> = [];
    let eV0Id: string | null = null;
    if (!v0Collapsed) {
      eV0Id = cV0.id;
      edges.push({ id: eV0Id, curve: cV0, vertices: [v0, v1] });
      uses.push({ edge: eV0Id, sense: 'forward' });
    }

    let eUSeamId: string | null = null;
    if (!u1Collapsed) {
      eUSeamId = cU1.id;
      edges.push({ id: eUSeamId, curve: cU1, vertices: [v1, v2] });
      uses.push({ edge: eUSeamId, sense: 'forward' });
    }

    if (!v1Collapsed) {
      if (periodicV && eV0Id) {
        uses.push({ edge: eV0Id, sense: 'reversed' });
      } else {
        edges.push({ id: cV1.id, curve: cV1, vertices: [v3, v2] });
        uses.push({ edge: cV1.id, sense: 'reversed' });
      }
    }

    if (!u0Collapsed) {
      if (periodicU && eUSeamId) {
        uses.push({ edge: eUSeamId, sense: 'reversed' });
      } else {
        edges.push({ id: cU0.id, curve: cU0, vertices: [v0, v3] });
        uses.push({ edge: cU0.id, sense: 'reversed' });
      }
    }

    const isClosedSurface =
      (periodicU && v0Collapsed && v1Collapsed) || (periodicU && periodicV);

    shells.push({
      id: `${id}_shell_${ri}`,
      closed: isClosedSurface,
      faces: [
        {
          id: regions[ri].regionId,
          surface: s,
          sense: 'forward',
          loops: [
            {
              kind: 'outer',
              uses,
            },
          ],
        },
      ],
    });
  }

  return buildBrep({
    source: { family: 'mesh-to-brep', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'sheet', shells }],
  });
}

/** Builds an exact watertight 2-half-cylinder analytic solid B-Rep along an arbitrary 3D axis. */
export function convBuildAnalyticCylinderBrep(
  id: string,
  origin: Point,
  axis: Point,
  radius: number,
  height: number,
): Brep {
  const w = convUnitSafe(axis);
  const { u: uAxis, v: vAxis } = convOrthoBasis(w);
  const botCenter: Point = [origin[0], origin[1], origin[2]];
  const topCenter: Point = add(botCenter, scale(w, height));

  const halfXY0: readonly (readonly [number, number])[] = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
  ];
  const halfXY1: readonly (readonly [number, number])[] = [
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
  ];

  const makeHalfArc = (arcId: string, center: Point, xy: readonly (readonly [number, number])[]): Curve => ({
    kind: 'curve',
    id: arcId,
    degree: 2,
    knots: [...CONV_HALF_ARC_KNOTS_5],
    controlPoints: xy.map(([cx, cy]) =>
      add(center, add(scale(uAxis, cx * radius), scale(vAxis, cy * radius))),
    ),
    weights: [...CONV_HALF_ARC_WEIGHTS_5],
  });

  const makeLine = (lineId: string, a: Point, b: Point): Curve => ({
    kind: 'curve',
    id: lineId,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  });

  const makeHalfCylSurface = (surfId: string, xy: readonly (readonly [number, number])[]): Surface => ({
    kind: 'surface',
    id: surfId,
    degreeU: 2,
    degreeV: 1,
    knotsU: [...CONV_HALF_ARC_KNOTS_5],
    knotsV: [0, 0, 1, 1],
    controlPoints: xy.map(([cx, cy]) => {
      const radial = add(scale(uAxis, cx * radius), scale(vAxis, cy * radius));
      return [add(botCenter, radial), add(topCenter, radial)];
    }),
    weights: CONV_HALF_ARC_WEIGHTS_5.map((wt) => [wt, wt]),
  });

  const pad = radius * 1.1;
  const makeCapPlane = (surfId: string, center: Point, flipV: boolean): Surface => {
    const vDir = flipV ? scale(vAxis, -1) : vAxis;
    const p00 = add(center, add(scale(uAxis, -pad), scale(vDir, -pad)));
    const p01 = add(center, add(scale(uAxis, -pad), scale(vDir, pad)));
    const p10 = add(center, add(scale(uAxis, pad), scale(vDir, -pad)));
    const p11 = add(center, add(scale(uAxis, pad), scale(vDir, pad)));
    return {
      kind: 'surface',
      id: surfId,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [p00, p01],
        [p10, p11],
      ],
      weights: [
        [1, 1],
        [1, 1],
      ],
    };
  };

  const pB0 = add(botCenter, scale(uAxis, radius));
  const pB1 = add(botCenter, scale(uAxis, -radius));
  const pT0 = add(topCenter, scale(uAxis, radius));
  const pT1 = add(topCenter, scale(uAxis, -radius));

  return buildBrep({
    source: { family: 'convergent-tool', id },
    vertices: [
      { id: `${id}_vb0`, point: pB0 },
      { id: `${id}_vb1`, point: pB1 },
      { id: `${id}_vt0`, point: pT0 },
      { id: `${id}_vt1`, point: pT1 },
    ],
    edges: [
      { id: `${id}_eb0`, curve: makeHalfArc(`${id}_eb0`, botCenter, halfXY0), vertices: [`${id}_vb0`, `${id}_vb1`] },
      { id: `${id}_eb1`, curve: makeHalfArc(`${id}_eb1`, botCenter, halfXY1), vertices: [`${id}_vb1`, `${id}_vb0`] },
      { id: `${id}_et0`, curve: makeHalfArc(`${id}_et0`, topCenter, halfXY0), vertices: [`${id}_vt0`, `${id}_vt1`] },
      { id: `${id}_et1`, curve: makeHalfArc(`${id}_et1`, topCenter, halfXY1), vertices: [`${id}_vt1`, `${id}_vt0`] },
      { id: `${id}_es0`, curve: makeLine(`${id}_es0`, pB0, pT0), vertices: [`${id}_vb0`, `${id}_vt0`] },
      { id: `${id}_es1`, curve: makeLine(`${id}_es1`, pB1, pT1), vertices: [`${id}_vb1`, `${id}_vt1`] },
    ],
    bodies: [
      {
        id: `${id}_body`,
        kind: 'solid',
        shells: [
          {
            id: `${id}_shell`,
            closed: true,
            faces: [
              {
                id: `${id}_cyl_0`,
                name: 'tool_cylinder_0',
                surface: makeHalfCylSurface(`${id}_cyl_0`, halfXY0),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_eb0`, sense: 'forward' },
                      { edge: `${id}_es1`, sense: 'forward' },
                      { edge: `${id}_et0`, sense: 'reversed' },
                      { edge: `${id}_es0`, sense: 'reversed' },
                    ],
                  },
                ],
              },
              {
                id: `${id}_cyl_1`,
                name: 'tool_cylinder_1',
                surface: makeHalfCylSurface(`${id}_cyl_1`, halfXY1),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_eb1`, sense: 'forward' },
                      { edge: `${id}_es0`, sense: 'forward' },
                      { edge: `${id}_et1`, sense: 'reversed' },
                      { edge: `${id}_es1`, sense: 'reversed' },
                    ],
                  },
                ],
              },
              {
                id: `${id}_cap_bot`,
                name: 'tool_cap_bot',
                surface: makeCapPlane(`${id}_cap_bot`, botCenter, true),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_eb1`, sense: 'reversed' },
                      { edge: `${id}_eb0`, sense: 'reversed' },
                    ],
                  },
                ],
              },
              {
                id: `${id}_cap_top`,
                name: 'tool_cap_top',
                surface: makeCapPlane(`${id}_cap_top`, topCenter, false),
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_et0`, sense: 'forward' },
                      { edge: `${id}_et1`, sense: 'forward' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
}

function convMeshSignedVolume(positions: readonly Point[], indices: readonly number[]): number {
  let vol6 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = positions[indices[i]];
    const b = positions[indices[i + 1]];
    const c = positions[indices[i + 2]];
    vol6 += dot(a, cross(b, c));
  }
  return vol6 / 6;
}

function convIsRegionSubsetWatertight(
  positions: readonly Point[],
  indices: readonly number[],
  triIndices: readonly number[],
): boolean {
  if (triIndices.length < 4) return false;
  const subIndices: number[] = new Array(triIndices.length * 3);
  for (let i = 0; i < triIndices.length; i++) {
    const t = triIndices[i] * 3;
    subIndices[i * 3] = indices[t];
    subIndices[i * 3 + 1] = indices[t + 1];
    subIndices[i * 3 + 2] = indices[t + 2];
  }
  return convAnalyzeMeshTopology(positions, subIndices).watertight;
}

function convBuildAnalyticClosedSphereSolid(id: string, sp: FittedSphereParams): Brep {
  const r = sp.radius;
  const rawSphere = revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, -r] },
      { kind: 'arc', start: [0, r], center: [0, 0], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return transformBrep(rawSphere, {
    matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0],
    offset: sp.center,
  });
}

function convBuildAnalyticClosedTorusSolid(id: string, tp: FittedTorusParams): Brep {
  const R = tp.majorRadius;
  const r = tp.minorRadius;
  const { u: uAxis } = convOrthoBasis(tp.axis);
  const wAxis = convUnitSafe(cross(uAxis, tp.axis));
  const rawTorus = revolveProfile({
    id,
    axis: { origin: [0, 0], direction: [0, 1] },
    profile: [
      { kind: 'arc', start: [R + r, 0], center: [R, 0], direction: 'ccw' },
      { kind: 'arc', start: [R - r, 0], center: [R, 0], direction: 'ccw' },
    ],
    angle: 360,
  });
  return transformBrep(rawTorus, {
    matrix: [
      uAxis[0], tp.axis[0], wAxis[0],
      uAxis[1], tp.axis[1], wAxis[1],
      uAxis[2], tp.axis[2], wAxis[2],
    ],
    offset: tp.center,
  });
}

function convBuildHalfSpaceBoxBrep(id: string, origin: Point, outNormal: Point, span: number): Brep {
  const n = convUnitSafe(outNormal);
  const { u, v } = convOrthoBasis(n);
  const raw = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-span, -span] },
        { kind: 'line', start: [span, -span] },
        { kind: 'line', start: [span, span] },
        { kind: 'line', start: [-span, span] },
      ],
      height: span,
      from: 0,
      tag: id,
    }),
    { id },
  );
  return transformBrep(raw, {
    matrix: [u[0], v[0], n[0], u[1], v[1], n[1], u[2], v[2], n[2]],
    offset: origin,
  });
}

/**
 * Reconstruct a closed watertight solid B-Rep from a watertight scan mesh:
 * 0) For single-shell or multi-shell disjoint closed full spheres and full tori (#4608),
 *    synthesize exact 2-face / 4-face revolved analytic solids compatible with `booleanAnalytic`.
 * 1) For a partial torus cut by datum plane(s) and optional cylindrical hole(s) (#4401),
 *    synthesize an exact analytic solid via `revolveProfile` + `booleanAnalytic`.
 * 2) For general multi-face watertight meshes (#4211), build a closed watertight solid via
 *    `brepFromTriangles` so `closed: true` and volume fidelity are preserved.
 */
export function convReconstructWatertightSolid(
  id: string,
  mesh: ScanTriangleMesh,
  regions: readonly SegmentedMeshPrimitiveRegion[],
  tris: readonly ConvTriInfo[],
  residualRegionIds: ReadonlySet<string>,
): Brep | null {
  const meshVol = Math.abs(convMeshSignedVolume(mesh.positions, mesh.indices));
  if (!(meshVol > 1e-9)) return null;

  let maxCoord = 1;
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    const m = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    if (m > maxCoord) maxCoord = m;
  }

  // Path 0: Single-shell or multi-shell disjoint closed full spheres & full tori (#4608)
  if (
    residualRegionIds.size === 0
    && regions.length >= 1
    && regions.every(
      (r) =>
        (r.primitive.kind === 'sphere'
          || (r.primitive.kind === 'torus' && !r.primitive.uRange && !r.primitive.vRange))
        && (regions.length === 1 || convIsRegionSubsetWatertight(mesh.positions, mesh.indices, r.triangleIndices)),
    )
  ) {
    try {
      const analyticSolids: Brep[] = [];
      for (let ri = 0; ri < regions.length; ri++) {
        const prim = regions[ri].primitive;
        if (prim.kind === 'sphere') {
          analyticSolids.push(convBuildAnalyticClosedSphereSolid(`${id}_sph_${ri}`, prim));
        } else if (prim.kind === 'torus') {
          analyticSolids.push(convBuildAnalyticClosedTorusSolid(`${id}_torus_${ri}`, prim));
        }
      }
      const combined =
        analyticSolids.length === 1
          ? analyticSolids[0]
          : mergeBreps(analyticSolids, { family: 'mesh-to-brep', id });
      if (
        checkBrep(combined, { strict: true }).valid
        && combined.bodies.length === analyticSolids.length
        && combined.bodies.every((b) => b.kind === 'solid')
        && combined.shells.every((s) => s.closed)
      ) {
        const solidVol = brepMassProperties(combined, 1).volume;
        if (Number.isFinite(solidVol) && Math.abs(solidVol - meshVol) / meshVol <= 0.08) {
          return combined;
        }
      }
    } catch {
      // Fall through to general watertight solid reconstruction if analytic synthesis fails.
    }
  }

  // Path 1: Analytic CSG solid for partial torus + planar cut caps + optional concave cylindrical bores (#4401)
  if (residualRegionIds.size === 0) {
    const torusRegs = regions.filter((r) => r.primitive.kind === 'torus');
    const planeRegs = regions.filter((r) => r.primitive.kind === 'plane');
    const cylRegs = regions.filter((r) => r.primitive.kind === 'cylinder');
    const otherRegs = regions.filter(
      (r) => r.primitive.kind !== 'torus' && r.primitive.kind !== 'plane' && r.primitive.kind !== 'cylinder',
    );
    if (
      torusRegs.length === 1
      && planeRegs.length >= 1
      && otherRegs.length === 0
      && cylRegs.every((r) => (r.primitive as FittedCylinderParams).isConcaveBore)
    ) {
      const tp = torusRegs[0].primitive as FittedTorusParams;
      if (tp.uRange || tp.vRange) {
        try {
          const R = tp.majorRadius;
          const r = tp.minorRadius;
          const { u: uAxis } = convOrthoBasis(tp.axis);
          const wAxis = convUnitSafe(cross(uAxis, tp.axis));
          const angleDeg = tp.uRange ? ((tp.uRange[1] - tp.uRange[0]) * 180) / Math.PI : 360;
          const startAngleDeg = tp.uRange ? (tp.uRange[0] * 180) / Math.PI : 0;
          const rawTorus = revolveProfile({
            id: `${id}_torus`,
            axis: { origin: [0, 0], direction: [0, 1] },
            profile: [
              { kind: 'arc', start: [R + r, 0], center: [R, 0], direction: 'ccw' },
              { kind: 'arc', start: [R - r, 0], center: [R, 0], direction: 'ccw' },
            ],
            angle: Math.min(360, Math.max(1e-3, angleDeg)),
            ...(tp.uRange ? { startAngle: startAngleDeg } : {}),
          });
          let solid = transformBrep(rawTorus, {
            matrix: [
              uAxis[0], tp.axis[0], wAxis[0],
              uAxis[1], tp.axis[1], wAxis[1],
              uAxis[2], tp.axis[2], wAxis[2],
            ],
            offset: tp.center,
          });
          const boxSpan = Math.max(4 * (R + r), 2 * maxCoord + 10);
          for (let pi = 0; pi < planeRegs.length; pi++) {
            const pr = planeRegs[pi];
            const pp = pr.primitive as FittedPlaneParams;
            let nx = 0, ny = 0, nz = 0;
            for (let k = 0; k < pr.triangleIndices.length; k++) {
              const tn = tris[pr.triangleIndices[k]].normal;
              nx += tn[0]; ny += tn[1]; nz += tn[2];
            }
            const triAvg: Point = [nx, ny, nz];
            const outN = dot(pp.normal, triAvg) >= 0 ? pp.normal : scale(pp.normal, -1);
            const cutBox = convBuildHalfSpaceBoxBrep(`${id}_cut_${pi}`, pp.origin, outN, boxSpan);
            solid = booleanAnalytic(solid, cutBox, 'difference', { id: `${id}_pc_${pi}` });
          }
          for (let ci = 0; ci < cylRegs.length; ci++) {
            const cp = cylRegs[ci].primitive as FittedCylinderParams;
            const pad = Math.max(2, (cp.maxHeight - cp.minHeight) * 0.5 + r);
            const hStart = cp.minHeight - pad;
            const hLen = cp.maxHeight - cp.minHeight + 2 * pad;
            const cylOrig = add(cp.origin, scale(cp.axis, hStart));
            const cylTool = convBuildAnalyticCylinderBrep(`${id}_hole_${ci}`, cylOrig, cp.axis, cp.radius, hLen);
            solid = booleanAnalytic(solid, cylTool, 'difference', { id: `${id}_hc_${ci}` });
          }
          if (checkBrep(solid, { strict: true }).valid && solid.shells.length >= 1 && solid.shells.every((s) => s.closed)) {
            const solidVol = brepMassProperties(solid, 1).volume;
            if (Number.isFinite(solidVol) && Math.abs(solidVol - meshVol) / meshVol <= 0.08) {
              return solid;
            }
          }
        } catch {
          // Fall through to exact watertight mesh-solid reconstruction below.
        }
      }
    }
  }

  // Path 2: General watertight solid reconstruction preserving exact closed topology & volume (#4211)
  try {
    const flatPos = new Float64Array(mesh.positions.length * 3);
    for (let i = 0; i < mesh.positions.length; i++) {
      flatPos[3 * i] = mesh.positions[i][0];
      flatPos[3 * i + 1] = mesh.positions[i][1];
      flatPos[3 * i + 2] = mesh.positions[i][2];
    }
    const weldTol = Math.max(1e-6, Math.min(1e-4, maxCoord * 1e-6));
    return brepFromTriangles(flatPos, mesh.indices, {
      id,
      maximumTriangles: Infinity,
      weldDistance: weldTol,
    });
  } catch {
    return null;
  }
}
