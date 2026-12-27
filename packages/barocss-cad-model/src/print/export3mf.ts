import { emptyBodyExportHint } from '../engine/emptyBodyExportHint';
import { hasExportTriangles } from '../engine/exportMeshAdmission';
// AM5 (D76): the part (and its shown instances) as a 3MF model — each visible body an object with its material, colour
// and face colours, or `objects: 'component'` grouping each component's bodies into one multi-material composite object;
// with a print face or print direction (AM4) the build items are turned so it points up, set down on Z=0 and centred on
// the printer's bed when one is chosen.
import type { BodyLook, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { bodyName, lookOf } from '../app/bodies';
import { materialData, printerProfile, type PrinterProfile } from '../doc/materials';
import { write3mf, type ThreeMfItem, type ThreeMfMeshObject, type ThreeMfModel, type ThreeMfObject, type ThreeMfStats } from './threemf';
import { arrangeBuildPlates, type BuildPlateLayoutManifest } from './buildPlateLayout';
import type { DisplayMesh } from '../engine/mesh';
import { compactLump, lumpName, lumpTriangles } from '../engine/lumps';
import { revisionOf } from '../util/revision';
import { printBedTransformOf, printFaceDirection, rotationToUp, toThreeMfTransform } from '../engine/printBed';
import { assessPrintFaceGroup, type PrintFaceGroupBodyInput } from './printFacePlacement';

export { rotationToUp, toThreeMfTransform };

export type ThreeMfObjectsMode = 'body' | 'component';
export type ThreeMfPlateMode = 'preserve' | 'auto-layout';
export interface ThreeMfExportOptions {
  /** Emit separate build items per body (default `'body'`), or composite component objects grouping each component's bodies (`'component'`). */
  readonly objects?: ThreeMfObjectsMode;
  /** Keep authored coordinates (`'preserve'`, default) or deterministically pack parts across build plates (`'auto-layout'`). */
  readonly plateMode?: ThreeMfPlateMode;
  /** Spacing gap (mm) between parts when `plateMode === 'auto-layout'` (default `5`). */
  readonly plateMarginMm?: number;
  /** Edge margin (mm) from bed borders when `plateMode === 'auto-layout'` (defaults to `plateMarginMm`). */
  readonly plateEdgeMarginMm?: number;
  /** Override build volume `[bedX, bedY, bedZ]` (mm); defaults to the selected printer profile's build volume. */
  readonly bedVolume?: readonly [number, number, number];
  /** Optional PNG bytes embedded as `/Metadata/thumbnail.png`. */
  readonly thumbnail?: Uint8Array;
  /** Optional custom printer profiles merged ahead of lookup. */
  readonly printers?: readonly PrinterProfile[];
}

export interface MultiPlate3mfPreviewPlate {
  readonly plateIndex: number;
  readonly filename: string;
  readonly partIds: readonly string[];
  readonly utilizationPct: number;
  readonly model: VisibleThreeMfModel;
}

export interface MultiPlate3mfPreviewResult {
  readonly manifest: BuildPlateLayoutManifest;
  readonly manifestJson: string;
  readonly plates: readonly MultiPlate3mfPreviewPlate[];
}

export interface MultiPlate3mfPlate extends MultiPlate3mfPreviewPlate {
  readonly bytes: Uint8Array;
  readonly stats: ThreeMfStats;
}

export interface MultiPlate3mfResult {
  readonly manifest: BuildPlateLayoutManifest;
  readonly manifestJson: string;
  readonly plates: readonly MultiPlate3mfPlate[];
}

export interface MultiPlate3mfExportOptions extends ThreeMfExportOptions {
  /** Deterministic Production UUID generator (passed through to `write3mf`). */
  readonly uuid?: () => string;
  /** Deterministic archive date / CreationDate metadata (passed through to `write3mf`). */
  readonly date?: Date;
  /** Face color encoding mode (passed through to `write3mf`). */
  readonly faceColors?: 'base' | 'colorgroup';
}

export interface PartBodies {
  readonly doc: StudioDoc; readonly bodies: readonly BodyResult[]; /** An instance's name, before its bodies'. */ readonly name?: string;
  /** Each body's look when the caller has resolved them (a placed occurrence's effective looks, by body); else the document's own. */
  readonly looks?: readonly (BodyLook | undefined)[];
}
/** A body's 3MF object split a lump at a time (O8): each lump's own vertices and triangles, its triangles' colours kept. */
function lumpObjects(whole: ThreeMfMeshObject, mesh: DisplayMesh, triangleColors: (string | null)[] | undefined): ThreeMfMeshObject[] {
  const lumps = lumpTriangles(mesh); if (!lumps) return [whole];
  return lumps.map((t, k) => {
    const c = compactLump(mesh, t);
    const { triangleColors: _all, ...rest } = whole; void _all;
    return { ...rest, name: lumpName(whole.name, k), positions: c.positions, indices: c.indices, ...(triangleColors ? { triangleColors: t.map(i => triangleColors[i]) } : {}) };
  });
}
interface VisibleThreeMfModel<Obj extends ThreeMfObject = ThreeMfObject> extends ThreeMfModel {
  readonly objects: readonly Obj[];
  /** Notice-only counts for objects that each contain multiple separate native solids. */
  readonly groupedSolids?: { readonly objects: number; readonly pieces: number };
  readonly objectMode?: ThreeMfObjectsMode;
}

function sameDirection(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.every((v, i) => Math.abs(v - b[i]) < 1e-12);
}

function validateThreeMfPrintFacePlacement(
  objectMode: ThreeMfObjectsMode,
  inputs: readonly PrintFaceGroupBodyInput[],
  allSameDir: boolean,
): string | undefined {
  if (allSameDir) {
    return assessPrintFaceGroup(inputs, { scope: 'group' }).message;
  }
  if (objectMode !== 'component') {
    return assessPrintFaceGroup(inputs, { scope: 'independent' }).message;
  }
  const byPart = new Map<number, PrintFaceGroupBodyInput[]>();
  for (const input of inputs) {
    const idx = input.partIndex ?? 0;
    let bucket = byPart.get(idx);
    if (!bucket) {
      bucket = [];
      byPart.set(idx, bucket);
    }
    bucket.push(input);
  }
  for (const groupInputs of byPart.values()) {
    const message = assessPrintFaceGroup(groupInputs, { scope: 'group' }).message;
    if (message) return message;
  }
  return undefined;
}

/** These exporter-generated component children retain their authored coordinates; only build items transform them. */
function mixedBedLayoutWarning(items: readonly ThreeMfItem[], objects: readonly ThreeMfObject[]): string | undefined {
  if (items.length < 2 || !items.some(item => item.transform)) return undefined;
  const boxes = items.map(item => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const object = objects[item.object];
    const meshes = 'positions' in object ? [object] : object.components.map(child => objects[child.object]);
    const t = item.transform;
    for (const mesh of meshes) {
      const p = mesh.positions;
      if (!p) continue;
      for (let k = 0; k < p.length; k += 3) {
        for (let axis = 0; axis < 3; axis++) {
          const v = t ? p[k] * t[axis] + p[k + 1] * t[axis + 3] + p[k + 2] * t[axis + 6] + t[axis + 9] : p[k + axis];
          min[axis] = Math.min(min[axis], v);
          max[axis] = Math.max(max[axis], v);
        }
      }
    }
    return { min, max, name: item.name ?? object.name };
  });
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (a.min.every((lo, axis) => Math.min(a.max[axis], b.max[axis]) - Math.max(lo, b.min[axis]) > 0)) {
        return `[PRINT_BED_LAYOUT_UNVERIFIED] ${a.name} and ${b.name} have overlapping bounding boxes after Print Face placement. Export these parts separately or use a shared print direction where appropriate.`;
      }
    }
  }
  return undefined;
}

