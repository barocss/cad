import { evaluateBarocadExpr } from '../expr.js';
import type { BarocadMaterialDef } from '../types.js';
import {
  collectPlacedPartNames,
  composeAffine,
  eulerXYZToMat3,
  mat3ToEulerXYZ,
  mulMat3,
  mulMat3Vec3,
  parseColor,
  parseIdent,
  parseKvArgs,
  parseRepeatHeader,
  parseVec3,
  stripComment,
} from './parseHelpers.js';
import type {
  GeometryScopeSpec,
  PartTemplate,
  PlaceStatement,
  PlacementEntry,
  RepeatBlock,
  ScopedMateLine,
  SourceLine,
  StudyBlock,
  SubassemblyTemplate,
} from './types.js';

export interface PartitionedBarocadSource {
  readonly partTemplates: Map<string, PartTemplate>;
  readonly partOrder: PartTemplate[];
  readonly subassemblyTemplates: Map<string, SubassemblyTemplate>;
  readonly subassemblyOrder: SubassemblyTemplate[];
  readonly placementEntries: PlacementEntry[];
  readonly rawMateLines: ScopedMateLine[];
  readonly studyBlocks: StudyBlock[];
  readonly renderLines: SourceLine[];
  readonly topLevelLines: SourceLine[];
}

