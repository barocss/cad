// A part's cut list (FR4a, D127): every frame member's body as a piece, in its own material (its look's, else the part's),
// grouped by the kernel. The studio's densities are the materials library's — every one an estimate (D67) — so the list
// says so.
import { cutList } from '@barocss/cad-frames';
import type { StudioDoc } from '../doc/types';
import { evaluatePart, type BodyResult } from '../engine/evaluate';
import type { TableContent } from '../doc/tableTypes';
import { bodyName, lookOf, materialIdOf } from './bodies';
import { MATERIALS } from '../doc/materials';
import { cutListTable, type CutListMassSummary, type CutListPlateItem, type CutListWeldBeadItem, type PartCutList } from '../util/cutList';

export { cutListTable, type CutListMassSummary, type CutListPlateItem, type CutListWeldBeadItem, type PartCutList };

function resolvedBodyMassG(doc: StudioDoc, body: BodyResult, volume: number, density: number): number {
  const overrideKg = lookOf(doc, body).physicalOverride?.massKg;
  if (overrideKg !== undefined && Number.isFinite(overrideKg) && overrideKg >= 0) return overrideKg * 1000;
  return volume * density * 1e-3;
}

/** The cut list of the part's frame members (plus accessory plates and weld beads), or null when it has no frame members. `fallback`: the part's material id. */
export function partCutList(doc: StudioDoc, bodies: readonly BodyResult[], fallback?: string): PartCutList | null {
  const members = bodies.filter(b => b.cutPiece);
  if (!members.length) return null;
  const base = MATERIALS.find(m => m.id === fallback) ?? MATERIALS[0], names: Record<string, string> = {};
  let memberMass = 0;
  const pieces = members.map(b => {
    const mat = MATERIALS.find(m => m.id === materialIdOf(doc, b)) ?? base;
    names[b.key] = bodyName(doc, b);
    const piece = b.cutPiece!;
    const geomVolume = piece.fromVolume ? piece.volume : piece.area * piece.axisLength;
    memberMass += resolvedBodyMassG(doc, b, geomVolume, mat.density);
    return { ...piece, id: b.key, material: mat.label, density: mat.density };
  });
  const baseList = cutList(pieces, { density: base.density, material: base.label });

  const plates: CutListPlateItem[] = [];
  const weldBeads: CutListWeldBeadItem[] = [];
  for (const b of bodies) {
    const el = b.element;
    if (!el) continue;
    if (el.kind === 'end-cap' || el.kind === 'gusset') {
      const vol = b.volume !== null && Number.isFinite(b.volume) ? b.volume : (Number.isFinite(el.report.volume) ? el.report.volume : 0);
      const mat = MATERIALS.find(m => m.id === materialIdOf(doc, b)) ?? base;
      const name = bodyName(doc, b);
      names[b.key] = name;
      plates.push({
        key: b.key,
        name,
        kind: el.kind,
        thickness: el.report.thickness,
        area: el.report.area,
        volume: vol,
        material: mat.label,
        density: mat.density,
        mass: resolvedBodyMassG(doc, b, vol, mat.density),
      });
    } else if (el.kind === 'weld-bead') {
      const vol = b.volume !== null && Number.isFinite(b.volume) ? b.volume : (Number.isFinite(el.report.volume) ? el.report.volume : 0);
      const nomVol = Number.isFinite(el.report.nominalVolume) ? el.report.nominalVolume : vol;
      const mat = MATERIALS.find(m => m.id === materialIdOf(doc, b)) ?? base;
      const name = bodyName(doc, b);
      names[b.key] = name;
      weldBeads.push({
        key: b.key,
        name,
        leg: el.report.leg,
        throat: el.report.throat,
        seamLength: el.report.seam.length,
        volume: vol,
        nominalVolume: nomVol,
        material: mat.label,
        density: mat.density,
        mass: resolvedBodyMassG(doc, b, vol, mat.density),
      });
    }
  }

  const plateMass = plates.reduce((sum, p) => sum + p.mass, 0);
  const weldBeadVolume = weldBeads.reduce((sum, w) => sum + w.volume, 0);
  const weldBeadMass = weldBeads.reduce((sum, w) => sum + w.mass, 0);
  const totalMassG = memberMass + plateMass + weldBeadMass;
  const summary: CutListMassSummary = {
    memberMass,
    plateCount: plates.length,
    plateMass,
    weldBeadCount: weldBeads.length,
    weldBeadVolume,
    weldBeadMass,
    totalMass: totalMassG,
    totalMassG,
    totalMassKg: totalMassG / 1000,
  };

  return { ...baseList, names, densityEstimate: true, plates, weldBeads, summary };
}

/** The drawing tables' 'cut-list' source: the part's frame members (evaluated when the bodies are not given). */
export function cutListSource(ctx: { doc: StudioDoc; bodies?: readonly BodyResult[] }): TableContent | { error: string } {
  const e = ctx.bodies ? null : evaluatePart(ctx.doc, 0), bodies = ctx.bodies ?? (e?.ok ? e.bodies : []);
  const list = partCutList(ctx.doc, bodies);
  return list ? cutListTable(list) : { error: 'no frame members (make a frame or a structural member)' };
}
