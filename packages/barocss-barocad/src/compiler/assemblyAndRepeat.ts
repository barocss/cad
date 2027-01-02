import { parseColonHeader, parseCommandHead } from './astDispatch.js';
import type { BarocadAnchorSpec, BarocadInstanceSpec, BarocadMaterialDef } from '../types.js';
import { parseAnchorLine, resolvePlaceAtPoint, transformAnchor, type SubPlaceAnchorFrame } from './anchorHelpers.js';
import { parsePartManufacturingMeta } from './partMetaHelpers.js';
import {
  assertAllowedKvKeys, collectPlacedPartNames, diagnoseStatementIdentifierError, eulerXYZToMat3,
  evalAngleExpr, evalScalarExpr, mat3ToEulerXYZ, mulMat3, mulMat3Vec3, parseAngleVec3, parseColor,
  parseIdent, parseKvArgs, parseRepeatHeader, parseVec3, stripCommentWithQuoteCheck,
  type NestedPlacementEntry, type NestedRepeatBlock,
} from './parseHelpers.js';
import {
  composeReflectedAffine, composeScopeProjectFrame, expandPlaceStatement, parsePlaceLine,
  reflectEulerXYZ, reflectVec3, resolveChildProjectFrame, resolvePlaceOnAt, type MirrorPlane,
  type PlaceOnResolutionHooks,
} from './placeTransforms.js';
import { resolveRepeatPoints3D } from './patternSpreadHelper.js';
import type {
  GeometryScopeSpec, PartTemplate, PlaceStatement, PlacementEntry, ScopeTransformFrame, ScopedMateLine,
  SourceLine, StudyBlock, SubassemblyTemplate, TourBlock,
} from './types.js';
import { parseVersionHeaderLine } from './versionAndParamOrder.js';

export const MAX_TOTAL_INSTANCES = 4096;
export const MAX_SUBASSEMBLY_DEPTH = 8;
export const MAX_REPEAT_NESTING_DEPTH = 6;

const VALID_TEMPLATE_KEYS: ReadonlySet<string> = new Set(['color', 'material', 'at', 'rot']);
const VALID_PART_KEYS: ReadonlySet<string> = new Set(['color', 'material', 'at', 'rot', 'process', 'finish_spec', 'tol']);

class AssemblyBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssemblyBudgetError';
  }
}

export interface PartitionedBarocadSource {
  readonly specVersion?: string;
  readonly partTemplates: Map<string, PartTemplate>;
  readonly partOrder: PartTemplate[];
  readonly subassemblyTemplates: Map<string, SubassemblyTemplate>;
  readonly subassemblyOrder: SubassemblyTemplate[];
  readonly placementEntries: PlacementEntry[];
  readonly rawMateLines: ScopedMateLine[];
  readonly studyBlocks: StudyBlock[];
  readonly tourBlocks: TourBlock[];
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
  const tourBlocks: TourBlock[] = [];
  const renderLines: SourceLine[] = [];
  const topLevelLines: SourceLine[] = [];
  let specVersion: string | undefined;

  const nulIdx = source.indexOf('\0');
  if (nulIdx >= 0) {
    const before = source.slice(0, nulIdx);
    const priorLines = before.split(/\r?\n/);
    const nulLine = priorLines.length;
    const nulCol = priorLines[priorLines.length - 1].length + 1;
    errors.push(`Line ${nulLine}, Col ${nulCol}: Syntax error: null byte (\\0) is not allowed in BaroCAD source`);
    return {
      partTemplates,
      partOrder,
      subassemblyTemplates,
      subassemblyOrder,
      placementEntries,
      rawMateLines,
      studyBlocks,
      tourBlocks,
      renderLines,
      topLevelLines,
    };
  }

