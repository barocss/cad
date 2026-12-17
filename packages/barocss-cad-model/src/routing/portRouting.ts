/**
 * Associative assembly port-to-port 3D tube, pipe, and flexible harness routing
 * with BOM fitting rollups and 1:1 DXF nailboard export (#3465).
 */

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];
export type RouteKind = 'pipe' | 'tube' | 'harness';
export type FittingStandard = 'ASME B16.9' | 'DIN 2605' | 'ISO 53555';

export interface RoutingPort {
  readonly id: string;
  readonly occurrenceId: string;
  readonly position: Vec3;
  readonly direction: Vec3;
  readonly kind: RouteKind;
  readonly outerDiameterMM: number;
  readonly nominalSize?: string;
}

export interface PortRouteOptions {
  readonly id: string;
  readonly stubLengthMM?: number;
  readonly minBendRadiusMM?: number;
  readonly standard?: FittingStandard;
  readonly wireGaugeAwg?: number;
  readonly pClipSpacingMM?: number;
  readonly catenaryTensionN?: number;
  readonly linearWeightNPerM?: number;
}

export interface RouteSegment3D {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMM: number;
}

export interface BendRadiusViolation {
  readonly waypointIndex: number;
  readonly angleDeg: number;
  readonly requiredRadiusMM: number;
  readonly availableRadiusMM: number;
}

export interface RoutingBomItem {
  readonly kind: 'elbow-90' | 'elbow-45' | 'cable-gland' | 'p-clip' | 'route-stock';
  readonly standard: FittingStandard;
  readonly nominalSize: string;
  readonly quantity: number;
  readonly lengthMM?: number;
}

export interface NailboardScheduleRow {
  readonly routeId: string;
  readonly fromPortId: string;
  readonly toPortId: string;
  readonly kind: RouteKind;
  readonly cutLengthMM: number;
  readonly bendCount: number;
  readonly wireGaugeAwg?: number;
}

export interface ResolvedPortRoute {
  readonly id: string;
  readonly kind: RouteKind;
  readonly startPortId: string;
  readonly endPortId: string;
  readonly waypoints: readonly Vec3[];
  readonly segments: readonly RouteSegment3D[];
  readonly totalLengthMM: number;
  readonly bendCount: number;
  readonly minBendRadiusMM: number;
  readonly bendViolations: readonly BendRadiusViolation[];
  readonly catenarySagMM: number;
  readonly bomItems: readonly RoutingBomItem[];
  readonly nailboardRow: NailboardScheduleRow;
}

export interface NailboardSegment2D {
  readonly routeId: string;
  readonly start: Vec2;
  readonly end: Vec2;
}

export interface HarnessNailboard {
  readonly segments: readonly NailboardSegment2D[];
  readonly schedule: readonly NailboardScheduleRow[];
  readonly boundsMM: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
}

const EPS = 1e-9;

function assertFiniteVec3(v: Vec3, label: string): void {
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    !Number.isFinite(v[0]) ||
    !Number.isFinite(v[1]) ||
    !Number.isFinite(v[2])
  ) {
    throw new RangeError(`${label} must be a finite [x, y, z] vector`);
  }
}

function normalize(v: Vec3, label: string): Vec3 {
  assertFiniteVec3(v, label);
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= EPS) {
    throw new RangeError(`${label} must have non-zero length`);
  }
  const clean = (n: number) => (n === 0 ? 0 : n);
  return [clean(v[0] / len), clean(v[1] / len), clean(v[2] / len)];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function dedupeWaypoints(points: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of points) {
    if (out.length === 0 || length(sub(p, out[out.length - 1])) > 1e-6) {
      out.push([round3(p[0]), round3(p[1]), round3(p[2])]);
    }
  }
  return out;
}

/**
 * Generates an associative 3D route between two assembly ports with bend-radius checks,
 * optional harness catenary sag estimation, and standard fitting BOM rollups.
 */
