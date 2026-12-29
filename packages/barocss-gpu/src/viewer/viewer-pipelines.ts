import type { Device, Pipeline } from './gpu.js';
import { INSTANCE_STRIDE, ViewerError } from './scene.js';
import {
  OBJECT_BYTES,
  capProbeSamplesWGSL,
  depthCopyWGSL,
  gridWGSL,
  labelWGSL,
  lineWGSL,
  oitWGSL,
  outputWGSL,
  pickWGSL,
  pointWGSL,
  surfaceWGSL,
} from './shaders.js';
import { REFRACT_PARAMS_BYTES } from './transmissive-layers.js';
import {
  CAP_SAMPLES_FORMAT,
  OIT_ACCUM,
  OIT_REVEAL,
  SAMPLES,
  SCENE_FORMAT,
  type PipelineKey,
  type SurfaceDescriptorFn,
  type ViewerPipelineBundle,
} from './viewer-types.js';

export async function createViewerPipelines(
  d: Device,
  format: string,
  antialias: boolean,
): Promise<ViewerPipelineBundle> {
  const pipelines = new Map<PipelineKey, Pipeline>();
  const modules = {
    surface: d.createShaderModule({ code: surfaceWGSL(), label: 'viewer surface' }),
    refract: d.createShaderModule({ code: surfaceWGSL(undefined, false, true), label: 'viewer refract surface' }),
    line: d.createShaderModule({ code: lineWGSL, label: 'viewer line' }),
    point: d.createShaderModule({ code: pointWGSL, label: 'viewer point' }),
    label: d.createShaderModule({ code: labelWGSL, label: 'viewer label' }),
    pick: d.createShaderModule({ code: pickWGSL, label: 'viewer pick' }),
  };
  const capModules = !antialias ? { surface: modules.surface, probe: modules.pick } : {
    surface: d.createShaderModule({ code: surfaceWGSL(undefined, true), label: 'viewer cap samples' }),
    probe: d.createShaderModule({ code: capProbeSamplesWGSL, label: 'viewer cap probe samples' }),
  };
  // (Each module checked once: without antialias the caps reuse the surface and pick modules, and a second
  // getCompilationInfo on one module never settles in Chrome — the viewer then never started.)
  const checked = new Set<object>();
  for (const [name, m] of [...Object.entries(modules), ...Object.entries(capModules)]) {
    if (checked.has(m)) continue;
    checked.add(m);
    const errors = (await m.getCompilationInfo()).messages.filter(x => x.type === 'error');
    if (errors.length) throw new ViewerError('SHADER', `${name} shader: ${errors.map(e => `${e.lineNum}: ${e.message}`).join('; ')}`);
  }
  const frameLayout = d.createBindGroupLayout({ entries: [
    { binding: 0, visibility: 3, buffer: { type: 'uniform' } },
    { binding: 1, visibility: 2, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
    { binding: 2, visibility: 2, sampler: { type: 'comparison' } },
    { binding: 3, visibility: 2, texture: { sampleType: 'float' } }, { binding: 4, visibility: 2, sampler: { type: 'filtering' } },
    { binding: 5, visibility: 2, texture: { sampleType: 'unfilterable-float' } },
    { binding: 6, visibility: 2, texture: { sampleType: 'uint', multisampled: true } },
    { binding: 7, visibility: 2, texture: { sampleType: 'float' } }, { binding: 8, visibility: 2, texture: { sampleType: 'float' } },
  ] });
  const objectLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: OBJECT_BYTES } }] });
  const layout = d.createPipelineLayout({ bindGroupLayouts: [frameLayout, objectLayout] });
  // Surfaces add the material's colour map.
  const materialLayout = d.createBindGroupLayout({ entries: [
    { binding: 0, visibility: 2, texture: { sampleType: 'float' } }, { binding: 1, visibility: 2, sampler: { type: 'filtering' } },
    { binding: 2, visibility: 2, buffer: { type: 'uniform', minBindingSize: 64 } },
    ...[3, 5, 7].flatMap(binding => [
      { binding, visibility: 2, texture: { sampleType: 'float' } },
      { binding: binding + 1, visibility: 2, sampler: { type: 'filtering' } },
    ]),
    { binding: 9, visibility: 2, buffer: { type: 'uniform', minBindingSize: 16 } },
  ] });
  const surfaceLayout = d.createPipelineLayout({ bindGroupLayouts: [frameLayout, objectLayout, materialLayout] });
  const refractLayout = d.createBindGroupLayout({ entries: [
    { binding: 0, visibility: 2, texture: { sampleType: 'float' } },
    { binding: 1, visibility: 2, sampler: { type: 'filtering' } },
    { binding: 2, visibility: 2, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: REFRACT_PARAMS_BYTES } },
  ] });
  const refractSurfaceLayout = d.createPipelineLayout({ bindGroupLayouts: [frameLayout, objectLayout, materialLayout, refractLayout] });
  // Labels add the glyph atlas (G15).
  const atlasLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: { sampleType: 'float' } }, { binding: 1, visibility: 2, sampler: { type: 'filtering' } }] });
  const labelLayout = d.createPipelineLayout({ bindGroupLayouts: [frameLayout, objectLayout, atlasLayout] });
  const instance = { arrayStride: INSTANCE_STRIDE, stepMode: 'instance', attributes: [
    ...[0, 1, 2, 3].map(k => ({ shaderLocation: 3 + k, offset: k * 16, format: 'float32x4' })), { shaderLocation: 7, offset: 64, format: 'unorm8x4' },
  ] };
  const position = { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
  // Surfaces: position, normal, colour, instance. Pick, mask and shadow passes: position, instance.
  const vertex = (module: object) => ({
    module, entryPoint: 'vs',
    buffers: [position, { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }, { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'unorm8x4' }] }, instance,
      { arrayStride: 8, attributes: [{ shaderLocation: 8, offset: 0, format: 'float32x2' }] }],
  });
  const positionOnly = (module: object) => ({ module, entryPoint: 'vs', buffers: [position, instance] });
  // Premultiplied colour over the target.
  const blend = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
  const ms = { count: !antialias ? 1 : SAMPLES };
  const make = (key: PipelineKey, desc: object) => d.createRenderPipelineAsync({
    label: `viewer ${key}`,
    layout: key.startsWith('litRefract') ? refractSurfaceLayout : /^(lit|unlit|catcher|depthOnly|depthCap)/.test(key) ? surfaceLayout : layout,
    ...desc,
  }).then(p => { pipelines.set(key, p); });
  const jobs: Promise<void>[] = [];
  d.pushErrorScope('validation');
  // (G11's order-independent variant: the accumulation summed, the revealage multiplied, in any order.)
  const oitTargets = [
    { format: OIT_ACCUM, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } },
    { format: OIT_REVEAL, blend: { color: { srcFactor: 'zero', dstFactor: 'one-minus-src' }, alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src' } } },
  ];
  const surfaceDescriptor: SurfaceDescriptorFn = (module, lit, two, t, decal = false) => ({
    vertex: vertex(module),
    fragment: t === 'oit'
      ? { module, entryPoint: lit ? 'fsLitOit' : 'fsUnlitOit', targets: oitTargets }
      : { module, entryPoint: lit ? 'fsLit' : 'fsUnlit', targets: [{ format: SCENE_FORMAT, ...(t ? { blend } : {}) }] },
    primitive: { topology: 'triangle-list', cullMode: two ? 'none' : 'back', frontFace: 'ccw' },
    // Faces sit a little behind lines drawn on them (reversed depth: lower is further); a decal a little in front (G12).
    depthStencil: { format: 'depth32float', depthWriteEnabled: !t, depthCompare: 'greater-equal', depthBias: decal ? 2 : -2, depthBiasSlopeScale: decal ? 1.5 : -1.5 },
    multisample: ms,
  });
  for (const lit of [true, false]) for (const two of [false, true]) for (const t of [false, true, 'oit' as const]) for (const decal of [false, true])
    jobs.push(make(`${lit ? 'lit' : 'unlit'}${two ? '2' : ''}${t === 'oit' ? 'O' : t ? 'T' : ''}${decal ? 'D' : ''}`, surfaceDescriptor(modules.surface, lit, two, t, decal)));
  for (const two of [false, true]) jobs.push(make(two ? 'litRefract2' : 'litRefract', {
    vertex: vertex(modules.refract),
    fragment: { module: modules.refract, entryPoint: 'fsLitRefract', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list', cullMode: two ? 'none' : 'back', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal', depthBias: -2, depthBiasSlopeScale: -1.5 },
    multisample: ms,
  }));
  // CAD line-only views: keep surface depth, including clipped faces, without painting a colour plane.
  for (const two of [false, true]) jobs.push(make(two ? 'depthOnly2' : 'depthOnly', {
    vertex: vertex(modules.surface),
    fragment: { module: modules.surface, entryPoint: 'fsUnlit', targets: [{ format: SCENE_FORMAT, writeMask: 0 }] },
    primitive: { topology: 'triangle-list', cullMode: two ? 'none' : 'back', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal', depthBias: -2, depthBiasSlopeScale: -1.5 },
    multisample: ms,
  }));
  const depthCopyModule = d.createShaderModule({ code: depthCopyWGSL(antialias), label: 'viewer depth copy' });
  jobs.push(d.createRenderPipelineAsync({
    label: 'viewer depth copy', layout: 'auto',
    vertex: { module: depthCopyModule, entryPoint: 'vs' },
    fragment: { module: depthCopyModule, entryPoint: 'fs', targets: [] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
    multisample: ms,
  }).then(p => { pipelines.set('depthCopy', p); }));
  const oitModule = d.createShaderModule({ code: oitWGSL, label: 'viewer oit' });
  jobs.push(d.createRenderPipelineAsync({
    label: 'viewer oit composite', layout: 'auto',
    vertex: { module: oitModule, entryPoint: 'vs' },
    fragment: { module: oitModule, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
    multisample: ms,
  }).then(p => { pipelines.set('oitComposite', p); }));
  jobs.push(make('catcher', {
    vertex: vertex(modules.surface),
    fragment: { module: modules.surface, entryPoint: 'fsShadow', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
    multisample: ms,
  }));
  for (const t of [false, true, 'over' as const, 'hidden' as const]) jobs.push(make(t === 'over' ? 'lineOver' : t === 'hidden' ? 'lineHidden' : t ? 'lineT' : 'line', {
    vertex: {
      module: modules.line, entryPoint: 'vs',
      buffers: [{ arrayStride: 32, stepMode: 'instance', attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'unorm8x4' }, { shaderLocation: 3, offset: 28, format: 'unorm8x4' },
      ] }],
    },
    fragment: { module: modules.line, entryPoint: t === 'hidden' ? 'fsHidden' : 'fs', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list' },
    // Lines test depth but do not write it: no occlusion halos around them. (Over the scene: not tested; their hidden
    // parts: only behind a surface.)
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: t === 'over' ? 'always' : t === 'hidden' ? 'less' : 'greater-equal' },
    multisample: ms,
  }));
  // A curved surface's contour (G8): its triangles an instance each, the segment found in the vertex shader; as lines.
  for (const t of [false, true, 'over' as const, 'hidden' as const]) jobs.push(make(t === 'over' ? 'contourOver' : t === 'hidden' ? 'contourHidden' : t ? 'contourT' : 'contour', {
    vertex: {
      module: modules.line, entryPoint: 'vsContour',
      buffers: [{ arrayStride: 72, stepMode: 'instance', attributes: [0, 1, 2, 3, 4, 5].map(k => ({ shaderLocation: k, offset: 12 * k, format: 'float32x3' })) }],
    },
    fragment: { module: modules.line, entryPoint: t === 'hidden' ? 'fsHidden' : 'fs', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: t === 'over' ? 'always' : t === 'hidden' ? 'less' : 'greater-equal' },
    multisample: ms,
  }));
  // Points (G8): a screen-space quad each, blended (their edges and borders are coverage); tested like lines, over the
  // scene, or only behind surfaces (their hidden parts).
  for (const k of ['point', 'pointOver', 'pointHidden'] as const) jobs.push(make(k, {
    vertex: {
      module: modules.point, entryPoint: 'vs',
      buffers: [{ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'unorm8x4' }] }],
    },
    fragment: { module: modules.point, entryPoint: k === 'pointHidden' ? 'fsHidden' : 'fs', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: k === 'pointOver' ? 'always' : k === 'pointHidden' ? 'less' : 'greater-equal' },
    multisample: ms,
  }));
  // Labels (G15): glyph and box quads, blended; tested like points, over the scene, or only behind surfaces.
  for (const k of ['label', 'labelOver', 'labelHidden'] as const) jobs.push(d.createRenderPipelineAsync({
    label: `viewer ${k}`, layout: labelLayout,
    vertex: {
      module: modules.label, entryPoint: 'vs',
      buffers: [{ arrayStride: 80, stepMode: 'instance', attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'unorm8x4' }, { shaderLocation: 2, offset: 16, format: 'float32x4' },
        { shaderLocation: 3, offset: 32, format: 'float32x4' }, { shaderLocation: 4, offset: 48, format: 'float32x4' }, { shaderLocation: 5, offset: 64, format: 'float32x4' },
      ] }],
    },
    fragment: { module: modules.label, entryPoint: k === 'labelHidden' ? 'fsHidden' : 'fs', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: k === 'labelOver' ? 'always' : k === 'labelHidden' ? 'less' : 'greater-equal' },
    multisample: ms,
  }).then(p => { pipelines.set(k, p); }));
  for (const manual of [false, true]) for (const two of [false, true]) jobs.push(make(manual ? (two ? 'pickManual2' : 'pickManual') : (two ? 'pick2' : 'pick'), {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: manual ? 'fsManual' : 'fs', targets: [{ format: 'r32uint' }, { format: 'r32float' }, { format: 'r32uint' }] },
    primitive: { topology: 'triangle-list', cullMode: two ? 'none' : 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  }));
  const gridModule = d.createShaderModule({ code: gridWGSL, label: 'viewer grid' });
  jobs.push(make('grid', {
    vertex: { module: gridModule, entryPoint: 'vs' },
    fragment: { module: gridModule, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT, blend }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
    multisample: ms,
  }));
  // Colour-mapped surfaces (G6): position, normal, instance, scalar (location 9); one- and two-sided.
  for (const two of [false, true]) jobs.push(make(two ? 'litMap2' : 'litMap', {
    vertex: { module: modules.surface, entryPoint: 'vsMap', buffers: [position, { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }, instance, { arrayStride: 4, attributes: [{ shaderLocation: 9, offset: 0, format: 'float32' }] }] },
    fragment: { module: modules.surface, entryPoint: 'fsMap', targets: [{ format: SCENE_FORMAT }] },
    primitive: { topology: 'triangle-list', cullMode: two ? 'none' : 'back', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal', depthBias: -2, depthBiasSlopeScale: -1.5 },
    multisample: ms,
  }));
  // Caps (G2): a kept back face seen through the cut, at the plane's depth (written by the fragment).
  for (const depthOnly of [false, true]) jobs.push(make(depthOnly ? 'depthCap' : 'litCap', {
    vertex: vertex(capModules.surface),
    fragment: { module: capModules.surface, entryPoint: 'fsCap', targets: [{ format: SCENE_FORMAT, ...(depthOnly ? { writeMask: 0 } : {}) }] },
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal' },
    multisample: ms,
  }));
  // (A see-through mesh's caps, G19.4: in the order-independent pass, tested against the opaque depth, none written.)
  jobs.push(make('oitCap', {
    vertex: vertex(capModules.surface),
    fragment: { module: capModules.surface, entryPoint: 'fsCapOit', targets: oitTargets },
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
    multisample: ms,
  }));
  // (The caps' probe, G19: the capped meshes' faces, both sides, unclipped.)
  jobs.push(make('capFront', {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: 'fsCapProbe', targets: [{ format: 'rg32float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  }));
  if (ms.count > 1) jobs.push(make('capFrontSamples', {
    vertex: positionOnly(capModules.probe),
    fragment: { module: capModules.probe, entryPoint: 'fsCapProbe', targets: [{ format: CAP_SAMPLES_FORMAT }] },
    primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    multisample: ms,
  }));
  for (const manual of [false, true]) jobs.push(make(manual ? 'capPickManual' : 'capPick', {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: manual ? 'fsCapPickManual' : 'fsCapPick', targets: [{ format: 'r32uint' }, { format: 'r32float' }, { format: 'r32uint' }] },
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  }));
  jobs.push(make('capMask', {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: 'fsCapMask', targets: [{ format: 'r32uint' }] },
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  }));
  // (G19.4: the caps' probe from the light — the shadow map's depth, nearer smaller — and the caps into the shadow map.)
  jobs.push(make('shadowProbe', {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: 'fsCapProbe', targets: [{ format: 'rg32float' }], constants: { nearer: -1 } },
    primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  }));
  jobs.push(make('shadowCap', {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: 'fsCapShadow', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  }));
  jobs.push(make('shadow', {
    vertex: positionOnly(modules.pick),
    // (Depth only; the fragment drops what the clip plane cuts away.)
    fragment: { module: modules.pick, entryPoint: 'fsDepth', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2 },
  }));
  for (const two of [false, true]) jobs.push(make(two ? 'mask2' : 'mask', {
    vertex: positionOnly(modules.pick),
    fragment: { module: modules.pick, entryPoint: 'fsMask', targets: [{ format: 'r32uint' }] },
    primitive: { topology: 'triangle-list', cullMode: two ? 'none' : 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  }));
  const output = d.createShaderModule({ code: outputWGSL(antialias), label: 'viewer output' });
  jobs.push(d.createRenderPipelineAsync({
    label: 'viewer output', layout: 'auto',
    vertex: { module: output, entryPoint: 'vs' },
    fragment: { module: output, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  }).then(p => { pipelines.set('output', p); }));
  const results = await Promise.allSettled(jobs);
  const scope = await d.popErrorScope();
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed || scope) throw new ViewerError('PIPELINE', String(failed ? (failed.reason as Error)?.message ?? failed.reason : scope!.message));
  return { pipelines, materialLayout, surfaceLayout, refractLayout, atlasLayout, surfaceDescriptor };
}
