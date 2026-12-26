import type { BarocadStepManifoldSummary } from './types.js';

/**
 * Welds triangle mesh vertices within `1e-5 mm` using a 27-neighbor spatial cell index
 * (`{-1, 0, 1}^3` neighbor buckets + exact squared Euclidean distance `d2 <= tol^2`)
 * and counts open boundary edges (`count === 1`) and non-manifold edges (`count > 2`).
 */
export function countWeldedMeshManifoldEdges(
  indices: ArrayLike<number>,
  positions: ArrayLike<number>,
): { boundaryEdges: number; nonManifoldEdges: number } {
  const tol = 1e-5;
  const tol2 = tol * tol;
  const buckets = new Map<string, number[]>();
  const canonPts: [number, number, number][] = [];
  const vertCount = Math.floor(positions.length / 3);
  const vertToCanon = new Int32Array(vertCount);

  for (let v = 0; v < vertCount; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const bx = Math.floor(x / tol);
    const by = Math.floor(y / tol);
    const bz = Math.floor(z / tol);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) {
      for (let dy = -1; dy <= 1 && found < 0; dy++) {
        for (let dz = -1; dz <= 1 && found < 0; dz++) {
          const list = buckets.get(`${bx + dx},${by + dy},${bz + dz}`);
          if (!list) continue;
          for (const cid of list) {
            const cp = canonPts[cid];
            const d2 = (cp[0] - x) ** 2 + (cp[1] - y) ** 2 + (cp[2] - z) ** 2;
            if (d2 <= tol2) {
              found = cid;
              break;
            }
          }
        }
      }
    }
    if (found < 0) {
      found = canonPts.length;
      canonPts.push([x, y, z]);
      const homeKey = `${bx},${by},${bz}`;
      const list = buckets.get(homeKey);
      if (list) list.push(found);
      else buckets.set(homeKey, [found]);
    }
    vertToCanon[v] = found;
  }

  const edgeIncidence = new Map<string, number>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = vertToCanon[indices[t]];
    const b = vertToCanon[indices[t + 1]];
    const c = vertToCanon[indices[t + 2]];
    if (a === b || b === c || c === a) continue;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeIncidence.set(k, (edgeIncidence.get(k) ?? 0) + 1);
    }
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeIncidence.values()) {
    if (count === 1) boundaryEdges++;
    else if (count > 2) nonManifoldEdges++;
  }
  return { boundaryEdges, nonManifoldEdges };
}

