import { parseCommandHead, parseHyphenatedIdHead } from './astDispatch.js';
import { collectPlacedPartNames, type NestedPlacementEntry, type NestedRepeatBlock } from './parseHelpers.js';
import type {
  PartTemplate,
  PlaceStatement,
  PlacementEntry,
  ScopedMateLine,
  SourceLine,
  SubassemblyTemplate,
} from './types.js';

export const FORBIDDEN_VARIANT_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export const VARIANT_BODY_DECL_VERBS: ReadonlySet<string> = new Set([
  'box', 'cylinder', 'sphere', 'cone', 'torus', 'wedge', 'prism', 'capsule', 'tube', 'plate', 'beam',
  'dome', 'pipe', 'flex_pipe', 'strut', 'arc_collar', 'bellows', 'scale_ticks', 'helix',
  'extrude', 'revolve', 'sweep', 'loft', 'thin_extrude', 'rail_revolve', 'cylindrical_wrap',
  'mirror', 'pattern', 'gear', 'internal_gear', 'rack', 'bevel_gear', 'worm', 'worm_wheel',
  'bearing', 'shaft', 'bolt', 'nut', 'washer', 'spring', 'oring', 'oring_gland', 'cam',
  'hex_fitting', 'elbow_fitting', 'rubber_foot', 'toggle_switch', 'control_knob',
  'annulus', 'clamp_ring', 'panel_socket', 'sprocket', 'pulley', 'belt', 'coupling', 'keyway',
  'clevis_fork', 'rod_end', 'bellcrank', 'turnbuckle', 'pipe_flange', 'lobed_knob',
  'ratchet_wheel', 'geneva_wheel', 'handwheel', 'eye_bolt', 'shaft_collar', 't_slot_nut',
  'pillow_block', 'wing_nut', 'retaining_ring', 'pin', 'hollow_fill', 'connector_body',
  'sheet', 'sheet_lofted_flange', 'frame', 'tslot', 'gusset', 'end_cap',
  'frame_base_plate', 'frame_corner_bracket', 'weld_bead', 'frame_clamp', 'frame_lug', 'frame_splice',
  'subd_box', 'subd_cylinder', 'subd_sphere', 'subd_torus', 'subd_tube', 'subd_cage',
  'boundary_fill', 'ruled_surface', 'flange', 'profile', 'import',
]);

const VARIANT_BODY_MODIFIER_VERBS: ReadonlySet<string> = new Set([
  'fillet', 'chamfer', 'shell', 'hole', 'draft', 'thread',
  'rib', 'boss', 'snap_fit', 'lip_groove', 'vent',
  'cable_grommet', 'connector_opening', 'panel_cutout', 'keyhole_slot',
  'captive_nut_slot', 'living_hinge', 'crush_rib', 'dogbone',
  'emboss', 'engrave', 'transform', 'move', 'scale',
  'paint_face', 'offset_face', 'delete_face', 'face_dome', 'face_fillet', 'full_round',
  'transform_face', 'face_knurl', 'face_thread', 'surface_emboss', 'split_face', 'split_line',
  'defeature', 'sheet_convert', 'hem', 'louver', 'corner_relief',
  'sheet_jog', 'sheet_dimple', 'sheet_bead', 'sheet_gusset', 'sheet_extruded_hole',
  'sheet_knockout', 'sheet_lance_tab', 'sheet_bridge_lance', 'sheet_perforate', 'sheet_path_flange',
]);

const MATERIAL_KV_REPLACE_RE = /(\bmaterial\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s:]+)/i;

export function matchVariantBodyDecl(text: string): string | null {
  const head = parseCommandHead(text);
  if (VARIANT_BODY_DECL_VERBS.has(head.verb) && head.rest) {
    const bodyName = parseHyphenatedIdHead(head.rest);
    if (bodyName) return bodyName.name;
  }
  return null;
}

export function applyMaterialOverrideToLine(text: string, materialName: string, isPartHeader: boolean): string {
  if (MATERIAL_KV_REPLACE_RE.test(text)) {
    return text.replace(MATERIAL_KV_REPLACE_RE, `$1${materialName}`);
  }
  if (isPartHeader && text.endsWith(':')) {
    return `${text.slice(0, -1).trimEnd()} material=${materialName}:`;
  }
  return `${text} material=${materialName}`;
}

function getPartBaseIndent(lines: readonly SourceLine[]): number {
  let min = Infinity;
  for (const l of lines) {
    if (l.indent < min) min = l.indent;
  }
  return min;
}

function partDeclaresBody(part: PartTemplate, bodyId: string): boolean {
  const baseIndent = getPartBaseIndent(part.bodyLines);
  for (const line of part.bodyLines) {
    if (line.indent !== baseIndent) continue;
    if (matchVariantBodyDecl(line.text) === bodyId) return true;
  }
  return false;
}

