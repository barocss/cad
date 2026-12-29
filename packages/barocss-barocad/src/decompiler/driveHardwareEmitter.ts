import { bodyKey, prefixDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateBarocadDocCached } from '../compiler/sliceEvalCache.js';
import { composePlacementSuffix, fmtNum, isZeroVec3, numDim, transformSuffix } from './transformFolding.js';

export interface DriveDecompileState {
  readonly emittedDriveRows: Set<string>;
  readonly beltWheelIndices: Set<number>;
}

export function createDriveDecompileState(doc: StudioDoc): DriveDecompileState {
  const beltWheelIndices = new Set<number>();
  for (const n of doc.nodes ?? []) {
    if (n?.kind === 'belt') {
      beltWheelIndices.add(n.wheels[0]);
      beltWheelIndices.add(n.wheels[1]);
    }
  }
  return { emittedDriveRows: new Set<string>(), beltWheelIndices };
}

interface DriveDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly driveState: DriveDecompileState;
}

type DriveRow = NonNullable<StudioDoc['drives']>['rows'][number];

function emitWheelOrCouplingPlacement(
  stmt: string,
  id: string,
  nodeIdx: number,
  center: readonly [number, number],
  from: number | undefined,
  rotation: number | undefined,
  rot: [number, number, number],
  at: [number, number, number],
  suffix: string,
  keepLocalForBelt: boolean,
  lines: string[],
): void {
  const localAt: [number, number, number] = [center[0], center[1], from ?? 0];
  const localRot: [number, number, number] = [0, 0, rotation ?? 0];
  if (keepLocalForBelt && (!isZeroVec3(rot) || !isZeroVec3(at))) {
    lines.push(`${stmt}${transformSuffix(localRot, localAt)}${suffix}`);
    lines.push(`transform ${id}${transformSuffix(rot, at)}`);
    return;
  }
  void nodeIdx;
  lines.push(`${stmt}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
}

function formatDriveRowArgs(row: DriveRow, emitted: Set<string>): string {
  const q = (s: string) => JSON.stringify(s);
  if (emitted.has(row.id)) return `row=${q(row.id)}`;
  emitted.add(row.id);
  const srcArg = row.source ? ` source=${q(row.source)}` : '';
  if (row.kind === 'chain') {
    const extras = [
      row.innerWidth !== undefined ? `inner_w=${fmtNum(row.innerWidth)}` : '',
      row.plateHeight !== undefined ? `plate_h=${fmtNum(row.plateHeight)}` : '',
    ].filter(Boolean).join(' ');
    return `row=${q(row.id)} pitch=${fmtNum(row.pitch)} roller=${fmtNum(row.rollerDiameter)}${extras ? ` ${extras}` : ''}${srcArg}`;
  }
  if (row.kind === 'timing-belt') {
    const grooveStr = `[${row.groove.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]`;
    const thickArg = row.thickness !== undefined ? ` thickness=${fmtNum(row.thickness)}` : '';
    return `row=${q(row.id)} type=timing pitch=${fmtNum(row.pitch)} offset=${fmtNum(row.pitchLineOffset)} groove=${grooveStr}${thickArg}${srcArg}`;
  }
  if (row.kind === 'v-belt') {
    const thickArg = row.thickness !== undefined ? ` thickness=${fmtNum(row.thickness)}` : '';
    return `row=${q(row.id)} type=v angle=${fmtNum(row.angle)} datum_w=${fmtNum(row.datumWidth)} above=${fmtNum(row.aboveDatum)} below=${fmtNum(row.belowDatum)} spacing=${fmtNum(row.spacing)} edge=${fmtNum(row.edge)}${thickArg}${srcArg}`;
  }
  if (row.kind === 'flat-belt') {
    return `row=${q(row.id)} type=flat belt_w=${fmtNum(row.width)} thickness=${fmtNum(row.thickness)}${srcArg}`;
  }
  const extras = [
    row.boreStep !== undefined ? `step=${fmtNum(row.boreStep)}` : '',
    row.type ? `type=${q(row.type)}` : '',
    row.partNumber ? `part_number=${q(row.partNumber)}` : '',
    row.supplier ? `supplier=${q(row.supplier)}` : '',
  ].filter(Boolean).join(' ');
  return `row=${q(row.id)} bore=[${fmtNum(row.bore[0])}, ${fmtNum(row.bore[1])}] od=${fmtNum(row.outside)} len=${fmtNum(row.length)}${extras ? ` ${extras}` : ''}${srcArg}`;
}

function isUniqueBoreFace(doc: StudioDoc, node: Extract<ModelNode, { kind: 'keyway' }>): boolean {
  const probeDoc = prefixDoc(doc, node.parent.node + 1);
  const probeEval = evaluateBarocadDocCached(probeDoc);
  if (!probeEval.ok) return false;
  const parentKey = bodyKey(node.parent, probeDoc.nodes);
  const parentBody = probeEval.bodies.find((b) => b.key === parentKey);
  if (!parentBody) return false;
  const boreBases = new Set<string>();
  const extBases = new Set<string>();
  for (const f of parentBody.mesh.faces) {
    if (f.exact?.kind === 'cylinder' && f.name) {
      const base = f.name.replace(/#\d+$/, '');
      if (f.exact.out === -1) boreBases.add(base);
      else if (f.exact.out === 1) extBases.add(base);
    }
  }
  const baseName = node.face.replace(/#\d+$/, '');
  if (boreBases.has(baseName)) {
    if (boreBases.size === 1) return true;
    const namedBores = [...boreBases].filter((b) => /\.bore$/.test(b));
    return namedBores.length === 1 && namedBores[0] === baseName;
  }
  return boreBases.size === 0 && extBases.size === 1 && extBases.has(baseName);
}

/**
 * Emits BaroCAD Wave-6B statements for native `@barocss/cad-model` drive & spring nodes
 * (`sprocket`, `pulley`, `belt`, `coupling`, `keyway`, `spring`).
 */
export function tryDecompileDriveOrSpringNode(
  node: ModelNode,
  i: number,
  ctx: DriveDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded, driveState } = ctx;

  if (node.kind === 'sprocket') {
    const row = doc.drives?.rows.find((r) => r.id === node.row);
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const rowArgs = row ? formatDriveRowArgs(row, driveState.emittedDriveRows) : `row=${JSON.stringify(node.row)}`;
    const parts = [
      `sprocket ${id} ${rowArgs}`,
      `teeth=${node.teeth} tip=${fmtNum(node.tip)} w=${fmtNum(node.width)}`,
    ];
    if (node.seat !== undefined) parts.push(`seat=${fmtNum(node.seat)}`);
    if (node.bore !== undefined && node.bore > 0) parts.push(`bore=${fmtNum(node.bore)}`);
    emitWheelOrCouplingPlacement(
      parts.join(' '), id, i, node.center, node.from, node.rotation, rot, at, suffix,
      driveState.beltWheelIndices.has(i), lines,
    );
    return true;
  }

  if (node.kind === 'pulley') {
    const row = doc.drives?.rows.find((r) => r.id === node.row);
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const rowArgs = row ? formatDriveRowArgs(row, driveState.emittedDriveRows) : `row=${JSON.stringify(node.row)}`;
    const parts = [`pulley ${id} ${rowArgs}`];
    if (node.teeth !== undefined) parts.push(`teeth=${node.teeth}`);
    if (node.diameter !== undefined) parts.push(`d=${fmtNum(node.diameter)}`);
    if (node.grooves !== undefined && node.grooves !== 1) parts.push(`grooves=${node.grooves}`);
    if (node.width !== undefined) parts.push(`w=${fmtNum(node.width)}`);
    if (node.crown !== undefined && node.crown > 0) parts.push(`crown=${fmtNum(node.crown)}`);
    if (node.bore !== undefined && node.bore > 0) parts.push(`bore=${fmtNum(node.bore)}`);
    emitWheelOrCouplingPlacement(
      parts.join(' '), id, i, node.center, node.from, node.rotation, rot, at, suffix,
      driveState.beltWheelIndices.has(i), lines,
    );
    return true;
  }

  if (node.kind === 'belt') {
    const w0 = bodyIdOfNode.get(node.wheels[0]);
    const w1 = bodyIdOfNode.get(node.wheels[1]);
    if (!w0 || !w1) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const roundingArg = node.rounding === 'even' ? ' rounding=even' : '';
    lines.push(`belt ${id} wheels=[${w0}, ${w1}]${roundingArg}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'coupling') {
    const row = doc.drives?.rows.find((r) => r.id === node.row);
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const rowArgs = row ? formatDriveRowArgs(row, driveState.emittedDriveRows) : `row=${JSON.stringify(node.row)}`;
    emitWheelOrCouplingPlacement(
      `coupling ${id} ${rowArgs}`, id, i, node.center, node.from, node.rotation, rot, at, suffix,
      false, lines,
    );
    return true;
  }

  if (node.kind === 'keyway') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const w = numDim(node.width, params, 4);
    const d = numDim(node.depth, params, 2);
    const faceArg = isUniqueBoreFace(doc, node) ? '' : ` face=${JSON.stringify(node.face)}`;
    const angleArg = node.angle !== undefined && Math.abs(node.angle) > 1e-6 ? ` angle=${fmtNum(node.angle)}` : '';
    lines.push(`keyway ${parentId} w=${fmtNum(w)} depth=${fmtNum(d)}${faceArg}${angleArg}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'spring') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const wire = numDim(node.wire, params, 2);
    const diameter = numDim(node.diameter, params, 20);
    const parts = [
      `spring ${id}`,
      ...(node.type ? [`type=${node.type}`] : []),
      `wire=${fmtNum(wire)} d=${fmtNum(diameter)} coils=${fmtNum(node.activeCoils)}`,
    ];
    if (node.pitch !== undefined) parts.push(`pitch=${fmtNum(numDim(node.pitch, params, 5))}`);
    if (node.freeLength !== undefined) parts.push(`free_len=${fmtNum(numDim(node.freeLength, params, 30))}`);
    if (node.hand !== 'right') parts.push(`hand=${node.hand}`);
    if (!node.type && node.ends && node.ends !== 'closed-ground') parts.push(`ends=${node.ends}`);
    if (node.type === 'extension' && node.hooks && node.hooks !== 'machine-loop') parts.push(`hooks=${node.hooks}`);
    if (node.type === 'extension' && node.initialTension !== undefined && node.initialTension > 0) {
      parts.push(`initial_tension=${fmtNum(node.initialTension)}`);
    }
    if (node.type === 'torsion' && node.legLengths) {
      parts.push(`legs=[${fmtNum(node.legLengths[0])}, ${fmtNum(node.legLengths[1])}]`);
    }
    if (node.shearModulus !== undefined) {
      parts.push(`G=${fmtNum(node.shearModulus)}`);
      if (node.shearModulusEstimate) parts.push('G_est=true');
    }
    if (node.youngsModulus !== undefined) {
      parts.push(`E=${fmtNum(node.youngsModulus)}`);
      if (node.youngsModulusEstimate) parts.push('E_est=true');
    }
    if (node.load !== undefined && node.load > 0) parts.push(`load=${fmtNum(node.load)}`);
    if (node.moment !== undefined && node.moment !== 0) parts.push(`moment=${fmtNum(node.moment)}`);
    const localAt: [number, number, number] = [node.center[0], node.center[1], node.from ?? 0];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  return false;
}