/** The 3MF model of the parts' visible bodies (meshes as shown: placed instances' already in place). */
export function threeMfModelOf(
  doc: StudioDoc,
  parts: readonly PartBodies[],
  title: string,
  options?: ThreeMfExportOptions & { readonly objects?: 'body' },
): VisibleThreeMfModel<ThreeMfMeshObject> | string;
export function threeMfModelOf(
  doc: StudioDoc,
  parts: readonly PartBodies[],
  title: string,
  options: ThreeMfExportOptions,
): VisibleThreeMfModel | string;
export function threeMfModelOf(
  doc: StudioDoc,
  parts: readonly PartBodies[],
  title: string,
  options: ThreeMfExportOptions = {},
): VisibleThreeMfModel | string {
  const objectMode: ThreeMfObjectsMode = options.objects ?? 'body';
  const objects: ThreeMfObject[] = [];
  const meshObjects: ThreeMfMeshObject[] = [];
  const meshMeta: { partIndex: number; direction?: readonly [number, number, number] }[] = [];
  const placementInputs: PrintFaceGroupBodyInput[] = [];
  const partGroups = new Map<number, { name: string; meshIndices: number[]; direction?: readonly [number, number, number] }>();
  let groupedObjects = 0, groupedPieces = 0;

  for (const [partIndex, part] of parts.entries()) {
    for (const [bi, b] of part.bodies.entries()) {
      const look = part.looks?.[bi] ?? lookOf(part.doc, b);
      if (look.hidden) continue;
      const m = b.mesh, faces = look.faces;
      if (!hasExportTriangles(m.positions, m.indices)) return `${part.name ? part.name + ' / ' : ''}${emptyBodyExportHint(part.doc, b)}`;
      let triangleColors: (string | null)[] | undefined;
      if (faces && Object.keys(faces).length) {
        triangleColors = new Array(m.indices.length / 3);
        for (let t = 0; t < triangleColors.length; t++) triangleColors[t] = faces[m.faces[m.faceOfVertex[m.indices[3 * t]]]?.name] ?? null;
      }
      const name = bodyName(part.doc, b);
      const bodyDirection = look.printFace ? printFaceDirection(look.printFace.normal) : doc.print?.direction;
      const baseObject: ThreeMfMeshObject = {
        name: part.name ? `${part.name} / ${name}` : name,
        positions: m.positions,
        indices: m.indices,
        material: materialData(look.material)?.label ?? look.material ?? '',
        color: look.color ?? '',
        ...(triangleColors ? { triangleColors } : {}),
      };
      const added = b.lumpTouch?.length
        ? lumpObjects({ ...baseObject }, m, triangleColors)
        : [baseObject];
      if (!b.lumpTouch?.length && b.family === 'upright' && b.pieces && b.pieces > 1) {
        groupedObjects++;
        groupedPieces += b.pieces;
      }
      const startIndex = meshObjects.length;
      for (const obj of added) {
        meshObjects.push(obj);
        objects.push(obj);
        meshMeta.push({ partIndex, direction: bodyDirection });
      }
      placementInputs.push({
        partIndex,
        ...(part.name ? { partName: part.name } : {}),
        bodyKey: b.key,
        bodyName: name,
        mesh: b.mesh,
        positionBuffers: added.map(o => o.positions),
        ...(look.printFace ? { printFace: look.printFace } : {}),
      });
      let group = partGroups.get(partIndex);
      if (!group) {
        group = { name: part.name ?? title, meshIndices: [], direction: look.printFace ? printFaceDirection(look.printFace.normal) : undefined };
        partGroups.set(partIndex, group);
      } else if (!group.direction && look.printFace) {
        group.direction = printFaceDirection(look.printFace.normal);
      }
      for (let i = startIndex; i < meshObjects.length; i++) group.meshIndices.push(i);
    }
  }
  if (!meshObjects.length) return 'there is no visible body to write';

  const source = revisionOf(doc);
  const bed = printerProfile(doc.printer, options.printers)?.buildVolume;
  const allDirections = meshMeta.map(meta => meta.direction);
  const firstDir = allDirections.find(Boolean);
  const hasAnyDir = !!firstDir;
  const allSameDir = hasAnyDir && allDirections.every(d => sameDirection(d, firstDir));
  const placementError = validateThreeMfPrintFacePlacement(objectMode, placementInputs, allSameDir);
  if (placementError) return placementError;

  if (options.plateMode === 'auto-layout') {
    const planned = threeMfModelsByPlateOf(doc, parts, title, options);
    if (typeof planned === 'string') return planned;
    if (planned.manifest.unplaceable.length > 0) {
      return `[PRINT_BED_UNPLACEABLE] ${planned.manifest.unplaceable.map(u => `${u.name}: ${u.message}`).join(' ')}`;
    }
    if (planned.plates.length > 1) {
      return `[PRINT_MULTI_PLATE_REQUIRED] Assembly requires ${planned.plates.length} build plates; use exportMultiPlate3mf() or threeMfModelsByPlateOf().`;
    }
    return planned.plates[0]!.model;
  }

  if (objectMode === 'component') {
    const items: ThreeMfItem[] = [];
    const sharedTransform = allSameDir && firstDir
      ? printBedTransformOf(meshObjects.map(o => o.positions), firstDir, { bedVolume: bed }).threeMfTransform
      : undefined;
    for (const group of partGroups.values()) {
      const compIdx = objects.length;
      objects.push({
        name: group.name,
        material: '',
        color: '',
        components: group.meshIndices.map(object => ({ object })),
      });
      const dir = sharedTransform ? firstDir : (group.direction ?? doc.print?.direction);
      const transform = sharedTransform ?? (
        dir
          ? printBedTransformOf(group.meshIndices.map(i => meshObjects[i].positions), dir, { bedVolume: bed }).threeMfTransform
          : undefined
      );
      items.push({ object: compIdx, name: group.name, ...(transform ? { transform } : {}) });
    }
    const layoutWarning = bed && !allSameDir ? mixedBedLayoutWarning(items, objects) : undefined;
    if (layoutWarning) return layoutWarning;
    return {
      title,
      objects,
      items,
      source,
      objectMode: 'component',
      ...(groupedObjects ? { groupedSolids: { objects: groupedObjects, pieces: groupedPieces } } : {}),
      ...(options.thumbnail ? { thumbnail: options.thumbnail } : {}),
    };
  }

  const baseModel = {
    title,
    objects: meshObjects,
    source,
    ...(groupedObjects ? { groupedSolids: { objects: groupedObjects, pieces: groupedPieces } } : {}),
    ...(options.thumbnail ? { thumbnail: options.thumbnail } : {}),
  };
  if (!hasAnyDir) {
    return { ...baseModel, items: meshObjects.map((o, k) => ({ object: k, name: o.name })) };
  }
  if (allSameDir && firstDir) {
    const transform = printBedTransformOf(meshObjects.map(o => o.positions), firstDir, { bedVolume: bed }).threeMfTransform;
    return { ...baseModel, items: meshObjects.map((o, k) => ({ object: k, transform, name: o.name })) };
  }
  const items: ThreeMfItem[] = meshObjects.map((o, k) => {
    const dir = meshMeta[k].direction;
    if (!dir) return { object: k, name: o.name };
    const transform = printBedTransformOf([o.positions], dir, { bedVolume: bed }).threeMfTransform;
    return { object: k, transform, name: o.name };
  });
  const layoutWarning = bed ? mixedBedLayoutWarning(items, meshObjects) : undefined;
  return layoutWarning ?? { ...baseModel, items };
}

