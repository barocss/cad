// Font glyph loop and text/relief/surface-emboss feature expansion.
import { CadNumericPolicy, CadPartLimits } from '@barocss/cad';
import { isBuiltinFontSource } from '../doc/fontSource';
import { readFontSource } from './font/source';
import { buildVectorFontProfiles, buildVectorTextStrokes } from './font/vectorFont';
import { buildFontProfiles, type FontProfileComponent, type FontProfileLine } from './font/profiles';
import { cross, dot, scale, sub, unit } from './vec3';
import type { CadPartFeature } from '@barocss/cad';
import { dimNumber, holeCentres, type TextNode, type TextReliefNode, type SurfaceEmbossNode, type DocPlane, type ModelNode } from '../doc/types';
import { textNodeProblem, textReliefNodeProblem } from '../doc/validate';
import { surfaceEmbossNodeProblem, surfaceEmbossOrderProblem } from './surfaceEmboss';
import { featureId } from '../doc/ids';
import { refusal } from './refusal';
import { current, library, params, id, ref, expectOf, textValue, resolveFeatureDims, placementOf } from './partConversionState';
import { boltFeatures, nutFeatures } from './partFastenerLowering';
import { featureOf } from './partFeatureMechanical';

function textSnap(point: [number, number, number]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = Math.abs(point[i]) < 1e-12 ? 0 : Math.abs(Math.abs(point[i]) - 1) < 1e-12 ? Math.sign(point[i]) : point[i];
  return out;
}
/** Match the existing native sketch frame normalization before checking placed bottom/top coordinates. */
function textAxes(plane?: DocPlane): readonly [readonly number[], readonly number[], readonly number[], readonly number[]] {
  if (!plane) return [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]];
  const normal = textSnap(unit(plane.normal)), x0 = unit(plane.xAxis), projection = dot(x0, normal);
  if (Math.abs(projection) > 1e-9) throw refusal('BAD_VALUE', 'Text solid: the normalized plane axes must be perpendicular.', { source: 'text-solid' });
  const x = textSnap(unit(sub(x0, scale(normal, projection)))), y = textSnap(cross(normal, x));
  return [x, y, normal, plane.origin];
}
function textLoop(loop: readonly FontProfileLine[], height: number, axes: ReturnType<typeof textAxes>): void {
  if (loop.length < 3 || loop.length > CadPartLimits.points) throw refusal('LIMIT', 'Text solid: a component boundary exceeds the native loop budget.', { source: 'text-solid' });
  for (let i = 0; i < loop.length; i++) {
    const point = loop[i].start, next = loop[(i + 1) % loop.length].start;
    if (loop[i].kind !== 'line' || Math.hypot(point[0] - next[0], point[1] - next[1]) < 1e-4) throw refusal('BAD_VALUE', 'Text solid: a generated edge fails native line admission.', { source: 'text-solid' });
    for (let k = 0; k < 2; k++) if (!Number.isFinite(point[k]) || Math.abs(point[k]) > CadPartLimits.length) throw refusal('LIMIT', 'Text solid: a profile coordinate exceeds the native range.', { source: 'text-solid' });
    for (let k = 0; k < 3; k++) {
      const bottom = axes[0][k] * point[0] + axes[1][k] * point[1] + axes[3][k], top = axes[0][k] * point[0] + axes[1][k] * point[1] + axes[2][k] * height + axes[3][k];
      if (!Number.isFinite(bottom) || !Number.isFinite(top) || Math.abs(bottom) > CadNumericPolicy.coordinateAbs || Math.abs(top) > CadNumericPolicy.coordinateAbs) throw refusal('LIMIT', 'Text solid: a placed bottom or top coordinate exceeds the CAD range.', { source: 'text-solid' });
    }
  }
}
function textComponent(component: FontProfileComponent, height: number, axes: ReturnType<typeof textAxes>): void {
  if (component.holes.length > CadPartLimits.edges) throw refusal('LIMIT', 'Text solid: a component exceeds the native hole-loop budget.', { source: 'text-solid' });
  textLoop(component.outer, height, axes);
  for (let i = 0; i < component.holes.length; i++) textLoop(component.holes[i], height, axes);
}
function textInternalId(prefix: string, role: 'sketch' | 'extrude' | 'union', reserved: ReadonlySet<string>): string {
  const own = `${prefix}_${role}`;
  if (own.length > 64 || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(own)) throw refusal('LIMIT', 'Text solid: an internal feature id exceeds native admission.', { source: 'text-solid' });
  if (reserved.has(own)) throw refusal('BAD_REFERENCE', 'Text solid: an internal feature id conflicts with an authored feature.', { source: 'text-solid' });
  return own;
}
function textProfiles(node: TextNode | TextReliefNode) {
  const size = textValue(node.size);
  const tracking = node.tracking === undefined ? undefined : textValue(node.tracking);
  const strokeWidth = node.strokeWidth === undefined ? undefined : textValue(node.strokeWidth);
  if (node.font === undefined || isBuiltinFontSource(node.font)) {
    return buildVectorFontProfiles(node.text, {
      fontId: node.font?.builtin,
      size,
      ...(tracking === undefined ? {} : { tracking }),
      ...(strokeWidth === undefined ? {} : { strokeWidth }),
      ...(node.tolerance === undefined ? {} : { tolerance: node.tolerance }),
    });
  }
  return buildFontProfiles(readFontSource(node.font), node.text,
    { size, tolerance: node.tolerance ?? 0.01, ...(tracking === undefined ? {} : { tracking }) });
}
export function textFeatures(node: TextNode, index: number, available: number): CadPartFeature[] {
  const problem = textNodeProblem(node, params);
  if (problem) throw refusal('BAD_VALUE', problem, { source: 'text-solid' });
  const style = node.style ?? 'outline';
  if (style === 'single-line' || style === 'skeleton') {
    const size = textValue(node.size);
    const tracking = node.tracking === undefined ? undefined : textValue(node.tracking);
    const strokeRun = buildVectorTextStrokes(node.text, {
      fontId: node.font && isBuiltinFontSource(node.font) ? node.font.builtin : undefined,
      style,
      size,
      ...(tracking === undefined ? {} : { tracking }),
    });
    if (strokeRun.strokes.length === 0) {
      throw refusal('BAD_VALUE', 'Text solid: the scalar run has no centerline strokes.', { source: 'text-solid' });
    }
    // Single-line / skeleton text emits centerline engraving stroke paths (no double-walled solid extrusion).
    return [];
  }
  const height = textValue(node.height!), run = textProfiles(node);
  let count = 0;
  for (let g = 0; g < run.glyphs.length; g++) count += run.glyphs[g].components.length;
  if (!count) throw refusal('BAD_VALUE', 'Text solid: the scalar run has no filled component.', { source: 'text-solid' });
  const needed = count === 1 ? 3 : 3 * count - 1;
  if (needed > available) throw refusal('LIMIT', `Text solid: expanded components exceed the native ${CadPartLimits.features}-feature budget.`, { source: 'text-solid' });
  const root = id(index), reserved = new Set<string>(), axes = textAxes(node.plane), features: CadPartFeature[] = [];
  for (let i = 0; i < current.length; i++) reserved.add(featureId(current, i));
  let target = '', emitted = 0;
  for (let g = 0; g < run.glyphs.length; g++) for (let c = 0; c < run.glyphs[g].components.length; c++) {
    const component = run.glyphs[g].components[c], prefix = `${root}_g${g}_c${c}`;
    textComponent(component, height, axes);
    const sketch = textInternalId(prefix, 'sketch', reserved), solid = textInternalId(prefix, 'extrude', reserved);
    const plane = node.plane ? { origin: [...node.plane.origin] as [number, number, number], normal: [...node.plane.normal] as [number, number, number], xAxis: [...node.plane.xAxis] as [number, number, number] } : undefined;
    features.push({ id: sketch, kind: 'sketch', profile: 'loop', segments: component.outer, ...(component.holes.length ? { holes: component.holes } : {}), ...(plane ? { plane } : {}) } as CadPartFeature);
    features.push({ id: solid, kind: 'extrude', sketch, height } as CadPartFeature);
    emitted++;
    if (!target) target = solid;
    else {
      const combined = emitted === count ? root : textInternalId(prefix, 'union', reserved);
      features.push({ id: combined, kind: 'union', target, tool: solid } as CadPartFeature); target = combined;
    }
  }
  if (count === 1) features.push({ id: root, kind: 'translate', target, offset: [0, 0, 0] } as CadPartFeature);
  return features;
}
function reliefLoop(loop: readonly FontProfileLine[], at: readonly [number, number]): FontProfileLine[] {
  const out: FontProfileLine[] = [];
  for (let i = 0; i < loop.length; i++) out.push({ kind: 'line', start: [loop[i].start[0] + at[0], loop[i].start[1] + at[1]] });
  return out;
}
export function textReliefFeatures(node: TextReliefNode & Pick<ModelNode, 'sigs'>, index: number, available: number): CadPartFeature[] {
  const problem = textReliefNodeProblem(node, params);
  if (problem) throw refusal('BAD_VALUE', problem, { source: 'text-relief' });
  const name = node.faces[0], signature = node.sigs?.[name];
  if (!signature || (signature.n ?? 1) !== 1) throw refusal('BAD_REFERENCE', 'Text relief: the selected face requires its own stored signature.', { source: 'text-relief' });
  const expected = expectOf(node, node.faces);
  if (!expected.expect?.[name]) throw refusal('BAD_REFERENCE', 'Text relief: the selected face expectation is unavailable.', { source: 'text-relief' });
  const run = textProfiles(node), at: [number, number] = [textValue(node.at[0]), textValue(node.at[1])];
  let count = 0;
  for (let g = 0; g < run.glyphs.length; g++) count += run.glyphs[g].components.length;
  if (!count) throw refusal('BAD_VALUE', 'Text relief: the scalar run has no filled component.', { source: 'text-relief' });
  if (count > CadPartLimits.edges) throw refusal('LIMIT', `Text relief: the run exceeds the native ${CadPartLimits.edges}-component relief budget.`, { source: 'text-relief' });
  if (count + 1 > available) throw refusal('LIMIT', `Text relief: expanded components exceed the native ${CadPartLimits.features}-feature budget.`, { source: 'text-relief' });
  const root = id(index), reserved = new Set<string>(), axes = textAxes(), features: CadPartFeature[] = [], sketches: string[] = [];
  for (let i = 0; i < current.length; i++) reserved.add(featureId(current, i));
  for (let g = 0; g < run.glyphs.length; g++) for (let c = 0; c < run.glyphs[g].components.length; c++) {
    const component = run.glyphs[g].components[c], holes: FontProfileLine[][] = [];
    for (let h = 0; h < component.holes.length; h++) holes.push(reliefLoop(component.holes[h], at));
    const placed: FontProfileComponent = { outer: reliefLoop(component.outer, at), holes };
    // Native relief derives the actual top/tool Z bounds. Model checks the placed XY profile here only.
    textComponent(placed, 0, axes);
    const sketch = textInternalId(`${root}_g${g}_c${c}`, 'sketch', reserved);
    sketches.push(sketch);
    features.push({ id: sketch, kind: 'sketch', profile: 'loop', segments: placed.outer, ...(holes.length ? { holes } : {}) });
  }
  features.push({ id: root, kind: 'profile-relief', target: ref(node.parent), faces: [name], sketches,
    depth: structuredClone(node.depth), mode: node.mode, clearance: node.tolerance ?? 0.01, ...expected });
  return features;
}
export function checkTextExpansion(features: readonly CadPartFeature[]): void {
  if (features.length > CadPartLimits.features) throw refusal('LIMIT', `Text solid: the complete part exceeds the native ${CadPartLimits.features}-feature budget.`, { source: 'text-solid' });
  const parameters = Object.keys(params);
  if (parameters.length > CadPartLimits.parameters) throw refusal('LIMIT', 'Text solid: the part exceeds the native parameter budget.', { source: 'text-solid' });
  for (const name of parameters) if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name) || !Number.isFinite(params[name]) || Math.abs(params[name]) > CadPartLimits.length) throw refusal('BAD_VALUE', 'Text solid: a part parameter fails native admission.', { source: 'text-solid' });
  const ids = new Set<string>();
  for (const feature of features) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(feature.id)) throw refusal('BAD_REFERENCE', 'Text solid: an expanded feature id fails native admission.', { source: 'text-solid' });
    if (ids.has(feature.id)) throw refusal('BAD_REFERENCE', 'Text solid: expanded feature ids are not unique.', { source: 'text-solid' });
    ids.add(feature.id);
  }
}
export function surfaceEmbossTextFeatures(node: SurfaceEmbossNode & Pick<ModelNode, 'sigs'>, index: number, available: number): CadPartFeature[] {
  const problem = surfaceEmbossNodeProblem(node, params) ?? surfaceEmbossOrderProblem(node, index);
  if (problem) throw refusal('BAD_VALUE', problem, { source: 'surface-emboss' });
  const tSpec = node.text!;
  const size = textValue(tSpec.size);
  const tracking = tSpec.tracking !== undefined ? textValue(tSpec.tracking) : undefined;
  const font = readFontSource(tSpec.font);
  const run = buildFontProfiles(font, tSpec.text, { size, tolerance: tSpec.tolerance, ...(tracking !== undefined ? { tracking } : {}) });
  const at: [number, number] = tSpec.at ? [textValue(tSpec.at[0]), textValue(tSpec.at[1])] : [0, 0];
  let count = 0;
  for (let g = 0; g < run.glyphs.length; g++) count += run.glyphs[g].components.length;
  if (!count) throw refusal('BAD_VALUE', 'Surface emboss: the scalar text run has no filled component.', { source: 'surface-emboss' });
  if (count > CadPartLimits.edges) throw refusal('LIMIT', `Surface emboss: the text run exceeds the native ${CadPartLimits.edges}-component budget.`, { source: 'surface-emboss' });
  if (count + 1 > available) throw refusal('LIMIT', `Surface emboss: expanded text components exceed the native ${CadPartLimits.features}-feature budget.`, { source: 'surface-emboss' });
  const root = id(index), reserved = new Set<string>(), axes = textAxes(tSpec.plane), features: CadPartFeature[] = [], sketches: string[] = [];
  for (let i = 0; i < current.length; i++) reserved.add(featureId(current, i));
  for (let g = 0; g < run.glyphs.length; g++) for (let c = 0; c < run.glyphs[g].components.length; c++) {
    const component = run.glyphs[g].components[c], holes: FontProfileLine[][] = [];
    for (let h = 0; h < component.holes.length; h++) holes.push(reliefLoop(component.holes[h], at));
    const placed: FontProfileComponent = { outer: reliefLoop(component.outer, at), holes };
    textComponent(placed, 0, axes);
    const sketch = textInternalId(`${root}_g${g}_c${c}`, 'sketch', reserved);
    sketches.push(sketch);
    features.push({
      id: sketch,
      kind: 'sketch',
      profile: 'loop',
      ...(tSpec.plane ? { plane: tSpec.plane } : {}),
      segments: placed.outer,
      ...(holes.length ? { holes } : {}),
    });
  }
  const opFeature = resolveFeatureDims({
    id: root,
    kind: 'surface-emboss',
    target: ref(node.parent),
    faces: [...node.faces],
    sketches,
    mode: node.mode,
    ...(node.depth !== undefined ? { depth: structuredClone(node.depth) } : {}),
    ...(node.projection !== undefined ? { projection: node.projection } : {}),
    ...(node.direction !== undefined ? { direction: [...node.direction] as [number, number, number] } : {}),
    ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}),
    ...(node.tangentChain ? { tangentChain: true } : {}),
    ...(node.offsetX !== undefined && node.offsetX !== 0 ? { offsetX: node.offsetX } : {}),
    ...(node.offsetY !== undefined && node.offsetY !== 0 ? { offsetY: node.offsetY } : {}),
    ...(node.rotationDeg !== undefined && node.rotationDeg !== 0 ? { rotation: node.rotationDeg } : {}),
    ...expectOf(node, node.faces),
  } as CadPartFeature);
  features.push(opFeature);
  return features;
}

