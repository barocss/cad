/**
 * Reusable ISO 10303-21 (STEP AP214 / AP242) CLOSED_SHELL topological & geometric manifold verifier.
 *
 * Parses raw exported STEP text without regex string-literal/comment confusion and verifies for every
 * `CLOSED_SHELL`:
 *   1. Zero dangling `#id` references along `CLOSED_SHELL -> ADVANCED_FACE -> (FACE_OUTER_BOUND | FACE_BOUND)
 *      -> EDGE_LOOP -> ORIENTED_EDGE -> EDGE_CURVE -> (VERTEX_POINT -> CARTESIAN_POINT, curveGeom)`
 *      and `ADVANCED_FACE -> surfaceGeom`.
 *   2. Exact dual-use opposite-sense balance (`count(.T.) === count(.F.)`, `0` single-use open boundary
 *      edges, and `1 .T. + 1 .F.` on 2-manifold closed shells) for every `EDGE_CURVE` in the shell.
 *   3. Closed head-to-tail vertex cycle continuity (`effectiveEndVertex(e_k) === effectiveStartVertex(e_{k+1})`)
 *      around every `EDGE_LOOP`, with finite 3D `CARTESIAN_POINT` vertex coordinates.
 */

function stripPart21Comments(source) {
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

function splitTopLevelStepArgs(argListRaw) {
  const args = [];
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
    if (ch === "'") {
      inString = true;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
    } else if (ch === ',' && depth === 0) {
      args.push(argListRaw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = argListRaw.slice(start).trim();
  if (tail.length > 0) args.push(tail);
  return args;
}

function extractEntityRefsOutsideStrings(body) {
  const refs = [];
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

function parseStepDataEntities(stepText) {
  const cleaned = stripPart21Comments(stepText);
  const dataMatch = cleaned.match(/\bDATA\s*;([\s\S]*?)\bENDSEC\s*;/);
  if (!dataMatch) {
    throw new Error('STEP manifold verifier: missing DATA; ... ENDSEC; section');
  }
  const dataSection = dataMatch[1];
  const entities = new Map();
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
    if (ch === "'") {
      inString = true;
    } else if (ch === ';') {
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
          const type = rhs.slice(0, openIdx).trim();
          const rawArgs = rhs.slice(openIdx + 1, closeIdx);
          entities.set(id, { id, type, rawArgs, raw: rhs });
        } else {
          entities.set(id, { id, type: rhs, rawArgs: '', raw: rhs });
        }
      }
    }
  }
  return entities;
}

function parseTupleRefs(tupleRaw) {
  const t = tupleRaw.trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return [];
  const inner = t.slice(1, -1).trim();
  if (!inner) return [];
  return splitTopLevelStepArgs(inner);
}

function parseStepBoolean(raw) {
  const t = raw.trim();
  if (t === '.T.') return true;
  if (t === '.F.') return false;
  return null;
}

export function verifyStepClosedShellManifold(stepText) {
  const entities = parseStepDataEntities(stepText);
  const danglingRefs = [];
  const openBoundaryEdges = [];
  const unbalancedEdges = [];
  const nonTwoManifoldEdges = [];
  const brokenLoops = [];
  const invalidCoordinates = [];

  const recordDangling = (fromId, targetRef, role) => {
    danglingRefs.push({ from: fromId, ref: targetRef, role });
  };

  // Recursively verify every #id reachable from a geometry/topology root entity exists in DATA.
  const verifiedSubtree = new Set();
  const verifyReachableRefs = (rootRef, fromId, role) => {
    if (!/^#\d+$/.test(rootRef)) {
      recordDangling(fromId, rootRef, role);
      return null;
    }
    const ent = entities.get(rootRef);
    if (!ent) {
      recordDangling(fromId, rootRef, role);
      return null;
    }
    if (!verifiedSubtree.has(rootRef)) {
      verifiedSubtree.add(rootRef);
      const stack = [ent];
      while (stack.length > 0) {
        const cur = stack.pop();
        for (const childRef of extractEntityRefsOutsideStrings(cur.raw)) {
          const child = entities.get(childRef);
          if (!child) {
            recordDangling(cur.id, childRef, `${cur.type}_ref`);
          } else if (!verifiedSubtree.has(childRef)) {
            verifiedSubtree.add(childRef);
            stack.push(child);
          }
        }
      }
    }
    return ent;
  };

  const verifyVertexPoint = (vRef, fromId, role) => {
    const vEnt = verifyReachableRefs(vRef, fromId, role);
    if (!vEnt || vEnt.type !== 'VERTEX_POINT') {
      if (vEnt) recordDangling(fromId, vRef, `expected VERTEX_POINT, got ${vEnt.type}`);
      return null;
    }
    const vArgs = splitTopLevelStepArgs(vEnt.rawArgs);
    const cpRef = vArgs[1];
    const cpEnt = verifyReachableRefs(cpRef ?? '', vEnt.id, 'VERTEX_POINT.vertex_geometry');
    if (!cpEnt || cpEnt.type !== 'CARTESIAN_POINT') {
      if (cpEnt) recordDangling(vEnt.id, cpRef, `expected CARTESIAN_POINT, got ${cpEnt.type}`);
      return null;
    }
    const cpArgs = splitTopLevelStepArgs(cpEnt.rawArgs);
    const coords = parseTupleRefs(cpArgs[1] ?? '').map(Number);
    if (coords.length !== 3 || !coords.every(Number.isFinite)) {
      invalidCoordinates.push({ vertex: vEnt.id, point: cpEnt.id, raw: cpArgs[1] ?? '' });
    }
    return vEnt.id;
  };

  let closedShellCount = 0;
  let faceCount = 0;
  let loopCount = 0;
  let orientedEdgeCount = 0;
  const allShellEdgeCurveIds = new Set();

  for (const ent of entities.values()) {
    if (ent.type !== 'CLOSED_SHELL') continue;
    closedShellCount++;
    const shellArgs = splitTopLevelStepArgs(ent.rawArgs);
    const faceRefs = parseTupleRefs(shellArgs[1] ?? '');
    if (faceRefs.length === 0) {
      brokenLoops.push({ shell: ent.id, reason: 'CLOSED_SHELL has 0 faces' });
      continue;
    }

    // Per-shell EDGE_CURVE usage map so multi-shell solids and BREP_WITH_VOIDS are verified per shell.
    const shellEdgeUses = new Map();

    for (const faceRef of faceRefs) {
      const faceEnt = verifyReachableRefs(faceRef, ent.id, 'CLOSED_SHELL.cfs_faces');
      if (!faceEnt || faceEnt.type !== 'ADVANCED_FACE') {
        if (faceEnt) recordDangling(ent.id, faceRef, `expected ADVANCED_FACE, got ${faceEnt.type}`);
        continue;
      }
      faceCount++;
      const faceArgs = splitTopLevelStepArgs(faceEnt.rawArgs);
      const boundRefs = parseTupleRefs(faceArgs[1] ?? '');
      const surfaceRef = faceArgs[2] ?? '';
      verifyReachableRefs(surfaceRef, faceEnt.id, 'ADVANCED_FACE.face_geometry');

      for (const boundRef of boundRefs) {
        const boundEnt = verifyReachableRefs(boundRef, faceEnt.id, 'ADVANCED_FACE.bounds');
        if (!boundEnt || (boundEnt.type !== 'FACE_OUTER_BOUND' && boundEnt.type !== 'FACE_BOUND')) {
          if (boundEnt) recordDangling(faceEnt.id, boundRef, `expected FACE_OUTER_BOUND|FACE_BOUND, got ${boundEnt.type}`);
          continue;
        }
        const boundArgs = splitTopLevelStepArgs(boundEnt.rawArgs);
        const loopRef = boundArgs[1] ?? '';
        const boundSense = parseStepBoolean(boundArgs[2] ?? '');
        if (boundSense === null) {
          brokenLoops.push({ shell: ent.id, bound: boundEnt.id, reason: `invalid bound orientation "${boundArgs[2] ?? ''}"` });
          continue;
        }
        const loopEnt = verifyReachableRefs(loopRef, boundEnt.id, `${boundEnt.type}.bound`);
        if (!loopEnt || loopEnt.type !== 'EDGE_LOOP') {
          if (loopEnt) recordDangling(boundEnt.id, loopRef, `expected EDGE_LOOP, got ${loopEnt.type}`);
          continue;
        }
        loopCount++;
        const loopArgs = splitTopLevelStepArgs(loopEnt.rawArgs);
        const oeRefs = parseTupleRefs(loopArgs[1] ?? '');
        if (oeRefs.length === 0) {
          brokenLoops.push({ shell: ent.id, loop: loopEnt.id, reason: 'EDGE_LOOP has 0 oriented edges' });
          continue;
        }

        const resolvedLoopEdges = [];
        for (const oeRef of oeRefs) {
          const oeEnt = verifyReachableRefs(oeRef, loopEnt.id, 'EDGE_LOOP.edge_list');
          if (!oeEnt || oeEnt.type !== 'ORIENTED_EDGE') {
            if (oeEnt) recordDangling(loopEnt.id, oeRef, `expected ORIENTED_EDGE, got ${oeEnt.type}`);
            continue;
          }
          orientedEdgeCount++;
          const oeArgs = splitTopLevelStepArgs(oeEnt.rawArgs);
          const ecRef = oeArgs[3] ?? '';
          const oeSense = parseStepBoolean(oeArgs[4] ?? '');
          if (oeSense === null) {
            brokenLoops.push({ shell: ent.id, loop: loopEnt.id, orientedEdge: oeEnt.id, reason: `invalid ORIENTED_EDGE sense "${oeArgs[4] ?? ''}"` });
            continue;
          }
          const ecEnt = verifyReachableRefs(ecRef, oeEnt.id, 'ORIENTED_EDGE.edge_element');
          if (!ecEnt || ecEnt.type !== 'EDGE_CURVE') {
            if (ecEnt) recordDangling(oeEnt.id, ecRef, `expected EDGE_CURVE, got ${ecEnt.type}`);
            continue;
          }
          allShellEdgeCurveIds.add(ecEnt.id);
          const ecArgs = splitTopLevelStepArgs(ecEnt.rawArgs);
          const vStart = verifyVertexPoint(ecArgs[1] ?? '', ecEnt.id, 'EDGE_CURVE.edge_start');
          const vEnd = verifyVertexPoint(ecArgs[2] ?? '', ecEnt.id, 'EDGE_CURVE.edge_end');
          verifyReachableRefs(ecArgs[3] ?? '', ecEnt.id, 'EDGE_CURVE.edge_geometry');

          const usage = shellEdgeUses.get(ecEnt.id) ?? {
            shell: ent.id,
            edgeCurve: ecEnt.id,
            trueCount: 0,
            falseCount: 0,
            effectiveTrueCount: 0,
            effectiveFalseCount: 0,
          };
          if (oeSense) usage.trueCount++;
          else usage.falseCount++;
          const effectiveSense = boundSense ? oeSense : !oeSense;
          if (effectiveSense) usage.effectiveTrueCount++;
          else usage.effectiveFalseCount++;
          shellEdgeUses.set(ecEnt.id, usage);

          if (vStart && vEnd) {
            resolvedLoopEdges.push({
              orientedEdge: oeEnt.id,
              edgeCurve: ecEnt.id,
              effectiveStart: oeSense ? vStart : vEnd,
              effectiveEnd: oeSense ? vEnd : vStart,
            });
          }
        }

        // Verify head-to-tail closed vertex cycle around EDGE_LOOP.
        if (resolvedLoopEdges.length === oeRefs.length) {
          for (let k = 0; k < resolvedLoopEdges.length; k++) {
            const cur = resolvedLoopEdges[k];
            const nxt = resolvedLoopEdges[(k + 1) % resolvedLoopEdges.length];
            if (cur.effectiveEnd !== nxt.effectiveStart) {
              brokenLoops.push({
                shell: ent.id,
                loop: loopEnt.id,
                index: k,
                fromOrientedEdge: cur.orientedEdge,
                toOrientedEdge: nxt.orientedEdge,
                effectiveEndVertex: cur.effectiveEnd,
                nextEffectiveStartVertex: nxt.effectiveStart,
              });
            }
          }
        }
      }
    }

    for (const usage of shellEdgeUses.values()) {
      const total = usage.trueCount + usage.falseCount;
      if (total < 2) {
        openBoundaryEdges.push(usage);
      }
      if (
        usage.trueCount !== usage.falseCount ||
        usage.effectiveTrueCount !== usage.effectiveFalseCount
      ) {
        unbalancedEdges.push(usage);
      } else if (usage.trueCount !== 1 || usage.falseCount !== 1) {
        nonTwoManifoldEdges.push(usage);
      }
    }
  }

  const valid =
    closedShellCount >= 1 &&
    danglingRefs.length === 0 &&
    invalidCoordinates.length === 0 &&
    openBoundaryEdges.length === 0 &&
    unbalancedEdges.length === 0 &&
    nonTwoManifoldEdges.length === 0 &&
    brokenLoops.length === 0;

  return {
    valid,
    closedShellCount,
    faceCount,
    loopCount,
    orientedEdgeCount,
    edgeCurveCount: allShellEdgeCurveIds.size,
    danglingRefs,
    invalidCoordinates,
    openBoundaryEdges,
    unbalancedEdges,
    nonTwoManifoldEdges,
    brokenLoops,
  };
}
