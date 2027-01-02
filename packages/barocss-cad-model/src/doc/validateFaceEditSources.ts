// Structural validators and source matchers for direct face-edit recipes (offset-face, replace-face, delete-face).
import { CadPartLimits } from '@barocss/cad';
import { NODE_EXTRA_FIELDS, type ReplaceFaceNode } from './types';
import { textDimension, textRecord, textVector } from './validateHelpers';

/** Check the authored recipe before capture or geometry evaluation. */
export function offsetFaceNodeProblem(input: unknown, index: number): string | null {
  return faceEditNodeProblem(input, index, 'offset-face');
}

export function faceEditNodeProblem(input: unknown, index: number, kind: 'offset-face' | 'replace-face'): string | null {
  const label = kind === 'offset-face' ? 'Offset face' : 'Replace face';
  if (!textRecord(input) || input.kind !== kind) return kind === 'offset-face'
    ? 'Offset face: an offset recipe is required.' : 'Replace face: a replacement recipe is required.';
  const allowed = new Set(['kind', 'parent', 'faces', 'target', ...(kind === 'offset-face' ? ['distance'] : ['sheet', 'consume']), ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `${label}: unknown field ${key}.`;
  const parent = input.parent;
  const validParentSide = parent && textRecord(parent)
    && (parent.side === 'solid' || parent.side === 'negative' || parent.side === 'positive');
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !validParentSide ||
      typeof parent.node !== 'number' || !Number.isSafeInteger(parent.node) || parent.node < 0 || parent.node >= index) {
    return `${label}: a preceding solid parent is required.`;
  }
  const face = Array.isArray(input.faces) && input.faces.length === 1 ? input.faces[0] : undefined;
  if (typeof face !== 'string' || !face.trim() || face.includes('+') || face.includes('\0')) return `${label}: one exact individual face name is required.`;
  if (kind === 'replace-face' && !Object.hasOwn(input, 'target') && !Object.hasOwn(input, 'sheet')) return 'Replace face: a reference plane or open surface sheet is required.';
  if (kind === 'replace-face' && Object.hasOwn(input, 'sheet')) {
    if (Object.hasOwn(input, 'target')) return 'Replace face: give one reference plane or one open surface sheet, not both.';
    if (Object.hasOwn(input, 'consume') && input.consume !== undefined && typeof input.consume !== 'boolean') {
      return 'Replace face: consume must be a boolean.';
    }
    const sheet = input.sheet;
    if (!textRecord(sheet) || Object.keys(sheet).sort().join(',') !== 'node,side' ||
        (sheet.side !== 'solid' && sheet.side !== 'sheet') ||
        typeof sheet.node !== 'number' || !Number.isSafeInteger(sheet.node) || sheet.node < 0 || sheet.node >= index || sheet.node === parent.node) {
      return 'Replace face: pick one preceding open surface sheet body.';
    }
  } else if (Object.hasOwn(input, 'target')) {
    if (kind === 'replace-face' && Object.hasOwn(input, 'consume') && input.consume !== undefined) {
      return 'Replace face: consume is only supported with an open surface sheet target.';
    }
    const target = input.target;
    if (Object.hasOwn(input, 'distance') || !textRecord(target) ||
        Object.keys(target).sort().join(',') !== 'body,face,feature,localAnchor,localSupport,normal') {
      return `${label}: give one reference plane or one signed distance.`;
    }
    const body = target.body;
    if (!textRecord(body) || Object.keys(body).sort().join(',') !== 'node,side' || body.side !== 'solid' ||
        typeof body.node !== 'number' || !Number.isSafeInteger(body.node) || body.node < 0 || body.node >= index || body.node === parent.node ||
        typeof target.feature !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(target.feature) ||
        typeof target.face !== 'string' || !target.face.trim() || /[+\0]|#\d+$/.test(target.face) ||
        !textVector(target.normal, false) || Math.abs(Math.hypot(...target.normal) - 1) > 1e-8 ||
        !textVector(target.localAnchor, false) || typeof target.localSupport !== 'number' || !Number.isFinite(target.localSupport)) {
      return `${label}: pick one persistent planar face of a different preceding solid.`;
    }
  } else if (typeof input.distance !== 'number' || !Number.isFinite(input.distance) || input.distance === 0 || Math.abs(input.distance) > CadPartLimits.length) {
    return `${label}: distance must be a finite nonzero native length.`;
  }
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return `${label}: the authored feature id is invalid.`;
  if (input.suppressed !== undefined && input.suppressed !== true) return `${label}: suppressed, when present, must be true.`;
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return `${label}: bought must be boolean.`;
  if (input.held !== undefined && typeof input.held !== 'string') return `${label}: held must be a string.`;
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.keys(input.rematched).length)) return `${label}: the original face name is required.`;
  if (input.sigs !== undefined) {
    const sigs = input.sigs;
    if (!textRecord(sigs) || Object.keys(sigs).length !== 1 || !Object.hasOwn(sigs, face)) return `${label}: the signature must describe the selected face.`;
    const sig = sigs[face];
    if (!textRecord(sig) || !textVector(sig.p, true) || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0
      || sig.n !== undefined && sig.n !== 1) return `${label}: an individual face signature is required.`;
    if (kind === 'offset-face' && input.target === undefined && sig.k === 'curved') {
      if (Object.keys(sig).some(key => !['k', 'p', 'r', 's', 'n'].includes(key)) || typeof sig.r !== 'number'
        || !Number.isFinite(sig.r) || sig.r <= 0) return 'Offset face: a cylindrical wall signature is required.';
    } else if (Object.keys(sig).some(key => !['k', 'p', 'd', 's', 'n'].includes(key)) || sig.k !== 'plane'
      || !textVector(sig.d, false) || Math.abs(Math.hypot(...sig.d) - 1) > 1e-8) {
      return `${label}: an individual planar face signature is required.`;
    }
  }
  return null;
}

