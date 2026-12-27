// IM8b (O108): a casting's pattern — the part with its machining allowance on the faces marked machined (each flat face
// moved out by it, the studio's offset-face), then scaled up by the shrinkage about the part's box centre (the studio's
// scale); written as a document (its STEP is the pattern's) and `pattern.json`, the factors, their bands and pages.
import { refOf } from '../doc/bodyRef';
import { withNode } from '../doc/graph';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import type { Evaluate } from '../engine/evalMemo';
import { captureSignatures } from '../engine/references';
import { materialIdOf } from '../util/bodyLook';
import { materialData } from '../doc/materials';
import { castingProfileOf, hasCastingRules, noCastingRules } from '../engine/castingRuleRows';
import { faceProfile } from '../sketch/faceProfile';
import { machinedFaces, machiningOf, machiningView, partExtent, shrinkByDimension, shrinkOf, shrinkView, type MachiningAllowance, type ShrinkAllowance } from './allowances';
import { r6 } from '../util/round';

export type PatternCode = 'PATTERN_NOT_CASTING' | 'PATTERN_ONE_BODY' | 'PATTERN_MATERIAL' | 'PATTERN_SHRINK' | 'PATTERN_ALLOWANCE' | 'PATTERN_FACE' | 'PATTERN_BUILD';
export interface PatternFile {
  readonly format: 'barocss-pattern'; readonly version: 1; readonly process: string; readonly material: string; readonly family: string;
  readonly shrink: Omit<ShrinkAllowance, never> & { readonly factor: number; readonly simplification: string; readonly byDimension: readonly { axis: string; extent: number; factor: number; band: string }[] };
  readonly machining: (Omit<MachiningAllowance, never> & { readonly faces: readonly string[] }) | null;
  readonly pivot: readonly number[]; readonly part: { readonly min: readonly number[]; readonly max: readonly number[] }; readonly pattern: { readonly min: readonly number[]; readonly max: readonly number[] };
  readonly note: string;
}
export type PatternResult = { ok: true; doc: StudioDoc; bodies: BodyResult[]; file: PatternFile } | { ok: false; code: PatternCode; message: string };

const failed = (code: PatternCode, message: string): PatternResult => ({ ok: false, code, message });

