import { unwrapTransformNodeIndex, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { lookupTargetBodyId } from '../compiler/instancePrefixRemap.js';
import { composeAffine } from '../compiler/parseHelpers.js';
import { relativeTransformSuffix } from './decompilerSharedHelpers.js';
import { composePlacementSuffix, fmtNum, numDim } from './transformFolding.js';

interface MechanicalDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly peekTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
}

/**
 * Emits BaroCAD mechanical statements for native `@barocss/cad-model` mechanical nodes
 * (`shaft`, `bearing`, `bevel-gear`, `worm-wheel`, `worm`, `cam`).
 */
export function tryDecompileMechanicalNode(
  node: ModelNode,
  i: number,
  ctx: MechanicalDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, bodyIdOfNode, foldTransformChain, peekTransformChain, lookSuffixFor } = ctx;

  const hostRelativeSuffix = (
    hostRefIdx: number,
    childRot: readonly [number, number, number],
    childAt: readonly [number, number, number],
    hostLocalAt?: readonly [number, number, number],
    hostLocalRot?: readonly [number, number, number],
  ): string => {
    const hostTf = peekTransformChain(hostRefIdx);
    if (hostLocalAt !== undefined && hostLocalRot !== undefined) {
      const composed = composeAffine(hostTf.rot, hostTf.at, hostLocalRot, hostLocalAt);
      // When the recompiled host stays upright (rx === 0 && ry === 0), `rot[2]` is baked into
      // `node.rotation` (tooth spin only, not a world frame rotation), so mated parts inherit
      // only the net translation delta `composed.at - hostLocalAt` with zero frame rotation.
      if (Math.abs(composed.rot[0]) < 1e-9 && Math.abs(composed.rot[1]) < 1e-9) {
        const deltaH: [number, number, number] = [
          composed.at[0] - hostLocalAt[0],
          composed.at[1] - hostLocalAt[1],
          composed.at[2] - hostLocalAt[2],
        ];
        return relativeTransformSuffix(childRot, childAt, [0, 0, 0], deltaH);
      }
    }
    return relativeTransformSuffix(childRot, childAt, hostTf.rot, hostTf.at);
  };

  if (node.kind === 'shaft') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const stepPairs = node.steps
      .map((s) => `[${fmtNum(numDim(s.diameter, params, 10))}, ${fmtNum(numDim(s.length, params, 20))}]`)
      .join(', ');
    const grooveEntries: string[] = [];
    node.steps.forEach((s, k) => {
      for (const g of s.grooves ?? []) {
        grooveEntries.push(`[${k + 1}, ${fmtNum(g.diameter)}, ${fmtNum(g.width)}, ${fmtNum(g.at)}]`);
      }
    });
    const grooveArg = grooveEntries.length > 0 ? ` grooves=[${grooveEntries.join(', ')}]` : '';
    const holeEntries = (node.holes ?? []).map((h) => (
      h.angle !== undefined && Math.abs(h.angle - 90) > 1e-6
        ? `[${fmtNum(h.diameter)}, ${fmtNum(h.at)}, ${fmtNum(h.angle)}]`
        : `[${fmtNum(h.diameter)}, ${fmtNum(h.at)}]`
    ));
    const holeArg = holeEntries.length > 0 ? ` holes=[${holeEntries.join(', ')}]` : '';
    const totalLen = node.steps.reduce((acc, s) => acc + numDim(s.length, params, 20), 0);
    const chArg = node.chamfers && node.chamfers[0] > 0 ? ` chamfer=${fmtNum(node.chamfers[0])}` : '';
    const localAt: [number, number, number] = [
      node.center[0],
      node.center[1],
      (node.from ?? 0) + totalLen / 2,
    ];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`shaft ${id} steps=[${stepPairs}]${grooveArg}${holeArg}${chArg}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  if (node.kind === 'bearing') {
    const shaftId = lookupTargetBodyId(doc.nodes, node.shaft, bodyIdOfNode);
    if (!shaftId) return false;
    const row = doc.bearings?.rows.find((r) => r.id === node.row);
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const specArg = row?.designation
      ? `code="${row.designation}"`
      : row
        ? `od=${fmtNum(row.outside)} id=${fmtNum(row.bore)} w=${fmtNum(row.width)}${row.chamfer !== undefined ? ` chamfer=${fmtNum(row.chamfer)}` : ''}`
        : `code="${node.row}"`;
    lines.push(`bearing ${id} ${specArg} shaft=${shaftId} step=${node.step} against=${node.against}${suffix}`);
    const hostTf = peekTransformChain(node.shaft);
    const tfSuffix = relativeTransformSuffix(rot, at, hostTf.rot, hostTf.at);
    if (tfSuffix) lines.push(`transform ${id}${tfSuffix}`);
    return true;
  }

  const hasMatedBevelChild = (driverIdx: number): boolean => {
    const driverRoot = unwrapTransformNodeIndex(doc.nodes, driverIdx);
    for (let k = driverIdx + 1; k < doc.nodes.length; k++) {
      const candidate = doc.nodes[k];
      if (candidate?.kind === 'bevel-gear' && !candidate.suppressed && candidate.mesh) {
        if (unwrapTransformNodeIndex(doc.nodes, candidate.mesh.gear) === driverRoot) return true;
      }
    }
    return false;
  };

  if (node.kind === 'bevel-gear') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `bevel_gear ${id} teeth=${node.teeth} mate_teeth=${node.mateTeeth} module=${fmtNum(numDim(node.module, params, 2))}`,
      `face=${fmtNum(numDim(node.faceWidth, params, 8))}`,
    ];
    if (node.bore !== undefined) parts.push(`bore=${fmtNum(numDim(node.bore, params, 0))}`);
    if (node.pressureAngle !== undefined && Math.abs(node.pressureAngle - 20) > 1e-4) {
      parts.push(`pressure_angle=${fmtNum(node.pressureAngle)}`);
    }
    if (node.shaftAngle !== undefined && Math.abs(node.shaftAngle - 90) > 1e-4) {
      parts.push(`shaft_angle=${fmtNum(node.shaftAngle)}`);
    }
    if (node.mesh) {
      const mateId = lookupTargetBodyId(doc.nodes, node.mesh.gear, bodyIdOfNode);
      if (mateId) parts.push(`mate=${mateId}`);
      lines.push(`${parts.join(' ')}${suffix}`);
      const mateRootIdx = unwrapTransformNodeIndex(doc.nodes, node.mesh.gear);
      const mateNode = doc.nodes[mateRootIdx];
      const mateHostTf = peekTransformChain(node.mesh.gear);
      const mateUsedSeparateTransform =
        mateNode?.kind === 'bevel-gear'
        && Math.abs(mateHostTf.rot[0]) < 1e-9
        && Math.abs(mateHostTf.rot[1]) < 1e-9
        && Math.abs(mateHostTf.rot[2]) > 1e-9;
      const mateLocalAt: [number, number, number] | undefined =
        !mateUsedSeparateTransform && mateNode?.kind === 'bevel-gear'
          ? [mateNode.center[0], mateNode.center[1], mateNode.from ?? 0]
          : undefined;
      const mateLocalRot: [number, number, number] | undefined =
        !mateUsedSeparateTransform && mateNode?.kind === 'bevel-gear'
          ? [0, 0, mateNode.rotation ?? 0]
          : undefined;
      const tfSuffix = hostRelativeSuffix(node.mesh.gear, rot, at, mateLocalAt, mateLocalRot);
      if (tfSuffix) lines.push(`transform ${id}${tfSuffix}`);
    } else {
      const localAt: [number, number, number] = [node.center[0], node.center[1], node.from ?? 0];
      const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
      // When a driver bevel_gear has a mated bevel_gear child and carries a world pure-Z rotation,
      // emit the rigid placement via trailing `transform` instead of baking `rot[2]` into `node.rotation`,
      // because `node.rotation` spins tooth phase and counter-spins the mated gear's teeth.
      if (hasMatedBevelChild(i) && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9 && Math.abs(rot[2]) > 1e-9) {
        lines.push(`${parts.join(' ')}${composePlacementSuffix([0, 0, 0], [0, 0, 0], localRot, localAt)}${suffix}`);
        const tfSuffix = relativeTransformSuffix(rot, at, [0, 0, 0], [0, 0, 0]);
        if (tfSuffix) lines.push(`transform ${id}${tfSuffix}`);
      } else {
        lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
      }
    }
    return true;
  }

  if (node.kind === 'worm-wheel') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `worm_wheel ${id} teeth=${node.teeth} module=${fmtNum(numDim(node.module, params, 2))} starts=${node.starts}`,
      `d1=${fmtNum(numDim(node.diameter, params, 20))} face=${fmtNum(numDim(node.faceWidth, params, 8))}`,
    ];
    if (node.hand !== 'right') parts.push(`hand=${node.hand}`);
    if (node.bore !== undefined) parts.push(`bore=${fmtNum(numDim(node.bore, params, 0))}`);
    const localAt: [number, number, number] = [node.center[0], node.center[1], node.from ?? 0];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  if (node.kind === 'worm') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    if (!node.mesh) {
      if (node.module === undefined || node.diameter === undefined || !node.hand) return false;
      const parts = [
        `worm ${id} module=${fmtNum(numDim(node.module, params, 2))} starts=${node.starts}`,
        `d1=${fmtNum(numDim(node.diameter, params, 20))} length=${fmtNum(numDim(node.length, params, 20))}`,
        `form=${node.form}`,
      ];
      if (node.hand !== 'right') parts.push(`hand=${node.hand}`);
      if (node.bore !== undefined) parts.push(`bore=${fmtNum(numDim(node.bore, params, 0))}`);
      const localAt: [number, number, number] = [
        node.center?.[0] ?? 0,
        node.center?.[1] ?? 0,
        node.from ?? 0,
      ];
      const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
      lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
      return true;
    }
    const wheelId = lookupTargetBodyId(doc.nodes, node.mesh.gear, bodyIdOfNode);
    const wheelNode = doc.nodes[unwrapTransformNodeIndex(doc.nodes, node.mesh.gear)];
    if (!wheelId || wheelNode?.kind !== 'worm-wheel') return false;
    const parts = [
      `worm ${id} module=${fmtNum(numDim(wheelNode.module, params, 2))} starts=${node.starts}`,
      `length=${fmtNum(numDim(node.length, params, 20))} wheel=${wheelId} form=${node.form}`,
    ];
    if (node.bore !== undefined) parts.push(`bore=${fmtNum(numDim(node.bore, params, 0))}`);
    if (node.mesh.phase !== undefined && Math.abs(node.mesh.phase) > 1e-4) {
      parts.push(`phase=${fmtNum(node.mesh.phase)}`);
    }
    const wheelLocalAt: [number, number, number] = [wheelNode.center[0], wheelNode.center[1], wheelNode.from ?? 0];
    const wheelLocalRot: [number, number, number] = [0, 0, wheelNode.rotation ?? 0];
    const tfSuffix = hostRelativeSuffix(node.mesh.gear, rot, at, wheelLocalAt, wheelLocalRot);
    lines.push(`${parts.join(' ')}${tfSuffix}${suffix}`);
    return true;
  }

  if (node.kind === 'bolt') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `bolt ${id} size="${node.size}" length=${fmtNum(numDim(node.length, params, 10))}`,
      `head=${node.head ?? 'hex'}`,
    ];
    if (node.modelled) parts.push('modelled=true');
    const localAt: [number, number, number] = [
      node.center?.[0] ?? 0,
      node.center?.[1] ?? 0,
      numDim(node.from ?? 0, params, 0),
    ];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  if (node.kind === 'nut') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [`nut ${id} size="${node.size}"`];
    if (node.modelled) parts.push('modelled=true');
    const localAt: [number, number, number] = [
      node.center?.[0] ?? 0,
      node.center?.[1] ?? 0,
      numDim(node.from ?? 0, params, 0),
    ];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  if (node.kind === 'cam') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const rise = node.segments.find((s) => typeof s.to === 'number' && s.to > 0);
    const lift = rise?.to ?? 1;
    const hasDwell = node.segments.some((s) => s.to === undefined);
    const profile = hasDwell ? 'dwell' : (rise?.law ?? 'cycloidal');
    const parts = [
      `cam ${id} base_r=${fmtNum(node.base)} lift=${fmtNum(lift)} h=${fmtNum(node.thickness)}`,
      `profile=${profile} follower=${node.follower}`,
    ];
    if (node.follower === 'roller' && node.roller !== undefined) parts.push(`roller=${fmtNum(node.roller)}`);
    if (node.bore !== undefined && node.bore > 0) parts.push(`bore=${fmtNum(node.bore)}`);
    const localAt: [number, number, number] = [
      node.center[0],
      node.center[1],
      (node.from ?? 0) + node.thickness / 2,
    ];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
    return true;
  }

  return false;
}
