/**
 * Mate-limit extraction, param-to-mate binding, and rigid-body mate transform sweeping
 * for `scripts/barocad-motion-verify.mjs` (#5853).
 */

const NUM_SRC = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?';

function splitCommentOutsideQuotes(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#') return [line.slice(0, i), line.slice(i)];
  }
  return [line, ''];
}

function splitTopLevelCommas(raw) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function parseNumericTuple(raw, len) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== len) return null;
  const nums = parts.map((s) => Number(s));
  return nums.every((n) => Number.isFinite(n)) ? nums : null;
}

function extractBracketSpan(text, key) {
  const re = new RegExp(`\\b${key}\\s*=\\s*\\[`, 'i');
  const m = re.exec(text);
  if (!m) return null;
  let depth = 0;
  const start = m.index + m[0].length - 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']') {
      depth--;
      if (depth === 0) {
        const end = i + 1;
        return { start, end, raw: text.slice(start, end) };
      }
    }
  }
  return null;
}

function extractBracketValue(text, key) {
  return extractBracketSpan(text, key)?.raw ?? null;
}

function replaceBracketValue(text, key, replacement) {
  const span = extractBracketSpan(text, key);
  if (!span) return text;
  return `${text.slice(0, span.start)}${replacement}${text.slice(span.end)}`;
}

function extractVec3Components(text, key) {
  const raw = extractBracketValue(text, key);
  if (!raw) return null;
  const parts = splitTopLevelCommas(raw.slice(1, -1));
  return parts.length === 3 ? parts : null;
}

/**
 * Extracts active `mate <id> revolute|slider|cylindrical ... limits=[min, max]` declarations
 * combining source syntax (target identifiers, axis, pivot) with evaluated `compiled.doc.mates` limits.
 */
export function collectMateTargetPlaceParams(source, compiled, rangedDefs) {
  const targetNames = new Set();
  const mates = compiled?.doc?.mates ?? [];
  for (const mate of mates) {
    if (mate?.kind === 'fixed' || mate?.kind === 'fastened') continue;
    for (const field of ['bodyA', 'partA', 'a', 'bodyB', 'partB', 'b']) {
      if (typeof mate?.[field] === 'string') targetNames.add(mate[field]);
    }
  }
  for (const line of source.split(/\r?\n/)) {
    const code = splitCommentOutsideQuotes(line)[0].trim();
    const m = /^mate\s+\S+\s+(?!fastened\b|fixed\b)\S+\s+(\S+)\s+(\S+)/.exec(code);
    if (m) {
      targetNames.add(m[1]);
      targetNames.add(m[2]);
    }
  }
  if (targetNames.size === 0) return [];

  const matched = new Set();
  for (const line of source.split(/\r?\n/)) {
    const code = splitCommentOutsideQuotes(line)[0].trim();
    const pm = /^place\s+(\S+)(?:\s+as\s+(\S+))?\s+(.*)$/.exec(code);
    if (!pm) continue;
    const alias = pm[2] || pm[1];
    if (!alias || !targetNames.has(alias)) continue;
    const rest = pm[3];
    const segments = rest.match(/\b(?:at|rot)\s*=\s*\[[^\]]*\]/g) ?? [];
    const exprText = segments.join(' ');
    for (const def of rangedDefs) {
      if (new RegExp(`\\b${def.name}\\b`).test(exprText)) matched.add(def.name);
    }
  }
  return rangedDefs.filter((def) => matched.has(def.name));
}