export function partitionBarocadSourceLines(
  source: string,
  errors: string[],
): PartitionedBarocadSource {
  const partTemplates = new Map<string, PartTemplate>();
  const partOrder: PartTemplate[] = [];
  const subassemblyTemplates = new Map<string, SubassemblyTemplate>();
  const subassemblyOrder: SubassemblyTemplate[] = [];
  const placementEntries: PlacementEntry[] = [];
  const rawMateLines: ScopedMateLine[] = [];
  const studyBlocks: StudyBlock[] = [];
  const renderLines: SourceLine[] = [];
  const topLevelLines: SourceLine[] = [];

  const rawLines = source.split(/\r?\n/);
  let currentPart: PartTemplate | null = null;
  let currentSubassembly: SubassemblyTemplate | null = null;
  let currentSubRepeat: { block: RepeatBlock; indent: number } | null = null;
  let currentTopRepeat: { block: RepeatBlock; indent: number } | null = null;
  let skipRejectedSubRepeatIndent: number | null = null;
  let currentStudy: StudyBlock | null = null;
  let inRenderBlock = false;
  let skipRejectedBlock = false;
  const allRepeatBlocks: RepeatBlock[] = [];

  const parsePlaceLine = (lineNo: number, text: string): PlaceStatement | null => {
    const m = text.match(/^place\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\b(.*)$/i);
    if (!m) return null;
    const [, partName, alias, rest] = m;
    const kv = parseKvArgs(rest);
    return {
      lineNo,
      partName,
      alias,
      atRaw: kv.at,
      rotRaw: kv.rot,
      color: parseColor(kv.color),
      materialName: parseIdent(kv.material),
    };
  };

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const uncommented = stripComment(rawLines[i]);
    const text = uncommented.trim();
    if (!text) continue;
    const indent = uncommented.length - uncommented.trimStart().length;

    if (skipRejectedBlock && indent > 0) continue;
    skipRejectedBlock = false;

    if (inRenderBlock && indent > 0) {
      renderLines.push({ lineNo, indent, text });
      continue;
    }
    inRenderBlock = false;

    if (currentStudy && indent > 0) {
      currentStudy.bodyLines.push({ lineNo, indent, text });
      continue;
    }
    currentStudy = null;

    if (currentPart && indent > 0) {
      currentPart.bodyLines.push({ lineNo, indent, text });
      continue;
    }
    currentPart = null;

    if (currentTopRepeat && indent > currentTopRepeat.indent) {
      const pl = parsePlaceLine(lineNo, text);
      if (pl) {
        currentTopRepeat.block.places.push(pl);
      } else {
        errors.push(`Line ${lineNo}: Unrecognized statement "${text}" inside repeat block (expected place ...)`);
      }
      continue;
    }
    currentTopRepeat = null;

    if (currentSubassembly && indent > 0) {
      if (skipRejectedSubRepeatIndent !== null && indent > skipRejectedSubRepeatIndent) {
        continue;
      }
      skipRejectedSubRepeatIndent = null;

      if (currentSubRepeat && indent > currentSubRepeat.indent) {
        const pl = parsePlaceLine(lineNo, text);
        if (pl) {
          currentSubRepeat.block.places.push(pl);
        } else {
          errors.push(
            `Line ${lineNo}: Unrecognized statement "${text}" inside repeat block in subassembly "${currentSubassembly.name}" (expected place ...)`,
          );
        }
        continue;
      }
      currentSubRepeat = null;

      if (/^repeat\b/i.test(text)) {
        try {
          const hdr = parseRepeatHeader(text, lineNo);
          const block: RepeatBlock = { ...hdr, places: [] };
          currentSubassembly.entries.push(block);
          allRepeatBlocks.push(block);
          currentSubRepeat = { block, indent };
        } catch (err) {
          errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
          skipRejectedSubRepeatIndent = indent;
        }
        continue;
      }

      const subPl = parsePlaceLine(lineNo, text);
      if (subPl) {
        currentSubassembly.entries.push({ kind: 'place', ...subPl });
        continue;
      }
      if (/^mate\s+/i.test(text)) {
        currentSubassembly.mates.push({ lineNo, indent, text });
        continue;
      }
      errors.push(`Line ${lineNo}: Unrecognized statement "${text}" inside subassembly "${currentSubassembly.name}" (expected place, repeat, or mate)`);
      continue;
    }
    currentSubassembly = null;
    currentSubRepeat = null;
    skipRejectedSubRepeatIndent = null;

    if (/^render\s*:$/i.test(text)) {
      inRenderBlock = true;
      continue;
    }

    const studyMatch = text.match(/^study\s+([A-Za-z_][A-Za-z0-9_-]*)\s*:$/i);
    if (studyMatch) {
      currentStudy = { name: studyMatch[1], lineNo, bodyLines: [] };
      studyBlocks.push(currentStudy);
      continue;
    }

    if (/^mate\s+/i.test(text)) {
      rawMateLines.push({ lineNo, text });
      continue;
    }

    if (/^repeat\b/i.test(text)) {
      try {
        const hdr = parseRepeatHeader(text, lineNo);
        const block: RepeatBlock = { ...hdr, places: [] };
        placementEntries.push(block);
        allRepeatBlocks.push(block);
        currentTopRepeat = { block, indent };
      } catch (err) {
        errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
        skipRejectedBlock = true;
      }
      continue;
    }

    const subasmMatch = text.match(/^subassembly\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (subasmMatch) {
      const [, name, restRaw] = subasmMatch;
      if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
        const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
        errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
        skipRejectedBlock = true;
        continue;
      }
      const kv = parseKvArgs(restRaw.replace(/:$/, ''));
      currentSubassembly = {
        name,
        lineNo,
        color: parseColor(kv.color),
        materialName: parseIdent(kv.material),
        atRaw: kv.at,
        rotRaw: kv.rot,
        entries: [],
        mates: [],
      };
      subassemblyTemplates.set(name, currentSubassembly);
      subassemblyOrder.push(currentSubassembly);
      continue;
    }

    const partMatch = text.match(/^part\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (partMatch) {
      const [, name, restRaw] = partMatch;
      if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
        const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
        errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
        skipRejectedBlock = true;
        continue;
      }
      const kv = parseKvArgs(restRaw.replace(/:$/, ''));
      currentPart = {
        name,
        lineNo,
        color: parseColor(kv.color),
        materialName: parseIdent(kv.material),
        atRaw: kv.at,
        rotRaw: kv.rot,
        bodyLines: [],
      };
      partTemplates.set(name, currentPart);
      partOrder.push(currentPart);
      continue;
    }

    const topPl = parsePlaceLine(lineNo, text);
    if (topPl) {
      placementEntries.push({ kind: 'place', ...topPl });
      continue;
    }

    topLevelLines.push({ lineNo, indent, text });
  }

  for (const rb of allRepeatBlocks) {
    if (rb.places.length === 0) {
      errors.push(`Line ${rb.lineNo}: repeat block requires at least one indented place statement`);
    }
  }

  return {
    partTemplates,
    partOrder,
    subassemblyTemplates,
    subassemblyOrder,
    placementEntries,
    rawMateLines,
    studyBlocks,
    renderLines,
    topLevelLines,
  };
}