function stripPart21Comments(source: string): string {
  let out = '';
  let inString = false;
  let commentDepth = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (commentDepth > 0) {
      if (ch === '/' && next === '*') {
        commentDepth++;
        i++;
      } else if (ch === '*' && next === '/') {
        commentDepth--;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === "'") {
        if (next === "'") {
          out += "'";
          i++;
        } else {
          inString = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '*') {
      commentDepth = 1;
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

function splitTopLevelStepArgs(argListRaw: string): string[] {
  const args: string[] = [];
  let inString = false;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argListRaw.length; i++) {
    const ch = argListRaw[i];
    if (inString) {
      if (ch === "'") {
        if (argListRaw[i + 1] === "'") i++;
        else inString = false;
      }
      continue;
    }
    if (ch === "'") inString = true;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      args.push(argListRaw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = argListRaw.slice(start).trim();
  if (tail.length > 0) args.push(tail);
  return args;
}

function extractEntityRefsOutsideStrings(body: string): string[] {
  const refs: string[] = [];
  let inString = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inString) {
      if (ch === "'") {
        if (body[i + 1] === "'") i++;
        else inString = false;
      }
      continue;
    }
    if (ch === "'") {
      inString = true;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < body.length && body[j] >= '0' && body[j] <= '9') j++;
      if (j > i + 1) {
        refs.push(body.slice(i, j));
        i = j - 1;
      }
    }
  }
  return refs;
}

interface StepEntityRecord {
  readonly id: string;
  readonly type: string;
  readonly rawArgs: string;
  readonly raw: string;
}

function parseTupleRefs(tupleRaw: string): string[] {
  const t = tupleRaw.trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return [];
  const inner = t.slice(1, -1).trim();
  if (!inner) return [];
  return splitTopLevelStepArgs(inner);
}

function parseStepBoolean(raw: string): boolean | null {
  const t = raw.trim();
  if (t === '.T.') return true;
  if (t === '.F.') return false;
  return null;
}

/**
 * Self-contained ISO 10303-21 STEP `CLOSED_SHELL` `.T./.F.` dual-use opposite-sense & closed-loop verifier.
 */
export function verifyStepClosedShellManifoldText(stepText: string): BarocadStepManifoldSummary {
  const cleaned = stripPart21Comments(stepText);
  const dataMatch = cleaned.match(/\bDATA\s*;([\s\S]*?)\bENDSEC\s*;/);
  if (!dataMatch) {
    return {
      valid: false,
      closedShellCount: 0,
      faceCount: 0,
      loopCount: 0,
      edgeCurveCount: 0,
      openBoundaryEdgeCount: 0,
      unbalancedEdgeCount: 0,
      nonTwoManifoldEdgeCount: 0,
      brokenLoopCount: 1,
      danglingRefCount: 0,
    };
  }

  const dataSection = dataMatch[1];
  const entities = new Map<string, StepEntityRecord>();
  let inString = false;
  let stmtStart = 0;
  for (let i = 0; i < dataSection.length; i++) {
    const ch = dataSection[i];
    if (inString) {
      if (ch === "'") {
        if (dataSection[i + 1] === "'") i++;
        else inString = false;
      }
      continue;
    }
    if (ch === "'") inString = true;
    else if (ch === ';') {
      const stmt = dataSection.slice(stmtStart, i).trim();
      stmtStart = i + 1;
      if (!stmt) continue;
      const eqIdx = stmt.indexOf('=');
      if (eqIdx < 0) continue;
      const id = stmt.slice(0, eqIdx).trim();
      const rhs = stmt.slice(eqIdx + 1).trim();
      if (!/^#\d+$/.test(id)) continue;
      if (rhs.startsWith('(') && rhs.endsWith(')')) {
        entities.set(id, { id, type: 'COMPLEX_ENTITY', rawArgs: rhs.slice(1, -1), raw: rhs });
      } else {
        const openIdx = rhs.indexOf('(');
        const closeIdx = rhs.lastIndexOf(')');
        if (openIdx > 0 && closeIdx > openIdx) {
          entities.set(id, {
            id,
            type: rhs.slice(0, openIdx).trim(),
            rawArgs: rhs.slice(openIdx + 1, closeIdx),
            raw: rhs,
          });
        } else {
          entities.set(id, { id, type: rhs, rawArgs: '', raw: rhs });
        }
      }
    }
  }

  let danglingRefCount = 0;
  let invalidCoordCount = 0;
  let openBoundaryEdgeCount = 0;
  let unbalancedEdgeCount = 0;
  let nonTwoManifoldEdgeCount = 0;
  let brokenLoopCount = 0;
  let closedShellCount = 0;
  let faceCount = 0;
  let loopCount = 0;
  const allShellEdgeCurveIds = new Set<string>();
  const verifiedSubtree = new Set<string>();

  const verifyReachable = (rootRef: string): StepEntityRecord | null => {
    if (!/^#\d+$/.test(rootRef)) {
      danglingRefCount++;
      return null;
    }
    const ent = entities.get(rootRef);
    if (!ent) {
      danglingRefCount++;
      return null;
    }
    if (!verifiedSubtree.has(rootRef)) {
      verifiedSubtree.add(rootRef);
      const stack: StepEntityRecord[] = [ent];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (const childRef of extractEntityRefsOutsideStrings(cur.raw)) {
          const child = entities.get(childRef);
          if (!child) danglingRefCount++;
          else if (!verifiedSubtree.has(childRef)) {
            verifiedSubtree.add(childRef);
            stack.push(child);
          }
        }
      }
    }
    return ent;
  };

  const verifyVertex = (vRef: string): string | null => {
    const vEnt = verifyReachable(vRef);
    if (!vEnt || vEnt.type !== 'VERTEX_POINT') {
      if (vEnt) danglingRefCount++;
      return null;
    }
    const vArgs = splitTopLevelStepArgs(vEnt.rawArgs);
    const cpEnt = verifyReachable(vArgs[1] ?? '');
    if (!cpEnt || cpEnt.type !== 'CARTESIAN_POINT') {
      if (cpEnt) danglingRefCount++;
      return null;
    }
    const cpArgs = splitTopLevelStepArgs(cpEnt.rawArgs);
    const coords = parseTupleRefs(cpArgs[1] ?? '').map(Number);
    if (coords.length !== 3 || !coords.every(Number.isFinite)) {
      invalidCoordCount++;
    }
    return vEnt.id;
  };

  for (const ent of entities.values()) {
    if (ent.type !== 'CLOSED_SHELL') continue;
    closedShellCount++;
    const shellArgs = splitTopLevelStepArgs(ent.rawArgs);
    const faceRefs = parseTupleRefs(shellArgs[1] ?? '');
    if (faceRefs.length === 0) {
      brokenLoopCount++;
      continue;
    }
    const shellEdgeUses = new Map<
      string,
      { trueCount: number; falseCount: number; effTrueCount: number; effFalseCount: number }
    >();

    for (const faceRef of faceRefs) {
      const faceEnt = verifyReachable(faceRef);
      if (!faceEnt || faceEnt.type !== 'ADVANCED_FACE') {
        if (faceEnt) danglingRefCount++;
        continue;
      }
      faceCount++;
      const faceArgs = splitTopLevelStepArgs(faceEnt.rawArgs);
      const boundRefs = parseTupleRefs(faceArgs[1] ?? '');
      verifyReachable(faceArgs[2] ?? '');
      if (parseStepBoolean(faceArgs[3] ?? '') === null) {
        danglingRefCount++;
      }

      for (const boundRef of boundRefs) {
        const boundEnt = verifyReachable(boundRef);
        if (!boundEnt || (boundEnt.type !== 'FACE_OUTER_BOUND' && boundEnt.type !== 'FACE_BOUND')) {
          if (boundEnt) danglingRefCount++;
          continue;
        }
        const boundArgs = splitTopLevelStepArgs(boundEnt.rawArgs);
        const boundSense = parseStepBoolean(boundArgs[2] ?? '');
        if (boundSense === null) {
          brokenLoopCount++;
          continue;
        }
        const loopEnt = verifyReachable(boundArgs[1] ?? '');
        if (!loopEnt) {
          continue;
        }
        if (loopEnt.type === 'VERTEX_LOOP') {
          loopCount++;
          const vlArgs = splitTopLevelStepArgs(loopEnt.rawArgs);
          verifyVertex(vlArgs[1] ?? '');
          continue;
        }
        if (loopEnt.type !== 'EDGE_LOOP') {
          danglingRefCount++;
          continue;
        }
        loopCount++;
        const loopArgs = splitTopLevelStepArgs(loopEnt.rawArgs);
        const oeRefs = parseTupleRefs(loopArgs[1] ?? '');
        if (oeRefs.length === 0) {
          brokenLoopCount++;
          continue;
        }

        const resolvedLoopEdges: { effStart: string; effEnd: string }[] = [];
        for (const oeRef of oeRefs) {
          const oeEnt = verifyReachable(oeRef);
          if (!oeEnt || oeEnt.type !== 'ORIENTED_EDGE') {
            if (oeEnt) danglingRefCount++;
            continue;
          }
          const oeArgs = splitTopLevelStepArgs(oeEnt.rawArgs);
          const oeSense = parseStepBoolean(oeArgs[4] ?? '');
          if (oeSense === null) {
            brokenLoopCount++;
            continue;
          }
          const ecEnt = verifyReachable(oeArgs[3] ?? '');
          if (!ecEnt || ecEnt.type !== 'EDGE_CURVE') {
            if (ecEnt) danglingRefCount++;
            continue;
          }
          allShellEdgeCurveIds.add(ecEnt.id);
          const ecArgs = splitTopLevelStepArgs(ecEnt.rawArgs);
          const vStart = verifyVertex(ecArgs[1] ?? '');
          const vEnd = verifyVertex(ecArgs[2] ?? '');
          verifyReachable(ecArgs[3] ?? '');

          const usage = shellEdgeUses.get(ecEnt.id) ?? {
            trueCount: 0,
            falseCount: 0,
            effTrueCount: 0,
            effFalseCount: 0,
          };
          if (oeSense) usage.trueCount++;
          else usage.falseCount++;
          const effSense = boundSense ? oeSense : !oeSense;
          if (effSense) usage.effTrueCount++;
          else usage.effFalseCount++;
          shellEdgeUses.set(ecEnt.id, usage);

          if (vStart && vEnd) {
            resolvedLoopEdges.push({
              effStart: oeSense ? vStart : vEnd,
              effEnd: oeSense ? vEnd : vStart,
            });
          }
        }

        if (resolvedLoopEdges.length === oeRefs.length) {
          for (let k = 0; k < resolvedLoopEdges.length; k++) {
            const cur = resolvedLoopEdges[k];
            const nxt = resolvedLoopEdges[(k + 1) % resolvedLoopEdges.length];
            if (cur.effEnd !== nxt.effStart) {
              brokenLoopCount++;
            }
          }
        }
      }
    }

    for (const u of shellEdgeUses.values()) {
      if (u.effTrueCount + u.effFalseCount < 2) openBoundaryEdgeCount++;
      if (u.effTrueCount !== u.effFalseCount) {
        unbalancedEdgeCount++;
      } else if (u.effTrueCount !== 1 || u.effFalseCount !== 1) {
        nonTwoManifoldEdgeCount++;
      }
    }
  }

  const valid =
    closedShellCount >= 1 &&
    danglingRefCount === 0 &&
    invalidCoordCount === 0 &&
    openBoundaryEdgeCount === 0 &&
    unbalancedEdgeCount === 0 &&
    nonTwoManifoldEdgeCount === 0 &&
    brokenLoopCount === 0;

  return {
    valid,
    closedShellCount,
    faceCount,
    loopCount,
    edgeCurveCount: allShellEdgeCurveIds.size,
    openBoundaryEdgeCount,
    unbalancedEdgeCount,
    nonTwoManifoldEdgeCount,
    brokenLoopCount,
    danglingRefCount,
  };
}