export function extractLimitedMates(source, compiled) {
  const docMates = Array.isArray(compiled?.doc?.mates) ? compiled.doc.mates : [];
  const docById = new Map();
  for (const dm of docMates) {
    if (typeof dm?.id === 'string') docById.set(dm.id, dm);
    if (typeof dm?.name === 'string') docById.set(dm.name, dm);
  }
  const mates = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const code = splitCommentOutsideQuotes(rawLine)[0].trim();
    const m = /^mate\s+([A-Za-z_][A-Za-z0-9_]*)\s+(revolute|slider|cylindrical)\s+([A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_.]*)(.*)$/i.exec(code);
    if (!m) continue;
    const id = m[1];
    const kind = m[2].toLowerCase();
    const partA = m[3];
    const partB = m[4];
    const rest = m[5] ?? '';
    const axisMatch = /\baxis\s*=\s*([xyz])\b/i.exec(rest);
    const axis = axisMatch ? axisMatch[1].toLowerCase() : 'z';
    const atRaw = extractBracketValue(rest, 'at');
    const at = parseNumericTuple(atRaw, 3) ?? [0, 0, 0];

    const dm = docById.get(id);
    let min = dm?.expressions?.limitsMin !== undefined ? Number(dm.expressions.limitsMin) : null;
    let max = dm?.expressions?.limitsMax !== undefined ? Number(dm.expressions.limitsMax) : null;
    if (min === null || max === null || !Number.isFinite(min) || !Number.isFinite(max)) {
      const limTuple = parseNumericTuple(extractBracketValue(rest, 'limits'), 2);
      if (limTuple) {
        min = limTuple[0];
        max = limTuple[1];
      }
    }
    if (min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max) && max > min) {
      mates.push({ id, kind, partA, partB, axis, at, min, max });
    }
  }
  return mates;
}

function buildLetParamDeps(source, paramNames) {
  const paramSet = new Set(paramNames);
  const letDeps = new Map();
  for (const rawLine of source.split(/\r?\n/)) {
    const code = splitCommentOutsideQuotes(rawLine)[0].trim();
    const m = /^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(code);
    if (!m) continue;
    const varName = m[1];
    const expr = m[2];
    const deps = new Set();
    const tokens = expr.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
    for (const tok of tokens) {
      if (paramSet.has(tok)) deps.add(tok);
      const sub = letDeps.get(tok);
      if (sub) for (const p of sub) deps.add(p);
    }
    if (deps.size > 0) letDeps.set(varName, deps);
  }
  return letDeps;
}

function referencedParamsInExpr(expr, paramSet, letDeps) {
  const found = [];
  const seen = new Set();
  const tokens = String(expr ?? '').match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
  for (const tok of tokens) {
    if (paramSet.has(tok) && !seen.has(tok)) {
      seen.add(tok);
      found.push(tok);
    } else if (letDeps.has(tok)) {
      for (const p of letDeps.get(tok)) {
        if (!seen.has(p)) {
          seen.add(p);
          found.push(p);
        }
      }
    }
  }
  return found;
}

function statementTargetsIdentifier(code, ident) {
  if (!ident) return false;
  // Matches: `box arm ...`, `cylinder arm ...`, `transform arm ...`, `part arm ...:`, `place tpl as arm ...`, `place arm ...`
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^place\\s+${escaped}(?:\\s|$)`).test(code) && !/\bas\s+/.test(code)) return true;
  if (new RegExp(`^place\\s+\\S+\\s+as\\s+${escaped}(?:\\s|$)`).test(code)) return true;
  if (new RegExp(`^part\\s+${escaped}(?:\\s|:|$)`).test(code)) return true;
  if (new RegExp(`^[A-Za-z_][A-Za-z0-9_]*\\s+${escaped}(?:\\s|$)`).test(code)) {
    return !/^(?:param|let|fn|material|mate|sketch|anchor|study|check|render|subassembly|repeat)\b/i.test(code);
  }
  return false;
}

function findPartBlock(lines, partName) {
  const escaped = partName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^(\\s*)part\\s+${escaped}(?:\\s[^:]*)?:`);
  for (let i = 0; i < lines.length; i++) {
    const [code] = splitCommentOutsideQuotes(lines[i]);
    const hm = headerRe.exec(code);
    if (!hm) continue;
    const headerIndent = hm[1] ?? '';
    let bodyIndent = '';
    let lastBodyLineIdx = i;
    for (let j = i + 1; j < lines.length; j++) {
      const [bodyCode] = splitCommentOutsideQuotes(lines[j]);
      if (bodyCode.trim() === '') continue;
      const lineIndent = /^(\s*)/.exec(lines[j])?.[1] ?? '';
      if (lineIndent.length <= headerIndent.length) break;
      if (!bodyIndent || lineIndent.length < bodyIndent.length) bodyIndent = lineIndent;
      lastBodyLineIdx = j;
    }
    return {
      headerLineIdx: i,
      lastBodyLineIdx,
      headerIndent,
      bodyIndent: bodyIndent || `${headerIndent}  `,
    };
  }
  return null;
}