function isModifierTargetingBody(text: string, bodyId: string): boolean {
  const head = parseCommandHead(text);
  if (!VARIANT_BODY_MODIFIER_VERBS.has(head.verb) || !head.rest) return false;
  const target = parseHyphenatedIdHead(head.rest);
  if (!target || target.name !== bodyId) return false;
  const asMatch = /\bas(?:\s+|=)([A-Za-z_][A-Za-z0-9_-]*)\b/i.exec(target.rest);
  if (asMatch && asMatch[1] !== bodyId) return false;
  return true;
}

function applyPartBodyDirective(
  part: PartTemplate,
  bodyId: string,
  mode: { readonly kind: 'suppress' } | { readonly kind: 'material'; readonly materialName: string },
): boolean {
  const baseIndent = getPartBaseIndent(part.bodyLines);
  let matched = false;
  if (mode.kind === 'suppress') {
    const nextLines: SourceLine[] = [];
    for (const line of part.bodyLines) {
      if (line.indent === baseIndent) {
        if (matchVariantBodyDecl(line.text) === bodyId) {
          matched = true;
          continue;
        }
        if (matched && isModifierTargetingBody(line.text, bodyId)) {
          continue;
        }
      }
      nextLines.push(line);
    }
    if (matched) {
      part.bodyLines.splice(0, part.bodyLines.length, ...nextLines);
    }
    return matched;
  }
  for (let i = 0; i < part.bodyLines.length; i++) {
    const line = part.bodyLines[i];
    if (line.indent !== baseIndent) continue;
    if (matchVariantBodyDecl(line.text) === bodyId) {
      part.bodyLines[i] = {
        ...line,
        text: applyMaterialOverrideToLine(line.text, mode.materialName, false),
      };
      matched = true;
    }
  }
  return matched;
}

function collectPlacedPrefixesForPart(
  entries: readonly PlacementEntry[],
  partName: string,
  subassemblyTemplates: ReadonlyMap<string, SubassemblyTemplate>,
  prefix: string,
  out: Set<string>,
  depth = 0,
): void {
  if (depth > 8) return;
  for (const pl of collectPlacedPartNames(entries)) {
    const instId = pl.alias ?? pl.partName;
    const full = prefix ? `${prefix}.${instId}` : instId;
    if (pl.partName === partName) {
      out.add(full);
    } else {
      const sub = subassemblyTemplates.get(pl.partName);
      if (sub) collectPlacedPrefixesForPart(sub.entries, partName, subassemblyTemplates, full, out, depth + 1);
    }
  }
}

function applyDottedPartBodyDirective(
  pathId: string,
  mode: { readonly kind: 'suppress' } | { readonly kind: 'material'; readonly materialName: string },
  variantName: string,
  partitioned: PartitionedVariantTargets,
  cloneSeq: { count: number },
  subSuppressedAliases: Map<string, Map<string, string>>,
  topSuppressedAliases: Map<string, string>,
): boolean {
  const segments = pathId.split('.');
  if (segments.length < 2 || segments.some((s) => FORBIDDEN_VARIANT_NAMES.has(s))) return false;
  const leafBodyId = segments[segments.length - 1];

  // Case A: `<partName>.<bodyId>` targeting a part template directly.
  if (segments.length === 2) {
    const directPart = partitioned.partTemplates.get(segments[0]);
    if (directPart && partDeclaresBody(directPart, leafBodyId)) {
      const applied = applyPartBodyDirective(directPart, leafBodyId, mode);
      if (applied && mode.kind === 'suppress') {
        topSuppressedAliases.set(pathId, pathId);
        const prefixes = new Set<string>();
        collectPlacedPrefixesForPart(partitioned.placementEntries, directPart.name, partitioned.subassemblyTemplates, '', prefixes);
        for (const pfx of prefixes) topSuppressedAliases.set(`${pfx}.${leafBodyId}`, pathId);
      }
      return applied;
    }
  }

  // Case B: `<instAlias>.<bodyId>` or `<sub1>...<instAlias>.<bodyId>` targeting a placed part instance.
  let currentEntries: PlacementEntry[] = partitioned.placementEntries;
  let currentSubName: string | undefined;
  for (let d = 0; d < segments.length - 2; d++) {
    const seg = segments[d];
    let nextSub: SubassemblyTemplate | undefined;
    const found = findAndUpdatePlaceInEntries(currentEntries, seg, (pl) => {
      const subTpl = partitioned.subassemblyTemplates.get(pl.partName);
      if (!subTpl) return pl;
      if (countTemplateReferencesInPartitioned(partitioned, subTpl.name) > 1) {
        const clonedName = `__variant_${variantName}_${++cloneSeq.count}_${subTpl.name}`;
        const clonedSub: SubassemblyTemplate = {
          ...subTpl,
          name: clonedName,
          entries: cloneEntriesDeep(subTpl.entries),
          mates: [...subTpl.mates],
          anchors: [...subTpl.anchors],
        };
        partitioned.subassemblyTemplates.set(clonedName, clonedSub);
        partitioned.subassemblyOrder.push(clonedSub);
        const existingMap = subSuppressedAliases.get(subTpl.name);
        if (existingMap) subSuppressedAliases.set(clonedName, new Map(existingMap));
        nextSub = clonedSub;
        return { ...pl, partName: clonedName };
      }
      nextSub = subTpl;
      return pl;
    });
    if (!found.matched || !nextSub) return false;
    currentSubName = nextSub.name;
    currentEntries = nextSub.entries;
  }

  const targetInstSeg = segments[segments.length - 2];
  let targetPart: PartTemplate | undefined;
  const foundInst = findAndUpdatePlaceInEntries(currentEntries, targetInstSeg, (pl) => {
    const partTpl = partitioned.partTemplates.get(pl.partName);
    if (!partTpl || !partDeclaresBody(partTpl, leafBodyId)) return pl;
    if (countTemplateReferencesInPartitioned(partitioned, partTpl.name) > 1) {
      const clonedName = `__variant_${variantName}_${++cloneSeq.count}_${partTpl.name}`;
      const clonedPart: PartTemplate = {
        ...partTpl,
        name: clonedName,
        bodyLines: partTpl.bodyLines.map((l) => ({ ...l })),
      };
      partitioned.partTemplates.set(clonedName, clonedPart);
      partitioned.partOrder.push(clonedPart);
      targetPart = clonedPart;
      return { ...pl, partName: clonedName };
    }
    targetPart = partTpl;
    return pl;
  });
  if (!foundInst.matched || !targetPart) return false;
  const applied = applyPartBodyDirective(targetPart, leafBodyId, mode);
  if (applied && mode.kind === 'suppress') {
    if (currentSubName) {
      let map = subSuppressedAliases.get(currentSubName);
      if (!map) {
        map = new Map();
        subSuppressedAliases.set(currentSubName, map);
      }
      map.set(`${targetInstSeg}.${leafBodyId}`, pathId);
    } else {
      topSuppressedAliases.set(pathId, pathId);
    }
  }
  return applied;
}