export function detectSubassemblyCycles(
  subassemblyTemplates: ReadonlyMap<string, SubassemblyTemplate>,
  subassemblyOrder: readonly SubassemblyTemplate[],
  errors: string[],
): void {
  const cycleVisitState = new Map<string, 'visiting' | 'done'>();
  const detectCycle = (subName: string, stack: string[]): boolean => {
    const state = cycleVisitState.get(subName);
    if (state === 'done') return false;
    const sub = subassemblyTemplates.get(subName);
    if (!sub) return false;
    cycleVisitState.set(subName, 'visiting');
    stack.push(subName);
    for (const pl of collectPlacedPartNames(sub.entries)) {
      if (!subassemblyTemplates.has(pl.partName)) continue;
      const idx = stack.indexOf(pl.partName);
      if (idx >= 0) {
        const cycle = [...stack.slice(idx), pl.partName].join(' -> ');
        errors.push(`Line ${pl.lineNo}: Cyclic subassembly reference detected: ${cycle}`);
        stack.pop();
        cycleVisitState.set(subName, 'done');
        return true;
      }
      if (detectCycle(pl.partName, stack)) {
        stack.pop();
        cycleVisitState.set(subName, 'done');
        return true;
      }
    }
    stack.pop();
    cycleVisitState.set(subName, 'done');
    return false;
  };
  for (const sub of subassemblyOrder) {
    if (!cycleVisitState.has(sub.name)) {
      detectCycle(sub.name, []);
    }
  }
}

interface UnrolledPlacement {
  readonly lineNo: number;
  readonly partName: string;
  readonly instanceId: string;
  readonly at: [number, number, number];
  readonly rot: [number, number, number];
  readonly color?: string;
  readonly materialName?: string;
}

