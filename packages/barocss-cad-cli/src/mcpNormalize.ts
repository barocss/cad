import { featureId, type ModelNode } from '@barocss/cad-model/doc';

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isVec3Num(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
}

function defaultPlaneXAxis(normal: [number, number, number]): [number, number, number] {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(len > 1e-12)) return [1, 0, 0];
  const nx = normal[0] / len, ny = normal[1] / len, nz = normal[2] / len;
  const ref: [number, number, number] = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = ref[0] * nx + ref[1] * ny + ref[2] * nz;
  const rx = ref[0] - d * nx, ry = ref[1] - d * ny, rz = ref[2] - d * nz;
  const rlen = Math.hypot(rx, ry, rz);
  return rlen > 1e-12 ? [rx / rlen, ry / rlen, rz / rlen] : [1, 0, 0];
}

function normalizePlane(plane: unknown): unknown {
  if (!isRec(plane)) return plane;
  if (plane.xAxis !== undefined) return plane;
  if (isVec3Num(plane.origin) && isVec3Num(plane.normal)) {
    return { ...plane, xAxis: defaultPlaneXAxis(plane.normal) };
  }
  return plane;
}

const DIM_SCALAR_FIELDS = new Set([
  'height', 'height2', 'from', 'radius', 'thickness', 'distance', 'distance2',
  'spacing', 'spacing2', 'at', 'depth', 'width', 'length', 'module', 'faceWidth',
  'rim', 'bore', 'wire', 'diameter', 'pitch', 'pitchX', 'pitchY', 'freeLength', 'bendRadius',
  'outerDiameter', 'holeDiameter', 'holeDepth', 'lipHeight', 'lipThickness',
  'slotWidth', 'sparWidth', 'rimWidth', 'wallThickness', 'wallWidth', 'ribWidth', 'web', 'size', 'bitDiameter',
  'cellSize', 'margin', 'bendMargin', 'slotLength', 'holeSize', 'slotDepth',
  'ribThickness', 'ribHeight', 'ribLength', 'baseThickness', 'tipThickness',
  'beamLength', 'hookUndercut', 'tracking', 'clearance', 'neutral', 'leg',
  'toolTipRadius', 'rootFillet', 'thicknessReduction', 'distanceMm', 'angleDeg',
  'elevationDeg', 'flankAngle', 'startOffset', 'tMin', 'tMax', 'xMin', 'xMax',
]);

const DIM_ARRAY_FIELDS = new Set([
  'min', 'max', 'center', 'cellOrigin', 'offset', 'offsets', 'pivot', 'origin', 'start', 'end', 'position',
]);

const SKETCH_REF_FIELDS = new Set(['sketch', 'boundarySketch', 'cellSketch']);

const BODY_REF_FIELDS = new Set(['parent', 'left', 'right', 'tool', 'plateA', 'plateB']);

// Features whose canonical field is `target` (do NOT rewrite `target` -> `parent`).
const USES_TARGET_FIELD = new Set(['thin-extrude', 'align', 'fit-mesh-section', 'offset-face']);

function normalizeDimValue(v: unknown, params: Record<string, number>): unknown {
  if (typeof v === 'string' && Object.hasOwn(params, v)) return { parameter: v };
  return v;
}

function normalizeDimFields(node: Record<string, unknown>, params: Record<string, number>): void {
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (DIM_SCALAR_FIELDS.has(key)) {
      node[key] = normalizeDimValue(val, params);
    } else if (DIM_ARRAY_FIELDS.has(key) && Array.isArray(val)) {
      node[key] = val.map(item => normalizeDimValue(item, params));
    }
  }
}

function directionToAxis(dir: unknown): { axis: 'x' | 'y' | 'z'; sign: 1 | -1 } | null {
  if (!isVec3Num(dir)) return null;
  const [x, y, z] = dir;
  const eps = 1e-9;
  if (Math.abs(x) > eps && Math.abs(y) <= eps && Math.abs(z) <= eps) return { axis: 'x', sign: x >= 0 ? 1 : -1 };
  if (Math.abs(y) > eps && Math.abs(x) <= eps && Math.abs(z) <= eps) return { axis: 'y', sign: y >= 0 ? 1 : -1 };
  if (Math.abs(z) > eps && Math.abs(x) <= eps && Math.abs(y) <= eps) return { axis: 'z', sign: z >= 0 ? 1 : -1 };
  return null;
}