function sanitizePlateSlug(title: string): string {
  const slug = title.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'plate';
}

/**
 * Computes a deterministic multi-plate build-plate layout preview and per-plate `ThreeMfModel`
 * descriptors before writing `.3mf` bytes (#4948). Never silently drops oversized/unplaceable parts.
 */
export function threeMfModelsByPlateOf(
  doc: StudioDoc,
  parts: readonly PartBodies[],
  title: string,
  options: ThreeMfExportOptions = {},
): MultiPlate3mfPreviewResult | string {
  const bed = options.bedVolume ?? printerProfile(doc.printer, options.printers)?.buildVolume;
  if (!bed) {
    return '[NO_PRINTER] choose a printer or pass bedVolume to run multi-plate auto-layout.';
  }
  const objectMode: ThreeMfObjectsMode = options.objects ?? 'body';
  const meshObjects: ThreeMfMeshObject[] = [];
  const meshMeta: { partIndex: number; direction?: readonly [number, number, number]; key: string }[] = [];
  const partGroups = new Map<number, { name: string; meshIndices: number[]; direction?: readonly [number, number, number] }>();
  const placementInputs: PrintFaceGroupBodyInput[] = [];
  const seenUnitIds = new Set<string>();
  let groupedObjects = 0, groupedPieces = 0;

  for (const [partIndex, part] of parts.entries()) {
    for (const [bi, b] of part.bodies.entries()) {
      const look = part.looks?.[bi] ?? lookOf(part.doc, b);
      if (look.hidden) continue;
      const m = b.mesh, faces = look.faces;
      if (!hasExportTriangles(m.positions, m.indices)) {
        return `${part.name ? part.name + ' / ' : ''}${emptyBodyExportHint(part.doc, b)}`;
      }
      let triangleColors: (string | null)[] | undefined;
      if (faces && Object.keys(faces).length) {
        triangleColors = new Array(m.indices.length / 3);
        for (let t = 0; t < triangleColors.length; t++) {
          triangleColors[t] = faces[m.faces[m.faceOfVertex[m.indices[3 * t]]]?.name] ?? null;
        }
      }
      const name = bodyName(part.doc, b);
      const bodyDirection = look.printFace ? printFaceDirection(look.printFace.normal) : doc.print?.direction;
      const fullName = part.name ? `${part.name} / ${name}` : name;
      const baseObject: ThreeMfMeshObject = {
        name: fullName,
        positions: m.positions,
        indices: m.indices,
        material: materialData(look.material)?.label ?? look.material ?? '',
        color: look.color ?? '',
        ...(triangleColors ? { triangleColors } : {}),
      };
      const added = b.lumpTouch?.length
        ? lumpObjects({ ...baseObject }, m, triangleColors)
        : [baseObject];
      if (!b.lumpTouch?.length && b.family === 'upright' && b.pieces && b.pieces > 1) {
        groupedObjects++;
        groupedPieces += b.pieces;
      }
      const startIndex = meshObjects.length;
      const unitPrefix = part.name ? part.name : `part-${partIndex}`;
      for (const [li, obj] of added.entries()) {
        meshObjects.push(obj);
        const baseId = added.length > 1 ? `${unitPrefix}/${b.key}#${li}` : `${unitPrefix}/${b.key}`;
        let unitId = baseId;
        let suffix = 2;
        while (seenUnitIds.has(unitId)) {
          unitId = `${baseId}~${suffix++}`;
        }
        seenUnitIds.add(unitId);
        meshMeta.push({ partIndex, direction: bodyDirection, key: unitId });
      }
      placementInputs.push({
        partIndex,
        ...(part.name ? { partName: part.name } : {}),
        bodyKey: b.key,
        bodyName: name,
        mesh: b.mesh,
        positionBuffers: added.map(o => o.positions),
        ...(look.printFace ? { printFace: look.printFace } : {}),
      });
      let group = partGroups.get(partIndex);
      if (!group) {
        group = {
          name: part.name ?? `${title}-${partIndex + 1}`,
          meshIndices: [],
          direction: look.printFace ? printFaceDirection(look.printFace.normal) : undefined,
        };
        partGroups.set(partIndex, group);
      } else if (!group.direction && look.printFace) {
        group.direction = printFaceDirection(look.printFace.normal);
      }
      for (let i = startIndex; i < meshObjects.length; i++) group.meshIndices.push(i);
    }
  }
  if (!meshObjects.length) return 'there is no visible body to write';

  const allDirections = meshMeta.map(meta => meta.direction);
  const firstDir = allDirections.find(Boolean);
  const allSameDir = Boolean(firstDir) && allDirections.every(d => sameDirection(d, firstDir));
  const placementError = validateThreeMfPrintFacePlacement(objectMode, placementInputs, allSameDir);
  if (placementError) return placementError;

  const source = revisionOf(doc);
  const slug = sanitizePlateSlug(title);

  if (objectMode === 'component') {
    const seenGroupIds = new Set<string>();
    const groups = [...partGroups.values()].map(group => {
      const baseId = group.name;
      let id = baseId;
      let suffix = 2;
      while (seenGroupIds.has(id)) {
        id = `${baseId}~${suffix++}`;
      }
      seenGroupIds.add(id);
      return { id, group };
    });
    const layout = arrangeBuildPlates(
      groups.map(({ id, group }) => ({
        id,
        name: group.name,
        positionBuffers: group.meshIndices.map(i => meshObjects[i]!.positions),
        printDirection: group.direction ?? doc.print?.direction ?? [0, 0, 1],
      })),
      {
        bedVolume: bed,
        marginMm: options.plateMarginMm,
        edgeMarginMm: options.plateEdgeMarginMm,
      },
    );
    const groupById = new Map(groups.map(g => [g.id, g.group]));
    const manifestJson = JSON.stringify(layout, null, 2);
    const plates: MultiPlate3mfPreviewPlate[] = layout.plates.map(plate => {
      const localObjects: ThreeMfObject[] = [];
      const items: ThreeMfItem[] = [];
      for (const pl of plate.placements) {
        const group = groupById.get(pl.id)!;
        const localMeshIndices: number[] = [];
        for (const origIdx of group.meshIndices) {
          localMeshIndices.push(localObjects.length);
          localObjects.push(meshObjects[origIdx]!);
        }
        const compIdx = localObjects.length;
        localObjects.push({
          name: group.name,
          material: '',
          color: '',
          components: localMeshIndices.map(object => ({ object })),
        });
        items.push({ object: compIdx, name: group.name, transform: pl.threeMfTransform });
      }
      return {
        plateIndex: plate.plateIndex,
        filename: `${slug}-plate-${plate.plateIndex + 1}.3mf`,
        partIds: plate.partIds,
        utilizationPct: plate.utilizationPct,
        model: {
          title: `${title} (Plate ${plate.plateIndex + 1}/${layout.plateCount})`,
          objects: localObjects,
          items,
          source,
          objectMode: 'component',
          ...(groupedObjects ? { groupedSolids: { objects: groupedObjects, pieces: groupedPieces } } : {}),
          ...(options.thumbnail ? { thumbnail: options.thumbnail } : {}),
        },
      };
    });
    return { manifest: layout, manifestJson, plates };
  }

  const layout = arrangeBuildPlates(
    meshObjects.map((obj, idx) => ({
      id: meshMeta[idx]!.key,
      name: obj.name,
      positionBuffers: [obj.positions],
      printDirection: meshMeta[idx]!.direction ?? doc.print?.direction ?? [0, 0, 1],
    })),
    {
      bedVolume: bed,
      marginMm: options.plateMarginMm,
      edgeMarginMm: options.plateEdgeMarginMm,
    },
  );
  const meshIdxById = new Map(meshMeta.map((meta, idx) => [meta.key, idx]));
  const manifestJson = JSON.stringify(layout, null, 2);
  const plates: MultiPlate3mfPreviewPlate[] = layout.plates.map(plate => {
    const localObjects: ThreeMfMeshObject[] = [];
    const items: ThreeMfItem[] = [];
    for (const pl of plate.placements) {
      const origIdx = meshIdxById.get(pl.id)!;
      const obj = meshObjects[origIdx]!;
      items.push({ object: localObjects.length, name: obj.name, transform: pl.threeMfTransform });
      localObjects.push(obj);
    }
    return {
      plateIndex: plate.plateIndex,
      filename: `${slug}-plate-${plate.plateIndex + 1}.3mf`,
      partIds: plate.partIds,
      utilizationPct: plate.utilizationPct,
      model: {
        title: `${title} (Plate ${plate.plateIndex + 1}/${layout.plateCount})`,
        objects: localObjects,
        items,
        source,
        objectMode: 'body',
        ...(groupedObjects ? { groupedSolids: { objects: groupedObjects, pieces: groupedPieces } } : {}),
        ...(options.thumbnail ? { thumbnail: options.thumbnail } : {}),
      },
    };
  });
  return { manifest: layout, manifestJson, plates };
}