/** The pattern of a one-body cast part: its machining allowance on the marked flat faces, then its shrinkage. */
export async function patternOf(doc: StudioDoc, bodies: readonly BodyResult[], evaluate: Evaluate): Promise<PatternResult> {
  const profile = castingProfileOf(doc, doc.process);
  if (profile?.id === 'sand-casting' && !hasCastingRules(doc, profile.id)) return failed('PATTERN_NOT_CASTING', noCastingRules(profile.id));
  if (!profile?.allowances) return failed('PATTERN_NOT_CASTING', `${profile ? profile.label : 'no process'}: a pattern needs a casting process with allowance tables (sand casting)`);
  if (bodies.length !== 1) return failed('PATTERN_ONE_BODY', `a pattern is of one body; the part has ${bodies.length}`);
  const id = materialIdOf(doc, bodies[0]) ?? null, m = id ? materialData(id) : undefined;
  if (!m?.castFamily) return failed('PATTERN_MATERIAL', m ? `${m.label} is not a casting alloy` : 'the material is not set (set_material): none is assumed');
  const box = partExtent(bodies), family = m.castFamily;
  const shrink = shrinkOf(doc, profile, family, box.largest);
  if (!shrink.ok) return failed('PATTERN_SHRINK', shrink.why);
  const marked = machinedFaces(doc, bodies);
  if (marked.missing.length) return failed('PATTERN_FACE', `marked machined but not on the part: ${marked.missing.join(', ')}`);
  const curved = marked.found.filter(f => !f.flat);
  if (curved.length) return failed('PATTERN_FACE', `only flat faces take a machining allowance here: ${curved.map(f => f.name).join(', ')}`);
  const machining = marked.found.length ? machiningOf(doc, profile, family, box.largest) : null;
  if (machining && !machining.ok) return failed('PATTERN_ALLOWANCE', machining.why);
  let curDoc = doc;
  let curBodies: BodyResult[] = [...bodies];
  const apply = async (nextDoc: StudioDoc, label: string): Promise<string | null> => {
    const res = await evaluate(nextDoc);
    if (!res) return `${label}: cancelled`;
    if (!res.ok) return `${label}: ${res.error.detail ?? res.error.title}`;
    curDoc = nextDoc;
    curBodies = [...res.bodies];
    return null;
  };
  // (Each machined face out by the allowance, then the whole scaled about the part's box centre.)
  if (machining?.ok) {
    for (const f of marked.found) {
      if (curBodies.length !== 1) return failed('PATTERN_BUILD', `the allowance left ${curBodies.length} bodies`);
      if (!curBodies[0].ref) return failed('PATTERN_BUILD', `${f.name}: body has no feature reference`);
      const parentRef = refOf(curBodies[0]);
      const directDoc = captureSignatures(
        withNode(curDoc, { kind: 'offset-face', parent: parentRef, faces: [f.name], distance: machining.value }),
        curBodies,
      );
      let why = await apply(directDoc, f.name);
      if (why && machining.value > 0) {
        // Fallback matching run_command "offset-face" for flat faces where direct offset-face does not apply:
        // extrude the face's outer profile outward by the allowance and union it onto the body.
        const faceIdx = curBodies[0].mesh.faces.findIndex(fc => fc.name === f.name);
        const profile = faceIdx >= 0 ? faceProfile(curBodies[0].mesh, faceIdx) : null;
        if (!profile) return failed('PATTERN_BUILD', why);
        const withSk = withNode(curDoc, { ...profile, on: parentRef });
        const skIdx = withSk.nodes.length - 1;
        const withExt = withNode(withSk, { kind: 'extrude', sketch: skIdx, height: machining.value });
        const extIdx = withExt.nodes.length - 1;
        const withUnion = withNode(withExt, { kind: 'union', left: parentRef, right: { node: extIdx, side: 'solid' } });
        why = await apply(withUnion, f.name);
      }
      if (why) return failed('PATTERN_BUILD', why);
    }
  }
  if (curBodies.length !== 1) return failed('PATTERN_BUILD', `the allowance left ${curBodies.length} bodies`);
  if (!curBodies[0].ref) return failed('PATTERN_BUILD', 'scale: body has no feature reference');
  const pivot = [0, 1, 2].map(k => r6((box.min[k] + box.max[k]) / 2)) as [number, number, number];
  const factor = 1 + shrink.ratio;
  const why = await apply(withNode(curDoc, { kind: 'scale', parent: refOf(curBodies[0]), factor, pivot }), 'scale');
  if (why) return failed('PATTERN_BUILD', why);
  const after = partExtent(curBodies), sv = shrinkView(shrink);
  const file: PatternFile = {
    format: 'barocss-pattern', version: 1, process: profile.id, material: m.id, family,
    shrink: { ...sv, ratio: r6(sv.ratio), factor: r6(factor), simplification: 'one factor by the largest extent, for the whole pattern; a pattern maker may scale each dimension by its own band (byDimension)', byDimension: sv.basis === 'table' ? shrinkByDimension(doc, profile, family, bodies) : [] },
    machining: machining?.ok ? { ...machiningView(machining), faces: marked.found.map(f => f.name) } : null,
    pivot, part: { min: box.min.map(r6), max: box.max.map(r6) }, pattern: { min: after.min.map(r6), max: after.max.map(r6) },
    note: `the pattern: ${machining?.ok ? `${machining.value} mm on ${marked.found.length} machined face${marked.found.length === 1 ? '' : 's'}, then ` : ''}scaled ${r6(factor)} about the part's box centre; check the values with your foundry`,
  };
  return { ok: true, doc: curDoc, bodies: curBodies, file };
}