  const rawLines = source.split(/\r?\n/);
  let currentPart: PartTemplate | null = null;
  let currentSubassembly: SubassemblyTemplate | null = null;
  const subRepeatStack: { block: NestedRepeatBlock; indent: number }[] = [];
  const topRepeatStack: { block: NestedRepeatBlock; indent: number }[] = [];
  let skipRejectedSubRepeatIndent: number | null = null;
  let skipRejectedTopRepeatIndent: number | null = null;
  let currentStudy: StudyBlock | null = null;
  let currentTour: TourBlock | null = null;
  let inRenderBlock = false;
  let seenRenderBlock = false;
  let skipRejectedBlock = false;
  const allRepeatBlocks: NestedRepeatBlock[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const { text: uncommented, unterminatedCol } = stripCommentWithQuoteCheck(rawLines[i]);
    if (unterminatedCol !== undefined) {
      errors.push(`Line ${lineNo}, Col ${unterminatedCol}: Syntax error: unterminated string literal`);
      if (rawLines[i].trimEnd().endsWith(':')) {
        skipRejectedBlock = true;
      }
      continue;
    }
    const text = uncommented.trim();
    if (!text) continue;
    const indent = uncommented.length - uncommented.trimStart().length;

    if (skipRejectedBlock && indent > 0) continue;
    skipRejectedBlock = false;

    try {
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

      if (currentTour && indent > 0) {
        currentTour.bodyLines.push({ lineNo, indent, text });
        continue;
      }
      currentTour = null;

      if (currentPart && indent > 0) {
        currentPart.bodyLines.push({ lineNo, indent, text });
        continue;
      }
      currentPart = null;

      if (skipRejectedTopRepeatIndent !== null) {
        if (indent > skipRejectedTopRepeatIndent) continue;
        skipRejectedTopRepeatIndent = null;
      }
      while (topRepeatStack.length > 0 && indent <= topRepeatStack[topRepeatStack.length - 1].indent) {
        topRepeatStack.pop();
      }
      if (topRepeatStack.length > 0) {
        const activeTopRepeat = topRepeatStack[topRepeatStack.length - 1];
        if (/^repeat\b/i.test(text)) {
          if (topRepeatStack.length >= MAX_REPEAT_NESTING_DEPTH) {
            errors.push(`Line ${lineNo}: repeat nesting depth exceeds maximum limit of ${MAX_REPEAT_NESTING_DEPTH}`);
            skipRejectedTopRepeatIndent = indent;
            continue;
          }
          try {
            const hdr = parseRepeatHeader(text, lineNo);
            const childBlock: NestedRepeatBlock = { ...hdr, places: [], children: [] };
            activeTopRepeat.block.children!.push(childBlock);
            allRepeatBlocks.push(childBlock);
            topRepeatStack.push({ block: childBlock, indent });
          } catch (err) {
            errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
            skipRejectedTopRepeatIndent = indent;
          }
          continue;
        }
        const pl = parsePlaceLine(lineNo, text);
        if (pl) {
          if (pl.pattern) throw new Error('place pattern= cannot be nested inside a repeat block');
          activeTopRepeat.block.places.push(pl);
          activeTopRepeat.block.children!.push({ kind: 'place', ...pl });
        } else {
          errors.push(`Line ${lineNo}: Unrecognized statement "${text}" inside repeat block (expected place or repeat)`);
        }
        continue;
      }

      if (currentSubassembly && indent > 0) {
        if (skipRejectedSubRepeatIndent !== null && indent > skipRejectedSubRepeatIndent) {
          continue;
        }
        skipRejectedSubRepeatIndent = null;

        while (subRepeatStack.length > 0 && indent <= subRepeatStack[subRepeatStack.length - 1].indent) {
          subRepeatStack.pop();
        }
        if (subRepeatStack.length > 0) {
          const activeSubRepeat = subRepeatStack[subRepeatStack.length - 1];
          if (/^repeat\b/i.test(text)) {
            if (subRepeatStack.length >= MAX_REPEAT_NESTING_DEPTH) {
              errors.push(`Line ${lineNo}: repeat nesting depth exceeds maximum limit of ${MAX_REPEAT_NESTING_DEPTH}`);
              skipRejectedSubRepeatIndent = indent;
              continue;
            }
            try {
              const hdr = parseRepeatHeader(text, lineNo);
              const childBlock: NestedRepeatBlock = { ...hdr, places: [], children: [] };
              activeSubRepeat.block.children!.push(childBlock);
              allRepeatBlocks.push(childBlock);
              subRepeatStack.push({ block: childBlock, indent });
            } catch (err) {
              errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
              skipRejectedSubRepeatIndent = indent;
            }
            continue;
          }
          const pl = parsePlaceLine(lineNo, text);
          if (pl) {
            if (pl.pattern) throw new Error('place pattern= cannot be nested inside a repeat block');
            activeSubRepeat.block.places.push(pl);
            activeSubRepeat.block.children!.push({ kind: 'place', ...pl });
          } else {
            errors.push(
              `Line ${lineNo}: Unrecognized statement "${text}" inside repeat block in subassembly "${currentSubassembly.name}" (expected place or repeat)`,
            );
          }
          continue;
        }

        if (/^repeat\b/i.test(text)) {
          try {
            const hdr = parseRepeatHeader(text, lineNo);
            const block: NestedRepeatBlock = { ...hdr, places: [], children: [] };
            currentSubassembly.entries.push(block);
            allRepeatBlocks.push(block);
            subRepeatStack.push({ block, indent });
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
        if (/^anchor\b/i.test(text)) {
          currentSubassembly.anchors.push({ lineNo, indent, text });
          continue;
        }
        errors.push(`Line ${lineNo}: Unrecognized statement "${text}" inside subassembly "${currentSubassembly.name}" (expected place, repeat, mate, or anchor)`);
        continue;
      }
      currentSubassembly = null;
      subRepeatStack.length = 0;
      skipRejectedSubRepeatIndent = null;

      if (/^version\b/i.test(text)) {
        if (indent !== 0) {
          errors.push(`Line ${lineNo}: version header must be declared at top-level (indent 0)`);
        } else {
          specVersion = parseVersionHeaderLine(text, specVersion);
        }
        continue;
      }

      if (/^render\s*:$/i.test(text)) {
        if (seenRenderBlock) {
          errors.push(`Line ${lineNo}: Duplicate render: block (only one render: block is allowed per script)`);
          skipRejectedBlock = true;
          continue;
        }
        seenRenderBlock = true;
        inRenderBlock = true;
        continue;
      }

      if (/^study\b/i.test(text)) {
        const studyHdr = parseColonHeader(text, 'study', false);
        if (!studyHdr || !studyHdr.name) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid study header "${text}" (expected study <name>:)`}`);
          skipRejectedBlock = true;
          continue;
        }
        currentStudy = { name: studyHdr.name, lineNo, bodyLines: [] };
        studyBlocks.push(currentStudy);
        continue;
      }

      if (/^tour\b/i.test(text)) {
        const tourHdr = parseColonHeader(text, 'tour', true);
        if (!tourHdr) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid tour header "${text}" (expected tour: or tour <name>:)`}`);
          skipRejectedBlock = true;
          continue;
        }
        currentTour = { name: tourHdr.name ?? 'default', lineNo, bodyLines: [] };
        tourBlocks.push(currentTour);
        continue;
      }

