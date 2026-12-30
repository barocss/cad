/**
 * Clean-room VRML 2.0 (#VRML V2.0) parser for KiCad 3D component `.wrl` models.
 * Supports nested Transforms (`translation`, `rotation`, `scale`), `Group`, `Switch`,
 * `Shape` with `Appearance/Material` (`diffuseColor`, `transparency`),
 * `IndexedFaceSet` (`coord`, `coordIndex`, fan/ear triangulation), `Box`, `Cylinder`, `Sphere`, `Cone`,
 * and `DEF` / `USE` instancing.
 */

export interface VrmlTriangleMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly color: readonly [number, number, number];
  readonly opacity: number;
}

export interface VrmlParseOptions {
  /** Scale factor applied to VRML units to obtain mm (KiCad standard `.wrl` libraries use 2.54 mm = 0.1 in). */
  readonly unitScaleMM?: number;
}

type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

function ident4(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mul4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0) as Mat4;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        a[r * 4 + 0] * b[0 * 4 + c] +
        a[r * 4 + 1] * b[1 * 4 + c] +
        a[r * 4 + 2] * b[2 * 4 + c] +
        a[r * 4 + 3] * b[3 * 4 + c];
    }
  }
  return out;
}

function trans4(t: readonly [number, number, number]): Mat4 {
  return [
    1, 0, 0, t[0],
    0, 1, 0, t[1],
    0, 0, 1, t[2],
    0, 0, 0, 1,
  ];
}

function scale4(s: readonly [number, number, number]): Mat4 {
  return [
    s[0], 0, 0, 0,
    0, s[1], 0, 0,
    0, 0, s[2], 0,
    0, 0, 0, 1,
  ];
}

function rot4(rot: readonly [number, number, number, number]): Mat4 {
  const [rx, ry, rz, angle] = rot;
  if (angle === 0) return ident4();
  const len = Math.hypot(rx, ry, rz);
  if (!(len > 1e-12)) return ident4();
  const x = rx / len, y = ry / len, z = rz / len;
  const c = Math.cos(angle), si = Math.sin(angle), oneC = 1 - c;
  return [
    c + x * x * oneC, x * y * oneC - z * si, x * z * oneC + y * si, 0,
    y * x * oneC + z * si, c + y * y * oneC, y * z * oneC - x * si, 0,
    z * x * oneC - y * si, z * y * oneC + x * si, c + z * z * oneC, 0,
    0, 0, 0, 1,
  ];
}

/** VRML97 Transform matrix: T * C * R * SR * S * SR^-1 * C^-1 (in raw VRML local units). */
function vrmlTransformMatrix(
  t: readonly [number, number, number],
  c: readonly [number, number, number],
  r: readonly [number, number, number, number],
  sr: readonly [number, number, number, number],
  s: readonly [number, number, number],
): Mat4 {
  let m = trans4(t);
  const hasCenter = c[0] !== 0 || c[1] !== 0 || c[2] !== 0;
  if (hasCenter) m = mul4(m, trans4(c));
  if (r[3] !== 0) m = mul4(m, rot4(r));
  const hasSR = sr[3] !== 0;
  if (hasSR) m = mul4(m, rot4(sr));
  if (s[0] !== 1 || s[1] !== 1 || s[2] !== 1) m = mul4(m, scale4(s));
  if (hasSR) m = mul4(m, rot4([sr[0], sr[1], sr[2], -sr[3]]));
  if (hasCenter) m = mul4(m, trans4([-c[0], -c[1], -c[2]]));
  return m;
}

function xformPt(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];
}

type VrmlToken =
  | { readonly t: 'sym'; readonly v: string }
  | { readonly t: 'str'; readonly v: string }
  | { readonly t: 'num'; readonly v: number }
  | { readonly t: 'id'; readonly v: string };