/**
 * Normalizes ergonomic MCP feature inputs (string IDs, `target` alias, `box`/`cylinder`
 * primitives, `loft.sketches` shorthand, `linear-pattern.direction`, missing `plane.xAxis`,
 * parameter string names, and gear/spring defaults) into canonical `ModelNode` objects
 * accepted by `add_features` while leaving canonical nodes unchanged.
 */
export function normalizeMcpFeatures(
  rawFeatures: readonly unknown[],
  existingNodes: readonly ModelNode[],
  parameters: Record<string, number> = {},
): unknown[] {
  const idToIndex = new Map<string, number>();
  const sketchPlaneZ = new Map<number, number>();

  for (let i = 0; i < existingNodes.length; i++) {
    const node = existingNodes[i] as Record<string, unknown>;
    const fid = featureId(existingNodes, i);
    idToIndex.set(fid, i);
    idToIndex.set(`n${i}`, i);
    if (typeof node.id === 'string' && node.id) idToIndex.set(node.id, i);
    if (node.kind === 'sketch' && isRec(node.plane) && isVec3Num(node.plane.origin)) {
      sketchPlaneZ.set(i, node.plane.origin[2]);
    }
  }

  const out: unknown[] = [];

  const registerNode = (node: Record<string, unknown>): number => {
    const idx = existingNodes.length + out.length;
    out.push(node);
    idToIndex.set(`n${idx}`, idx);
    if (typeof node.id === 'string' && node.id) idToIndex.set(node.id, idx);
    if (node.kind === 'sketch' && isRec(node.plane) && isVec3Num(node.plane.origin)) {
      sketchPlaneZ.set(idx, node.plane.origin[2]);
    }
    return idx;
  };

  const resolveNodeIndex = (ref: unknown): unknown => {
    if (typeof ref === 'number') return ref;
    if (typeof ref !== 'string') return ref;
    const trimmed = ref.trim();
    if (idToIndex.has(trimmed)) return idToIndex.get(trimmed)!;
    const dot = trimmed.indexOf('.');
    if (dot > 0) {
      const base = trimmed.slice(0, dot);
      if (idToIndex.has(base)) return idToIndex.get(base)!;
    }
    const slash = trimmed.indexOf('/');
    if (slash > 0) {
      const base = trimmed.slice(0, slash);
      if (idToIndex.has(base)) return idToIndex.get(base)!;
    }
    return ref;
  };

  const resolveBodyRef = (ref: unknown): unknown => {
    if (typeof ref === 'number' && Number.isInteger(ref)) {
      return { node: ref, side: 'solid' };
    }
    if (typeof ref === 'string') {
      const trimmed = ref.trim();
      const dot = trimmed.indexOf('.');
      if (dot > 0) {
        const base = trimmed.slice(0, dot);
        const side = trimmed.slice(dot + 1);
        if (idToIndex.has(base) && side) {
          return { node: idToIndex.get(base)!, side };
        }
      }
      if (idToIndex.has(trimmed)) {
        return { node: idToIndex.get(trimmed)!, side: 'solid' };
      }
      return ref;
    }
    if (isRec(ref) && typeof ref.node === 'string') {
      const idx = resolveNodeIndex(ref.node);
      if (typeof idx === 'number') {
        return { ...ref, node: idx, side: typeof ref.side === 'string' ? ref.side : 'solid' };
      }
    }
    return ref;
  };

  for (const raw of rawFeatures) {
    if (!isRec(raw)) {
      out.push(raw);
      continue;
    }
    const kind = typeof raw.kind === 'string' ? raw.kind : '';

    // 1. Direct primitive shorthands: box & cylinder -> [sketch, extrude]
    if (kind === 'box') {
      let min2: [unknown, unknown] = [0, 0];
      let max2: [unknown, unknown] = [10, 10];
      let height: unknown = raw.height;
      let from: unknown = raw.from;

      if (Array.isArray(raw.min) && Array.isArray(raw.max) && raw.min.length >= 2 && raw.max.length >= 2) {
        min2 = [normalizeDimValue(raw.min[0], parameters), normalizeDimValue(raw.min[1], parameters)];
        max2 = [normalizeDimValue(raw.max[0], parameters), normalizeDimValue(raw.max[1], parameters)];
        if (raw.min.length === 3 && raw.max.length === 3 && height === undefined) {
          const z0 = typeof raw.min[2] === 'number' ? raw.min[2] : Number(parameters[String(raw.min[2])]);
          const z1 = typeof raw.max[2] === 'number' ? raw.max[2] : Number(parameters[String(raw.max[2])]);
          if (Number.isFinite(z0) && Number.isFinite(z1)) {
            height = z1 - z0;
            if (from === undefined && z0 !== 0) from = z0;
          }
        }
      } else {
        const sizeArr = Array.isArray(raw.size) && raw.size.length === 3 ? raw.size : null;
        const w = normalizeDimValue(sizeArr ? sizeArr[0] : (raw.width ?? 10), parameters);
        const d = normalizeDimValue(sizeArr ? sizeArr[1] : (raw.depth ?? raw.length ?? 10), parameters);
        const h = normalizeDimValue(sizeArr ? sizeArr[2] : (raw.height ?? 10), parameters);
        height = h;
        const origin = Array.isArray(raw.origin) ? raw.origin : null;
        const center = Array.isArray(raw.center) ? raw.center : null;
        if (center && typeof w === 'number' && typeof d === 'number' && typeof center[0] === 'number' && typeof center[1] === 'number') {
          min2 = [center[0] - w / 2, center[1] - d / 2];
          max2 = [center[0] + w / 2, center[1] + d / 2];
          if (from === undefined && typeof center[2] === 'number' && center[2] !== 0) from = center[2];
        } else if (origin && typeof origin[0] === 'number' && typeof origin[1] === 'number' && typeof w === 'number' && typeof d === 'number') {
          min2 = [origin[0], origin[1]];
          max2 = [origin[0] + w, origin[1] + d];
          if (from === undefined && typeof origin[2] === 'number' && origin[2] !== 0) from = origin[2];
        } else {
          min2 = [0, 0];
          max2 = [w, d];
        }
      }

      const sk: Record<string, unknown> = {
        kind: 'sketch',
        profile: 'rectangle',
        min: min2,
        max: max2,
        ...(raw.plane !== undefined ? { plane: normalizePlane(raw.plane) } : {}),
      };
      const skIdx = registerNode(sk);
      const ext: Record<string, unknown> = {
        kind: 'extrude',
        sketch: skIdx,
        height: normalizeDimValue(height ?? 10, parameters),
        ...(from !== undefined ? { from: normalizeDimValue(from, parameters) } : {}),
        ...(typeof raw.id === 'string' && raw.id ? { id: raw.id } : {}),
        ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}),
      };
      registerNode(ext);
      continue;
    }

    if (kind === 'cylinder') {
      const radiusRaw = raw.radius !== undefined
        ? raw.radius
        : typeof raw.diameter === 'number'
          ? raw.diameter / 2
          : undefined;
      let center2: [unknown, unknown] = [0, 0];
      let from: unknown = raw.from;
      const srcCenter = Array.isArray(raw.center) ? raw.center : Array.isArray(raw.origin) ? raw.origin : null;
      if (srcCenter && srcCenter.length >= 2) {
        center2 = [normalizeDimValue(srcCenter[0], parameters), normalizeDimValue(srcCenter[1], parameters)];
        if (from === undefined && srcCenter.length === 3 && typeof srcCenter[2] === 'number' && srcCenter[2] !== 0) {
          from = srcCenter[2];
        }
      }
      const sk: Record<string, unknown> = {
        kind: 'sketch',
        profile: 'circle',
        center: center2,
        radius: normalizeDimValue(radiusRaw ?? 5, parameters),
        ...(raw.plane !== undefined ? { plane: normalizePlane(raw.plane) } : {}),
      };
      const skIdx = registerNode(sk);
      const ext: Record<string, unknown> = {
        kind: 'extrude',
        sketch: skIdx,
        height: normalizeDimValue(raw.height ?? 10, parameters),
        ...(from !== undefined ? { from: normalizeDimValue(from, parameters) } : {}),
        ...(typeof raw.id === 'string' && raw.id ? { id: raw.id } : {}),
        ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}),
      };
      registerNode(ext);
      continue;
    }

    // 2. Clone and normalize all standard features
    const node: Record<string, unknown> = { ...raw };

    // Normalize plane missing xAxis
    if (node.plane !== undefined) {
      node.plane = normalizePlane(node.plane);
    }

    // Alias `target` -> `parent` where `parent` is canonical
    if (node.target !== undefined && node.parent === undefined && !USES_TARGET_FIELD.has(kind)) {
      node.parent = node.target;
      delete node.target;
    }
    if (node.target !== undefined && (kind === 'thin-extrude' || kind === 'fit-mesh-section')) {
      node.target = resolveBodyRef(node.target);
    }

    // Normalize body references
    for (const field of BODY_REF_FIELDS) {
      if (node[field] !== undefined) {
        node[field] = resolveBodyRef(node[field]);
      }
    }

    // Normalize sketch references
    for (const field of SKETCH_REF_FIELDS) {
      if (node[field] !== undefined) {
        node[field] = resolveNodeIndex(node[field]);
      }
    }
    if (Array.isArray(node.sketches) && kind !== 'loft') {
      node.sketches = node.sketches.map(resolveNodeIndex);
    }

    // Loft shorthand: `sketches` -> `sections`, and resolve string sketch IDs in `sections`
    if (kind === 'loft') {
      if (Array.isArray(node.sketches) && node.sections === undefined) {
        node.sections = node.sketches.map((entry: unknown) => {
          if (isRec(entry)) {
            const idx = resolveNodeIndex(entry.sketch);
            const z = entry.z !== undefined ? normalizeDimValue(entry.z, parameters) : (typeof idx === 'number' ? (sketchPlaneZ.get(idx) ?? 0) : 0);
            return { ...entry, sketch: idx, ...(entry.frame === undefined ? { z } : {}) };
          }
          const idx = resolveNodeIndex(entry);
          const z = typeof idx === 'number' ? (sketchPlaneZ.get(idx) ?? 0) : 0;
          return { sketch: idx, z };
        });
        // If the referenced sketches in this batch were authored on Z-offset XY planes,
        // align their planes to the shared XY base plane because loft places sections by `z`.
        const secList = node.sections as Record<string, unknown>[];
        for (const sec of secList) {
          if (typeof sec.sketch !== 'number' || sec.frame !== undefined) continue;
          const localIdx = sec.sketch - existingNodes.length;
          if (localIdx < 0 || localIdx >= out.length) continue;
          const skNode = out[localIdx];
          if (!isRec(skNode) || skNode.kind !== 'sketch' || !isRec(skNode.plane)) continue;
          const p = skNode.plane;
          if (isVec3Num(p.origin) && isVec3Num(p.normal)
            && Math.abs(p.normal[0]) < 1e-9 && Math.abs(p.normal[1]) < 1e-9 && Math.abs(p.normal[2] - 1) < 1e-9
            && Math.abs(p.origin[0]) < 1e-9 && Math.abs(p.origin[1]) < 1e-9) {
            delete skNode.plane;
          }
        }
        delete node.sketches;
      } else if (Array.isArray(node.sections)) {
        node.sections = node.sections.map((sec: unknown) => {
          if (!isRec(sec)) return sec;
          const idx = resolveNodeIndex(sec.sketch);
          const next: Record<string, unknown> = { ...sec, sketch: idx };
          if (next.z !== undefined) next.z = normalizeDimValue(next.z, parameters);
          return next;
        });
      }
    }

    // Linear pattern direction alias -> axis (+ signed spacing)
    if ((kind === 'linear-pattern' || kind === 'linear-feature-pattern') && node.axis === undefined && node.direction !== undefined) {
      const mapped = directionToAxis(node.direction);
      if (mapped) {
        node.axis = mapped.axis;
        if (mapped.sign < 0 && typeof node.spacing === 'number' && node.spacing > 0) {
          node.spacing = -node.spacing;
        }
        delete node.direction;
      }
    }

    // Gear / internal-gear / bevel-gear / spring ergonomic defaults
    if (kind === 'gear' || kind === 'internal-gear' || kind === 'bevel-gear') {
      if (node.faceWidth === undefined && node.width !== undefined) {
        node.faceWidth = node.width;
        delete node.width;
      }
      if (node.center === undefined) node.center = [0, 0];
      if (node.generator === undefined) {
        node.generator = kind === 'gear'
          ? 'spur-gear@1'
          : kind === 'internal-gear'
            ? (node.cutter !== undefined ? 'internal-gear@1' : 'internal-gear@0')
            : 'bevel-gear@0';
      }
    }
    if (kind === 'spring') {
      if (node.center === undefined) node.center = [0, 0];
      if (node.hand === undefined) node.hand = 'right';
      if (node.generator === undefined) node.generator = 'spring@0';
    }
    if (kind === 'sweep-curve') {
      if (node.name === undefined) {
        node.name = typeof node.id === 'string' && node.id ? node.id : 'sweep';
      }
    }

    if (kind === 'fillet' || kind === 'chamfer') {
      if (node.overflow === true) node.overflow = 'auto';
      else if (node.overflow === false) node.overflow = 'none';
    }

    // Parameter string names in dimension fields
    normalizeDimFields(node, parameters);

    registerNode(node);
  }

  return out;
}
