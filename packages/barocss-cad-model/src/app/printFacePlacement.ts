import { bodyName, lookOf } from './bodies';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { printFaceDirection } from '../engine/printBed';
import type { PartBodies, ThreeMfObjectsMode } from '../print/export3mf';
import {
  assessPrintFaceGroup,
  samePrintDirection,
  type PrintDirectionVec,
  type PrintFaceEntryPlacement,
  type PrintFaceGroupAssessment,
  type PrintFaceGroupBodyInput,
} from '../print/printFacePlacement';

export interface AssessDocumentPrintFaceOptions {
  /** Export grouping mode (`'component'` couples bodies into one grouped build item; `'body'` rotates bodies independently unless directions align). Defaults to `'component'`. */
  readonly objects?: ThreeMfObjectsMode;
}

function combinePartAssessments(assessments: readonly PrintFaceGroupAssessment[]): PrintFaceGroupAssessment {
  const failing = assessments.find(a => a.status === 'invalid' || a.status === 'conflict' || a.status === 'obstructed');
  if (failing) return failing;
  const faces: PrintFaceEntryPlacement[] = [];
  for (const a of assessments) faces.push(...a.faces);
  if (faces.length === 0) {
    return {
      status: 'none',
      seated: false,
      faces: [],
      obstructions: [],
      clearanceGapMm: 0,
    };
  }
  const firstDir = faces[0].direction;
  const allSame = faces.every(f => samePrintDirection(f.direction, firstDir));
  return {
    status: 'seated',
    seated: true,
    ...(allSame ? { direction: firstDir } : {}),
    faces,
    obstructions: [],
    clearanceGapMm: 0,
  };
}

/**
 * Assesses whether the `Print Face`(s) configured across `parts` actually seat on `Z=0`
 * under the same rigid-group / independent-body rules used by 3MF export.
 */
export function assessPartBodiesPrintFacePlacement(
  doc: StudioDoc,
  parts: readonly PartBodies[],
  options: AssessDocumentPrintFaceOptions = {},
): PrintFaceGroupAssessment {
  const mode: ThreeMfObjectsMode = options.objects ?? 'component';
  const entries: PrintFaceGroupBodyInput[] = [];
  const directions: (PrintDirectionVec | undefined)[] = [];

  for (const [partIndex, part] of parts.entries()) {
    for (const [bi, body] of part.bodies.entries()) {
      const look = part.looks?.[bi] ?? lookOf(part.doc, body);
      if (look.hidden) continue;
      if (!body.mesh.positions.length || !body.mesh.indices.length) continue;
      const bodyDir = look.printFace ? printFaceDirection(look.printFace.normal) : doc.print?.direction;
      entries.push({
        partIndex,
        ...(part.name ? { partName: part.name } : {}),
        bodyKey: body.key,
        bodyName: bodyName(part.doc, body),
        mesh: body.mesh,
        ...(look.printFace ? { printFace: look.printFace } : {}),
      });
      directions.push(bodyDir);
    }
  }

  if (entries.length === 0) {
    return { status: 'none', seated: false, faces: [], obstructions: [], clearanceGapMm: 0 };
  }

  const firstDir = directions.find(Boolean);
  const allSameDir = !!firstDir && directions.every(d => samePrintDirection(d, firstDir));

  if (mode === 'body') {
    return assessPrintFaceGroup(entries, { scope: allSameDir ? 'group' : 'independent' });
  }

  if (allSameDir) {
    return assessPrintFaceGroup(entries, { scope: 'group' });
  }

  const byPart = new Map<number, PrintFaceGroupBodyInput[]>();
  for (const entry of entries) {
    const idx = entry.partIndex ?? 0;
    let bucket = byPart.get(idx);
    if (!bucket) {
      bucket = [];
      byPart.set(idx, bucket);
    }
    bucket.push(entry);
  }
  return combinePartAssessments(
    [...byPart.values()].map(groupEntries => assessPrintFaceGroup(groupEntries, { scope: 'group' })),
  );
}

/**
 * Convenience wrapper for assessing `Print Face` bed contact in a single document & body list
 * (e.g., Studio Print preview, Print panel, Selection inspector).
 */
export function assessDocumentPrintFacePlacement(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: AssessDocumentPrintFaceOptions = {},
): PrintFaceGroupAssessment {
  return assessPartBodiesPrintFacePlacement(doc, [{ doc, bodies }], options);
}