function tokenizeVrml(src: string): VrmlToken[] {
  const tokens: VrmlToken[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    // whitespace or commas (VRML treats commas as whitespace)
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 44) { i++; continue; }
    // '#' line comment
    if (c === 35) { while (i < n && src.charCodeAt(i) !== 10) i++; continue; }
    // '{' '}' '[' ']'
    if (c === 123 || c === 125 || c === 91 || c === 93) {
      tokens.push({ t: 'sym', v: src[i++] });
      continue;
    }
    // quoted string
    if (c === 34) {
      i++;
      let out = '';
      while (i < n && src.charCodeAt(i) !== 34) {
        if (src.charCodeAt(i) === 92 && i + 1 < n) { i++; out += src[i++]; }
        else out += src[i++];
      }
      if (i < n) i++;
      tokens.push({ t: 'str', v: out });
      continue;
    }
    // number or identifier
    const start = i;
    while (i < n) {
      const k = src.charCodeAt(i);
      if (k === 32 || k === 9 || k === 10 || k === 13 || k === 44 || k === 123 || k === 125 || k === 91 || k === 93 || k === 34 || k === 35) break;
      i++;
    }
    const word = src.slice(start, i);
    const num = Number(word);
    if (word.length > 0 && Number.isFinite(num) && /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(word)) {
      tokens.push({ t: 'num', v: num });
    } else if (word.startsWith('0x') || word.startsWith('0X')) {
      tokens.push({ t: 'num', v: Number.parseInt(word, 16) });
    } else {
      tokens.push({ t: 'id', v: word });
    }
  }
  return tokens;
}

type VrmlValue = number | string | VrmlNode | VrmlValue[];
interface VrmlNode {
  readonly kind: string;
  readonly fields: Record<string, VrmlValue>;
}

interface VrmlParseState {
  readonly tokens: readonly VrmlToken[];
  readonly defs: Map<string, VrmlNode>;
  readonly maxDepth: number;
  pos: number;
}

function vrmlParseNodeOrRef(st: VrmlParseState, depth = 0): VrmlNode | null {
  if (depth > st.maxDepth) {
    throw new RangeError(`VRML nesting depth exceeded maximum (${st.maxDepth}).`);
  }
  const t = st.tokens[st.pos];
  if (!t || t.t !== 'id') return null;
  if (t.v === 'DEF') {
    st.pos++;
    const nameTok = st.tokens[st.pos++];
    const name = nameTok?.t === 'id' ? nameTok.v : '';
    const node = vrmlParseNodeBody(st, depth + 1);
    if (node && name) st.defs.set(name, node);
    return node;
  }
  if (t.v === 'USE') {
    st.pos++;
    const nameTok = st.tokens[st.pos++];
    const name = nameTok?.t === 'id' ? nameTok.v : '';
    return st.defs.get(name) ?? { kind: 'Group', fields: {} };
  }
  return vrmlParseNodeBody(st, depth + 1);
}

function vrmlParseValue(st: VrmlParseState, depth = 0): VrmlValue {
  if (depth > st.maxDepth) {
    throw new RangeError(`VRML value nesting depth exceeded maximum (${st.maxDepth}).`);
  }
  const t = st.tokens[st.pos];
  if (!t) return [];
  if (t.t === 'sym' && t.v === '[') {
    st.pos++;
    const list: VrmlValue[] = [];
    while (st.pos < st.tokens.length) {
      const cur = st.tokens[st.pos];
      if (cur && cur.t === 'sym' && cur.v === ']') { st.pos++; break; }
      list.push(vrmlParseValue(st, depth + 1));
    }
    return list;
  }
  if (t.t === 'num' || t.t === 'str') { st.pos++; return t.v; }
  if (t.t === 'id') {
    if (t.v === 'TRUE' || t.v === 'FALSE') { st.pos++; return t.v === 'TRUE' ? 1 : 0; }
    if (t.v === 'NULL') { st.pos++; return 0; }
    const nxt = st.tokens[st.pos + 1];
    if (t.v === 'DEF' || t.v === 'USE' || (nxt && nxt.t === 'sym' && nxt.v === '{')) {
      return vrmlParseNodeOrRef(st, depth + 1) ?? { kind: 'Group', fields: {} };
    }
    st.pos++;
    return t.v;
  }
  st.pos++;
  return 0;
}