export interface PartitionedVariantTargets {
  readonly partTemplates: Map<string, PartTemplate>;
  readonly partOrder: PartTemplate[];
  readonly subassemblyTemplates: Map<string, SubassemblyTemplate>;
  readonly subassemblyOrder: SubassemblyTemplate[];
  readonly placementEntries: PlacementEntry[];
  readonly rawMateLines: ScopedMateLine[];
}

export interface VariantParamOverride {
  readonly lineNo: number;
  readonly paramName: string;
  readonly exprStr: string;
  readonly rawText: string;
}

export interface VariantSuppressDirective {
  readonly lineNo: number;
  readonly targetId: string;
  readonly rawText: string;
}

export interface VariantMaterialOverride {
  readonly lineNo: number;
  readonly targetId: string;
  readonly materialName: string;
  readonly rawText: string;
}

export interface VariantBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly overrides: Map<string, VariantParamOverride>;
  readonly suppresses: Map<string, VariantSuppressDirective>;
  readonly materialOverrides: Map<string, VariantMaterialOverride>;
}

function collectEntryTemplateRefs(entries: readonly PlacementEntry[], out: Set<string>): void {
  for (const pl of collectPlacedPartNames(entries)) {
    out.add(pl.partName);
  }
}

function countTemplateReferencesInPartitioned(
  partitioned: PartitionedVariantTargets,
  templateName: string,
): number {
  let count = 0;
  for (const pl of collectPlacedPartNames(partitioned.placementEntries)) {
    if (pl.partName === templateName) count++;
  }
  for (const sub of partitioned.subassemblyOrder) {
    for (const pl of collectPlacedPartNames(sub.entries)) {
      if (pl.partName === templateName) count++;
    }
  }
  return count;
}

function transformSinglePlaceForVariant(
  pl: PlaceStatement,
  variant: VariantBlock,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  scopeSuppressedAliases: Map<string, string>,
): PlaceStatement | null {
  const instanceId = pl.alias ?? pl.partName;
  const suppressedByAlias = variant.suppresses.has(instanceId);
  const suppressedByTemplate = variant.suppresses.has(pl.partName);
  if (suppressedByAlias || suppressedByTemplate) {
    if (suppressedByAlias) {
      matchedSuppresses.add(instanceId);
      scopeSuppressedAliases.set(instanceId, instanceId);
    }
    if (suppressedByTemplate) {
      matchedSuppresses.add(pl.partName);
      scopeSuppressedAliases.set(instanceId, pl.partName);
      scopeSuppressedAliases.set(pl.partName, pl.partName);
    }
    return null;
  }
  const instMatOverride = variant.materialOverrides.get(instanceId);
  if (instMatOverride) {
    matchedMaterialOverrides.add(instanceId);
    return { ...pl, materialName: instMatOverride.materialName };
  }
  return pl;
}