export function instantiateAssemblyAndRepeats(
  partitioned: PartitionedBarocadSource,
  env: Readonly<Record<string, number>>,
  materialsMap: ReadonlyMap<string, BarocadMaterialDef>,
  partsList: string[],
  errors: string[],
  emitScope: (lines: readonly SourceLine[], scope: GeometryScopeSpec) => void,
): void {
  const {
    partTemplates,
    partOrder,
    subassemblyTemplates,
    subassemblyOrder,
    placementEntries,
    rawMateLines,
  } = partitioned;

  const resolveTemplateMaterial = (
    spec: { readonly name?: string; readonly color?: string; readonly materialName?: string },
    label: string,
  ): { color?: string; material?: BarocadMaterialDef } => {
    if (spec.materialName) {
      const mat = materialsMap.get(spec.materialName);
      if (!mat) throw new Error(`Unknown material "${spec.materialName}" on ${label}`);
      return { color: spec.color ?? mat.base, material: mat };
    }
    return { color: spec.color };
  };

  const mergeAppearance = (
    overrideLook: { color?: string; material?: BarocadMaterialDef },
    baseLook: { color?: string; material?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef } => ({
    color: overrideLook.color ?? baseLook.color,
    material: overrideLook.material ?? baseLook.material,
  });

  const placedNames = new Set<string>(collectPlacedPartNames(placementEntries).map((p) => p.partName));
  for (const sub of subassemblyOrder) {
    for (const pl of collectPlacedPartNames(sub.entries)) {
      placedNames.add(pl.partName);
    }
  }

  const unrollRepeatBlock = (
    rb: RepeatBlock,
    unaliasedCounts: Map<string, number>,
    usedInstanceIds: Set<string>,
  ): UnrolledPlacement[] => {
    const countRaw = evaluateBarocadExpr(rb.countRaw, env);
    const count = Math.round(countRaw);
    if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 1 || count > 128) {
      throw new Error(`repeat requires integer count between 1 and 128, got "${rb.countRaw}" (${countRaw})`);
    }

    let axis: 'x' | 'y' | 'z' = 'z';
    let span = 360;
    let start = 0;
    let center: [number, number, number] = [0, 0, 0];
    let step: [number, number, number] = [0, 0, 0];

    if (rb.mode === 'circular') {
      if (rb.kv.axis !== undefined) {
        const a = rb.kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (a !== 'x' && a !== 'y' && a !== 'z') {
          throw new Error(`Invalid repeat circular axis "${rb.kv.axis}" (expected x | y | z)`);
        }
        axis = a;
      }
      const spanRaw = rb.kv.span ?? rb.kv.angle;
      if (spanRaw !== undefined) {
        span = evaluateBarocadExpr(spanRaw, env);
        if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) {
          throw new Error('repeat circular span must be non-zero and in [-360, 360]');
        }
      }
      if (rb.kv.start !== undefined) {
        start = evaluateBarocadExpr(rb.kv.start, env);
        if (!Number.isFinite(start)) {
          throw new Error(`Invalid repeat circular start "${rb.kv.start}"`);
        }
      }
      center = parseVec3(rb.kv.center, env, [0, 0, 0]);
    } else {
      step = parseVec3(rb.kv.step, env, [0, 0, 0]);
      if (!(Math.hypot(step[0], step[1], step[2]) > 1e-6)) {
        throw new Error('repeat linear requires non-zero step=[dx,dy,dz]');
      }
    }

    const isFullTurn = Math.abs(Math.abs(span) - 360) <= 1e-6;
    const stepDeg = span / (isFullTurn ? count : Math.max(1, count - 1));
    const out: UnrolledPlacement[] = [];

    for (const pl of rb.places) {
      const plAt = parseVec3(pl.atRaw, env, [0, 0, 0]);
      const plRot = parseVec3(pl.rotRaw, env, [0, 0, 0]);
      const plRotMat = eulerXYZToMat3(plRot);
      const baseOffset = pl.alias ? 0 : (unaliasedCounts.get(pl.partName) ?? 0);
      if (!pl.alias) {
        unaliasedCounts.set(pl.partName, baseOffset + count);
      }
      const baseName = pl.alias ?? pl.partName;

      for (let i = 0; i < count; i++) {
        const instanceId = `${baseName}_${baseOffset + i + 1}`;
        if (usedInstanceIds.has(instanceId)) {
          throw new Error(`Duplicate placement instance ID "${instanceId}"`);
        }
        usedInstanceIds.add(instanceId);

        let instAt: [number, number, number];
        let instRot: [number, number, number];
        if (rb.mode === 'circular') {
          const theta = start + i * stepDeg;
          const axisRotDeg: [number, number, number] =
            axis === 'x' ? [theta, 0, 0] : axis === 'y' ? [0, theta, 0] : [0, 0, theta];
          const axisMat = eulerXYZToMat3(axisRotDeg);
          const relAt: [number, number, number] = [
            plAt[0] - center[0],
            plAt[1] - center[1],
            plAt[2] - center[2],
          ];
          const rotRel = mulMat3Vec3(axisMat, relAt);
          instAt = [center[0] + rotRel[0], center[1] + rotRel[1], center[2] + rotRel[2]];
          instRot = mat3ToEulerXYZ(mulMat3(axisMat, plRotMat));
        } else {
          instAt = [plAt[0] + i * step[0], plAt[1] + i * step[1], plAt[2] + i * step[2]];
          instRot = [plRot[0], plRot[1], plRot[2]];
        }

        out.push({
          lineNo: pl.lineNo,
          partName: pl.partName,
          instanceId,
          at: instAt,
          rot: instRot,
          color: pl.color,
          materialName: pl.materialName,
        });
      }
    }
    return out;
  };

  const instantiateTarget = (
    targetName: string,
    instancePrefix: string,
    parentRot: [number, number, number],
    parentAt: [number, number, number],
    overrideLook: { color?: string; material?: BarocadMaterialDef },
    callStack: readonly string[],
  ): void => {
    const partTpl = partTemplates.get(targetName);
    if (partTpl) {
      const tplAt = parseVec3(partTpl.atRaw, env, [0, 0, 0]);
      const tplRot = parseVec3(partTpl.rotRaw, env, [0, 0, 0]);
      const composed = composeAffine(parentRot, parentAt, tplRot, tplAt);
      const tplLook = resolveTemplateMaterial(partTpl, `part "${partTpl.name}"`);
      const finalLook = mergeAppearance(overrideLook, tplLook);
      partsList.push(instancePrefix);
      emitScope(partTpl.bodyLines, {
        prefix: instancePrefix,
        isPartScope: true,
        defaultColor: finalLook.color,
        defaultMaterial: finalLook.material,
        instanceAt: composed.at,
        instanceRot: composed.rot,
      });
      return;
    }

    const subTpl = subassemblyTemplates.get(targetName);
    if (subTpl) {
      if (callStack.includes(targetName)) {
        const cycle = [...callStack, targetName].join(' -> ');
        throw new Error(`Cyclic subassembly reference detected: ${cycle}`);
      }
      const subAt = parseVec3(subTpl.atRaw, env, [0, 0, 0]);
      const subRot = parseVec3(subTpl.rotRaw, env, [0, 0, 0]);
      const composedSub = composeAffine(parentRot, parentAt, subRot, subAt);
      const subLook = resolveTemplateMaterial(subTpl, `subassembly "${subTpl.name}"`);
      const inheritedLook = mergeAppearance(overrideLook, subLook);
      partsList.push(instancePrefix);

      const unaliasedTotals = new Map<string, number>();
      for (const entry of subTpl.entries) {
        if (entry.kind === 'place' && !entry.alias) {
          unaliasedTotals.set(entry.partName, (unaliasedTotals.get(entry.partName) ?? 0) + 1);
        } else if (entry.kind === 'repeat') {
          for (const pl of entry.places) {
            if (!pl.alias) {
              unaliasedTotals.set(pl.partName, (unaliasedTotals.get(pl.partName) ?? 0) + 2);
            }
          }
        }
      }
      const unaliasedSeen = new Map<string, number>();
      const subUsedIds = new Set<string>();
      const nextStack = [...callStack, targetName];

      for (const entry of subTpl.entries) {
        if (entry.kind === 'place') {
          let localId: string;
          if (entry.alias) {
            localId = entry.alias;
          } else {
            const total = unaliasedTotals.get(entry.partName) ?? 1;
            const idx = (unaliasedSeen.get(entry.partName) ?? 0) + 1;
            unaliasedSeen.set(entry.partName, idx);
            localId = total === 1 ? entry.partName : `${entry.partName}_${idx}`;
          }
          if (subUsedIds.has(localId)) {
            throw new Error(`Duplicate placement instance ID "${localId}" inside subassembly "${subTpl.name}"`);
          }
          subUsedIds.add(localId);
          const plAt = parseVec3(entry.atRaw, env, [0, 0, 0]);
          const plRot = parseVec3(entry.rotRaw, env, [0, 0, 0]);
          const childAffine = composeAffine(composedSub.rot, composedSub.at, plRot, plAt);
          const plLook = resolveTemplateMaterial(entry, `place "${entry.partName}"`);
          const childLook = mergeAppearance(plLook, inheritedLook);
          instantiateTarget(
            entry.partName,
            `${instancePrefix}.${localId}`,
            childAffine.rot,
            childAffine.at,
            childLook,
            nextStack,
          );
        } else {
          const unrolled = unrollRepeatBlock(entry, unaliasedSeen, subUsedIds);
          for (const up of unrolled) {
            const childAffine = composeAffine(composedSub.rot, composedSub.at, up.rot, up.at);
            const plLook = resolveTemplateMaterial(up, `place "${up.partName}"`);
            const childLook = mergeAppearance(plLook, inheritedLook);
            instantiateTarget(
              up.partName,
              `${instancePrefix}.${up.instanceId}`,
              childAffine.rot,
              childAffine.at,
              childLook,
              nextStack,
            );
          }
        }
      }

      for (const mateLine of subTpl.mates) {
        rawMateLines.push({
          lineNo: mateLine.lineNo,
          text: mateLine.text,
          prefix: instancePrefix,
          parentRot: composedSub.rot,
          parentAt: composedSub.at,
        });
      }
      return;
    }

    throw new Error(`Unknown part "${targetName}" (no matching part or subassembly) in place statement`);
  };

  for (const part of partOrder) {
    if (placedNames.has(part.name)) continue;
    try {
      instantiateTarget(part.name, part.name, [0, 0, 0], [0, 0, 0], {}, []);
    } catch (err) {
      errors.push(`Line ${part.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const sub of subassemblyOrder) {
    if (placedNames.has(sub.name)) continue;
    try {
      instantiateTarget(sub.name, sub.name, [0, 0, 0], [0, 0, 0], {}, []);
    } catch (err) {
      errors.push(`Line ${sub.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const placeCounts = new Map<string, number>();
  const topUsedIds = new Set<string>(partsList);
  for (const entry of placementEntries) {
    if (entry.kind === 'place') {
      try {
        const n = (placeCounts.get(entry.partName) ?? 0) + 1;
        placeCounts.set(entry.partName, n);
        const instanceId = entry.alias ?? `${entry.partName}_${n}`;
        if (topUsedIds.has(instanceId)) {
          throw new Error(`Duplicate placement instance ID "${instanceId}"`);
        }
        topUsedIds.add(instanceId);
        const plAt = parseVec3(entry.atRaw, env, [0, 0, 0]);
        const plRot = parseVec3(entry.rotRaw, env, [0, 0, 0]);
        const plLook = resolveTemplateMaterial(entry, `place "${entry.partName}"`);
        instantiateTarget(entry.partName, instanceId, plRot, plAt, plLook, []);
      } catch (err) {
        errors.push(`Line ${entry.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      try {
        const unrolled = unrollRepeatBlock(entry, placeCounts, topUsedIds);
        for (const up of unrolled) {
          try {
            const plLook = resolveTemplateMaterial(up, `place "${up.partName}"`);
            instantiateTarget(up.partName, up.instanceId, up.rot, up.at, plLook, []);
          } catch (err) {
            errors.push(`Line ${up.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } catch (err) {
        errors.push(`Line ${entry.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