function straightPolygonExtrusionPointCount(nodes: readonly unknown[], parent: unknown): number | undefined {
  if (!textRecord(parent) || parent.kind !== 'extrude' || (parent.draft !== undefined && parent.draft !== 0) ||
      !Number.isSafeInteger(parent.sketch) || typeof parent.sketch !== 'number' || parent.sketch < 0) return;
  const sketch = nodes[parent.sketch];
  if (textRecord(sketch) && sketch.kind === 'sketch' && sketch.profile === 'polygon' && Array.isArray(sketch.points))
    return sketch.points.length;
}

/** Authored hexagonal source for the direct wall offset. Native admission checks the evaluated solid. */
export function isStraightHexagonalExtrusion(nodes: readonly unknown[], parent: unknown): boolean {
  return straightPolygonExtrusionPointCount(nodes, parent) === 6;
}

/** Authored polygon source for Replace face. The separate rectangular path handles rectangle sketches. */
export function isStraightPolygonReplacementSource(nodes: readonly unknown[], parent: unknown): boolean {
  const count = straightPolygonExtrusionPointCount(nodes, parent);
  return count !== undefined && count >= 3 && count <= CadPartLimits.points;
}

/** Original uncut polygon stock for a native signed wall offset. */
export function isStraightPolygonOffsetSource(nodes: readonly unknown[], parent: unknown): boolean {
  return textRecord(parent) && parent.cutDepth === undefined && isStraightPolygonReplacementSource(nodes, parent);
}

function precedingSolidIndex(parent: unknown, index: number): number | undefined {
  if (textRecord(parent) && parent.side === 'solid' && typeof parent.node === 'number' &&
      Number.isSafeInteger(parent.node) && parent.node >= 0 && parent.node < index) return parent.node;
}

function precedingSolidParent(node: Record<string, unknown>, index: number): number | undefined {
  return precedingSolidIndex(node.parent, index);
}

export function throughHoleStockIndex(nodes: readonly unknown[], index: number): number | undefined {
  const hole = nodes[index];
  if (!textRecord(hole) || hole.kind !== 'hole' || (hole.axis !== undefined && hole.axis !== 'z') ||
      hole.depth !== undefined || hole.pattern !== undefined || hole.countersink !== undefined || hole.csk !== undefined ||
      hole.thread !== undefined) return;
  return precedingSolidParent(hole, index);
}

function throughHoleStockProfile(nodes: readonly unknown[], index: number): unknown {
  const stockIndex = throughHoleStockIndex(nodes, index);
  if (stockIndex === undefined) return;
  const stock = nodes[stockIndex];
  if (!textRecord(stock) || stock.kind !== 'extrude' || (stock.draft !== undefined && stock.draft !== 0) ||
      typeof stock.sketch !== 'number' || !Number.isSafeInteger(stock.sketch) || stock.sketch < 0 || stock.sketch >= stockIndex) return;
  const sketch = nodes[stock.sketch];
  if (textRecord(sketch) && sketch.kind === 'sketch') return sketch.profile;
}

/** Authored rectangular plate with one straight through bore. The kernel verifies its current geometry. */
export function isBoredPlateHole(nodes: readonly unknown[], index: number): boolean {
  return throughHoleStockProfile(nodes, index) === 'rectangle';
}

function isTwoBorePlate(nodes: readonly unknown[], index: number): boolean {
  const stockIndex = throughHoleStockIndex(nodes, index);
  return stockIndex !== undefined && isBoredPlateHole(nodes, stockIndex);
}

/** Authored rectangular plate with one or two straight through bores. The kernel verifies both trims. */
export function isBoredPlateReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return isBoredPlateHole(nodes, index) || isTwoBorePlate(nodes, index);
}

/** Authored cylindrical extrusion with one straight through bore. The kernel verifies both supports. */
export function isAnnularReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return throughHoleStockProfile(nodes, index) === 'circle';
}