function rebuildNestedRepeatWithChildren(
  rb: NestedRepeatBlock,
  children: NestedPlacementEntry[],
): NestedRepeatBlock | null {
  const probe: NestedRepeatBlock = { ...rb, places: [], children };
  const nextPlaces = collectPlacedPartNames([probe]);
  if (nextPlaces.length === 0) return null;
  return { ...rb, places: [...nextPlaces], children };
}

function transformRepeatBlockForVariant(
  rb: NestedRepeatBlock,
  variant: VariantBlock,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  scopeSuppressedAliases: Map<string, string>,
): NestedRepeatBlock | null {
  const srcChildren: NestedPlacementEntry[] =
    rb.children && rb.children.length > 0
      ? rb.children
      : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
  const nextChildren: NestedPlacementEntry[] = [];
  for (const child of srcChildren) {
    if (child.kind === 'place') {
      const nextPl = transformSinglePlaceForVariant(
        child,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextPl) nextChildren.push({ kind: 'place', ...nextPl });
    } else {
      const nextRb = transformRepeatBlockForVariant(
        child,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextRb) nextChildren.push(nextRb);
    }
  }
  return rebuildNestedRepeatWithChildren(rb, nextChildren);
}

function transformPlacementEntriesForVariant(
  entries: readonly PlacementEntry[],
  variant: VariantBlock,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  scopeSuppressedAliases: Map<string, string>,
): PlacementEntry[] {
  const kept: PlacementEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') {
      const nextPl = transformSinglePlaceForVariant(
        entry,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextPl) kept.push({ kind: 'place', ...nextPl });
    } else {
      const nextRb = transformRepeatBlockForVariant(
        entry as NestedRepeatBlock,
        variant,
        matchedSuppresses,
        matchedMaterialOverrides,
        scopeSuppressedAliases,
      );
      if (nextRb) kept.push(nextRb);
    }
  }
  return kept;
}

function pruneEntriesReferencingMissingTemplates(
  entries: readonly PlacementEntry[],
  partTemplates: ReadonlyMap<string, PartTemplate>,
  subassemblyTemplates: ReadonlyMap<string, SubassemblyTemplate>,
  deletedTemplateCauses: ReadonlyMap<string, string>,
  scopeSuppressedAliases: Map<string, string>,
): { readonly entries: PlacementEntry[]; readonly changed: boolean } {
  let changed = false;
  const kept: PlacementEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') {
      const exists = partTemplates.has(entry.partName) || subassemblyTemplates.has(entry.partName);
      if (!exists) {
        changed = true;
        const cause = deletedTemplateCauses.get(entry.partName) ?? entry.partName;
        const instId = entry.alias ?? entry.partName;
        scopeSuppressedAliases.set(instId, cause);
        scopeSuppressedAliases.set(entry.partName, cause);
        continue;
      }
      kept.push(entry);
    } else {
      const rb = entry as NestedRepeatBlock;
      const srcChildren: NestedPlacementEntry[] =
        rb.children && rb.children.length > 0
          ? rb.children
          : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
      const subRes = pruneEntriesReferencingMissingTemplates(
        srcChildren as unknown as PlacementEntry[],
        partTemplates,
        subassemblyTemplates,
        deletedTemplateCauses,
        scopeSuppressedAliases,
      );
      if (subRes.changed) changed = true;
      const nextChildren = subRes.entries as unknown as NestedPlacementEntry[];
      const rebuilt = rebuildNestedRepeatWithChildren(rb, nextChildren);
      if (!rebuilt) {
        changed = true;
        continue;
      }
      kept.push(subRes.changed ? rebuilt : rb);
    }
  }
  return { entries: kept, changed };
}

function cloneEntriesDeep(entries: readonly PlacementEntry[]): PlacementEntry[] {
  return entries.map((e) => {
    if (e.kind === 'place') return { ...e };
    const rb = e as NestedRepeatBlock;
    const srcChildren: NestedPlacementEntry[] =
      rb.children && rb.children.length > 0
        ? rb.children
        : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
    const clonedChildren = cloneEntriesDeep(srcChildren as unknown as PlacementEntry[]) as unknown as NestedPlacementEntry[];
    return rebuildNestedRepeatWithChildren(rb, clonedChildren) ?? { ...rb, places: [] };
  });
}