/** A node's kernel features; generated text components remain distinct sketches with local holes. */
export function featuresOf(node: ModelNode, index: number, available: number = CadPartLimits.features): CadPartFeature[] {
  if (node.kind === 'mesh') return [featureOf(node, index, current)];
  if (node.kind === 'text') return textFeatures(node, index, available);
  if (node.kind === 'text-relief') return textReliefFeatures(node, index, available);
  if (node.kind === 'bolt') return boltFeatures(node, index, available);
  if (node.kind === 'nut') return nutFeatures(node, index, available);
  if (node.kind === 'surface-emboss' && node.text !== undefined) return surfaceEmbossTextFeatures(node, index, available);
  if (node.kind === 'library') return [...node.features, ...placementOf(node), resolveFeatureDims(featureOf(node, index, current))];
  if (node.kind !== 'hole' || !node.pattern || node.pattern.count <= 1) return [resolveFeatureDims(featureOf(node, index, current))];
  const centres = holeCentres(node.center.map(v => dimNumber(v, params)), node.pattern), base = resolveFeatureDims(featureOf(node, index, current)) as CadPartFeature & { target: string };
  // (A hole's copies: `base` is a hole; the cast keeps the spread from widening over other kinds with a target and a centre.)
  return centres.map((center, j) => ({ ...base, id: j === centres.length - 1 ? id(index) : `${id(index)}_p${j}`, center, target: j === 0 ? base.target : `${id(index)}_p${j - 1}` }) as CadPartFeature);
}