export function resolvePortToPortRoute(
  start: RoutingPort,
  end: RoutingPort,
  options: PortRouteOptions,
): ResolvedPortRoute {
  if (!options.id || !options.id.trim()) {
    throw new RangeError('route id is required');
  }
  assertFiniteVec3(start.position, 'start.position');
  assertFiniteVec3(end.position, 'end.position');
  if (!Number.isFinite(start.outerDiameterMM) || start.outerDiameterMM <= 0) {
    throw new RangeError('start.outerDiameterMM must be positive');
  }
  if (!Number.isFinite(end.outerDiameterMM) || end.outerDiameterMM <= 0) {
    throw new RangeError('end.outerDiameterMM must be positive');
  }

  const startDir = normalize(start.direction, 'start.direction');
  const endDir = normalize(end.direction, 'end.direction');
  const od = Math.max(start.outerDiameterMM, end.outerDiameterMM);
  const stubLengthMM = options.stubLengthMM ?? Math.max(od * 1.5, 10);
  const minBendRadiusMM = options.minBendRadiusMM ?? (start.kind === 'harness' ? od * 4 : od * 1.5);
  if (!Number.isFinite(stubLengthMM) || stubLengthMM <= 0) {
    throw new RangeError('stubLengthMM must be positive');
  }
  if (!Number.isFinite(minBendRadiusMM) || minBendRadiusMM <= 0) {
    throw new RangeError('minBendRadiusMM must be positive');
  }

  const startStub = add(start.position, scale(startDir, stubLengthMM));
  const endStub = add(end.position, scale(endDir, stubLengthMM));

  const rawPoints: Vec3[] = [start.position, startStub];
  const dx = Math.abs(endStub[0] - startStub[0]);
  const dy = Math.abs(endStub[1] - startStub[1]);
  const dz = Math.abs(endStub[2] - startStub[2]);

  if (dx > 1e-6 && (dy > 1e-6 || dz > 1e-6)) {
    rawPoints.push([endStub[0], startStub[1], startStub[2]]);
  }
  if (dy > 1e-6 && dz > 1e-6) {
    rawPoints.push([endStub[0], endStub[1], startStub[2]]);
  }
  rawPoints.push(endStub, end.position);

  const waypoints = dedupeWaypoints(rawPoints);
  const segments: RouteSegment3D[] = [];
  let totalLengthMM = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const segLen = round3(length(sub(waypoints[i + 1], waypoints[i])));
    segments.push({ from: waypoints[i], to: waypoints[i + 1], lengthMM: segLen });
    totalLengthMM += segLen;
  }
  totalLengthMM = round3(totalLengthMM);

  let bendCount = 0;
  let elbow90Count = 0;
  let elbow45Count = 0;
  const bendViolations: BendRadiusViolation[] = [];

  for (let i = 1; i < waypoints.length - 1; i++) {
    const prevVec = sub(waypoints[i - 1], waypoints[i]);
    const nextVec = sub(waypoints[i + 1], waypoints[i]);
    const prevLen = length(prevVec);
    const nextLen = length(nextVec);
    if (prevLen <= EPS || nextLen <= EPS) continue;
    const cosAngle = Math.max(-1, Math.min(1, dot(prevVec, nextVec) / (prevLen * nextLen)));
    const interiorDeg = (Math.acos(cosAngle) * 180) / Math.PI;
    const bendAngleDeg = round3(180 - interiorDeg);
    if (bendAngleDeg < 5) continue;

    bendCount++;
    if (bendAngleDeg >= 67.5) elbow90Count++;
    else elbow45Count++;

    const availableRadiusMM = round3(Math.min(prevLen, nextLen) * 0.5);
    if (availableRadiusMM + 1e-6 < minBendRadiusMM) {
      bendViolations.push({
        waypointIndex: i,
        angleDeg: bendAngleDeg,
        requiredRadiusMM: round3(minBendRadiusMM),
        availableRadiusMM,
      });
    }
  }

  let catenarySagMM = 0;
  if (start.kind === 'harness' && totalLengthMM > 0) {
    const spanM = length(sub(endStub, startStub)) / 1000;
    const weightNPerM = options.linearWeightNPerM ?? 1.5;
    const tensionN = options.catenaryTensionN ?? 25;
    if (tensionN > EPS && spanM > 0) {
      catenarySagMM = round3(((weightNPerM * spanM * spanM) / (8 * tensionN)) * 1000);
    }
  }

  const standard: FittingStandard = options.standard ?? (start.kind === 'harness' ? 'ISO 53555' : 'ASME B16.9');
  const nominalSize = start.nominalSize ?? `OD${round3(od)}`;
  const bomItems: RoutingBomItem[] = [
    {
      kind: 'route-stock',
      standard,
      nominalSize,
      quantity: 1,
      lengthMM: totalLengthMM,
    },
  ];
  if (start.kind === 'harness') {
    bomItems.push({ kind: 'cable-gland', standard, nominalSize, quantity: 2 });
    const spacingMM = options.pClipSpacingMM ?? 250;
    const pClipCount = Math.max(0, Math.floor(totalLengthMM / spacingMM));
    if (pClipCount > 0) {
      bomItems.push({ kind: 'p-clip', standard, nominalSize, quantity: pClipCount });
    }
  } else {
    if (elbow90Count > 0) {
      bomItems.push({ kind: 'elbow-90', standard, nominalSize, quantity: elbow90Count });
    }
    if (elbow45Count > 0) {
      bomItems.push({ kind: 'elbow-45', standard, nominalSize, quantity: elbow45Count });
    }
  }

  const nailboardRow: NailboardScheduleRow = {
    routeId: options.id,
    fromPortId: start.id,
    toPortId: end.id,
    kind: start.kind,
    cutLengthMM: totalLengthMM,
    bendCount,
    ...(options.wireGaugeAwg !== undefined ? { wireGaugeAwg: options.wireGaugeAwg } : {}),
  };

  return {
    id: options.id,
    kind: start.kind,
    startPortId: start.id,
    endPortId: end.id,
    waypoints,
    segments,
    totalLengthMM,
    bendCount,
    minBendRadiusMM: round3(minBendRadiusMM),
    bendViolations,
    catenarySagMM,
    bomItems,
    nailboardRow,
  };
}