function findAndUpdatePlaceInEntries(
  entries: PlacementEntry[],
  targetInstanceId: string,
  updater: (pl: PlaceStatement) => PlaceStatement | null,
): { matched: boolean; matchedPlace?: PlaceStatement } {
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind === 'place') {
      const instId = entry.alias ?? entry.partName;
      if (instId === targetInstanceId) {
        const updated = updater(entry);
        if (updated === null) {
          entries.splice(i, 1);
        } else {
          entries[i] = { kind: 'place', ...updated };
        }
        return { matched: true, matchedPlace: entry };
      }
    } else {
      const rb = entry as NestedRepeatBlock;
      const children: NestedPlacementEntry[] =
        rb.children && rb.children.length > 0
          ? rb.children
          : rb.places.map((p) => ({ kind: 'place' as const, ...p }));
      const subRes = findAndUpdatePlaceInEntries(
        children as unknown as PlacementEntry[],
        targetInstanceId,
        updater,
      );
      if (subRes.matched) {
        const rebuilt = rebuildNestedRepeatWithChildren(rb, children);
        if (!rebuilt) {
          entries.splice(i, 1);
        } else {
          entries[i] = rebuilt;
        }
        return subRes;
      }
    }
  }
  return { matched: false };
}

function applyDottedPathDirective(
  pathId: string,
  mode: { readonly kind: 'suppress' } | { readonly kind: 'material'; readonly materialName: string },
  variantName: string,
  partitioned: PartitionedVariantTargets,
  cloneSeq: { count: number },
  subSuppressedAliases: Map<string, Map<string, string>>,
): boolean {
  const segments = pathId.split('.');
  if (segments.length < 2 || segments.some((s) => FORBIDDEN_VARIANT_NAMES.has(s))) return false;

  let currentEntries: PlacementEntry[] = partitioned.placementEntries;
  let currentSubName: string | undefined;

  for (let d = 0; d < segments.length - 1; d++) {
    const seg = segments[d];
    let nextSub: SubassemblyTemplate | undefined;
    const found = findAndUpdatePlaceInEntries(currentEntries, seg, (pl) => {
      const subTpl = partitioned.subassemblyTemplates.get(pl.partName);
      if (!subTpl) return pl;
      if (countTemplateReferencesInPartitioned(partitioned, subTpl.name) > 1) {
        const clonedName = `__variant_${variantName}_${++cloneSeq.count}_${subTpl.name}`;
        const clonedSub: SubassemblyTemplate = {
          ...subTpl,
          name: clonedName,
          entries: cloneEntriesDeep(subTpl.entries),
          mates: [...subTpl.mates],
          anchors: [...subTpl.anchors],
        };
        partitioned.subassemblyTemplates.set(clonedName, clonedSub);
        partitioned.subassemblyOrder.push(clonedSub);
        const existingMap = subSuppressedAliases.get(subTpl.name);
        if (existingMap) {
          subSuppressedAliases.set(clonedName, new Map(existingMap));
        }
        nextSub = clonedSub;
        return { ...pl, partName: clonedName };
      }
      nextSub = subTpl;
      return pl;
    });
    if (!found.matched || !nextSub) return false;
    currentSubName = nextSub.name;
    currentEntries = nextSub.entries;
  }

  const leafSeg = segments[segments.length - 1];
  const leafRes = findAndUpdatePlaceInEntries(currentEntries, leafSeg, (pl) => {
    if (mode.kind === 'suppress') return null;
    return { ...pl, materialName: mode.materialName };
  });
  if (!leafRes.matched) return false;
  if (mode.kind === 'suppress' && currentSubName) {
    let map = subSuppressedAliases.get(currentSubName);
    if (!map) {
      map = new Map();
      subSuppressedAliases.set(currentSubName, map);
    }
    map.set(leafSeg, pathId);
  }
  return true;
}

function validateEntriesAgainstSuppressedRefs(
  entries: readonly PlacementEntry[],
  scopeSuppressed: ReadonlyMap<string, string>,
  fallbackSuppressed: ReadonlyMap<string, string>,
  variant: VariantBlock,
  errors: string[],
): void {
  for (const pl of collectPlacedPartNames(entries)) {
    const refs: string[] = [];
    if (pl.on) refs.push(pl.on.targetRef);
    if (pl.coaxial) refs.push(pl.coaxial.hostRef);
    if (pl.align) refs.push(pl.align.targetRef);
    if (pl.tangent) refs.push(pl.tangent.targetRef);
    for (const ref of refs) {
      const cause =
        scopeSuppressed.get(ref) ??
        fallbackSuppressed.get(ref) ??
        (variant.suppresses.has(ref) ? ref : undefined);
      if (cause !== undefined) {
        const viaNote = cause === ref ? `"${ref}"` : `"${cause}" (via "${ref}")`;
        errors.push(
          `Line ${pl.lineNo}: place "${pl.partName}" references suppressed target ${viaNote} in variant "${variant.name}"`,
        );
      }
    }
  }
}