/** One original upright coaxial tube; the native annular proof remains the geometry authority. */
export function isAnnularCapOffsetSource(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>> = {}): boolean {
  if (!isAnnularReplacementSource(nodes, index)) return false;
  const stockIndex = throughHoleStockIndex(nodes, index)!, hole = nodes[index], stock = nodes[stockIndex];
  if (!textRecord(hole) || !textRecord(stock) || hole.suppressed || hole.held || stock.suppressed || stock.held
    || stock.cutDepth !== undefined || typeof stock.sketch !== 'number') return false;
  const circle = nodes[stock.sketch], height = textDimension(stock.height, parameters);
  if (!textRecord(circle) || circle.kind !== 'sketch' || circle.profile !== 'circle' || circle.suppressed || circle.held
    || circle.plane !== undefined || circle.on !== undefined || circle.association !== undefined
    || circle.holes !== undefined || circle.regions !== undefined || height === null || height <= 0
    || ![hole, stock, circle].every(source => typeof source.id === 'string'
      && nodes.filter(candidate => textRecord(candidate) && candidate.id === source.id).length === 1)
    || (hole.face !== undefined && hole.face !== `${stock.id}.top`)
    || !Array.isArray(hole.center) || hole.center.length !== 2 || !Array.isArray(circle.center) || circle.center.length !== 2) return false;
  const circleCenter = circle.center;
  return hole.center.every((value, axis) => {
    const bore = textDimension(value, parameters), centre = textDimension(circleCenter[axis], parameters);
    return bore !== null && centre !== null && bore === centre;
  });
}

export function isExactCylinderThicken(node: unknown): boolean {
  return textRecord(node) && node.kind === 'thicken' && node.mode === 'exact-cylinder';
}

/** Identify the named axial caps and skins. Kernel evaluation certifies their support and orientation. */
export function exactSemicylinderCapSource(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>) {
  const node = nodes[index];
  if (!textRecord(node) || !isExactCylinderThicken(node) || node.suppressed || node.held !== undefined ||
      typeof node.id !== 'string' || nodes.filter(candidate => textRecord(candidate) && candidate.id === node.id).length !== 1) return;
  const { surface } = node;
  if (!textRecord(surface) || surface.degreeU !== 2 || surface.degreeV !== 1 ||
      !Array.isArray(surface.controlPoints) || surface.controlPoints.length !== 5) return;
  const [first] = surface.controlPoints;
  if (!Array.isArray(first) || first.length !== 2 || !textVector(first[0], false) || !textVector(first[1], false) || first[1][2] === first[0][2]) return;
  const thickness = textDimension(node.thickness, parameters);
  if (thickness === null || thickness <= 0) return;
  const faces = [`${node.id}.v-min`, `${node.id}.v-max`];
  return { id: node.id, thickness, faces, upperFace: faces[first[0][2] < first[1][2] ? 1 : 0],
    skins: [`${node.id}.normal`, `${node.id}.reverse`] };
}

/** Admit the opposite skin or one radial and one upper-cap Offset after exactly one signed edit. */
export function exactSemicylinderSecondOffset(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>, face: string) {
  const node = nodes[index];
  if (!textRecord(node) || node.suppressed || node.held !== undefined || typeof node.distance !== 'number' ||
      offsetFaceNodeProblem(node, index)) return;
  const sourceIndex = precedingSolidParent(node, index);
  if (sourceIndex === undefined) return;
  const source = exactSemicylinderCapSource(nodes, sourceIndex, parameters);
  const [priorFace] = node.faces as [string];
  const signature = textRecord(node.sigs) ? node.sigs[priorFace] : undefined;
  if (!source || !textRecord(signature) || priorFace === face) return;
  const priorKind = signature.k === 'curved' && source.skins.includes(priorFace) ? 'cylinder'
    : signature.k === 'plane' && priorFace === source.upperFace ? 'plane' : undefined;
  const nextKind = source.skins.includes(face) ? 'cylinder' : face === source.upperFace ? 'plane' : undefined;
  if (!priorKind || !nextKind) return;
  return { source, sourceIndex, prior: { face: priorFace, distance: node.distance }, priorKind, nextKind, mixed: priorKind !== nextKind } as const;
}

export function exactSemicylinderCapAfterWall(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>, face: string) {
  const edit = exactSemicylinderSecondOffset(nodes, index, parameters, face);
  return edit?.priorKind === 'cylinder' && edit.nextKind === 'plane' ? edit : undefined;
}

export function exactSemicylinderWallAfterReplacement(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>, face: string) {
  const node = nodes[index];
  if (!textRecord(node) || node.suppressed || node.held !== undefined || faceEditNodeProblem(node, index, 'replace-face')) return;
  const sourceIndex = precedingSolidParent(node, index);
  if (sourceIndex === undefined) return;
  const source = exactSemicylinderCapSource(nodes, sourceIndex, parameters);
  const [priorFace] = node.faces as [string];
  const signature = textRecord(node.sigs) ? node.sigs[priorFace] : undefined;
  if (!source || priorFace !== source.upperFace || !source.skins.includes(face) || !textRecord(signature) || signature.k !== 'plane') return;
  return { source, sourceIndex, prior: node as ReplaceFaceNode };
}

export function offsetSourceBase(nodes: readonly unknown[], index: number, includeReplacement = false): number | undefined {
  for (;;) {
    const node = nodes[index];
    if (!textRecord(node) || (node.kind !== 'offset-face' && !(includeReplacement && node.kind === 'replace-face'))) return index;
    const parent = precedingSolidParent(node, index);
    if (parent === undefined) return;
    index = parent;
  }
}