function vrmlParseNodeBody(st: VrmlParseState, depth = 0): VrmlNode | null {
  if (depth > st.maxDepth) {
    throw new RangeError(`VRML node nesting depth exceeded maximum (${st.maxDepth}).`);
  }
  const kindTok = st.tokens[st.pos];
  if (!kindTok || kindTok.t !== 'id') return null;
  st.pos++;
  const open = st.tokens[st.pos];
  if (!open || open.t !== 'sym' || open.v !== '{') return { kind: kindTok.v, fields: {} };
  st.pos++;
  const fields: Record<string, VrmlValue> = {};
  while (st.pos < st.tokens.length) {
    const cur = st.tokens[st.pos];
    if (!cur) break;
    if (cur.t === 'sym' && cur.v === '}') { st.pos++; break; }
    if (cur.t !== 'id') { st.pos++; continue; }
    const fieldName = cur.v;
    if (fieldName === 'PROTO' || fieldName === 'EXTERNPROTO' || fieldName === 'ROUTE') {
      st.pos++;
      continue;
    }
    st.pos++;
    const first = vrmlParseValue(st, depth + 1);
    const vecCount = fieldName === 'translation' || fieldName === 'center' || fieldName === 'scale' || fieldName === 'size' || fieldName === 'diffuseColor' || fieldName === 'emissiveColor' || fieldName === 'specularColor'
      ? 3 : (fieldName === 'rotation' || fieldName === 'scaleOrientation' ? 4 : 1);
    if (vecCount > 1 && typeof first === 'number') {
      const arr: number[] = [first];
      for (let k = 1; k < vecCount; k++) {
        const item = st.tokens[st.pos];
        if (item && item.t === 'num') { st.pos++; arr.push(item.v); }
      }
      fields[fieldName] = arr;
    } else {
      fields[fieldName] = first;
    }
  }
  return { kind: kindTok.v, fields };
}

/**
 * Parse a VRML 2.0 source string and emit triangle buffers scaled cleanly in millimetres.
 * Auto-detects KiCad library `.wrl` files (or obeys explicit `unitScaleMM`).
 */