      if (/^mate\s+/i.test(text)) {
        rawMateLines.push({ lineNo, text });
        continue;
      }

      if (/^repeat\b/i.test(text)) {
        try {
          const hdr = parseRepeatHeader(text, lineNo);
          const block: NestedRepeatBlock = { ...hdr, places: [], children: [] };
          placementEntries.push(block);
          allRepeatBlocks.push(block);
          topRepeatStack.push({ block, indent });
        } catch (err) {
          errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
          skipRejectedBlock = true;
        }
        continue;
      }

      if (/^subassembly\b/i.test(text)) {
        const subHead = parseCommandHead(text);
        if (subHead.verb !== 'subassembly' || subHead.id === undefined || !text.endsWith(':')) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid subassembly header "${text}" (expected subassembly <name> ...:)`}`);
          skipRejectedBlock = true;
          continue;
        }
        const name = subHead.id;
        const restRaw = subHead.afterId ?? '';
        if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
          const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
          errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
          skipRejectedBlock = true;
          continue;
        }
        const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
        assertAllowedKvKeys(kv, VALID_TEMPLATE_KEYS, 'subassembly');
        currentSubassembly = {
          name,
          lineNo,
          color: parseColor(kv.color),
          materialName: parseIdent(kv.material),
          atRaw: kv.at,
          rotRaw: kv.rot,
          entries: [],
          mates: [],
          anchors: [],
        };
        subassemblyTemplates.set(name, currentSubassembly);
        subassemblyOrder.push(currentSubassembly);
        continue;
      }

      if (/^part\b/i.test(text)) {
        const partHead = parseCommandHead(text);
        if (partHead.verb !== 'part' || partHead.id === undefined || !text.endsWith(':')) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid part header "${text}" (expected part <name> ...:)`}`);
          skipRejectedBlock = true;
          continue;
        }
        const name = partHead.id;
        const restRaw = partHead.afterId ?? '';
        if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
          const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
          errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
          skipRejectedBlock = true;
          continue;
        }
        const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
        assertAllowedKvKeys(kv, VALID_PART_KEYS, 'part');
        currentPart = {
          name,
          lineNo,
          color: parseColor(kv.color),
          materialName: parseIdent(kv.material),
          atRaw: kv.at,
          rotRaw: kv.rot,
          ...parsePartManufacturingMeta(kv),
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
    } catch (err) {
      errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      if (text.endsWith(':')) skipRejectedBlock = true;
    }
  }

  for (const rb of allRepeatBlocks) {
    if (collectPlacedPartNames([rb]).length === 0) {
      errors.push(`Line ${rb.lineNo}: repeat block requires at least one indented place statement`);
    }
  }

  return {
    ...(specVersion ? { specVersion } : {}),
    partTemplates,
    partOrder,
    subassemblyTemplates,
    subassemblyOrder,
    placementEntries,
    rawMateLines,
    studyBlocks,
    tourBlocks,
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
  readonly mirror?: MirrorPlane;
  readonly mirrorKeep?: boolean;
  readonly projectBase?: ScopeTransformFrame;
  readonly color?: string;
  readonly materialName?: string;
}