export function isExactCylinderOffsetChain(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && base !== index && isExactCylinderThicken(nodes[base]);
}

export function isExactCylinderFaceEditChain(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index, true);
  return base !== undefined && base !== index && isExactCylinderThicken(nodes[base]);
}

/** A distance-only rectangular plate source with one bore. */
export function isBoredCapOffsetSource(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && isBoredPlateHole(nodes, base);
}

/** Authored distance-only source with one or two bores. The kernel proves the selected face. */
export function isBoredPlateOffsetSource(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && isBoredPlateOffsetBase(nodes, base);
}

export function isBoredPlateOffsetBase(nodes: readonly unknown[], index: number): boolean {
  if (isBoredPlateReplacementSource(nodes, index)) return true;
  const node = nodes[index];
  if (!textRecord(node) || node.kind !== 'replace-face') return false;
  const source = precedingSolidParent(node, index);
  return source !== undefined && isBoredPlateReplacementSource(nodes, source);
}

function plainExtrudeSketch(nodes: readonly unknown[], index: number): Record<string, unknown> | undefined {
  const stock = nodes[index];
  if (!textRecord(stock) || stock.kind !== 'extrude' || stock.cutDepth || typeof stock.sketch !== 'number' ||
      !Number.isSafeInteger(stock.sketch) || stock.sketch < 0 || stock.sketch >= index) return;
  const sketch = nodes[stock.sketch];
  if (textRecord(sketch) && sketch.kind === 'sketch') return sketch;
}

function straightExtrudeSketch(nodes: readonly unknown[], index: number): Record<string, unknown> | undefined {
  const stock = nodes[index];
  if (textRecord(stock) && !stock.draft) return plainExtrudeSketch(nodes, index);
}

/** Straight rectangular stock for a box face replacement. The kernel proves the exact solid. */
export function isBoxReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return straightExtrudeSketch(nodes, index)?.profile === 'rectangle';
}
export { isBoxReplacementSource as isBoxWallReplacementSource };

/** Signed native cap offset on an authored box or its own offset chain. */
export function isBoxCapOffsetSource(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && isBoxReplacementSource(nodes, base);
}

export function isCylinderReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return straightExtrudeSketch(nodes, index)?.profile === 'circle';
}

/** Authored rectangular Draft Extrude for face replacement. Native admission verifies its supports. */
export function isDraftedFaceReplacementSource(nodes: readonly unknown[], index: number): boolean {
  const stock = nodes[index];
  return textRecord(stock) && typeof stock.draft === 'number' && Number.isFinite(stock.draft) && stock.draft !== 0 &&
    plainExtrudeSketch(nodes, index)?.profile === 'rectangle';
}
export { isDraftedFaceReplacementSource as isDraftedCapReplacementSource };

const DERIVED_PLANAR_REPLACEMENT_KINDS = new Set([
  'split', 'split-face', 'split-line', 'offset-face', 'delete-face', 'base-feature', 'replace-face', 'shell',
]);

/** Derived, split, or healed solid parents whose planar faces are certified geometrically by the kernel (#5428). */
export function isDerivedPlanarReplacementSource(nodes: readonly unknown[], index: number): boolean {
  const node = nodes[index];
  return textRecord(node) && typeof node.kind === 'string' && DERIVED_PLANAR_REPLACEMENT_KINDS.has(node.kind);
}

/** Identify a rectangular source for bore healing. The kernel proves the selected wall pair. */
export function isBoredPlateHealSource(nodes: readonly unknown[], index: number): boolean {
  if (isBoredPlateReplacementSource(nodes, index) || isBoredCapOffsetSource(nodes, index)) return true;
  const edit = nodes[index];
  if (!textRecord(edit) || (edit.kind !== 'delete-face' && edit.kind !== 'replace-face')) return false;
  const plate = precedingSolidParent(edit, index);
  if (plate === undefined) return false;
  if (edit.kind === 'replace-face') return isBoredPlateReplacementSource(nodes, plate);
  const firstSource = nodes[plate];
  const boredPlate = textRecord(firstSource) && firstSource.kind === 'replace-face' ? precedingSolidParent(firstSource, plate) : plate;
  return boredPlate !== undefined && isTwoBorePlate(nodes, boredPlate);
}