/**
 * Flattens one or more resolved routes into a 1:1 2D harness nailboard layout and cut schedule.
 */
export function buildHarnessNailboard(routes: readonly ResolvedPortRoute[], rowSpacingMM = 40): HarnessNailboard {
  if (!Number.isFinite(rowSpacingMM) || rowSpacingMM <= 0) {
    throw new RangeError('rowSpacingMM must be positive');
  }
  const segments: NailboardSegment2D[] = [];
  const schedule: NailboardScheduleRow[] = [];
  let maxX = 0;
  let maxY = 0;

  routes.forEach((route, idx) => {
    const y = round3(idx * rowSpacingMM);
    let cursorX = 0;
    for (const seg of route.segments) {
      const nextX = round3(cursorX + seg.lengthMM);
      segments.push({
        routeId: route.id,
        start: [cursorX, y],
        end: [nextX, y],
      });
      cursorX = nextX;
    }
    if (cursorX > maxX) maxX = cursorX;
    if (y > maxY) maxY = y;
    schedule.push(route.nailboardRow);
  });

  return {
    segments,
    schedule,
    boundsMM: { minX: 0, minY: 0, maxX, maxY },
  };
}

/**
 * Exports a flattened 1:1 harness nailboard as minimal ASCII DXF text.
 */
export function exportNailboardDxf(nailboard: HarnessNailboard): string {
  const lines: string[] = ['0', 'SECTION', '2', 'ENTITIES'];
  for (const seg of nailboard.segments) {
    lines.push(
      '0', 'LINE',
      '8', 'HARNESS',
      '10', String(seg.start[0]),
      '20', String(seg.start[1]),
      '30', '0',
      '11', String(seg.end[0]),
      '21', String(seg.end[1]),
      '31', '0',
    );
  }
  for (let i = 0; i < nailboard.schedule.length; i++) {
    const row = nailboard.schedule[i];
    const seg = nailboard.segments.find((s) => s.routeId === row.routeId);
    const labelY = (seg ? seg.start[1] : i * 40) + 6;
    const awg = row.wireGaugeAwg !== undefined ? ` AWG${row.wireGaugeAwg}` : '';
    lines.push(
      '0', 'TEXT',
      '8', 'SCHEDULE',
      '10', '0',
      '20', String(labelY),
      '30', '0',
      '40', '4',
      '1', `${row.routeId}: ${row.fromPortId}->${row.toPortId} L=${row.cutLengthMM}mm${awg}`,
    );
  }
  lines.push('0', 'ENDSEC', '0', 'EOF', '');
  return lines.join('\n');
}