function collectTargetStatementLines(rawLines, codeLines, targetName) {
  const matched = codeLines.filter((c) => statementTargetsIdentifier(c, targetName));
  const dotIdx = targetName.indexOf('.');
  if (dotIdx > 0 && dotIdx < targetName.length - 1) {
    const partName = targetName.slice(0, dotIdx);
    const bodyName = targetName.slice(dotIdx + 1);
    const block = findPartBlock(rawLines, partName);
    if (block) {
      for (let i = block.headerLineIdx + 1; i <= block.lastBodyLineIdx; i++) {
        if (statementTargetsIdentifier(codeLines[i], bodyName)) matched.push(codeLines[i]);
      }
    }
  }
  return matched;
}

/**
 * Resolves mate-limit-driven motion sweep specs for scripts whose `mate revolute|slider|cylindrical`
 * declares `limits=[min, max]` without explicit `[min..max]` ranges on `param` lines.
 * - Prefers binding an unranged `param` referenced in `rot=` (revolute) / `at=` (slider) of the mated body/place.
 * - Falls back to a rigid-body mate sweep (`kind: 'mate-rigid'`) when no param drives that mate.
 */
export function resolveMateDrivenSweepSpecs(source, compiled, allParamDefs) {
  const limitedMates = extractLimitedMates(source, compiled);
  if (limitedMates.length === 0) return [];

  const paramByName = new Map(allParamDefs.map((d) => [d.name, d]));
  const allParamSet = new Set(paramByName.keys());
  const letDeps = buildLetParamDeps(source, allParamSet);
  const rawLines = source.split(/\r?\n/);
  const codeLines = rawLines.map((l) => splitCommentOutsideQuotes(l)[0].trim());

  const specs = [];
  const usedParams = new Set();

  for (const mate of limitedMates) {
    const axisIdx = mate.axis === 'x' ? 0 : mate.axis === 'y' ? 1 : 2;
    const keysToCheck = mate.kind === 'revolute'
      ? ['rot']
      : mate.kind === 'slider'
        ? ['at']
        : ['rot', 'at'];
    const targetOrder = [mate.partB, mate.partA];

    let boundParam = null;
    let drivenByRangedParam = false;

    for (const targetName of targetOrder) {
      if (boundParam || drivenByRangedParam) break;
      const targetLines = collectTargetStatementLines(rawLines, codeLines, targetName);
      // Pass 1: exact axis slot in rot=/at=. Pass 2: any slot in rot=/at=.
      for (const exactAxisOnly of [true, false]) {
        if (boundParam || drivenByRangedParam) break;
        for (const line of targetLines) {
          for (const key of keysToCheck) {
            const comps = extractVec3Components(line, key);
            if (!comps) continue;
            const exprs = exactAxisOnly ? [comps[axisIdx]] : comps;
            for (const expr of exprs) {
              for (const pName of referencedParamsInExpr(expr, allParamSet, letDeps)) {
                const def = paramByName.get(pName);
                if (!def) continue;
                if (def.min !== null && def.max !== null && def.max > def.min) {
                  drivenByRangedParam = true;
                  break;
                }
                if (!usedParams.has(pName)) {
                  boundParam = def;
                  break;
                }
              }
              if (boundParam || drivenByRangedParam) break;
            }
            if (boundParam || drivenByRangedParam) break;
          }
          if (boundParam || drivenByRangedParam) break;
        }
      }
    }

    if (boundParam) {
      usedParams.add(boundParam.name);
      specs.push({
        ...boundParam,
        min: mate.min,
        max: mate.max,
        source: 'mate',
        mateId: mate.id,
      });
    } else if (!drivenByRangedParam) {
      specs.push({
        name: `mate:${mate.id}`,
        kind: 'mate-rigid',
        mateId: mate.id,
        mateKind: mate.kind,
        partA: mate.partA,
        partB: mate.partB,
        axis: mate.axis,
        at: mate.at,
        min: mate.min,
        max: mate.max,
        defaultVal: 0,
      });
    }
  }
  return specs;
}