/** Bind a radial bore to its direct circular cutter and both authored stock edits. */
export function exactSemicylinderRadialBoreSource(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>) {
  const cut = nodes[index];
  if (!textRecord(cut) || cut.kind !== 'difference' || cut.suppressed || cut.held !== undefined) return;
  const stockIndex = precedingSolidParent(cut, index), toolIndex = precedingSolidIndex(cut.tool, index);
  if (stockIndex === undefined || toolIndex === undefined || stockIndex === toolIndex) return;
  const stock = nodes[stockIndex], tool = nodes[toolIndex];
  if (!textRecord(stock) || stock.suppressed || stock.held !== undefined ||
      !textRecord(tool) || tool.suppressed || tool.held !== undefined || tool.cutDepth !== undefined || typeof tool.id !== 'string' ||
      nodes.filter(node => textRecord(node) && node.id === tool.id).length !== 1) return;
  const sketch = straightExtrudeSketch(nodes, toolIndex);
  if (sketch?.profile !== 'circle' || sketch.suppressed || sketch.held !== undefined || sketch.plane === undefined ||
      sketch.on !== undefined || sketch.association !== undefined || sketch.holes !== undefined ||
      sketch.regions !== undefined || sketch.sideTags !== undefined) return;
  const prior = precedingSolidParent(stock, stockIndex);
  if (prior === undefined) return;
  const boreFaces = [tool.id + '.side0#1', tool.id + '.side0#2'] as const;
  if (stock.kind === 'replace-face') {
    if (faceEditNodeProblem(stock, stockIndex, 'replace-face')) return;
    const [capFace] = stock.faces as [string];
    const pair = exactSemicylinderCapAfterWall(nodes, prior, parameters, capFace);
    if (pair) return { stockIndex, toolIndex, replacementIndex: stockIndex, wallFace: pair.prior.face, capFace, boreFaces, skins: pair.source.skins };
    return;
  }
  if (offsetFaceNodeProblem(stock, stockIndex) || stock.target !== undefined) return;
  const [wallFace] = stock.faces as [string];
  const pair = exactSemicylinderWallAfterReplacement(nodes, prior, parameters, wallFace);
  if (pair) return { stockIndex, toolIndex, replacementIndex: prior, wallFace, capFace: pair.prior.faces[0], boreFaces, skins: pair.source.skins };
}

export function radialBoreDeleteFaces(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>) {
  return exactSemicylinderRadialBoreSource(nodes, index, parameters)?.boreFaces;
}

function extrusionSupportNames(stock: unknown, index: number, wallCount = 4) {
  const id = textRecord(stock) && typeof stock.id === 'string' ? stock.id : `n${index}`;
  return { walls: Array.from({ length: wallCount }, (_, side) => `${id}.side${side}`), caps: [`${id}.top`, `${id}.bottom`] };
}

function adjacentWallEdge(walls: readonly string[], ends: readonly string[]): boolean {
  if (ends.length !== 2) return false;
  const [a, b] = ends.map(side => walls.indexOf(side));
  const step = Math.abs(a - b);
  return a >= 0 && b >= 0 && (step === 1 || step === walls.length - 1);
}

function boxCapEdge(walls: readonly string[], caps: readonly string[], ends: readonly string[]): boolean {
  return ends.length === 2 && ends.some(name => walls.includes(name)) && ends.some(name => caps.includes(name));
}

/** Identify a single authored fillet. The kernel proves the current solid and its arc. */
export function isDeleteFaceFilletSource(nodes: readonly unknown[], index: number): boolean {
  const fillet = nodes[index];
  if (!textRecord(fillet) || fillet.kind !== 'fillet' || fillet.radii !== undefined || fillet.section !== undefined ||
      !Array.isArray(fillet.edges) || fillet.edges.length !== 1) return false;
  const stockIndex = precedingSolidParent(fillet, index);
  if (stockIndex === undefined) return false;
  const stock = nodes[stockIndex];
  if (textRecord(stock) && stock.kind === 'union') {
    const left = precedingSolidIndex(stock.left, stockIndex), right = precedingSolidIndex(stock.right, stockIndex);
    return left !== undefined && right !== undefined && left !== right &&
      straightExtrudeSketch(nodes, left)?.profile === 'rectangle' &&
      straightExtrudeSketch(nodes, right)?.profile === 'rectangle';
  }
  const sketch = straightExtrudeSketch(nodes, stockIndex);
  if (sketch?.profile === 'rectangle') {
    const [edge] = fillet.edges;
    if (typeof edge !== 'string') return false;
    const { walls, caps } = extrusionSupportNames(stock, stockIndex), ends = edge.split('|');
    return adjacentWallEdge(walls, ends) || boxCapEdge(walls, caps, ends);
  }
  return sketch?.profile === 'polygon' &&
    Array.isArray(sketch.points) && sketch.points.length === 6;
}

/** The named top of a straight cylindrical boss united with a rectangular plate. */
export function cylindricalBossTopFace(nodes: readonly unknown[], index: number): string | undefined {
  const union = nodes[index];
  if (!textRecord(union) || union.kind !== 'union') return;
  const left = precedingSolidIndex(union.left, index), right = precedingSolidIndex(union.right, index);
  if (left === undefined || right === undefined || left === right) return;
  const boss = isBoxReplacementSource(nodes, left) && isCylinderReplacementSource(nodes, right) ? right
    : isBoxReplacementSource(nodes, right) && isCylinderReplacementSource(nodes, left) ? left : undefined;
  if (boss === undefined) return;
  const node = nodes[boss];
  const id = textRecord(node) && typeof node.id === 'string' ? node.id : `n${boss}`;
  return id + '.top';
}

type PlanarHealRole = 'boss' | 'chamfer';