/**
 * Exports a multi-part assembly as one `.3mf` archive per auto-arranged build plate plus a
 * structured JSON manifest listing every plate's parts, utilization, placements, and unplaceable parts (#4948).
 */
export async function exportMultiPlate3mf(
  doc: StudioDoc,
  parts: readonly PartBodies[],
  title: string,
  options: MultiPlate3mfExportOptions = {},
): Promise<MultiPlate3mfResult | { readonly error: string }> {
  let planned: MultiPlate3mfPreviewResult | string;
  try {
    planned = threeMfModelsByPlateOf(doc, parts, title, options);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  if (typeof planned === 'string') return { error: planned };
  const manifestBytes = new TextEncoder().encode(planned.manifestJson);
  const writtenPlates: MultiPlate3mfPlate[] = [];
  for (const plate of planned.plates) {
    const extraFiles = [
      ...(plate.model.extraFiles ?? []),
      { name: 'Metadata/plate-manifest.json', data: manifestBytes, deflate: true },
    ];
    const written = await write3mf({
      ...plate.model,
      extraFiles,
      ...(options.faceColors ? { faceColors: options.faceColors } : {}),
      ...(options.uuid ? { uuid: options.uuid } : {}),
      ...(options.date ? { date: options.date } : {}),
    });
    if ('error' in written) return written;
    writtenPlates.push({
      ...plate,
      bytes: written.bytes,
      stats: written.stats,
    });
  }
  return {
    manifest: planned.manifest,
    manifestJson: planned.manifestJson,
    plates: writtenPlates,
  };
}