function rotatePointAroundAxis(pt, pivot, axis, deg) {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rx = pt[0] - pivot[0];
  const ry = pt[1] - pivot[1];
  const rz = pt[2] - pivot[2];
  let nx = rx;
  let ny = ry;
  let nz = rz;
  if (axis === 'x') {
    ny = ry * c - rz * s;
    nz = ry * s + rz * c;
  } else if (axis === 'y') {
    nx = rx * c + rz * s;
    nz = -rx * s + rz * c;
  } else {
    nx = rx * c - ry * s;
    ny = rx * s + ry * c;
  }
  return [pivot[0] + nx, pivot[1] + ny, pivot[2] + nz];
}

function fmtNum(v) {
  const n = Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6));
  return String(n);
}

function fmtVec3(v) {
  return `[${fmtNum(v[0])}, ${fmtNum(v[1])}, ${fmtNum(v[2])}]`;
}

function updateSymbolicVec3Component(rawBracket, axisIdx, delta) {
  const comps = rawBracket ? splitTopLevelCommas(rawBracket.slice(1, -1)) : null;
  if (!comps || comps.length !== 3) return null;
  const next = [...comps];
  const sign = delta >= 0 ? `+ ${fmtNum(delta)}` : `- ${fmtNum(-delta)}`;
  next[axisIdx] = `(${next[axisIdx]}) ${sign}`;
  return `[${next.join(', ')}]`;
}

function rewriteHeaderTransformOpts(optsText, spec, axisIdx, val) {
  let out = optsText;
  const atSpan = extractBracketSpan(out, 'at');
  const numAt = parseNumericTuple(atSpan?.raw, 3);
  if (spec.mateKind === 'slider') {
    if (atSpan) {
      const rep = numAt
        ? (() => { const a = [...numAt]; a[axisIdx] += val; return fmtVec3(a); })()
        : updateSymbolicVec3Component(atSpan.raw, axisIdx, val);
      if (rep) out = `${out.slice(0, atSpan.start)}${rep}${out.slice(atSpan.end)}`;
    } else {
      const a = [0, 0, 0];
      a[axisIdx] = val;
      out = `${out} at=${fmtVec3(a)}`;
    }
    return out;
  }
  if (atSpan && numAt) {
    const repAt = fmtVec3(rotatePointAroundAxis(numAt, spec.at, spec.axis, val));
    out = `${out.slice(0, atSpan.start)}${repAt}${out.slice(atSpan.end)}`;
  } else if (!atSpan) {
    const rotated = rotatePointAroundAxis([0, 0, 0], spec.at, spec.axis, val);
    if (rotated.some((c) => Math.abs(c) > 1e-9)) out = `${out} at=${fmtVec3(rotated)}`;
  }
  const rotSpan = extractBracketSpan(out, 'rot');
  const numRot = parseNumericTuple(rotSpan?.raw, 3);
  if (rotSpan) {
    const rep = numRot
      ? (() => { const r = [...numRot]; r[axisIdx] += val; return fmtVec3(r); })()
      : updateSymbolicVec3Component(rotSpan.raw, axisIdx, val);
    if (rep) out = replaceBracketValue(out, 'rot', rep);
  } else {
    const r = [0, 0, 0];
    r[axisIdx] = val;
    out = `${out} rot=${fmtVec3(r)}`;
  }
  return out;
}