/** The original planar face of a supported authored Delete face source. */
export function planarDeleteFaceTarget(nodes: readonly unknown[], index: number, selected?: string): { name: string; role: PlanarHealRole } | undefined {
  const bossTop = cylindricalBossTopFace(nodes, index);
  if (bossTop) return { name: bossTop, role: 'boss' };
  const source = nodes[index];
  if (!textRecord(source) || source.kind !== 'delete-face') return chamferDeleteFaceTarget(nodes, index, selected);
  const parent = precedingSolidParent(source, index);
  const removed = Array.isArray(source.faces) && source.faces.length === 1 ? source.faces[0] : undefined;
  if (parent === undefined || !selected || typeof removed !== 'string' || removed === selected) return;
  const previous = chamferDeleteFaceTarget(nodes, parent, removed);
  const remaining = chamferDeleteFaceTarget(nodes, parent, selected);
  if (previous?.name !== removed || remaining?.name !== selected || deleteFaceRecipeProblem(source, nodes, index)) return;
  return remaining;
}

function chamferDeleteFaceTarget(nodes: readonly unknown[], index: number, selected?: string): { name: string; role: 'chamfer' } | undefined {
  const chamfer = nodes[index];
  if (!textRecord(chamfer) || chamfer.kind !== 'chamfer' || !Array.isArray(chamfer.edges) ||
      (chamfer.edges.length !== 1 && chamfer.edges.length !== 2)) return;
  const parent = precedingSolidParent(chamfer, index);
  if (parent === undefined) return;
  const stock = nodes[parent], box = isBoxReplacementSource(nodes, parent);
  const singleSectionCorner = chamfer.edges.length === 1 && straightPolygonExtrusionPointCount(nodes, stock) === 6;
  if (!box && !singleSectionCorner) return;
  const { walls, caps } = extrusionSupportNames(stock, parent, box ? 4 : 6);
  const joined = chamfer.edges.flatMap(edge => typeof edge === 'string' ? [edge.split('|')] : []);
  if (joined.length !== chamfer.edges.length || joined.some(ends => ends.length !== 2)) return;
  const name = (typeof chamfer.id === 'string' ? chamfer.id : `n${index}`) + '.face';
  if (joined.length === 2) {
    if (!joined.every(ends => adjacentWallEdge(walls, ends)) || new Set(joined.flat()).size < 3 ||
        (selected !== name + '#1' && selected !== name + '#2')) return;
    return { name: selected, role: 'chamfer' };
  }
  const [ends] = joined;
  if (!adjacentWallEdge(walls, ends) && !(box && boxCapEdge(walls, caps, ends))) return;
  return { name, role: 'chamfer' };
}

export function planarDeleteFaceDirection(dir: readonly number[], role: PlanarHealRole): boolean {
  return role === 'boss'
    ? Math.abs(dir[0]) < 1e-6 && Math.abs(dir[1]) < 1e-6 && Math.abs(dir[2] - 1) < 1e-6
    : dir.length === 3 && dir.some(value => Math.abs(value) < 1e-6) &&
      dir.filter(value => Math.abs(Math.abs(value) - Math.SQRT1_2) < 1e-6).length === 2;
}

export function deleteFaceRecipeProblem(node: Record<string, unknown>, nodes: readonly unknown[], index: number,
  parameters: Readonly<Record<string, number>> = {}): string | null {
  if (node.generalized === true) {
    const allowedGen = new Set(['kind', 'parent', 'faces', 'generalized', 'expandCoaxial', ...NODE_EXTRA_FIELDS]);
    for (const key of Object.keys(node)) if (!allowedGen.has(key)) return `Delete face: unknown field ${key}.`;
    const parent = node.parent;
    if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || parent.side !== 'solid' ||
        typeof parent.node !== 'number' || !Number.isSafeInteger(parent.node) || parent.node < 0 || parent.node >= index)
      return 'Delete face: a preceding solid is required.';
    if (!Array.isArray(node.faces) || node.faces.length === 0 ||
        node.faces.some(f => typeof f !== 'string' || !f.trim() || /\0/.test(f)))
      return 'Delete face: at least one non-empty face name is required.';
    if (node.expandCoaxial !== undefined && typeof node.expandCoaxial !== 'boolean')
      return 'Delete face: expandCoaxial must be a boolean.';
    return null;
  }
  const allowed = new Set(['kind', 'parent', 'faces', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(node)) if (!allowed.has(key)) return `Delete face: unknown field ${key}.`;
  const parent = node.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || parent.side !== 'solid' ||
      typeof parent.node !== 'number' || !Number.isSafeInteger(parent.node) || parent.node < 0 || parent.node >= index)
    return 'Delete face: a preceding solid is required.';
  const name = Array.isArray(node.faces) && node.faces.length === 1 ? node.faces[0] : undefined;
  if (typeof name !== 'string' || !name.trim() || /[+\0]/.test(name)) return 'Delete face: one exact native face is required.';
  const plane = planarDeleteFaceTarget(nodes, parent.node, name);
  const radialBore = radialBoreDeleteFaces(nodes, parent.node, parameters);
  if (!plane && !radialBore && !isBoredPlateHealSource(nodes, parent.node) && !isDeleteFaceFilletSource(nodes, parent.node))
    return 'Delete face: a supported through bore, cylindrical boss, chamfered box or L-section, or filleted box or L-section is required.';
  if (radialBore && !radialBore.some(member => member === name))
    return 'Delete face: select the original radial bore wall.';
  if (node.rematched !== undefined && (!textRecord(node.rematched) || Object.keys(node.rematched).length))
    return 'Delete face: the original face name is required.';
  const sig = textRecord(node.sigs) && Object.hasOwn(node.sigs, name) && Object.keys(node.sigs).length === 1 ? node.sigs[name] : undefined;
  if (plane) {
    if (name !== plane.name || !textRecord(sig) || Object.keys(sig).sort().join(',') !== 'd,k,p,s' || sig.k !== 'plane' ||
        !textVector(sig.p, false) || !textVector(sig.d, false) || !planarDeleteFaceDirection(sig.d, plane.role) ||
        typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0)
      return `Delete face: the original ${plane.role === 'boss' ? 'cylindrical boss top' : 'planar chamfer'} needs its stored individual planar signature.`;
    return null;
  }
  if (!textRecord(sig) || Object.keys(sig).sort().join(',') !== 'k,p,r,s' || sig.k !== 'curved' || !textVector(sig.p, false) ||
      typeof sig.r !== 'number' || !Number.isFinite(sig.r) || sig.r <= 0 || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0)
    return 'Delete face: the curved face needs its stored individual signature.';
  return null;
}