export function parseVrmlModel(source: string, options: VrmlParseOptions = {}): VrmlTriangleMesh | null {
  if (
    options.unitScaleMM !== undefined
    && (!Number.isFinite(options.unitScaleMM) || options.unitScaleMM <= 0)
  ) {
    throw new RangeError(`unitScaleMM must be a positive finite number (got ${options.unitScaleMM})`);
  }
  const unitScale = options.unitScaleMM ?? (/kicad|wings3d/i.test(source.slice(0, 512)) ? 2.54 : 1);
  const tokens = tokenizeVrml(source);
  if (!tokens.length) return null;

  const MAX_PARSE_DEPTH = 128;
  const MAX_WALK_DEPTH = 128;
  const MAX_WALK_NODES = 100_000;
  const MAX_TRIANGLES = 500_000;

  const parseState: VrmlParseState = {
    tokens,
    defs: new Map<string, VrmlNode>(),
    maxDepth: MAX_PARSE_DEPTH,
    pos: 0,
  };

  const topNodes: VrmlNode[] = [];
  while (parseState.pos < tokens.length) {
    const cur = tokens[parseState.pos];
    if (cur && cur.t === 'id') {
      const node = vrmlParseNodeOrRef(parseState);
      if (node) topNodes.push(node);
    } else {
      parseState.pos++;
    }
  }
  if (!topNodes.length) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const idxOut: number[] = [];
  let totalEmittedArea = 0;
  let bestMaterialArea = -1;
  let chosenColor: [number, number, number] | null = null;
  let chosenOpacity = 1;

  const pushTri = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number]) => {
    if (idxOut.length / 3 >= MAX_TRIANGLES) {
      throw new RangeError(`VRML scene expansion exceeded maximum triangle budget (${MAX_TRIANGLES}).`);
    }
    const q0x = p0[0] * unitScale, q0y = p0[1] * unitScale, q0z = p0[2] * unitScale;
    const q1x = p1[0] * unitScale, q1y = p1[1] * unitScale, q1z = p1[2] * unitScale;
    const q2x = p2[0] * unitScale, q2y = p2[1] * unitScale, q2z = p2[2] * unitScale;
    const ux = q1x - q0x, uy = q1y - q0y, uz = q1z - q0z;
    const vx = q2x - q0x, vy = q2y - q0y, vz = q2z - q0z;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-12)) return;
    totalEmittedArea += 0.5 * len;
    nx /= len; ny /= len; nz /= len;
    const base = posOut.length / 3;
    posOut.push(q0x, q0y, q0z, q1x, q1y, q1z, q2x, q2y, q2z);
    normOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    idxOut.push(base, base + 1, base + 2);
  };

  const emitBox = (m: Mat4, sx: number, sy: number, sz: number) => {
    if (!(sx > 0) || !(sy > 0) || !(sz > 0) || !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) return;
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const v = [
      xformPt(m, -hx, -hy, -hz), xformPt(m, hx, -hy, -hz),
      xformPt(m, hx, hy, -hz), xformPt(m, -hx, hy, -hz),
      xformPt(m, -hx, -hy, hz), xformPt(m, hx, -hy, hz),
      xformPt(m, hx, hy, hz), xformPt(m, -hx, hy, hz),
    ];
    const faces: [number, number, number, number][] = [
      [4, 5, 6, 7], [1, 0, 3, 2], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7],
    ];
    for (const [a, b, c, d] of faces) { pushTri(v[a], v[b], v[c]); pushTri(v[a], v[c], v[d]); }
  };

  const emitCylinder = (m: Mat4, radius: number, height: number, side = true, top = true, bottom = true, segs = 20) => {
    if (!(radius > 0) || !(height > 0) || !Number.isFinite(radius) || !Number.isFinite(height)) return;
    const r = radius, hh = height * 0.5;
    const topC = xformPt(m, 0, hh, 0), botC = xformPt(m, 0, -hh, 0);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const x0 = r * Math.cos(a0), z0 = r * Math.sin(a0);
      const x1 = r * Math.cos(a1), z1 = r * Math.sin(a1);
      const b0 = xformPt(m, x0, -hh, z0), b1 = xformPt(m, x1, -hh, z1);
      const t0 = xformPt(m, x0, hh, z0), t1 = xformPt(m, x1, hh, z1);
      if (side) { pushTri(b1, b0, t0); pushTri(b1, t0, t1); }
      if (top) pushTri(topC, t1, t0);
      if (bottom) pushTri(botC, b0, b1);
    }
  };

  const emitSphere = (m: Mat4, radius: number, latSegs = 12, lonSegs = 20) => {
    if (!(radius > 0) || !Number.isFinite(radius)) return;
    const rings: [number, number, number][][] = [];
    for (let lat = 0; lat <= latSegs; lat++) {
      const phi = -Math.PI * 0.5 + (lat / latSegs) * Math.PI;
      const y = radius * Math.sin(phi);
      const ringR = radius * Math.cos(phi);
      const ring: [number, number, number][] = [];
      for (let lon = 0; lon < lonSegs; lon++) {
        const theta = (lon / lonSegs) * Math.PI * 2;
        ring.push(xformPt(m, ringR * Math.cos(theta), y, ringR * Math.sin(theta)));
      }
      rings.push(ring);
    }
    for (let lat = 0; lat < latSegs; lat++) {
      for (let lon = 0; lon < lonSegs; lon++) {
        const nextLon = (lon + 1) % lonSegs;
        const a = rings[lat][lon];
        const b = rings[lat + 1][lon];
        const c = rings[lat + 1][nextLon];
        const d = rings[lat][nextLon];
        if (lat < latSegs - 1) pushTri(a, b, c);
        if (lat > 0) pushTri(a, c, d);
      }
    }
  };

  const emitCone = (m: Mat4, bottomRadius: number, height: number, side = true, bottom = true, segs = 20) => {
    if (!(bottomRadius > 0) || !(height > 0) || !Number.isFinite(bottomRadius) || !Number.isFinite(height)) return;
    const hh = height * 0.5;
    const apex = xformPt(m, 0, hh, 0);
    const botC = xformPt(m, 0, -hh, 0);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const b0 = xformPt(m, bottomRadius * Math.cos(a0), -hh, bottomRadius * Math.sin(a0));
      const b1 = xformPt(m, bottomRadius * Math.cos(a1), -hh, bottomRadius * Math.sin(a1));
      if (side) pushTri(b1, b0, apex);
      if (bottom) pushTri(botC, b0, b1);
    }
  };

  const emitPolygon = (pts: readonly [number, number, number][], ccw: boolean) => {
    // Strip consecutive duplicates
    const ring: [number, number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const prev = ring[ring.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1e-12) {
        ring.push(p);
      }
    }
    while (
      ring.length > 2
      && Math.hypot(
        ring[0][0] - ring[ring.length - 1][0],
        ring[0][1] - ring[ring.length - 1][1],
        ring[0][2] - ring[ring.length - 1][2],
      ) <= 1e-12
    ) {
      ring.pop();
    }
    if (ring.length < 3) return;
    if (ring.length === 3) {
      if (ccw) pushTri(ring[0], ring[1], ring[2]);
      else pushTri(ring[0], ring[2], ring[1]);
      return;
    }

    // Newell's normal for exact orientation of arbitrary non-convex polygons
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-12)) return;
    nx /= nLen; ny /= nLen; nz /= nLen;

    // Right-handed orthonormal 2D basis (U, V) with U x V = N
    const ref: [number, number, number] = Math.abs(nz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let ux = ref[1] * nz - ref[2] * ny;
    let uy = ref[2] * nx - ref[0] * nz;
    let uz = ref[0] * ny - ref[1] * nx;
    const uLen = Math.hypot(ux, uy, uz);
    if (!(uLen > 1e-12)) return;
    ux /= uLen; uy /= uLen; uz /= uLen;
    const vx = ny * uz - nz * uy;
    const vy = nz * ux - nx * uz;
    const vz = nx * uy - ny * ux;

    const origin = ring[0];
    const pts2: [number, number][] = ring.map((p) => {
      const dx = p[0] - origin[0], dy = p[1] - origin[1], dz = p[2] - origin[2];
      return [dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz];
    });

    const cross2 = (a: [number, number], b: [number, number], c: [number, number]) =>
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

    const pointInTri2 = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]) => {
      const c1 = cross2(a, b, p);
      const c2 = cross2(b, c, p);
      const c3 = cross2(c, a, p);
      return c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12;
    };

    const indices = ring.map((_, i) => i);
    // Ensure positive 2D winding (matches Newell normal)
    let area2 = 0;
    for (let i = 0; i < pts2.length; i++) {
      const a = pts2[i], b = pts2[(i + 1) % pts2.length];
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    const flipped2D = area2 < 0;
    if (flipped2D) indices.reverse();

    const emitTriIdx = (ia: number, ib: number, ic: number) => {
      const forward = flipped2D ? !ccw : ccw;
      if (forward) pushTri(ring[ia], ring[ib], ring[ic]);
      else pushTri(ring[ia], ring[ic], ring[ib]);
    };

    let guard = indices.length * indices.length;
    while (indices.length > 3 && guard-- > 0) {
      let clipped = false;
      const m = indices.length;
      for (let i = 0; i < m; i++) {
        const ip = indices[(i + m - 1) % m];
        const ic = indices[i];
        const inx = indices[(i + 1) % m];
        const a = pts2[ip], b = pts2[ic], c = pts2[inx];
        if (cross2(a, b, c) <= 1e-12) continue;
        let hasInside = false;
        for (let j = 0; j < m; j++) {
          const ij = indices[j];
          if (ij === ip || ij === ic || ij === inx) continue;
          if (pointInTri2(pts2[ij], a, b, c)) {
            hasInside = true;
            break;
          }
        }
        if (!hasInside) {
          emitTriIdx(ip, ic, inx);
          indices.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) {
        // Fallback for collinear/degenerate boundary vertices: clip largest positive/near-zero ear
        let bestIdx = 0;
        let bestArea = -Infinity;
        for (let i = 0; i < m; i++) {
          const ip = indices[(i + m - 1) % m];
          const ic = indices[i];
          const inx = indices[(i + 1) % m];
          const cr = cross2(pts2[ip], pts2[ic], pts2[inx]);
          if (cr > bestArea) {
            bestArea = cr;
            bestIdx = i;
          }
        }
        const ip = indices[(bestIdx + m - 1) % m];
        const ic = indices[bestIdx];
        const inx = indices[(bestIdx + 1) % m];
        emitTriIdx(ip, ic, inx);
        indices.splice(bestIdx, 1);
      }
    }
    if (indices.length === 3) {
      emitTriIdx(indices[0], indices[1], indices[2]);
    }
  };

  const vecOf = (v: VrmlValue | undefined, fallback: number[]): number[] =>
    Array.isArray(v) ? v.map(x => (typeof x === 'number' ? x : 0)) : fallback;

  const isNode = (v: VrmlValue | undefined): v is VrmlNode =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && 'kind' in v;

  let walkVisited = 0;
  const walk = (node: VrmlNode, m: Mat4, depth = 0) => {
    if (depth > MAX_WALK_DEPTH) {
      throw new RangeError(`VRML scene graph depth exceeded maximum (${MAX_WALK_DEPTH}).`);
    }
    if (++walkVisited > MAX_WALK_NODES) {
      throw new RangeError(`VRML DEF/USE scene graph expansion exceeded maximum node budget (${MAX_WALK_NODES}).`);
    }
    if (node.kind === 'Transform') {
      const t = vecOf(node.fields.translation, [0, 0, 0]);
      const c = vecOf(node.fields.center, [0, 0, 0]);
      const r = vecOf(node.fields.rotation, [0, 0, 1, 0]);
      const sr = vecOf(node.fields.scaleOrientation, [0, 0, 1, 0]);
      const s = vecOf(node.fields.scale, [1, 1, 1]);
      const local = vrmlTransformMatrix(
        [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0],
        [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0],
        [r[0] ?? 0, r[1] ?? 0, r[2] ?? 1, r[3] ?? 0],
        [sr[0] ?? 0, sr[1] ?? 0, sr[2] ?? 1, sr[3] ?? 0],
        [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1],
      );
      const nextM = mul4(m, local);
      const ch = node.fields.children;
      if (Array.isArray(ch)) for (const child of ch) if (isNode(child)) walk(child, nextM, depth + 1);
      else if (isNode(ch)) walk(ch, nextM, depth + 1);
      return;
    }
    if (node.kind === 'Group' || node.kind === 'Anchor' || node.kind === 'Billboard' || node.kind === 'Collision') {
      const ch = node.fields.children;
      if (Array.isArray(ch)) for (const c of ch) if (isNode(c)) walk(c, m, depth + 1);
      else if (isNode(ch)) walk(ch, m, depth + 1);
      return;
    }
    if (node.kind === 'Switch') {
      const choice = typeof node.fields.whichChoice === 'number' ? node.fields.whichChoice : 0;
      const ch = node.fields.choice ?? node.fields.children;
      if (Array.isArray(ch) && choice >= 0 && choice < ch.length && isNode(ch[choice])) walk(ch[choice], m, depth + 1);
      else if (isNode(ch)) walk(ch, m, depth + 1);
      return;
    }
    if (node.kind === 'Shape') {
      const areaBefore = totalEmittedArea;
      if (isNode(node.fields.geometry)) walk(node.fields.geometry, m, depth + 1);
      const shapeArea = totalEmittedArea - areaBefore;
      if (isNode(node.fields.appearance) && isNode(node.fields.appearance.fields.material)) {
        const mat = node.fields.appearance.fields.material;
        const dc = vecOf(mat.fields.diffuseColor, []);
        const hasColor = dc.length >= 3;
        const hasTransparency = typeof mat.fields.transparency === 'number';
        if ((hasColor || hasTransparency) && shapeArea > bestMaterialArea) {
          bestMaterialArea = shapeArea;
          chosenColor = hasColor
            ? [Math.min(1, Math.max(0, dc[0])), Math.min(1, Math.max(0, dc[1])), Math.min(1, Math.max(0, dc[2]))]
            : [0.8, 0.8, 0.8];
          chosenOpacity = hasTransparency
            ? Math.min(1, Math.max(0.1, 1 - (mat.fields.transparency as number)))
            : 1;
        }
      }
      return;
    }
    if (node.kind === 'Box') {
      const sz = vecOf(node.fields.size, [2, 2, 2]);
      emitBox(m, sz[0] ?? 2, sz[1] ?? 2, sz[2] ?? 2);
      return;
    }
    if (node.kind === 'Cylinder') {
      const r = typeof node.fields.radius === 'number' ? node.fields.radius : 1;
      const h = typeof node.fields.height === 'number' ? node.fields.height : 2;
      const side = node.fields.side !== 0;
      const top = node.fields.top !== 0;
      const bottom = node.fields.bottom !== 0;
      emitCylinder(m, r, h, side, top, bottom);
      return;
    }
    if (node.kind === 'Sphere') {
      const r = typeof node.fields.radius === 'number' ? node.fields.radius : 1;
      emitSphere(m, r);
      return;
    }
    if (node.kind === 'Cone') {
      const br = typeof node.fields.bottomRadius === 'number' ? node.fields.bottomRadius : 1;
      const h = typeof node.fields.height === 'number' ? node.fields.height : 2;
      const side = node.fields.side !== 0;
      const bottom = node.fields.bottom !== 0;
      emitCone(m, br, h, side, bottom);
      return;
    }
    if (node.kind === 'IndexedFaceSet') {
      const coordNode = isNode(node.fields.coord) ? node.fields.coord : null;
      const ptNums = coordNode && Array.isArray(coordNode.fields.point) ? coordNode.fields.point.filter((x): x is number => typeof x === 'number') : [];
      const coords: [number, number, number][] = [];
      for (let i = 0; i + 2 < ptNums.length; i += 3) {
        coords.push(xformPt(m, ptNums[i], ptNums[i + 1], ptNums[i + 2]));
      }
      const idxNums = Array.isArray(node.fields.coordIndex) ? node.fields.coordIndex.filter((x): x is number => typeof x === 'number') : [];
      const ccw = node.fields.ccw !== 0;
      let poly: number[] = [];
      const flushPoly = () => {
        if (poly.length >= 3) {
          const pts: [number, number, number][] = [];
          for (let k = 0; k < poly.length; k++) {
            const p = coords[poly[k]];
            if (p) pts.push(p);
          }
          if (pts.length >= 3) emitPolygon(pts, ccw);
        }
        poly = [];
      };
      for (const idx of idxNums) {
        if (idx < 0) flushPoly();
        else poly.push(idx);
      }
      flushPoly();
    }
  };

  const id = ident4();
  for (const node of topNodes) walk(node, id);
  if (idxOut.length === 0) return null;

  return {
    positions: new Float32Array(posOut),
    normals: new Float32Array(normOut),
    indices: new Uint32Array(idxOut),
    color: chosenColor ?? [0.18, 0.19, 0.22],
    opacity: chosenOpacity,
  };
}
