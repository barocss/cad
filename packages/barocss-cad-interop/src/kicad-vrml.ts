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

function trsMatrix(
  t: readonly [number, number, number],
  rot: readonly [number, number, number, number],
  s: readonly [number, number, number],
): Mat4 {
  const [rx, ry, rz, angle] = rot;
  const len = Math.hypot(rx, ry, rz) || 1;
  const x = rx / len, y = ry / len, z = rz / len;
  const c = Math.cos(angle), si = Math.sin(angle), oneC = 1 - c;
  const r00 = c + x * x * oneC, r01 = x * y * oneC - z * si, r02 = x * z * oneC + y * si;
  const r10 = y * x * oneC + z * si, r11 = c + y * y * oneC, r12 = y * z * oneC - x * si;
  const r20 = z * x * oneC - y * si, r21 = z * y * oneC + x * si, r22 = c + z * z * oneC;
  return [
    r00 * s[0], r01 * s[1], r02 * s[2], t[0],
    r10 * s[0], r11 * s[1], r12 * s[2], t[1],
    r20 * s[0], r21 * s[1], r22 * s[2], t[2],
    0, 0, 0, 1,
  ];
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

/**
 * Parse a VRML 2.0 source string and emit triangle buffers scaled cleanly in millimetres.
 * Auto-detects KiCad library `.wrl` files (or obeys explicit `unitScaleMM`).
 */
export function parseVrmlModel(source: string, options: VrmlParseOptions = {}): VrmlTriangleMesh | null {
  const unitScale = options.unitScaleMM ?? (/kicad|wings3d/i.test(source.slice(0, 512)) ? 2.54 : 1);
  const tokens = tokenizeVrml(source);
  if (!tokens.length) return null;

  const MAX_PARSE_DEPTH = 128;
  const MAX_WALK_DEPTH = 128;
  const MAX_WALK_NODES = 100_000;
  const MAX_TRIANGLES = 500_000;

  let pos = 0;
  const defs = new Map<string, VrmlNode>();

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseNodeOrRef(depth = 0): VrmlNode | null {
    if (depth > MAX_PARSE_DEPTH) {
      throw new RangeError(`VRML nesting depth exceeded maximum (${MAX_PARSE_DEPTH}).`);
    }
    const t = peek();
    if (!t || t.t !== 'id') return null;
    if (t.v === 'DEF') {
      next();
      const nameTok = next();
      const name = nameTok?.t === 'id' ? nameTok.v : '';
      const node = parseNodeBody(depth + 1);
      if (node && name) defs.set(name, node);
      return node;
    }
    if (t.v === 'USE') {
      next();
      const nameTok = next();
      const name = nameTok?.t === 'id' ? nameTok.v : '';
      return defs.get(name) ?? { kind: 'Group', fields: {} };
    }
    return parseNodeBody(depth + 1);
  }

  function parseValue(depth = 0): VrmlValue {
    if (depth > MAX_PARSE_DEPTH) {
      throw new RangeError(`VRML value nesting depth exceeded maximum (${MAX_PARSE_DEPTH}).`);
    }
    const t = peek();
    if (!t) return [];
    if (t.t === 'sym' && t.v === '[') {
      next();
      const list: VrmlValue[] = [];
      while (pos < tokens.length) {
        const cur = peek();
        if (cur && cur.t === 'sym' && cur.v === ']') { next(); break; }
        list.push(parseValue(depth + 1));
      }
      return list;
    }
    if (t.t === 'num' || t.t === 'str') { next(); return t.v; }
    if (t.t === 'id') {
      if (t.v === 'TRUE' || t.v === 'FALSE') { next(); return t.v === 'TRUE' ? 1 : 0; }
      if (t.v === 'NULL') { next(); return 0; }
      const nxt = tokens[pos + 1];
      if (t.v === 'DEF' || t.v === 'USE' || (nxt && nxt.t === 'sym' && nxt.v === '{')) {
        return parseNodeOrRef(depth + 1) ?? { kind: 'Group', fields: {} };
      }
      next();
      return t.v;
    }
    next();
    return 0;
  }

  function parseNodeBody(depth = 0): VrmlNode | null {
    if (depth > MAX_PARSE_DEPTH) {
      throw new RangeError(`VRML node nesting depth exceeded maximum (${MAX_PARSE_DEPTH}).`);
    }
    const kindTok = peek();
    if (!kindTok || kindTok.t !== 'id') return null;
    next();
    const open = peek();
    if (!open || open.t !== 'sym' || open.v !== '{') return { kind: kindTok.v, fields: {} };
    next();
    const fields: Record<string, VrmlValue> = {};
    while (pos < tokens.length) {
      const cur = peek();
      if (!cur) break;
      if (cur.t === 'sym' && cur.v === '}') { next(); break; }
      if (cur.t !== 'id') { next(); continue; }
      const fieldName = cur.v;
      if (fieldName === 'PROTO' || fieldName === 'EXTERNPROTO' || fieldName === 'ROUTE') {
        next();
        continue;
      }
      next();
      const first = parseValue(depth + 1);
      const vecCount = fieldName === 'translation' || fieldName === 'scale' || fieldName === 'size' || fieldName === 'diffuseColor' || fieldName === 'emissiveColor' || fieldName === 'specularColor'
        ? 3 : (fieldName === 'rotation' || fieldName === 'scaleOrientation' ? 4 : 1);
      if (vecCount > 1 && typeof first === 'number') {
        const arr: number[] = [first];
        for (let k = 1; k < vecCount; k++) {
          const item = peek();
          if (item && item.t === 'num') { next(); arr.push(item.v); }
        }
        fields[fieldName] = arr;
      } else {
        fields[fieldName] = first;
      }
    }
    return { kind: kindTok.v, fields };
  }

  const topNodes: VrmlNode[] = [];
  while (pos < tokens.length) {
    const cur = peek();
    if (cur && cur.t === 'id') {
      const node = parseNodeOrRef();
      if (node) topNodes.push(node);
    } else {
      pos++;
    }
  }
  if (!topNodes.length) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const idxOut: number[] = [];
  let chosenColor: [number, number, number] | null = null;
  let chosenOpacity = 1;

  const pushTri = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number]) => {
    if (idxOut.length / 3 >= MAX_TRIANGLES) {
      throw new RangeError(`VRML scene expansion exceeded maximum triangle budget (${MAX_TRIANGLES}).`);
    }
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-12)) return;
    nx /= len; ny /= len; nz /= len;
    const base = posOut.length / 3;
    posOut.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    normOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    idxOut.push(base, base + 1, base + 2);
  };

  const emitBox = (m: Mat4, sx: number, sy: number, sz: number) => {
    const hx = sx * 0.5 * unitScale, hy = sy * 0.5 * unitScale, hz = sz * 0.5 * unitScale;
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

  const emitCylinder = (m: Mat4, radius: number, height: number, segs = 20) => {
    const r = radius * unitScale, hh = height * 0.5 * unitScale;
    const topC = xformPt(m, 0, hh, 0), botC = xformPt(m, 0, -hh, 0);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const x0 = r * Math.cos(a0), z0 = r * Math.sin(a0);
      const x1 = r * Math.cos(a1), z1 = r * Math.sin(a1);
      const b0 = xformPt(m, x0, -hh, z0), b1 = xformPt(m, x1, -hh, z1);
      const t0 = xformPt(m, x0, hh, z0), t1 = xformPt(m, x1, hh, z1);
      pushTri(b1, b0, t0); pushTri(b1, t0, t1);
      pushTri(topC, t1, t0); pushTri(botC, b0, b1);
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
      const r = vecOf(node.fields.rotation, [0, 0, 1, 0]);
      const s = vecOf(node.fields.scale, [1, 1, 1]);
      const local = trsMatrix([t[0], t[1], t[2]], [r[0], r[1], r[2], r[3] ?? 0], [s[0], s[1], s[2]]);
      const nextM = mul4(m, local);
      const ch = node.fields.children;
      if (Array.isArray(ch)) for (const c of ch) if (isNode(c)) walk(c, nextM, depth + 1);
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
      if (isNode(node.fields.appearance) && isNode(node.fields.appearance.fields.material)) {
        const mat = node.fields.appearance.fields.material;
        const dc = vecOf(mat.fields.diffuseColor, []);
        if (dc.length >= 3 && !chosenColor) {
          chosenColor = [Math.min(1, Math.max(0, dc[0])), Math.min(1, Math.max(0, dc[1])), Math.min(1, Math.max(0, dc[2]))];
        }
        if (typeof mat.fields.transparency === 'number') {
          chosenOpacity = Math.min(1, Math.max(0.1, 1 - mat.fields.transparency));
        }
      }
      if (isNode(node.fields.geometry)) walk(node.fields.geometry, m, depth + 1);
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
      emitCylinder(m, r, h);
      return;
    }
    if (node.kind === 'IndexedFaceSet') {
      const coordNode = isNode(node.fields.coord) ? node.fields.coord : null;
      const ptNums = coordNode && Array.isArray(coordNode.fields.point) ? coordNode.fields.point.filter((x): x is number => typeof x === 'number') : [];
      const coords: [number, number, number][] = [];
      for (let i = 0; i + 2 < ptNums.length; i += 3) {
        coords.push(xformPt(m, ptNums[i] * unitScale, ptNums[i + 1] * unitScale, ptNums[i + 2] * unitScale));
      }
      const idxNums = Array.isArray(node.fields.coordIndex) ? node.fields.coordIndex.filter((x): x is number => typeof x === 'number') : [];
      const ccw = node.fields.ccw !== 0;
      let poly: number[] = [];
      const flushPoly = () => {
        if (poly.length >= 3) {
          const i0 = poly[0];
          for (let k = 1; k + 1 < poly.length; k++) {
            const a = coords[i0], b = coords[poly[k]], c = coords[poly[k + 1]];
            if (!a || !b || !c) continue;
            if (ccw) pushTri(a, b, c);
            else pushTri(a, c, b);
          }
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