function validateMatesAgainstSuppressedRefs(
  mates: readonly { readonly lineNo: number; readonly text: string }[],
  scopeSuppressed: ReadonlyMap<string, string>,
  fallbackSuppressed: ReadonlyMap<string, string>,
  variant: VariantBlock,
  errors: string[],
): void {
  for (const mate of mates) {
    const head = parseCommandHead(mate.text);
    if (head.verb !== 'mate' || !head.rest) continue;
    const fields = head.rest.split(/\s+/);
    if (fields.length < 4) continue;
    for (const ref of [fields[2], fields[3]]) {
      const rootRef = ref.split('.')[0];
      if (variant.suppresses.has(ref)) {
        errors.push(
          `Line ${mate.lineNo}: Mate references suppressed target "${ref}" in variant "${variant.name}"`,
        );
      } else if (rootRef !== ref && variant.suppresses.has(rootRef)) {
        errors.push(
          `Line ${mate.lineNo}: Mate references suppressed target "${rootRef}" (via "${ref}") in variant "${variant.name}"`,
        );
      } else {
        const suppressedTpl =
          scopeSuppressed.get(ref) ??
          scopeSuppressed.get(rootRef) ??
          fallbackSuppressed.get(ref) ??
          fallbackSuppressed.get(rootRef);
        if (suppressedTpl !== undefined) {
          const viaNote = suppressedTpl === ref ? `"${ref}"` : `"${suppressedTpl}" (via "${ref}")`;
          errors.push(
            `Line ${mate.lineNo}: Mate references suppressed target ${viaNote} in variant "${variant.name}"`,
          );
        }
      }
    }
  }
}