function buildRigidTransformLines(targetId, spec, axisIdx, val, indent = '') {
  const out = [];
  if (spec.mateKind === 'slider') {
    const delta = [0, 0, 0];
    delta[axisIdx] = val;
    out.push(`${indent}transform ${targetId} at=${fmtVec3(delta)}`);
  } else {
    const rotVec = [0, 0, 0];
    rotVec[axisIdx] = val;
    const hasPivot = spec.at.some((c) => Math.abs(c) > 1e-9);
    if (hasPivot) out.push(`${indent}transform ${targetId} at=${fmtVec3([-spec.at[0], -spec.at[1], -spec.at[2]])}`);
    out.push(`${indent}transform ${targetId} rot=${fmtVec3(rotVec)}`);
    if (hasPivot) out.push(`${indent}transform ${targetId} at=${fmtVec3(spec.at)}`);
  }
  return out;
}

/**
 * Applies rigid-body mate sweep transforms (`kind === 'mate-rigid'`) onto a `.barocad` source
 * for keyframes where a limited `mate revolute|slider` has no explicit driving `param`.
 */
export function applyRigidMateSweepsToSource(source, sweepParams, paramValues) {
  const rigidSpecs = sweepParams.filter((p) => p?.kind === 'mate-rigid' && Object.prototype.hasOwnProperty.call(paramValues, p.name));
  if (rigidSpecs.length === 0) return source;

  const lines = source.split(/\r?\n/);
  const trailingTransforms = [];

  for (const spec of rigidSpecs) {
    const val = paramValues[spec.name];
    if (!Number.isFinite(val) || Math.abs(val) < 1e-9) continue;
    const axisIdx = spec.axis === 'x' ? 0 : spec.axis === 'y' ? 1 : 2;
    const target = spec.partB;
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const placeRe = new RegExp(`^(\\s*place\\s+(?:${escaped}(?=\\s|$)(?!\\s+as\\b)|\\S+\\s+as\\s+${escaped}(?=\\s|$)))(.*)$`);

    let handledPlace = false;
    for (let i = 0; i < lines.length; i++) {
      const [code, comment] = splitCommentOutsideQuotes(lines[i]);
      const pm = placeRe.exec(code);
      if (!pm) continue;
      lines[i] = `${pm[1]}${rewriteHeaderTransformOpts(pm[2] ?? '', spec, axisIdx, val)}${comment}`;
      handledPlace = true;
      break;
    }

    if (!handledPlace) {
      const partRe = new RegExp(`^(\\s*part\\s+${escaped})([^:]*):(.*)$`);
      let handledPart = false;
      for (let i = 0; i < lines.length; i++) {
        const [code, comment] = splitCommentOutsideQuotes(lines[i]);
        const ptm = partRe.exec(code);
        if (!ptm) continue;
        lines[i] = `${ptm[1]}${rewriteHeaderTransformOpts(ptm[2] ?? '', spec, axisIdx, val)}:${ptm[3] ?? ''}${comment}`;
        handledPart = true;
        break;
      }
      if (!handledPart) {
        let handledQualified = false;
        const dotIdx = target.indexOf('.');
        if (dotIdx > 0 && dotIdx < target.length - 1) {
          const partName = target.slice(0, dotIdx);
          const bodyName = target.slice(dotIdx + 1);
          const block = findPartBlock(lines, partName);
          if (block) {
            const tfLines = buildRigidTransformLines(bodyName, spec, axisIdx, val, block.bodyIndent);
            lines.splice(block.lastBodyLineIdx + 1, 0, ...tfLines);
            handledQualified = true;
          }
        }
        if (!handledQualified) {
          trailingTransforms.push(...buildRigidTransformLines(target, spec, axisIdx, val));
        }
      }
    }
  }

  if (trailingTransforms.length > 0) {
    lines.push(...trailingTransforms);
  }
  return lines.join('\n');
}

export const EMPTY_MOTION_SWEEP_WARNING =
  'Motion sweep found 0 sweepable parameters or limited mates (all frames are identical). Declare a ranged param (e.g. "param angle = 0 [-45..45]") or a "mate <id> revolute|slider <partA> <partB> ... limits=[min, max]".';

// Keep NUM_SRC referenced cleanly if needed for strict numeric parsing in extensions.
export const MATE_LIMIT_NUM_RE = new RegExp(`^${NUM_SRC}$`);