function pairedElbowOffsetPath(nodes: readonly unknown[], index: number, face: string, end: 'start' | 'end') {
  const sweep = nodes[index];
  if (!textRecord(sweep) || sweep.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.suppressed || sweep.held !== undefined
    || typeof sweep.id !== 'string' || face !== `${sweep.id}.${end}` || !textRecord(sweep.path)
    || sweep.path.degree !== 2 || !Array.isArray(sweep.path.controlPoints)
    || !Number.isSafeInteger(sweep.sketch) || Number(sweep.sketch) < 0 || Number(sweep.sketch) >= index) return;
  const sketch = nodes[Number(sweep.sketch)];
  if (!textRecord(sketch) || sketch.kind !== 'sketch' || !Array.isArray(sketch.holes) || sketch.holes.length !== 2) return;
  return { controlPoints: sweep.path.controlPoints, weights: sweep.path.weights, knots: sweep.path.knots };
}

function isFiveSpanPairedElbowOffsetPath({ controlPoints, weights, knots }: NonNullable<ReturnType<typeof pairedElbowOffsetPath>>): boolean {
  return controlPoints.length === 11 && Array.isArray(weights) && weights.length === 11
    && Array.isArray(knots) && knots.length === 14 && knots.every(Number.isFinite)
    && typeof weights[0] === 'number' && Number.isFinite(weights[0]) && weights[0] > 0
    && weights.every((weight, i) => i === 3 || i === 7 ? typeof weight === 'number' && weight > 0 && weight < weights[0] : weight === weights[0])
    && knots[0] === knots[1] && knots[1] === knots[2] && knots[3] === knots[4] && knots[5] === knots[6]
    && knots[7] === knots[8] && knots[9] === knots[10] && knots[11] === knots[12] && knots[12] === knots[13]
    && knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7] && knots[8] < knots[9] && knots[10] < knots[11];
}

/** Authored bounds for the original outlet recipe. The kernel verifies the native geometry. */
export function isPairedElbowOutletOffsetSource(nodes: readonly unknown[], index: number, face: string): boolean {
  const path = pairedElbowOffsetPath(nodes, index, face, 'end');
  if (!path) return false;
  const { controlPoints, weights } = path;
  const arcLine = controlPoints.length === 5 && Array.isArray(weights) && weights.length === 5
    && typeof weights[0] === 'number' && Number.isFinite(weights[0]) && weights[0] === weights[2] && weights[2] === weights[3] && weights[3] === weights[4]
    && typeof weights[1] === 'number' && weights[1] > 0 && weights[1] < weights[0];
  return controlPoints.length === 7 || arcLine || isFiveSpanPairedElbowOffsetPath(path);
}