interface RawRepeatSeed {
  readonly place: PlaceStatement;
  readonly at: [number, number, number];
  readonly rot: [number, number, number];
  readonly indices: readonly number[];
}

export interface AssemblyInstantiateHooks extends PlaceOnResolutionHooks {
  readonly anchorsOut?: Map<string, BarocadAnchorSpec>;
  readonly ignoreMissingMaterials?: boolean;
  readonly validateSubassemblyAnchors?: boolean;
  readonly onPartPose?: (
    partName: string,
    instancePrefix: string,
    rot: readonly [number, number, number],
    at: readonly [number, number, number],
    mirror?: MirrorPlane,
  ) => void;
}

export function instantiateAssemblyAndRepeats(
  partitioned: PartitionedBarocadSource,
  env: Readonly<Record<string, number>>,
  materialsMap: ReadonlyMap<string, BarocadMaterialDef>,
  partsList: string[],
  errors: string[],
  emitScope: (lines: readonly SourceLine[], scope: GeometryScopeSpec) => void,
  instancesOut?: BarocadInstanceSpec[],
  maxTotalInstances: number = MAX_TOTAL_INSTANCES,
  hooks?: AssemblyInstantiateHooks,
): void {
  const {
    partTemplates,
    partOrder,
    subassemblyTemplates,
    subassemblyOrder,
    placementEntries,
    rawMateLines,
  } = partitioned;

  const seenErrors = new Set<string>(errors);
  const pushUniqueError = (msg: string): void => {
    if (!seenErrors.has(msg)) {
      seenErrors.add(msg);
      errors.push(msg);
    }
  };

  const instanceCap = maxTotalInstances;
  let totalExpandedInstances = 0;
  const chargeInstanceBudget = (lineNo: number, delta = 1): void => {
    totalExpandedInstances += delta;
    if (totalExpandedInstances > instanceCap) {
      throw new AssemblyBudgetError(
        `Line ${lineNo}: Assembly expansion exceeded maximum limit of ${instanceCap} placed instances`,
      );
    }
  };

  const resolveTemplateMaterial = (
    spec: { readonly name?: string; readonly color?: string; readonly materialName?: string },
    label: string,
  ): { color?: string; material?: BarocadMaterialDef } => {
    if (spec.materialName) {
      const mat = materialsMap.get(spec.materialName);
      if (!mat) {
        if (hooks?.ignoreMissingMaterials) return { color: spec.color };
        throw new Error(`Unknown material "${spec.materialName}" on ${label}`);
      }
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

  const resolvePlaceAt = (atRaw: string | undefined, subFrame?: SubPlaceAnchorFrame): [number, number, number] =>
    resolvePlaceAtPoint(atRaw, env, hooks?.anchorsOut, subFrame);

  const evalRepeatSeeds = (rb: NestedRepeatBlock, subFrame?: SubPlaceAnchorFrame): RawRepeatSeed[] => {
    const pointsList = rb.mode === 'points' ? resolveRepeatPoints3D(rb.kv.at ?? '', env) : null;
    let count: number;
    if (pointsList) {
      count = pointsList.length;
    } else {
      const countRaw = evalScalarExpr(rb.countRaw, env, 'repeat count');
      count = Math.round(countRaw);
      if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 1 || count > 512) {
        throw new Error(`repeat requires integer count between 1 and 512, got "${rb.countRaw}" (${countRaw})`);
      }
    }
    let axis: 'x' | 'y' | 'z' = 'z', span = 360, start = 0;
    let center: [number, number, number] = [0, 0, 0], step: [number, number, number] = [0, 0, 0];
    if (rb.mode === 'circular') {
      if (rb.kv.axis !== undefined) {
        const a = rb.kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (a !== 'x' && a !== 'y' && a !== 'z') throw new Error(`Invalid repeat circular axis "${rb.kv.axis}" (expected x | y | z)`);
        axis = a;
      }
      const spanRaw = rb.kv.span ?? rb.kv.angle;
      if (spanRaw !== undefined) {
        span = evalAngleExpr(spanRaw, env, 'repeat circular span');
        if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) throw new Error('repeat circular span must be non-zero and in [-360, 360]');
      }
      if (rb.kv.start !== undefined) {
        start = evalAngleExpr(rb.kv.start, env, 'repeat circular start');
        if (!Number.isFinite(start)) throw new Error(`Invalid repeat circular start "${rb.kv.start}"`);
      }
      center = parseVec3(rb.kv.center, env, [0, 0, 0], 'length', 'repeat circular center');
    } else if (rb.mode === 'linear') {
      step = parseVec3(rb.kv.step, env, [0, 0, 0], 'length', 'repeat linear step');
      if (!(Math.hypot(step[0], step[1], step[2]) > 1e-6)) {
        throw new Error('repeat linear requires non-zero step=[dx,dy,dz]');
      }
    }

    const isFullTurn = Math.abs(Math.abs(span) - 360) <= 1e-6;
    const stepDeg = span / (isFullTurn ? count : Math.max(1, count - 1));

    const children: NestedPlacementEntry[] =
      rb.children && rb.children.length > 0
        ? rb.children
        : rb.places.map((p) => ({ kind: 'place' as const, ...p }));

    const childSeeds: RawRepeatSeed[] = [];
    for (const child of children) {
      if (child.kind === 'place') {
        childSeeds.push({
          place: child,
          at: resolvePlaceAt(child.atRaw, subFrame),
          rot: parseAngleVec3(child.rotRaw, env, [0, 0, 0], 'place rot'),
          indices: [],
        });
      } else {
        childSeeds.push(...evalRepeatSeeds(child, subFrame));
      }
    }

    if (childSeeds.length * count > instanceCap) {
      throw new AssemblyBudgetError(
        `Line ${rb.lineNo}: Assembly expansion exceeded maximum limit of ${instanceCap} placed instances`,
      );
    }

    const out: RawRepeatSeed[] = [];
    // Group by leaf PlaceStatement so depth-1 multi-place blocks stay grouped per place,
    // while nested repeats emit natural outer-major lexicographic order (1_1, 1_2, ..., 2_1, ...).
    const groupsByPlace = new Map<PlaceStatement, RawRepeatSeed[]>();
    for (const seed of childSeeds) {
      let grp = groupsByPlace.get(seed.place);
      if (!grp) {
        grp = [];
        groupsByPlace.set(seed.place, grp);
      }
      grp.push(seed);
    }
    for (const grp of groupsByPlace.values()) {
      for (let i = 0; i < count; i++) {
        for (const seed of grp) {
          const seedRotMat = eulerXYZToMat3(seed.rot);
          let instAt: [number, number, number];
          let instRot: [number, number, number];
          if (rb.mode === 'points' && pointsList) {
            const pt = pointsList[i];
            instAt = [seed.at[0] + pt[0], seed.at[1] + pt[1], seed.at[2] + pt[2]];
            instRot = [seed.rot[0], seed.rot[1], seed.rot[2]];
          } else if (rb.mode === 'circular') {
            const theta = start + i * stepDeg;
            const axisRotDeg: [number, number, number] =
              axis === 'x' ? [theta, 0, 0] : axis === 'y' ? [0, theta, 0] : [0, 0, theta];
            const axisMat = eulerXYZToMat3(axisRotDeg);
            const relAt: [number, number, number] = [
              seed.at[0] - center[0],
              seed.at[1] - center[1],
              seed.at[2] - center[2],
            ];
            const rotRel = mulMat3Vec3(axisMat, relAt);
            instAt = [center[0] + rotRel[0], center[1] + rotRel[1], center[2] + rotRel[2]];
            instRot = mat3ToEulerXYZ(mulMat3(axisMat, seedRotMat));
          } else {
            instAt = [seed.at[0] + i * step[0], seed.at[1] + i * step[1], seed.at[2] + i * step[2]];
            instRot = [seed.rot[0], seed.rot[1], seed.rot[2]];
          }
          out.push({
            place: seed.place,
            at: instAt,
            rot: instRot,
            indices: [i, ...seed.indices],
          });
        }
      }
    }
    return out;
  };

  const unrollRepeatBlock = (
    rb: NestedRepeatBlock,
    unaliasedCounts: Map<string, number>,
    usedInstanceIds: Set<string>,
    subFrame?: SubPlaceAnchorFrame,
  ): UnrolledPlacement[] => {
    const seeds = evalRepeatSeeds(rb, subFrame);
    const out: UnrolledPlacement[] = [];
    const perPlaceOffset = new Map<PlaceStatement, number>();
    const perPlaceCount = new Map<PlaceStatement, number>();
    for (const s of seeds) {
      perPlaceCount.set(s.place, (perPlaceCount.get(s.place) ?? 0) + 1);
    }
    for (const [pl, totalForPlace] of perPlaceCount) {
      if (!pl.alias) {
        const baseOffset = unaliasedCounts.get(pl.partName) ?? 0;
        perPlaceOffset.set(pl, baseOffset);
        unaliasedCounts.set(pl.partName, baseOffset + totalForPlace);
      }
    }

    const firstPoseByPlace = new Map<PlaceStatement, ScopeTransformFrame>();
    for (const s of seeds) {
      const pl = s.place;
      const baseName = pl.alias ?? pl.partName;
      let instanceId: string;
      if (s.indices.length <= 1) {
        const baseOffset = pl.alias ? 0 : (perPlaceOffset.get(pl) ?? 0);
        const idx = s.indices[0] ?? 0;
        instanceId = `${baseName}_${baseOffset + idx + 1}`;
      } else {
        const baseOffset = pl.alias ? 0 : (perPlaceOffset.get(pl) ?? 0);
        const suffix = s.indices.map((k, pos) => (pos === 0 ? baseOffset + k + 1 : k + 1)).join('_');
        instanceId = `${baseName}_${suffix}`;
      }
      const pushUnrolled = (id: string, at: [number, number, number], rot: [number, number, number], mirror?: MirrorPlane): void => {
        if (usedInstanceIds.has(id)) throw new Error(`Duplicate placement instance ID "${id}"`);
        usedInstanceIds.add(id);
        const projectBase = firstPoseByPlace.get(pl);
        if (!projectBase) firstPoseByPlace.set(pl, { instanceAt: at, instanceRot: rot, ...(mirror ? { instanceMirror: mirror } : {}) });
        out.push({ lineNo: pl.lineNo, partName: pl.partName, instanceId: id, at, rot, ...(mirror ? { mirror } : {}), ...(projectBase ? { projectBase } : {}), color: pl.color, materialName: pl.materialName });
      };
      if (!pl.mirror) {
        pushUnrolled(instanceId, s.at, s.rot);
      } else if (pl.mirrorKeep === false) {
        pushUnrolled(instanceId, reflectVec3(s.at, pl.mirror), reflectEulerXYZ(s.rot, pl.mirror), pl.mirror);
      } else {
        pushUnrolled(instanceId, s.at, s.rot);
        pushUnrolled(`${instanceId}_mirror`, reflectVec3(s.at, pl.mirror), reflectEulerXYZ(s.rot, pl.mirror), pl.mirror);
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
    refLineNo: number,
    isPlaced = false,
    parentMirror?: MirrorPlane,
    projectBase?: ScopeTransformFrame,
  ): void => {
    const partTpl = partTemplates.get(targetName);
    if (partTpl) {
      chargeInstanceBudget(refLineNo, 1);
      const tplAt = parseVec3(partTpl.atRaw, env, [0, 0, 0], 'length', 'part at');
      const tplRot = parseAngleVec3(partTpl.rotRaw, env, [0, 0, 0], 'part rot');
      const composed = composeReflectedAffine(parentRot, parentAt, parentMirror, tplRot, tplAt, undefined);
      const projectFrame = composeScopeProjectFrame(projectBase, tplRot, tplAt);
      const tplLook = resolveTemplateMaterial(partTpl, `part "${partTpl.name}"`);
      const finalLook = mergeAppearance(overrideLook, tplLook);
      partsList.push(instancePrefix);
      const hasBomMeta = Boolean(partTpl.process || partTpl.finishSpec || partTpl.tol);
      if ((isPlaced || hasBomMeta) && instancesOut) {
        instancesOut.push({
          templateName: targetName,
          instanceName: instancePrefix,
          at: composed.at,
          rot: composed.rot,
          ...(composed.mirror ? { mirrored: composed.mirror } : {}),
          ...(partTpl.process ? { process: partTpl.process } : {}),
          ...(partTpl.finishSpec ? { finishSpec: partTpl.finishSpec } : {}),
          ...(partTpl.tol ? { tol: partTpl.tol } : {}),
          bodyIds: [],
        });
      }
      hooks?.onPartPose?.(targetName, instancePrefix, composed.rot, composed.at, composed.mirror);
      emitScope(partTpl.bodyLines, {
        prefix: instancePrefix,
        isPartScope: true,
        defaultColor: finalLook.color,
        defaultMaterial: finalLook.material,
        instanceAt: composed.at,
        instanceRot: composed.rot,
        ...(composed.mirror ? { instanceMirror: composed.mirror } : {}),
        ...(projectFrame ? { projectFrame } : {}),
      });
      return;
    }

    const subTpl = subassemblyTemplates.get(targetName);
    if (subTpl) {
      if (callStack.includes(targetName)) {
        const cycle = [...callStack, targetName].join(' -> ');
        throw new Error(`Cyclic subassembly reference detected: ${cycle}`);
      }
      if (callStack.length + 1 > MAX_SUBASSEMBLY_DEPTH) {
        throw new AssemblyBudgetError(
          `Line ${refLineNo}: Subassembly nesting depth exceeded maximum limit of ${MAX_SUBASSEMBLY_DEPTH}`,
        );
      }
      chargeInstanceBudget(refLineNo, 1);
      const subAt = parseVec3(subTpl.atRaw, env, [0, 0, 0], 'length', 'subassembly at');
      const subRot = parseAngleVec3(subTpl.rotRaw, env, [0, 0, 0], 'subassembly rot');
      const composedSub = composeReflectedAffine(parentRot, parentAt, parentMirror, subRot, subAt, undefined);
      const composedSubProj = composeScopeProjectFrame(projectBase, subRot, subAt);
      const subLook = resolveTemplateMaterial(subTpl, `subassembly "${subTpl.name}"`);
      const inheritedLook = mergeAppearance(overrideLook, subLook);
      partsList.push(instancePrefix);
      if (subTpl.anchors.length > 0 && hooks?.anchorsOut) {
        const localSubAnchors = new Map<string, BarocadAnchorSpec>();
        for (const al of subTpl.anchors) {
          try {
            const { name, def } = parseAnchorLine(al.text, env, localSubAnchors);
            localSubAnchors.set(name, def);
            hooks.anchorsOut.set(
              `${instancePrefix}.${name}`,
              transformAnchor(def, composedSub.rot, composedSub.at, composedSub.mirror),
            );
          } catch (err) {
            if (hooks.validateSubassemblyAnchors) {
              pushUniqueError(`Line ${al.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        }
      }
      if (isPlaced && instancesOut) {
        instancesOut.push({
          templateName: targetName,
          instanceName: instancePrefix,
          at: composedSub.at,
          rot: composedSub.rot,
          ...(composedSub.mirror ? { mirrored: composedSub.mirror } : {}),
          bodyIds: [],
        });
      }

      const unaliasedTotals = new Map<string, number>();
      for (const entry of subTpl.entries) {
        if (entry.kind === 'place' && !entry.alias) {
          const add = entry.pattern || (entry.mirror && entry.mirrorKeep !== false) ? 2 : 1;
          unaliasedTotals.set(entry.partName, (unaliasedTotals.get(entry.partName) ?? 0) + add);
        } else if (entry.kind === 'repeat') {
          for (const pl of collectPlacedPartNames([entry])) {
            if (!pl.alias) {
              unaliasedTotals.set(pl.partName, (unaliasedTotals.get(pl.partName) ?? 0) + 2);
            }
          }
        }
      }
      const unaliasedSeen = new Map<string, number>();
      const subUsedIds = new Set<string>();
      const subPlacedTargets = new Map<string, string>();
      const nextStack = [...callStack, targetName];

      const subFrame: SubPlaceAnchorFrame = { prefix: instancePrefix, rot: composedSub.rot, at: composedSub.at, ...(composedSub.mirror ? { mirror: composedSub.mirror } : {}) };
      for (const entry of subTpl.entries) {
        if (entry.kind === 'place') {
          const plRot = parseAngleVec3(entry.rotRaw, env, [0, 0, 0], 'place rot');
          const plAt = resolvePlaceOnAt(entry, resolvePlaceAt(entry.atRaw, subFrame), plRot, env, subPlacedTargets, hooks, instancePrefix, composedSub.at);
          const subEntry = !entry.alias && !entry.pattern && !entry.mirror && (unaliasedTotals.get(entry.partName) ?? 1) === 1
            ? { ...entry, alias: entry.partName }
            : entry;
          const expanded = expandPlaceStatement(subEntry, plAt, plRot, env, unaliasedSeen, subUsedIds, instanceCap);
          for (const ep of expanded) {
            const childAffine = composeReflectedAffine(composedSub.rot, composedSub.at, composedSub.mirror, ep.rot, ep.at, ep.mirror);
            const plLook = resolveTemplateMaterial(ep, `place "${ep.partName}"`);
            const childLook = mergeAppearance(plLook, inheritedLook);
            const childPrefix = `${instancePrefix}.${ep.instanceId}`;
            instantiateTarget(ep.partName, childPrefix, childAffine.rot, childAffine.at, childLook, nextStack, ep.lineNo, true, childAffine.mirror, resolveChildProjectFrame(composedSubProj, composedSub, ep));
            subPlacedTargets.set(ep.instanceId, childPrefix);
            subPlacedTargets.set(ep.partName, childPrefix);
          }
        } else {
          const unrolled = unrollRepeatBlock(entry as NestedRepeatBlock, unaliasedSeen, subUsedIds, subFrame);
          for (const up of unrolled) {
            const childAffine = composeReflectedAffine(composedSub.rot, composedSub.at, composedSub.mirror, up.rot, up.at, up.mirror);
            const plLook = resolveTemplateMaterial(up, `place "${up.partName}"`);
            const childLook = mergeAppearance(plLook, inheritedLook);
            instantiateTarget(up.partName, `${instancePrefix}.${up.instanceId}`, childAffine.rot, childAffine.at, childLook, nextStack, up.lineNo, true, childAffine.mirror, resolveChildProjectFrame(composedSubProj, composedSub, up));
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

  try {
    for (const part of partOrder) {
      if (placedNames.has(part.name)) continue;
      try {
        instantiateTarget(part.name, part.name, [0, 0, 0], [0, 0, 0], {}, [], part.lineNo);
      } catch (err) {
        if (err instanceof AssemblyBudgetError) throw err;
        pushUniqueError(`Line ${part.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    for (const sub of subassemblyOrder) {
      if (placedNames.has(sub.name)) continue;
      try {
        instantiateTarget(sub.name, sub.name, [0, 0, 0], [0, 0, 0], {}, [], sub.lineNo);
      } catch (err) {
        if (err instanceof AssemblyBudgetError) throw err;
        pushUniqueError(`Line ${sub.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const placeCounts = new Map<string, number>();
    const topUsedIds = new Set<string>(partsList);
    const topPlacedTargets = new Map<string, string>();
    for (const entry of placementEntries) {
      if (entry.kind === 'place') {
        try {
          const plRot = parseAngleVec3(entry.rotRaw, env, [0, 0, 0], 'place rot');
          const plAt = resolvePlaceOnAt(entry, resolvePlaceAt(entry.atRaw), plRot, env, topPlacedTargets, hooks);
          const expanded = expandPlaceStatement(entry, plAt, plRot, env, placeCounts, topUsedIds, instanceCap);
          for (const ep of expanded) {
            try {
              const plLook = resolveTemplateMaterial(ep, `place "${ep.partName}"`);
              instantiateTarget(ep.partName, ep.instanceId, ep.rot, ep.at, plLook, [], ep.lineNo, true, ep.mirror, ep.projectBase);
              topPlacedTargets.set(ep.instanceId, ep.instanceId);
              topPlacedTargets.set(ep.partName, ep.instanceId);
            } catch (err) {
              if (err instanceof AssemblyBudgetError) throw err;
              pushUniqueError(`Line ${ep.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        } catch (err) {
          if (err instanceof AssemblyBudgetError) throw err;
          pushUniqueError(`Line ${entry.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        try {
          const unrolled = unrollRepeatBlock(entry as NestedRepeatBlock, placeCounts, topUsedIds);
          for (const up of unrolled) {
            try {
              const plLook = resolveTemplateMaterial(up, `place "${up.partName}"`);
              instantiateTarget(up.partName, up.instanceId, up.rot, up.at, plLook, [], up.lineNo, true, up.mirror, up.projectBase);
            } catch (err) {
              if (err instanceof AssemblyBudgetError) throw err;
              pushUniqueError(`Line ${up.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        } catch (err) {
          if (err instanceof AssemblyBudgetError) throw err;
          pushUniqueError(`Line ${entry.lineNo}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    if (err instanceof AssemblyBudgetError) {
      pushUniqueError(err.message);
      return;
    }
    throw err;
  }
}