export function applyVariantToPartitioned(
  variant: VariantBlock,
  partitioned: PartitionedVariantTargets,
  matchedSuppresses: Set<string>,
  matchedMaterialOverrides: Set<string>,
  errors: string[],
): void {
  const hasSuppress = variant.suppresses.size > 0;
  const hasMaterialOverride = variant.materialOverrides.size > 0;
  if (!hasSuppress && !hasMaterialOverride) return;

  // Record which templates were referenced (and which subassemblies were non-empty) before suppression
  // so we only prune templates orphaned/emptied by `suppress`, never genuinely unplaced standalone templates.
  const referencedPartsBefore = new Set<string>();
  const referencedSubsBefore = new Set<string>();
  const nonEmptySubsBefore = new Set<string>();
  for (const sub of partitioned.subassemblyOrder) {
    if (collectPlacedPartNames(sub.entries).length > 0) {
      nonEmptySubsBefore.add(sub.name);
    }
  }
  if (hasSuppress) {
    const allRefsBefore = new Set<string>();
    collectEntryTemplateRefs(partitioned.placementEntries, allRefsBefore);
    for (const sub of partitioned.subassemblyOrder) {
      collectEntryTemplateRefs(sub.entries, allRefsBefore);
    }
    for (const ref of allRefsBefore) {
      if (partitioned.partTemplates.has(ref)) referencedPartsBefore.add(ref);
      if (partitioned.subassemblyTemplates.has(ref)) referencedSubsBefore.add(ref);
    }
  }

  const topSuppressedAliases = new Map<string, string>();
  const subSuppressedAliases = new Map<string, Map<string, string>>();
  const deletedTemplateCauses = new Map<string, string>();
  const cloneSeq = { count: 0 };

  // 0. Apply hierarchical dotted path `suppress` and `override` directives first (e.g. `root.sp`, `root.sp.p1`, `housing.fin`, `h1.fin`).
  for (const targetId of variant.suppresses.keys()) {
    if (!targetId.includes('.')) continue;
    if (
      applyDottedPathDirective(targetId, { kind: 'suppress' }, variant.name, partitioned, cloneSeq, subSuppressedAliases) ||
      applyDottedPartBodyDirective(targetId, { kind: 'suppress' }, variant.name, partitioned, cloneSeq, subSuppressedAliases, topSuppressedAliases)
    ) {
      matchedSuppresses.add(targetId);
    }
  }
  for (const [targetId, matOv] of variant.materialOverrides) {
    if (!targetId.includes('.') || variant.suppresses.has(targetId)) continue;
    if (
      applyDottedPathDirective(
        targetId,
        { kind: 'material', materialName: matOv.materialName },
        variant.name,
        partitioned,
        cloneSeq,
        subSuppressedAliases,
      ) ||
      applyDottedPartBodyDirective(
        targetId,
        { kind: 'material', materialName: matOv.materialName },
        variant.name,
        partitioned,
        cloneSeq,
        subSuppressedAliases,
        topSuppressedAliases,
      )
    ) {
      matchedMaterialOverrides.add(targetId);
    }
  }

  // 1. Suppress / override top-level `place` statements (including inside top-level `repeat` blocks).
  const keptTopPlacements = transformPlacementEntriesForVariant(
    partitioned.placementEntries,
    variant,
    matchedSuppresses,
    matchedMaterialOverrides,
    topSuppressedAliases,
  );
  partitioned.placementEntries.splice(0, partitioned.placementEntries.length, ...keptTopPlacements);

  // 1b. Suppress / override child `place` statements inside every `subassembly` block (#6505).
  for (const sub of partitioned.subassemblyOrder) {
    let scopeMap = subSuppressedAliases.get(sub.name);
    if (!scopeMap) {
      scopeMap = new Map();
      subSuppressedAliases.set(sub.name, scopeMap);
    }
    const keptSubEntries = transformPlacementEntriesForVariant(
      sub.entries,
      variant,
      matchedSuppresses,
      matchedMaterialOverrides,
      scopeMap,
    );
    sub.entries.splice(0, sub.entries.length, ...keptSubEntries);
  }

  // 2. Suppress / override `part` templates.
  const keptParts: PartTemplate[] = [];
  for (const part of partitioned.partOrder) {
    if (variant.suppresses.has(part.name)) {
      matchedSuppresses.add(part.name);
      deletedTemplateCauses.set(part.name, part.name);
      partitioned.partTemplates.delete(part.name);
      continue;
    }
    const matOverride = variant.materialOverrides.get(part.name);
    if (matOverride) {
      matchedMaterialOverrides.add(part.name);
      const updatedPart: PartTemplate = {
        ...part,
        materialName: matOverride.materialName,
      };
      partitioned.partTemplates.set(part.name, updatedPart);
      keptParts.push(updatedPart);
      continue;
    }
    keptParts.push(part);
  }
  partitioned.partOrder.splice(0, partitioned.partOrder.length, ...keptParts);

  // 3. Suppress / override `subassembly` templates.
  const keptSubassemblies: SubassemblyTemplate[] = [];
  for (const sub of partitioned.subassemblyOrder) {
    if (variant.suppresses.has(sub.name)) {
      matchedSuppresses.add(sub.name);
      deletedTemplateCauses.set(sub.name, sub.name);
      partitioned.subassemblyTemplates.delete(sub.name);
      continue;
    }
    const matOverride = variant.materialOverrides.get(sub.name);
    if (matOverride) {
      matchedMaterialOverrides.add(sub.name);
      const updatedSub: SubassemblyTemplate = {
        ...sub,
        materialName: matOverride.materialName,
      };
      partitioned.subassemblyTemplates.set(sub.name, updatedSub);
      keptSubassemblies.push(updatedSub);
      continue;
    }
    keptSubassemblies.push(sub);
  }
  partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...keptSubassemblies);

  // 3b. Fixed-point cascade: prune placements referencing suppressed/emptied templates, delete subassemblies
  // emptied by child suppression, and prune previously-referenced templates orphaned by suppression.
  if (hasSuppress) {
    let changed = true;
    while (changed) {
      changed = false;

      const topPruned = pruneEntriesReferencingMissingTemplates(
        partitioned.placementEntries,
        partitioned.partTemplates,
        partitioned.subassemblyTemplates,
        deletedTemplateCauses,
        topSuppressedAliases,
      );
      if (topPruned.changed) {
        partitioned.placementEntries.splice(0, partitioned.placementEntries.length, ...topPruned.entries);
        changed = true;
      }

      const survivingSubs: SubassemblyTemplate[] = [];
      for (const sub of partitioned.subassemblyOrder) {
        let scopeMap = subSuppressedAliases.get(sub.name);
        if (!scopeMap) {
          scopeMap = new Map();
          subSuppressedAliases.set(sub.name, scopeMap);
        }
        const subPruned = pruneEntriesReferencingMissingTemplates(
          sub.entries,
          partitioned.partTemplates,
          partitioned.subassemblyTemplates,
          deletedTemplateCauses,
          scopeMap,
        );
        if (subPruned.changed) {
          sub.entries.splice(0, sub.entries.length, ...subPruned.entries);
          changed = true;
        }
        const wasNonEmpty = nonEmptySubsBefore.has(sub.name) || sub.name.startsWith('__variant_');
        if (wasNonEmpty && collectPlacedPartNames(sub.entries).length === 0) {
          const firstCause = scopeMap.values().next().value ?? sub.name;
          deletedTemplateCauses.set(sub.name, firstCause);
          partitioned.subassemblyTemplates.delete(sub.name);
          changed = true;
          continue;
        }
        survivingSubs.push(sub);
      }
      if (survivingSubs.length !== partitioned.subassemblyOrder.length) {
        partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...survivingSubs);
      }

      const liveRefs = new Set<string>();
      collectEntryTemplateRefs(partitioned.placementEntries, liveRefs);
      for (const sub of partitioned.subassemblyOrder) {
        collectEntryTemplateRefs(sub.entries, liveRefs);
      }
      const unorphanedSubs: SubassemblyTemplate[] = [];
      for (const sub of partitioned.subassemblyOrder) {
        const isCloned = sub.name.startsWith('__variant_');
        if ((referencedSubsBefore.has(sub.name) || isCloned) && !liveRefs.has(sub.name)) {
          partitioned.subassemblyTemplates.delete(sub.name);
          changed = true;
          continue;
        }
        unorphanedSubs.push(sub);
      }
      if (unorphanedSubs.length !== partitioned.subassemblyOrder.length) {
        partitioned.subassemblyOrder.splice(0, partitioned.subassemblyOrder.length, ...unorphanedSubs);
      }
    }

    const finalLiveRefs = new Set<string>();
    collectEntryTemplateRefs(partitioned.placementEntries, finalLiveRefs);
    for (const sub of partitioned.subassemblyOrder) {
      collectEntryTemplateRefs(sub.entries, finalLiveRefs);
    }
    const nextParts: PartTemplate[] = [];
    for (const part of partitioned.partOrder) {
      if (referencedPartsBefore.has(part.name) && !finalLiveRefs.has(part.name)) {
        partitioned.partTemplates.delete(part.name);
        continue;
      }
      nextParts.push(part);
    }
    if (nextParts.length !== partitioned.partOrder.length) {
      partitioned.partOrder.splice(0, partitioned.partOrder.length, ...nextParts);
    }
  }

  // 3c. #6714: Resolve remaining unqualified `suppress` / `override` targets against part-scoped internal bodies.
  for (const [targetId, sup] of variant.suppresses) {
    if (matchedSuppresses.has(targetId) || targetId.includes('.')) continue;
    const hits = partitioned.partOrder.filter((p) => partDeclaresBody(p, targetId));
    if (hits.length === 1) {
      if (applyPartBodyDirective(hits[0], targetId, { kind: 'suppress' })) {
        matchedSuppresses.add(targetId);
        topSuppressedAliases.set(`${hits[0].name}.${targetId}`, targetId);
        const prefixes = new Set<string>();
        collectPlacedPrefixesForPart(partitioned.placementEntries, hits[0].name, partitioned.subassemblyTemplates, '', prefixes);
        for (const pfx of prefixes) topSuppressedAliases.set(`${pfx}.${targetId}`, targetId);
        for (const sub of partitioned.subassemblyOrder) {
          const subPrefixes = new Set<string>();
          collectPlacedPrefixesForPart(sub.entries, hits[0].name, partitioned.subassemblyTemplates, '', subPrefixes);
          if (subPrefixes.size > 0) {
            let scopeMap = subSuppressedAliases.get(sub.name);
            if (!scopeMap) {
              scopeMap = new Map();
              subSuppressedAliases.set(sub.name, scopeMap);
            }
            for (const spfx of subPrefixes) scopeMap.set(`${spfx}.${targetId}`, targetId);
          }
        }
      }
    } else if (hits.length > 1) {
      matchedSuppresses.add(targetId);
      const candidates = hits.map((p) => `${p.name}.${targetId}`).slice(0, 8).join(', ');
      errors.push(
        `Line ${sup.lineNo}: Variant "${variant.name}" suppresses ambiguous target "${targetId}" across multiple parts (candidates: ${candidates}); use a qualified target ID`,
      );
    }
  }

  for (const [targetId, matOv] of variant.materialOverrides) {
    if (matchedMaterialOverrides.has(targetId) || targetId.includes('.') || variant.suppresses.has(targetId)) continue;
    const hits = partitioned.partOrder.filter((p) => partDeclaresBody(p, targetId));
    if (hits.length === 1) {
      if (applyPartBodyDirective(hits[0], targetId, { kind: 'material', materialName: matOv.materialName })) {
        matchedMaterialOverrides.add(targetId);
      }
    } else if (hits.length > 1) {
      matchedMaterialOverrides.add(targetId);
      const candidates = hits.map((p) => `${p.name}.${targetId}`).slice(0, 8).join(', ');
      errors.push(
        `Line ${matOv.lineNo}: Variant "${variant.name}" overrides ambiguous target "${targetId}" across multiple parts (candidates: ${candidates}); use a qualified target ID`,
      );
    }
  }

  // 4. Reject any surviving `place` (`on`, `coaxial`, `align`, `tangent`) or `mate` referencing a suppressed target.
  if (hasSuppress) {
    const emptyMap = new Map<string, string>();
    validateEntriesAgainstSuppressedRefs(
      partitioned.placementEntries,
      topSuppressedAliases,
      emptyMap,
      variant,
      errors,
    );
    validateMatesAgainstSuppressedRefs(
      partitioned.rawMateLines,
      topSuppressedAliases,
      emptyMap,
      variant,
      errors,
    );
    for (const sub of partitioned.subassemblyOrder) {
      const scopeMap = subSuppressedAliases.get(sub.name) ?? emptyMap;
      validateEntriesAgainstSuppressedRefs(
        sub.entries,
        scopeMap,
        topSuppressedAliases,
        variant,
        errors,
      );
      validateMatesAgainstSuppressedRefs(
        sub.mates,
        scopeMap,
        topSuppressedAliases,
        variant,
        errors,
      );
    }
  }
}