/** The saved original annular end recipe. The kernel verifies the rail, cap and native charts. */
export function perpendicularAnnularOffsetEnd(nodes: readonly unknown[], index: number, face: string): 'start' | 'end' | undefined {
  const sweep = nodes[index];
  if (!textRecord(sweep) || sweep.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.suppressed || sweep.held !== undefined
    || typeof sweep.id !== 'string' || !textRecord(sweep.path)
    || !Number.isSafeInteger(sweep.sketch) || Number(sweep.sketch) < 0 || Number(sweep.sketch) >= index) return;
  const end = face === `${sweep.id}.start` ? 'start' : face === `${sweep.id}.end` ? 'end' : undefined;
  if (!end) return;
  const sketch = nodes[Number(sweep.sketch)];
  if (!textRecord(sketch) || sketch.kind !== 'sketch' || sketch.profile !== 'circle' || sketch.suppressed || sketch.held !== undefined
    || !Array.isArray(sketch.holes) || sketch.holes.length !== 1
    || !Array.isArray(sketch.holes[0]) || sketch.holes[0].length !== 1 || !textRecord(sketch.holes[0][0])
    || sketch.holes[0][0].kind !== 'arc') return;
  const { degree, controlPoints, weights, knots } = sweep.path;
  if (degree !== 2 || !Array.isArray(controlPoints) || controlPoints.length !== 9 || !controlPoints.every(point => textVector(point, true))
    || !Array.isArray(weights) || weights.length !== 9 || !Array.isArray(knots) || knots.length !== 12 || !knots.every(Number.isFinite)) return;
  const first = weights[0];
  const valid = Number.isFinite(first) && first > 0 && weights.every((weight, i) => i === 3 || i === 5
    ? Number.isFinite(weight) && weight > 0 && weight < first : weight === first)
    && knots[0] === knots[1] && knots[1] === knots[2] && knots[3] === knots[4] && knots[5] === knots[6]
    && knots[7] === knots[8] && knots[9] === knots[10] && knots[10] === knots[11]
    && knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7] && knots[8] < knots[9];
  return valid ? end : undefined;
}

function isPairedFiveSpanEndPlaneSource(nodes: readonly unknown[], index: number, face: string, end: 'start' | 'end'): boolean {
  const path = pairedElbowOffsetPath(nodes, index, face, end);
  if (!path || !isFiveSpanPairedElbowOffsetPath(path)) return false;
  const sweep = nodes[index], sketch = textRecord(sweep) ? nodes[Number(sweep.sketch)] : undefined;
  return textRecord(sketch) && !sketch.suppressed && sketch.held === undefined;
}

/** The original five-span paired cap recipe used by Offset and Replace face. */
export function isPairedFiveSpanCapPlaneSource(nodes: readonly unknown[], index: number, face: string): boolean {
  return isPairedFiveSpanEndPlaneSource(nodes, index, face, 'start') || isPairedFiveSpanEndPlaneSource(nodes, index, face, 'end');
}

/** Native Sweep families admitted to Offset face with a live reference plane. */
export function sweepOffsetPlaneSource(nodes: readonly unknown[], index: number, face: string):
  'paired' | 'perpendicular-annular-inlet' | 'perpendicular-annular-outlet' | undefined {
  if (isPairedFiveSpanCapPlaneSource(nodes, index, face)) return 'paired';
  const end = perpendicularAnnularOffsetEnd(nodes, index, face);
  if (end === 'start') return 'perpendicular-annular-inlet';
  if (end === 'end') return 'perpendicular-annular-outlet';
}

/** Preserve the outlet-only authority used by the pinned Agent review. */
export function isPairedFiveSpanOutletPlaneSource(nodes: readonly unknown[], index: number, face: string): boolean {
  return isPairedFiveSpanEndPlaneSource(nodes, index, face, 'end');
}

/** Return the original sweep for its untouched cap after one replacement of the opposite cap. */
export function pairedFiveSpanOppositeReplacementSourceIndex(nodes: readonly unknown[], index: number, face: string): number | undefined {
  const prior = nodes[index];
  if (!textRecord(prior) || prior.kind !== 'replace-face' || prior.suppressed || prior.held !== undefined ||
      faceEditNodeProblem(prior, index, 'replace-face')) return;
  const replacement = prior as unknown as ReplaceFaceNode;
  const sourceIndex = replacement.parent.node, source = nodes[sourceIndex];
  if (!textRecord(source) || typeof source.id !== 'string') return;
  const priorEnd = replacement.faces[0] === `${source.id}.start` ? 'start' : 'end';
  const nextEnd = priorEnd === 'start' ? 'end' : 'start';
  if (!isPairedFiveSpanEndPlaneSource(nodes, sourceIndex, replacement.faces[0], priorEnd) ||
      !isPairedFiveSpanEndPlaneSource(nodes, sourceIndex, face, nextEnd)) return;
  return sourceIndex;
}

/** Authored bounds for the original inlet on either supported paired path with two straight ends. */
export function isPairedElbowInletOffsetSource(nodes: readonly unknown[], index: number, face: string): boolean {
  const path = pairedElbowOffsetPath(nodes, index, face, 'start');
  if (!path) return false;
  if (isFiveSpanPairedElbowOffsetPath(path)) return true;
  if (path.controlPoints.length !== 7 || !Array.isArray(path.weights) || path.weights.length !== 7
    || !Array.isArray(path.knots) || path.knots.length !== 10 || !path.knots.every(Number.isFinite)) return false;
  const [weight, , , arc] = path.weights, knots = path.knots;
  return typeof weight === 'number' && Number.isFinite(weight) && typeof arc === 'number' && arc > 0 && arc < weight
    && path.weights.every((value, index) => index === 3 || value === weight)
    && knots[0] === knots[1] && knots[1] === knots[2] && knots[3] === knots[4] && knots[5] === knots[6]
    && knots[7] === knots[8] && knots[8] === knots[9] && knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7];
}
