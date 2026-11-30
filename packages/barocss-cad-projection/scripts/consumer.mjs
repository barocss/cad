// Verify packed JavaScript and declarations from an external Node process. No install or network access.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../../..');
const require = createRequire(join(process.env.REPO_DEPS_ROOT ?? root, 'package.json'));
const smokeOnly = process.argv.includes('--smoke') || process.env.CONSUMER_MODE === 'smoke';
const temp = mkdtempSync(join(tmpdir(), 'cad-projection-consumer-'));
try {
  for (const name of ['cad', 'cad-projection']) {
    const source = join(root, `packages/barocss-${name}`);
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    execFileSync('pnpm', ['pack', '--pack-destination', temp], { cwd: source, stdio: 'pipe', encoding: 'utf8' });
    const destination = join(temp, `node_modules/@barocss/${name}`);
    mkdirSync(destination, { recursive: true });
    execFileSync('tar', ['-xzf', join(temp, `barocss-${name}-${manifest.version}.tgz`), '-C', destination, '--strip-components=1']);
    const packed = JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8'));
    assert.equal(packed.exports['.'].import, './dist/index.js');
    assert.equal(packed.exports['.'].types, './dist/index.d.ts');
    // A source export must not mask a missing compiled file or declaration.
    rmSync(join(destination, 'src'), { recursive: true, force: true });
  }
  const smoke = `
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { evaluateCadPart, subdBrep, shaftSolid, discCam, spurRack, buildBezierCoonsSurface, buildXYAngleArc } from '@barocss/cad';
import { projectBreps, projectFourViews, projectGeometry, projectGeometryFourViews, projectModel, projectDirectGeometry, renderSvg, renderPng } from '@barocss/cad-projection';
assert.equal(typeof document, 'undefined');
assert.equal(typeof window, 'undefined');
assert.equal(typeof OffscreenCanvas, 'undefined');
Object.defineProperty(globalThis, 'navigator', { configurable: true, get() { throw new Error('No navigator or GPU is allowed'); } });
const part = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 'outline', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 48] },
  { id: 'plate', kind: 'extrude', sketch: 'outline', height: 6 },
  { id: 'bore-a', kind: 'hole', target: 'plate', center: [20, 24], radius: 4 },
  { id: 'bore-b', kind: 'hole', target: 'bore-a', center: [56, 24], radius: 6 },
] });
assert.equal(part.outputs.length, 1);
const breps = part.outputs.map(output => output.brep);
const camera = projectBreps(breps, { camera: { position: [320, -440, 280], target: [100, 0, 100], up: [0, 0, 1] } });
assert.equal(camera.views.length, 1);
assert.equal(projectBreps(breps).views.length, 1);
const cameraPng = await renderPng(camera);
assert.deepEqual([new DataView(cameraPng.buffer, cameraPng.byteOffset).getUint32(16), new DataView(cameraPng.buffer, cameraPng.byteOffset).getUint32(20)], [500, 500]);
writeFileSync('plate-camera.png', cameraPng);
writeFileSync('plate-camera.svg', renderSvg(camera));
const sheet = projectFourViews(breps);
assert.deepEqual(sheet.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
const top = sheet.views.find(view => view.id === 'top').projection;
const rims = new Map();
for (const edge of top.edges) if (edge.circle) for (const piece of edge.pieces) {
  if (!piece.visible || piece.ink === false || piece.curve.kind !== 'arc') continue;
  const key = [...edge.circle.center, edge.circle.radius].map(n => n.toFixed(9)).join(',');
  const rim = rims.get(key) ?? { center: edge.circle.center, radius: edge.circle.radius, normal: edge.circle.normal, sweep: 0 };
  rim.sweep += Math.abs(piece.curve.t1 - piece.curve.t0);
  rims.set(key, rim);
}
const circles = [...rims.values()];
assert.equal(circles.length, 2, 'both top bore rims retain circular geometry');
circles.sort((a, b) => a.radius - b.radius);
for (const [i, circle] of circles.entries()) {
  assert.ok(Math.abs(circle.radius - [4, 6][i]) < 1e-9);
  assert.ok(Math.abs(circle.sweep - 2 * Math.PI) < 1e-9, 'each rim covers one complete circle');
}
assert.ok(sheet.views.find(view => view.id === 'front').projection.edges.some(edge => edge.pieces.some(piece => !piece.visible && piece.ink !== false)), 'the bore walls have hidden ink');
const svg = renderSvg(sheet);
assert.doesNotMatch(svg, /stroke-dasharray/);
const hiddenSvg = renderSvg(sheet, { hiddenLines: true });
assert.match(hiddenSvg, /stroke-dasharray="4 4"/);
assert.match(svg, / A 1 1 /);
assert.doesNotMatch(svg, /<text|<foreignObject|<canvas/);
writeFileSync('plate-four.svg', svg);
writeFileSync('plate-four-hidden.svg', hiddenSvg);
const dimensions = bytes => [new DataView(bytes.buffer, bytes.byteOffset).getUint32(16), new DataView(bytes.buffer, bytes.byteOffset).getUint32(20)];
const png = await renderPng(sheet);
assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
assert.deepEqual(dimensions(png), [1000, 1000]);
writeFileSync('plate-four.png', png);
const hiddenPng = await renderPng(sheet, { hiddenLines: true });
assert.notDeepEqual(png, hiddenPng);
writeFileSync('plate-four-hidden.png', hiddenPng);
for (const view of ['front', 'top', 'right', 'iso']) {
  const single = projectBreps(breps, { view });
  assert.equal(single.views.length, 1);
  const bytes = await renderPng(single, { width: 320, height: 240 });
  assert.deepEqual(dimensions(bytes), [320, 240]);
  writeFileSync('plate-' + view + '.png', bytes);
  writeFileSync('plate-' + view + '.svg', renderSvg(single, { width: 320, height: 240 }));
}
const small = await renderPng(projectBreps(breps, { view: 'top' }), { width: 160, height: 120, padding: 12 });
assert.deepEqual(dimensions(small), [160, 120]);
writeFileSync('plate-small.png', small);
const line = { kind: 'curve', id: 'wire', degree: 1, knots: [0,0,1,1], controlPoints: [[-10,0,0],[10,0,0]], weights: [1,1] };
const plane = { kind: 'surface', id: 'plane', degreeU: 1, degreeV: 1, knotsU: [0,0,1,1], knotsV: [0,0,1,1], controlPoints: [[[-4,-4,2],[-4,4,2]],[[4,-4,2],[4,4,2]]], weights: [[1,1],[1,1]] };
const mixed = projectGeometry([
  {id:'body',kind:'brep',brep:breps[0]},
  {id:'wire',kind:'curve',curve:line,interval:[.1,.9]},
  {id:'sheet',kind:'surface',surface:plane,trims:[{keep:'outside',uv:[[.4,.4],[.6,.4],[.6,.6],[.4,.6]]}]},
  {id:'triangles',kind:'mesh',positions:[-15,-5,1,-12,-5,1,-12,5,1],indices:null,open:true},
  {id:'hidden',kind:'hidden'},
],{view:'top'});
assert.equal(mixed.complete,true);
assert.equal(mixed.partial,false);
assert.equal(mixed.coverage.filter(item=>item.status==='projected').length,4);
assert.equal(mixed.coverage.find(item=>item.id==='hidden').skipped,true);
writeFileSync('mixed.svg',renderSvg(mixed));
writeFileSync('mixed.png',await renderPng(mixed));
writeFileSync('mixed-coverage.json',JSON.stringify({complete:mixed.complete,coverage:mixed.coverage,diagnostics:mixed.diagnostics},null,2));
const model = projectModel({name:'external',version:0,lengthUnit:'mm',objects:[line]});
assert.equal(model.complete,true);
const source = '@model external { version:0; length-unit:mm; @curve #wire { type:nurbs; degree:1; knots:[0,0,1,1]; control-points:[[-10,0,0],[10,0,0]]; weights:[1,1]; } }';
const direct = projectDirectGeometry({sources:{wire:source},objects:[{id:'obj',source:'wire',geometry:'wire'},{id:'hidden',source:'missing',geometry:'missing',hidden:true}]});
assert.equal(direct.complete,true);
assert.equal(direct.coverage[1].skipped,true);
const mixedFour = projectGeometryFourViews([{id:'wire',kind:'curve',curve:line}]);
assert.equal(mixedFour.views.length,4);
const supportCoordinates = [[0,1,13,14],[-6,-5,5,6],[-7,-6,6,7]], supportPositions = [], supportFaces = [], supportVertices = new Map();
const supportVertex = indices => {
  const key=indices.join(',');let id=supportVertices.get(key);
  if(id===undefined){id=supportPositions.length/3;supportVertices.set(key,id);supportPositions.push(...indices.map((index,axis)=>supportCoordinates[axis][index]));}
  return id;
};
const supportSide = (axis,fixed,u,v,reverse) => {
  for(let i=0;i<3;i++)for(let j=0;j<3;j++){
    const corners=[[i,j],[i+1,j],[i+1,j+1],[i,j+1]].map(([a,b])=>{const indices=[0,0,0];indices[axis]=fixed;indices[u]=a;indices[v]=b;return supportVertex(indices);});
    supportFaces.push(reverse?corners.reverse():corners);
  }
};
supportSide(0,0,1,2,true);supportSide(0,3,1,2,false);supportSide(1,0,0,2,false);supportSide(1,3,0,2,true);supportSide(2,0,0,1,true);supportSide(2,3,0,1,false);
const rounded = subdBrep({positions:supportPositions,faces:supportFaces},{id:'rounded'});
const boundaryItems = [{id:'rounded',kind:'brep',brep:rounded}];
const defaultRounded = projectGeometry(boundaryItems);
assert.deepEqual(projectGeometry(boundaryItems,{faceGuides:false}),defaultRounded);
const boundaryRounded = projectGeometry(boundaryItems,{faceGuides:true});
const faceGuideEdges = boundaryRounded.views[0].projection.edges.filter(edge=>edge.faceGuide);
assert.ok(faceGuideEdges.length>0,'packed public option retains illustrative SubD normal-region face guides');
assert.ok(faceGuideEdges.some(edge=>edge.pieces.some(piece=>piece.ink!==false&&piece.visible)));
assert.ok(faceGuideEdges.some(edge=>edge.guideSource?.kind==='normal-region-guide'));
assert.ok(faceGuideEdges.every(edge=>edge.guideSource?.kind==='normal-region-guide'||edge.guideSource?.kind==='native-tangent-join'));
assert.doesNotMatch(renderSvg(boundaryRounded),/stroke-dasharray/);
assert.equal(renderSvg(boundaryRounded),renderSvg(boundaryRounded,{faceGuideStyle:'illustration'}));
assert.notEqual(renderSvg(boundaryRounded,{faceGuideStyle:'continuous'}),renderSvg(boundaryRounded));
writeFileSync('face-guides-continuous.svg',renderSvg(boundaryRounded,{faceGuideStyle:'continuous'}));
writeFileSync('face-guides.svg',renderSvg(boundaryRounded));
writeFileSync('face-guides.png',await renderPng(boundaryRounded));


const fillDocument = projectBreps(breps, { view: 'top', fills: [{bodyIndex:0,color:'#dbeafe'}] });
assert.match(renderSvg(fillDocument), /fill="#dbeafe"/);
assert.doesNotMatch(renderSvg(fillDocument), /<image|data:image|stroke-dasharray/);
assert.notDeepEqual(await renderPng(fillDocument), await renderPng(projectBreps(breps,{view:'top'})));
assert.deepEqual(projectBreps(breps,{fills:[]}),projectBreps(breps));
writeFileSync('selected-fill.svg',renderSvg(fillDocument));
writeFileSync('selected-fill.png',await renderPng(fillDocument));
const face = breps[0].faces[0];
const fillFace = projectBreps(breps,{fills:[{bodyIndex:0,face:face.name??face.id,color:'#dbeafe'}]});
assert.equal(fillFace.views.length,1);
const mixedFilled = projectGeometry([{id:'plate',kind:'brep',brep:breps[0]},{id:'sheet',kind:'surface',surface:plane}],{view:'top',fills:[{item:'plate',color:'#dbeafe'},{item:'sheet',color:'#fed7aa'}]});
assert.equal(mixedFilled.complete,true);
assert.match(renderSvg(mixedFilled),/fill="#dbeafe"/);
assert.match(renderSvg(mixedFilled),/fill="#fed7aa"/);
assert.equal(projectFourViews(breps,{fills:[{bodyIndex:0,color:'#dbeafe'}]}).views.length,4);
assert.equal(projectGeometryFourViews([{id:'plate',kind:'brep',brep:breps[0]}],{fills:[{item:'plate',color:'#dbeafe'}]}).views.length,4);
assert.throws(()=>projectBreps(breps,{fills:[{bodyIndex:0,color:'blue'}]}));
assert.throws(()=>projectGeometry([{id:'plate',kind:'brep',brep:breps[0]}],{fills:[{item:'missing',color:'#dbeafe'}]}));

const directShaft = shaftSolid({ steps: [{ diameter: 20, length: 30 }], holes: [{ diameter: 4, at: 15 }] }, { id: 'sh' });
const directCam = discCam({ baseRadius: 16, follower: 'roller', rollerRadius: 4, thickness: 6, segments: [{ angle: 120, to: 5, law: 'cycloidal' }, { angle: 60 }, { angle: 120, to: 0, law: 'cycloidal' }, { angle: 60 }] }, { id: 'cam' });
const directRack = spurRack({ module: 2, teeth: 4, faceWidth: 6, height: 10, rootPolicy: 'filleted' }, { id: 'rk' });
const directArc = buildXYAngleArc({ id: 'arc', lengthUnit: 'mm', angleUnit: 'rad', centerMM: [0, 0], radiusMM: 12, startAngleRad: 0, sweepAngleRad: Math.PI / 2 });
const mkBez = (id, poles) => ({ kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: poles, weights: [1, 1, 1] });
const directCoons = buildBezierCoonsSurface({
  bottom: mkBez('b', [[0, 0, 0], [5, 0, 3], [10, 0, 0]]),
  top: mkBez('t', [[0, 8, 0], [5, 8, 3], [10, 8, 0]]),
  left: mkBez('l', [[0, 0, 0], [0, 4, 2], [0, 8, 0]]),
  right: mkBez('r', [[10, 0, 0], [10, 4, 2], [10, 8, 0]]),
}, { surfaceId: 'coons' });
const directScene = projectGeometry([
  { id: 'sh', kind: 'brep', brep: directShaft.brep },
  { id: 'cam', kind: 'brep', brep: directCam.brep },
  { id: 'rk', kind: 'brep', brep: directRack.brep },
  { id: 'arc', kind: 'curve', curve: directArc.curve },
  { id: 'coons', kind: 'surface', surface: directCoons.surface },
]);
assert.equal(directScene.complete, true);
assert.ok(renderSvg(directScene).includes('<path'));
assert.deepEqual(dimensions(await renderPng(directScene, { width: 320, height: 240 })), [320, 240]);

writeFileSync('receipt.json', JSON.stringify({ node: process.version, browser: false, gpu: false, hiddenLinesDefault: false, camera: [500, 500], sheet: dimensions(png), single: [320, 240], small: dimensions(small), faceGuideEdges: faceGuideEdges.length, selectedFills: true, directBuilders: true, circles, diagnostics: sheet.diagnostics, notes: sheet.notes }, null, 2));
console.log('Packed Node consumer passed: single camera, explicit four views, two exact circular rims, hidden ink, selected fills, direct builders, SVG, PNG, and small view.');
`;
  writeFileSync(join(temp, 'smoke.mjs'), smoke);
  execFileSync(process.execPath, [join(temp, 'smoke.mjs')], { cwd: temp, stdio: 'inherit' });
  writeFileSync(join(temp, 'types.mts'), `
import { evaluateCadPart, type Brep } from '@barocss/cad';
import { projectBreps, projectFourViews, projectGeometry, projectGeometryFourViews, renderPng, renderSvg, type ProjectionItem, type SceneProjectionOptions, type ProjectionCamera, type ProjectionDocument, type ProjectionOptions, type RenderOptions, type ProjectionFillSelection, type SceneFillSelection } from '@barocss/cad-projection';
const part = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [] });
const breps: Brep[] = part.outputs.map(output => output.brep);
const nativeFill: ProjectionFillSelection = {bodyIndex:0,color:'#dbeafe'};
const sceneFill: SceneFillSelection = {item:'0',color:'#dbeafe'};
const options: ProjectionOptions = { view: 'top', orientation: 'y-', tangentEdges: true, faceGuides: true, fills: [nativeFill] };
const camera: ProjectionCamera = { position: [320, -440, 280], target: [100, 0, 100], up: [0, 0, 1] };
const doc: ProjectionDocument = projectBreps(breps, { camera });
const four: ProjectionDocument = projectFourViews(breps, { orientation: options.orientation });
void four;
const render: RenderOptions = { width: 160, height: 120, padding: 12, hiddenLines: true, faceGuideStyle: 'illustration' };
const svg: string = renderSvg(doc, render);
const png: Promise<Uint8Array> = renderPng(doc, render);
const items: ProjectionItem[] = breps.map((brep,i)=>({id:String(i),kind:'brep',brep}));
const sceneOptions: SceneProjectionOptions = {camera,strict:false,chordTolerance:.05,surfaceSegments:12,faceGuides:true,fills:[sceneFill]};
const scene = projectGeometry(items,sceneOptions);
const sceneFour = projectGeometryFourViews(items,{strict:false});
for (const view of scene.views) for (const edge of view.projection.edges) {
  const provenance = edge.guideSource;
  if (provenance?.kind === 'normal-region-guide') {
    const face: string = provenance.face;
    const directions: readonly [readonly [number,number,number],readonly [number,number,number]] = provenance.directions;
    const sampling: 'tessellation' = provenance.sampling;
    const bodyIndex: number = provenance.bodyIndex;
    void [face,directions,sampling,bodyIndex];
  }
}
const faceDocument = projectBreps(breps,{fills:[{bodyIndex:0,face:'native-face-id',color:'#dbeafe'}]});
const filledFour = projectGeometryFourViews(items,{fills:[{item:'0',face:'native-face-id',color:'#dbeafe'}]});
void [svg,png,scene.coverage,sceneFour.complete,faceDocument,filledFour];
`);
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--target', 'ES2022', '--lib', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', join(temp, 'types.mts')], { cwd: temp, stdio: 'inherit' });
  if (smokeOnly) {
    if (process.env.PROJECTION_OUT) {
      const destination = resolve(process.env.PROJECTION_OUT);
      mkdirSync(destination, { recursive: true });
      for (const name of ['selected-fill.svg', 'selected-fill.png', 'face-guides-continuous.svg', 'face-guides.svg', 'face-guides.png', 'mixed.svg', 'mixed.png', 'mixed-coverage.json', 'plate-camera.svg', 'plate-camera.png', 'plate-four.svg', 'plate-four.png', 'plate-four-hidden.svg', 'plate-four-hidden.png', 'plate-front.svg', 'plate-front.png', 'plate-top.svg', 'plate-top.png', 'plate-right.svg', 'plate-right.png', 'plate-iso.svg', 'plate-iso.png', 'plate-small.png', 'receipt.json']) cpSync(join(temp, name), join(destination, basename(name)));
    }
    process.stdout.write('Packed external smoke + TypeScript consumer passed (ES2022, no DOM types).\n');
    process.exit(0);
  }
  // Execute the whole original owner with the same packed public CAD graph used by Projection.
  const stepSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalStep} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/step-source.mjs')).href)};
import {assertStepPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/step-images.mjs')).href)};
import {exerciseFreshStepFileCaller} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/step-file-caller.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const capture=await runOriginalStep({repositoryRoot:${JSON.stringify(root)},nativeAPI});
assert.equal(capture.nativePassed,true,'The original native callback and deferred checks must pass.');
const output='step-conformance';mkdirSync(output,{recursive:true});
const receipt=await assertStepPublicImages(capture,projection,{asset:(name,value)=>writeFileSync(join(output,name),value,{flag:'wx'})});
writeFileSync(join(output,'receipt.json'),JSON.stringify({...receipt,sourceProof:capture.sourceProof},null,2)+String.fromCharCode(10),{flag:'wx'});
const fileCaller=await exerciseFreshStepFileCaller(process.cwd(),capture.producers[0].text);
writeFileSync(join(output,'file-caller-receipt.json'),JSON.stringify(fileCaller,null,2)+String.fromCharCode(10),{flag:'wx'});
console.log('Packed public STEP owner and 17 projection cases returned; general image/physical qualification remains UNQUALIFIED.');
`;
  writeFileSync(join(temp,'step-smoke.mjs'),stepSmoke);
  execFileSync(process.execPath,[join(temp,'step-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Sweep conformance uses the fresh source-removed public graph; the STEP flow above stays separate.
  const sweepSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalSweep} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/sweep-source.mjs')).href)};
import {assertSweepPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/sweep-images.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const capture=await runOriginalSweep({repositoryRoot:${JSON.stringify(root)},nativeAPI});
assert.equal(capture.nativePassed,true,'The whole original sweep callback and deferred checks must pass.');
const output='sweep-conformance';mkdirSync(output);const assets=[];
const receipt=await assertSweepPublicImages(capture,projection,{asset:(name,value)=>{writeFileSync(join(output,name),value,{flag:'wx'});assets.push(name);}});
assert.equal(receipt.nativeCalls,3);assert.equal(receipt.projectionCalls,2);assert.equal(receipt.renderCalls,6);assert.equal(receipt.sparseFrontWitnesses,true);assert.equal(receipt.wholeImageQualified,false);assert.equal(receipt.generalPhysicalQualified,false);assert.equal(receipt.exactTorusClaim,false);
assert.deepEqual(assets.sort(),['four.png','four.svg','single.png','single.svg','small.png','small.svg']);
writeFileSync(join(output,'receipt.json'),JSON.stringify({...receipt,sourceProof:capture.sourceProof,assets},null,2)+String.fromCharCode(10),{flag:'wx'});
console.log('Packed public whole sweep owner and six assets passed bounded FRONT witnesses; whole-image and general physical scope remain unqualified.');
`;
  writeFileSync(join(temp,'sweep-smoke.mjs'),sweepSmoke);
  execFileSync(process.execPath,[join(temp,'sweep-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Both complete exact owners use the packed public graph; conformance helpers stay outside the package.
  for (const unit of ['arc', 'straight']) {
    const exactSweepSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalExactSweep} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/exact-source.mjs')).href)};
import {assertExactPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/exact-images.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
// Resolve internal test dependencies from the actual public packed CAD entry, never repository src/dist.
const cadEntry=new URL(import.meta.resolve('@barocss/cad'));
const {evaluateSurfaceD1}=await import(new URL('./core/derivatives.js',cadEntry).href);
const {brepBounds}=await import(new URL('./brep/brep-bounds.js',cadEntry).href);
const unit=${JSON.stringify(unit)},capture=await runOriginalExactSweep({unit,repositoryRoot:${JSON.stringify(root)},nativeAPI,internalAPI:{evaluateSurfaceD1,brepBounds}});
assert.equal(capture.nativePassed,true,'Every original exact sweep callback and native assertion must pass.');
assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
assert.equal(capture.callbacks.length,unit==='arc'?16:5);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
const output='exact-sweep-'+unit;mkdirSync(output);const assets=[];
const result=await assertExactPublicImages(capture,projection,{unit,asset:(snapshot,name,value)=>{const filename=String(snapshot).padStart(3,'0')+'-'+name;writeFileSync(join(output,filename),value,{flag:'wx'});assets.push(filename);}});
assert.deepEqual(result.errors,[]);assert.equal(result.missingWitnessPairs.length,0);assert.equal(capture.snapshots.length,unit==='arc'?43:20);assert.equal(result.cases.length,capture.snapshots.length);assert.equal(result.projectionCalls,2*capture.snapshots.length);assert.equal(result.renderCalls,6*capture.snapshots.length);assert.equal(result.witnessPairs,unit==='arc'?27:9);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.exactTorusClaim,false);
const expectedAssets=[];for(const snapshot of capture.snapshots)for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(String(snapshot.ordinal).padStart(3,'0')+'-'+layout+'.'+format);assert.deepEqual(assets.sort(),expectedAssets.sort());
// Keep the compact bounded-test receipt separate from large raw document/native graph evidence.
writeFileSync(join(output,'receipt.json'),JSON.stringify({unit,node:process.version,browser:false,gpu:false,acceptanceMode:capture.acceptanceMode,sourceProof:capture.sourceProof,callbacks:capture.callbacks.length,nativeCalls:capture.calls.length,snapshotsObserved:result.snapshotsObserved,projectionCalls:result.projectionCalls,renderCalls:result.renderCalls,witnessPairs:result.witnessPairs,missingWitnessPairs:result.missingWitnessPairs,errors:result.errors,wholeImageQualified:result.wholeImageQualified,generalPhysicalQualified:result.generalPhysicalQualified,exactTorusClaim:result.exactTorusClaim,assets},null,2)+String.fromCharCode(10),{flag:'wx'});
console.log('Packed complete exact '+unit+' sweep passed bounded regression witnesses; full saved-proof parity and general physical/image scope are unqualified.');
`;
    writeFileSync(join(temp,'exact-sweep-'+unit+'-smoke.mjs'),exactSweepSmoke);
    execFileSync(process.execPath,[join(temp,'exact-sweep-'+unit+'-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  }
  // Whole Band19 uses the same packed CAD graph; save each public return before its dependent checks.
  const bandSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalBand} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/band-source.mjs')).href)};
import {assertBandPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/band-images.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const cadEntry=new URL(import.meta.resolve('@barocss/cad'));
const {evaluateSurfaceD1}=await import(new URL('./core/derivatives.js',cadEntry).href);
const {bandSurface,BandError}=await import(new URL('./features/band-surface.js',cadEntry).href);
const capture=await runOriginalBand({repositoryRoot:${JSON.stringify(root)},nativeAPI,internalAPI:{evaluateSurfaceD1,bandSurface,BandError}});
assert.equal(capture.nativePassed,true,'The complete original Band19 assertions and observer/source/cleanup must pass.');assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
const output='band-conformance';mkdirSync(output);const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'band-conformance') : null)};if(mirror)mkdirSync(mirror,{recursive:true});const assets=[],rawDocuments=[],rawRecords=[],renderRecords=[],documentBindings=new WeakMap();
// Mirror as files are created, so Band validation failure cannot erase evidence during existing parent cleanup.
function persistFile(name,value,record){writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}}
const publicCalls={projectionAttempts:0,projectionReturns:0,renderAttempts:0,renderReturns:0};
const prefix=group=>String(group).padStart(3,'0');
function layoutName(options){for(const [id,width,height,padding]of [['single',900,700,40],['small',320,240,16],['four',1000,1000,40]])if(options.width===width&&options.height===height&&options.padding===padding&&options.hiddenLines===false)return id;throw new Error('Unexpected original Band render layout.');}
function saveReturnedRender(format,document,options,value){
 const binding=documentBindings.get(document);assert.ok(binding);const layout=layoutName(options);assert.equal(binding.id,layout==='four'?'four':'single');const name=prefix(binding.group)+'-'+layout+'.'+format,record={group:binding.group,layout,format,name,value,written:false};renderRecords.push(record);
 try{persistFile(name,value,record);record.written=true;assets.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
 return value;
}
const savedProjection={
 projectBreps(...args){publicCalls.projectionAttempts++;const value=projection.projectBreps(...args);publicCalls.projectionReturns++;return value;},
 projectFourViews(...args){publicCalls.projectionAttempts++;const value=projection.projectFourViews(...args);publicCalls.projectionReturns++;return value;},
 renderSvg(document,options){publicCalls.renderAttempts++;const value=projection.renderSvg(document,options);publicCalls.renderReturns++;return saveReturnedRender('svg',document,options,value);},
 async renderPng(document,options){publicCalls.renderAttempts++;const value=await projection.renderPng(document,options);publicCalls.renderReturns++;return saveReturnedRender('png',document,options,value);},
};
const result=await assertBandPublicImages(capture,savedProjection,{document(group,id,value){
 const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);documentBindings.set(value,{group,id});try{persistFile(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record);record.written=true;rawDocuments.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
}});
// JSON copies and this compact receipt are diagnostics, not lossless native/own-value proof or native inputs.
const receipt={node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:capture.sourceProof,sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,sourceAfterScope:'whole original Band owner SHA from reviewed loader',callbacks:capture.callbacks.length,producerAttempts:capture.producerAttempts.length,partReturns:capture.producerGroups.filter(group=>group.kind==='part').length,directReturns:capture.producerGroups.filter(group=>group.kind==='directBandResult').length,partThrows:capture.producerAttempts.filter(row=>row.api==='evaluateCadPart'&&row.callRow.outcome==='threw').length,directThrows:capture.producerAttempts.filter(row=>row.api==='bandSurface'&&row.callRow.outcome==='threw').length,groupsObserved:result.groupsObserved,partBRepOccurrences:capture.outputs.length,allBRepOccurrences:capture.producerGroups.reduce((sum,group)=>sum+group.breps.length,0),retainedBaseRows:capture.calls.length,originalReportRows:capture.reportQueries.length,counters:capture.counters,queryThrows:capture.queryThrows.map(row=>({callback:row.callback,api:row.api,module:row.module,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),observationScope:capture.observationScope,counterOnlyQueriesHaveArgumentOrResultRecords:capture.counterOnlyQueriesHaveArgumentOrResultRecords,publicCalls,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionCalls,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderCalls,renderValidated:result.renderValidated,boundedCIPoints:result.boundedCIPoints,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:true,reasonType:typeof row.reason})),strongHistoricalPhysicalOracle:result.strongHistoricalPhysicalOracle,wholeImageQualified:result.wholeImageQualified,generalPhysicalQualified:result.generalPhysicalQualified,diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},assets,rawDocuments,rawRecords:rawRecords.map(row=>({group:row.group,id:row.id,name:row.name,written:row.written,localWritten:row.localWritten===true,mirrorWritten:row.mirrorWritten===true,reasonPresent:row.reasonPresent===true})),renderRecords:renderRecords.map(row=>({group:row.group,layout:row.layout,format:row.format,name:row.name,written:row.written,localWritten:row.localWritten===true,mirrorWritten:row.mirrorWritten===true,reasonPresent:row.reasonPresent===true}))};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));
// Coverage assertions follow complete native acceptance and saved actual returns; none changes original callbacks.
assert.deepEqual(result.errors,[]);assert.equal(capture.callbacks.length,19);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.producerAttempts.length,80);assert.equal(receipt.partReturns,39);assert.equal(receipt.partThrows,21);assert.equal(receipt.directReturns,14);assert.equal(receipt.directThrows,6);assert.equal(result.cases.length,53);assert.equal(capture.outputs.length,108);assert.equal(receipt.allBRepOccurrences,122);assert.equal(capture.reportQueries.length,9);assert.equal(capture.calls.length,89);assert.equal(capture.counterOnlyQueriesHaveArgumentOrResultRecords,false);
assert.deepEqual(publicCalls,{projectionAttempts:106,projectionReturns:106,renderAttempts:318,renderReturns:318});assert.equal(result.projectionValidated,106);assert.equal(result.renderValidated,318);assert.equal(result.boundedCIPoints,6);assert.equal(result.strongHistoricalPhysicalOracle,'HELD_MISSING_ORIGINAL_DEFAULT_REPORTS');assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);
const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(renderRecords.length,318);assert.ok(renderRecords.every(row=>row.written));
console.log('Packed complete Band19 and all53scenes saved318assets/106rawdiagnostics; six weak aggregate CI rays pass, strong historical physical oracle remains HELD.');
`;
  writeFileSync(join(temp,'band-smoke.mjs'),bandSmoke);
  execFileSync(process.execPath,[join(temp,'band-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Whole Part Model47 uses only the packed public CAD and Scene graph; helpers remain external.
  const partModelSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalPartModel} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/part-model-source.mjs')).href)};
import {assertPartModelPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/part-model-images.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const output='part-model-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'part-model-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=group=>String(group).padStart(3,'0'),assets=[],rawDocuments=[],exchangeFiles=[],rawRecords=[],renderRecords=[],exchangeRecords=[];
// Each mirror write precedes dependent validation and survives the unchanged parent temporary-directory cleanup.
function persistFile(name,value,record){
 writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;
 if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}
}
function saveActual(name,value,record,names){
 try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
}
const capture=await runOriginalPartModel({repositoryRoot:${JSON.stringify(root)},nativeAPI,onEvent(phase,row){
 if(phase==='native-returned'&&row.name==='exportStl'){
  // The owner has retained this exact Uint8Array view and its byte offset/length before this hook.
  // Writing the view preserves its selected bytes; do not write its entire backing buffer or reparse it.
  const name='exchange-'+prefix(row.ordinal)+'.stl',record={call:row.ordinal,name,value:row.value,byteOffset:row.binaryView.byteOffset,byteLength:row.binaryView.byteLength,written:false};
  exchangeRecords.push(record);saveActual(name,row.value,record,exchangeFiles);
 }
}});
const recordMetadata=rows=>rows.map(({group,id,layout,format,call,name,byteOffset,byteLength,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,call,name,byteOffset,byteLength,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const nativeSummary={node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:capture.sourceProof,sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,sourceAfterScope:'whole original Part Model owner SHA from admitted loader',callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent})),producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,models:capture.producerGroups.filter(group=>group.kind==='model').length,meshes:capture.producerGroups.filter(group=>group.kind==='mesh').length,snapshotBRepOccurrences:capture.outputs.length,retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,exchanges:capture.exchangeRows.length,docFactories:capture.factoryRows.length,counters:capture.counters,selectorValuesRetained:capture.selectorValuesRetained,selectorThrows:capture.selectorThrows.map(row=>({invocation:row.invocation,callback:row.callback,api:row.api,module:row.module,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),observationScope:capture.observationScope,exchangeFiles,exchangeRecords:recordMetadata(exchangeRecords),evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,privateProviderProof:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Preserve compact observed facts and any genuine STL returns even when original acceptance fails.
persistFile('native-receipt.json',JSON.stringify(nativeSummary,null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All original47 callbacks, assertions, source, observation and cleanup must pass before projection.');
assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
assert.equal(capture.callbacks.length,47);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
const result=await assertPartModelPublicImages(capture,projection,{
 document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
 asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);saveActual(filename,value,record,assets);},
});
const G=capture.producerGroups.length;
// Diagnostic JSON is not lossless own-value/native proof. Never serialize the full image state or reinput these copies.
const receipt={...nativeSummary,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,meshGroups:result.meshGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:result.wholeImageQualified,generalPhysicalQualified:result.generalPhysicalQualified,sparseCIImplemented:result.sparseCIImplemented};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));
// Inventory checks follow native acceptance and saved actual returns; G is measured, never assumed.
assert.deepEqual(result.errors,[]);assert.ok(capture.producerGroups.every(group=>group.complete));assert.equal(capture.producerGroups.length,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);
assert.equal(nativeSummary.models,capture.snapshots.length);assert.equal(nativeSummary.meshes,11);assert.ok(result.emptyGroups>=2);assert.equal(result.meshGroups,nativeSummary.meshes);assert.equal(capture.selectorValuesRetained,false);
assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);assert.equal(result.projectionAttempts,2*G);assert.equal(result.projectionReturns,2*G);assert.equal(result.projectionValidated,2*G);assert.equal(result.renderAttempts,6*G);assert.equal(result.renderReturns,6*G);assert.equal(result.renderValidated,6*G);assert.equal(result.assetAttempts,6*G);assert.equal(result.assetReturns,6*G);
const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));
const actualStl=capture.exchangeRows.filter(row=>row.name==='exportStl'&&row.outcome==='returned');assert.ok(actualStl.length>0);assert.equal(exchangeRecords.length,actualStl.length);assert.ok(exchangeRecords.every(row=>row.written));
assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
console.log('Packed complete Part Model47 passed all observed model/mesh/empty Scene batches; whole-image and general physical scope remain unqualified.');
`;
  writeFileSync(join(temp,'part-model-smoke.mjs'),partModelSmoke);
  execFileSync(process.execPath,[join(temp,'part-model-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Both complete original owners run in separate packed public-graph processes.
  const sewShellFailures=[];
  for (const unit of ['sew','shell-walls']) {
    const sewShellSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalSewShell,SEW_SHELL_UNITS} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/sew-shell-source.mjs')).href)};
import {assertSewShellPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/sew-shell-images.mjs')).href)};
const unit=${JSON.stringify(unit)};
assert.ok(['sew','shell-walls'].includes(unit));
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const output=unit+'-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,unit+'-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],exchangeFiles=[],rawRecords=[],renderRecords=[],exchangeRecords=[];
function persistFile(name,value,record){
 writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;
 if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}
}
function saveActual(name,value,record,names){
 try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
}
const capture=await runOriginalSewShell({unit,repositoryRoot:${JSON.stringify(root)},nativeAPI,onEvent(phase,row){
 if(phase==='native-returned'&&['exportStep','saveCadPart'].includes(row.name)){
  // Save the exact original text return before it reaches its original caller/roundtrip assertion.
  const name='exchange-'+prefix(row.ordinal)+'-'+row.name+'.step',record={call:row.ordinal,api:row.name,name,value:row.value,written:false};
  exchangeRecords.push(record);saveActual(name,row.value,record,exchangeFiles);
 }
}});
const recordMetadata=rows=>rows.map(({group,id,layout,format,call,api,name,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,call,api,name,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const nativeSummary={unit,node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:capture.sourceProof,sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,sourceAfterScope:'complete original unit owner SHA from admitted loader',callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent})),producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,models:capture.producerGroups.filter(group=>group.kind==='model').length,directBReps:capture.producerGroups.filter(group=>group.kind==='brep').length,snapshotBRepOccurrences:capture.outputs.length,retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,counters:capture.counters,observationScope:capture.observationScope,exchangeCalls:capture.exchangeRows.map(row=>({ordinal:row.ordinal,callback:row.callback,api:row.name,outcome:row.outcome,reasonPresent:row.reasonPresent===true,reasonType:row.reasonPresent?typeof row.reason:undefined})),exchangeFiles,exchangeRecords:recordMetadata(exchangeRecords),evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,privateProviderProof:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// This small diagnostic preserves observed facts and saved text names even if original native acceptance fails.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'The complete original unit assertions, observation, source and cleanup must pass before any2D.');
const result=await assertSewShellPublicImages(capture,projection,{unit,
 document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
 asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);saveActual(filename,value,record,assets);},
});
const G=capture.producerGroups.length,checks=[];
function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
// Deferred acceptance never replaces or tunes original geometry/criteria. G is measured after native acceptance.
check('whole-native-source',()=>{
 assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
 assert.equal(capture.callbacks.length,SEW_SHELL_UNITS[unit].registrations);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
 assert.equal(capture.sourceProof.unit,unit);assert.equal(capture.sourceProof.owner,SEW_SHELL_UNITS[unit].name);assert.equal(capture.sourceProof.sha256,SEW_SHELL_UNITS[unit].sha256);
});
check('actual-producer-inventory',()=>{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(group=>group.complete));assert.equal(nativeSummary.models,capture.snapshots.length);
 if(unit==='sew'){
  assert.equal(nativeSummary.directBReps,2);assert.equal(capture.exchangeRows.filter(row=>row.name==='exportStep'&&row.outcome==='returned').length,2);assert.equal(capture.exchangeRows.filter(row=>row.name==='exportStep'&&row.outcome==='threw').length,2);
 }else assert.equal(nativeSummary.directBReps,0,'Original faceGeometry reports are not geometry producers.');
});
check('all-required-scenes-and-renders',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.groupsObserved,G);assert.equal(result.cases.length,G);assert.equal(result.projectionAttempts,2*G);assert.equal(result.projectionReturns,2*G);assert.equal(result.projectionValidated,2*G);assert.equal(result.renderAttempts,6*G);assert.equal(result.renderReturns,6*G);assert.equal(result.renderValidated,6*G);assert.equal(result.assetAttempts,6*G);assert.equal(result.assetReturns,6*G);assert.equal(result.directBrepGroups,nativeSummary.directBReps);
 assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('all-returned-evidence-sinks',()=>{
 const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));
 const returnedTexts=capture.exchangeRows.filter(row=>row.outcome==='returned');assert.equal(exchangeRecords.length,returnedTexts.length);assert.ok(exchangeRecords.every(row=>row.written));
 for(let i=0;i<returnedTexts.length;i++){assert.equal(exchangeRecords[i].value,returnedTexts[i].value);assert.equal(exchangeRecords[i].call,returnedTexts[i].ordinal);}
});
// Compact JSON is diagnostic only: no PNG array state, lossless native graph, own-value/private proof or native reinput.
const receipt={...nativeSummary,overallAccepted:capture.nativePassed&&result.errors.length===0&&checks.length===0,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,directBrepGroups:result.directBrepGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:result.wholeImageQualified,generalPhysicalQualified:result.generalPhysicalQualified,sparseCIImplemented:result.sparseCIImplemented};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));
assert.equal(receipt.overallAccepted,true,'Original native acceptance and every required scene/render/inventory/sink/source check must pass.');
console.log('Packed complete original '+unit+' passed every measured model/direct/empty Scene batch; physical and whole-image scope remain unqualified.');
`;
    writeFileSync(join(temp,unit+'-smoke.mjs'),sewShellSmoke);
    try { execFileSync(process.execPath,[join(temp,unit+'-smoke.mjs')],{cwd:temp,stdio:'inherit'}); }
    catch (reason) { sewShellFailures.push({unit,reason}); }
  }
  // Preserve either child failure and still attempt the other complete unit in its fresh process.
  if(sewShellFailures.length)throw new AggregateError(sewShellFailures.map(row=>row.reason),'Complete Sew/Shell packed consumer failed.',{cause:sewShellFailures[0].reason});
  // Whole original Mesh4, including its observed awaited evaluator, uses the packed public graph.
  const mesh4Smoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {types} from 'node:util';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalMesh4,MESH4_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/mesh4-source.mjs')).href)};
import {assertMesh4PublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/mesh4-images.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const output='mesh4-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'mesh4-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],exchangeFiles=[],rawRecords=[],renderRecords=[],exchangeRecords=[];
const typed=Object.getPrototypeOf(Uint8Array.prototype),getBuffer=Object.getOwnPropertyDescriptor(typed,'buffer').get,getOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,getLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
function selectedBytes(value){
 assert.ok(types.isUint8Array(value));
 const byteOffset=Reflect.apply(getOffset,value,[]),byteLength=Reflect.apply(getLength,value,[]);
 return{byteOffset,byteLength,bytes:Buffer.from(Reflect.apply(getBuffer,value,[]),byteOffset,byteLength)};
}
function persistFile(name,value,record){
 writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;
 if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}
}
function saveActual(name,value,record,names){
 try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
}
const capture=await runOriginalMesh4({repositoryRoot:${JSON.stringify(root)},nativeAPI,onEvent(phase,row){
 if(phase==='native-returned'&&['encodeBinaryStl','exportStep'].includes(row.name)){
  const binary=row.name==='encodeBinaryStl',name='exchange-'+prefix(row.ordinal)+'-'+row.name+(binary?'.stl':'.step');
  // Retain the genuine raw return before saving/checking it; original caller receives the same value.
  const record={call:row.ordinal,api:row.name,name,value:row.value,written:false};exchangeRecords.push(record);
  if(binary){const view=selectedBytes(row.value);record.byteOffset=view.byteOffset;record.byteLength=view.byteLength;saveActual(name,view.bytes,record,exchangeFiles);}
  else saveActual(name,row.value,record,exchangeFiles);
 }
}});
const recordMetadata=rows=>rows.map(({group,id,layout,format,call,api,name,byteOffset,byteLength,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,call,api,name,byteOffset,byteLength,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const nativeSummary={unit:'mesh4',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:capture.sourceProof,sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,sourceAfterScope:'complete original mesh-brep.test.mjs SHA from admitted loader',callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent})),producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,groups:capture.producerGroups.map(row=>({ordinal:row.ordinal,call:row.call,callback:row.callback,api:row.api,kind:row.kind,meshKind:row.meshKind,complete:row.complete})),models:capture.producerGroups.filter(row=>row.kind==='model').length,directBReps:capture.producerGroups.filter(row=>row.kind==='brep').length,indexedMeshes:capture.producerGroups.filter(row=>row.api==='readObj').length,soupMeshes:capture.producerGroups.filter(row=>row.api==='readStl').length,snapshotBRepOccurrences:capture.outputs.length,retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,selectorValuesRetained:capture.selectorValuesRetained,selectorThrows:capture.selectorThrows.map(row=>({callback:row.callback,api:row.api,module:row.module,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),importBindings:capture.importBindings.map(row=>({ordinal:row.ordinal,callback:row.callback,specifier:row.specifier,outcome:row.outcome,namespaceImported:row.namespaceImported,nativeInvoked:row.nativeInvoked,reasonPresent:row.reasonPresent===true,reasonType:row.reasonPresent?typeof row.reason:undefined})),bindingTraceIsNativeAPICall:false,exchangeCalls:capture.exchangeRows.map(row=>({ordinal:row.ordinal,callback:row.callback,api:row.name,outcome:row.outcome,reasonPresent:row.reasonPresent===true,reasonType:row.reasonPresent?typeof row.reason:undefined})),exchangeFiles,exchangeRecords:recordMetadata(exchangeRecords),evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,opaquePrivateProof:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Available exchanges and compact facts persist even if original native acceptance fails; no native graph claim.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All four original callbacks, assertions/refusals and observer/source/cleanup must pass before2D.');
assert.equal(capture.callbacks.length,4);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
assert.equal(capture.sourceProof.unit,'mesh4');assert.equal(capture.sourceProof.owner,MESH4_OWNER.name);assert.equal(capture.sourceProof.sha256,MESH4_OWNER.sha256);assert.equal(capture.sourceProof.wholeOriginalSourceInverseExact,true);assert.equal(capture.sourceProof.staticImportReplacements,3);assert.equal(capture.sourceProof.dynamicImportExpressionReplacements,1);
const result=await assertMesh4PublicImages(capture,projection,{
 document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
 asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);saveActual(filename,value,record,assets);},
});
const G=capture.producerGroups.length,checks=[];
function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
check('actual-original-inventory-and-awaited-binding',()=>{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));assert.equal(nativeSummary.models,capture.snapshots.length);
 assert.deepEqual([...new Set(capture.counters.map(row=>row.api))].sort(),['brepFromTriangles','readObj','readStl','encodeBinaryStl','brepMassProperties','checkBrep','isMeshBrepError','exportStep','outputOf','massPropertiesOf','evaluateCadPart'].sort());
 assert.equal(capture.selectorValuesRetained,false);assert.equal(capture.importBindings.length,1);assert.equal(capture.importBindings[0].callback,3);assert.equal(capture.importBindings[0].outcome,'returned');assert.equal(capture.importBindings[0].namespaceImported,false);assert.equal(capture.importBindings[0].nativeInvoked,false);
 assert.ok(capture.producerGroups.some(row=>row.api==='readObj'));assert.ok(capture.producerGroups.some(row=>row.api==='readStl'&&row.positions===row.result&&row.indices===null));assert.ok(capture.producerGroups.some(row=>row.api==='brepFromTriangles'));assert.ok(capture.producerGroups.some(row=>row.api==='evaluateCadPart'));
});
check('every-required-scene-and-render',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);assert.equal(result.projectionAttempts,2*G);assert.equal(result.projectionReturns,2*G);assert.equal(result.projectionValidated,2*G);assert.equal(result.renderAttempts,6*G);assert.equal(result.renderReturns,6*G);assert.equal(result.renderValidated,6*G);assert.equal(result.assetAttempts,6*G);assert.equal(result.assetReturns,6*G);
 assert.equal(result.meshGroups,nativeSummary.indexedMeshes+nativeSummary.soupMeshes);assert.equal(result.directBrepGroups,nativeSummary.directBReps);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('actual-returned-evidence-sinks',()=>{
 const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));
 const returned=capture.exchangeRows.filter(row=>row.outcome==='returned');assert.equal(exchangeRecords.length,returned.length);assert.ok(exchangeRecords.every(row=>row.written));
 for(let i=0;i<returned.length;i++){assert.equal(exchangeRecords[i].call,returned[i].ordinal);assert.equal(exchangeRecords[i].value,returned[i].value);if(returned[i].name==='encodeBinaryStl'){assert.equal(exchangeRecords[i].byteOffset,returned[i].binaryView.byteOffset);assert.equal(exchangeRecords[i].byteLength,returned[i].binaryView.byteLength);}}
});
// Ordinary raw JSON/compact receipts are diagnostics, not own-wire/opaque/native proof or native inputs. No PNG arrays.
const receipt={...nativeSummary,overallAccepted:capture.nativePassed&&result.errors.length===0&&checks.length===0,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,directBrepGroups:result.directBrepGroups,meshGroups:result.meshGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:result.wholeImageQualified,generalPhysicalQualified:result.generalPhysicalQualified,sparseCIImplemented:result.sparseCIImplemented};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));
assert.equal(receipt.overallAccepted,true,'Whole original native, every actual route/image and source/inventory/sink check must pass.');
console.log('Packed complete original Mesh4 and all measured mesh/BRep/model Scene groups passed; physical/whole-image scope remains unqualified.');
`;
  writeFileSync(join(temp,'mesh4-smoke.mjs'),mesh4Smoke);
  execFileSync(process.execPath,[join(temp,'mesh4-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Complete original Facet9 runs once against the genuine packed public CAD/Projection graph.
  const facet9Smoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalFacet9,FACET9_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/facet9-source.mjs')).href)};
import {assertFacet9PublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/facet9-images.mjs')).href)};
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw new Error('No navigator or GPU is allowed');}});
const output='facet9-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'facet9-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],exchangeFiles=[],rawRecords=[],renderRecords=[],exchangeRecords=[];
const constantNames=['FACET_PREVIEW_TRIANGLES','FACET_EXPLODE_TRIANGLES'];
const nativeConstants={FACET_PREVIEW_TRIANGLES:nativeAPI.FACET_PREVIEW_TRIANGLES,FACET_EXPLODE_TRIANGLES:nativeAPI.FACET_EXPLODE_TRIANGLES};
const originalFunctionNames=['classifyPointInFacets','facetBrepFromTriangles','facetBrepsFromTriangles','facetPieces','brepFromTriangles','readObj','brepMassProperties','brepSurfaceArea','checkBrep','exportStep','importStep','tessellateBrep','transformBrep','evaluateCadPart','isMeshBrepError','faceGeometry','facetArea','outputOf','massPropertiesOf','checkOutput','saveCadPart','reevaluate'];
function persistFile(name,value,record){
 writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;
 if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}
}
function saveActual(name,value,record,names){
 try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
}
const capture=await runOriginalFacet9({repositoryRoot:${JSON.stringify(root)},nativeAPI,onEvent(phase,row){
 if(phase==='native-returned'&&['exportStep','saveCadPart'].includes(row.name)){
  const name='exchange-'+prefix(row.ordinal)+'-'+row.name+(row.name==='exportStep'?'.step':'.txt');
  // Store the exact original return before the source caller checks/reuses it; never normalize timestamps.
  const record={call:row.ordinal,api:row.name,name,value:row.value,written:false};exchangeRecords.push(record);saveActual(name,row.value,record,exchangeFiles);
 }
}});
const recordMetadata=rows=>rows.map(({group,id,layout,format,call,api,name,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,call,api,name,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const diagnosticSourceProof=capture.sourceProof?{...capture.sourceProof,actualCadPartError:undefined,actualClassScope:'Actual function reference retained/compared in memory; omitted from ordinary JSON.'}:undefined;
const nativeSummary={unit:'facet9',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:diagnosticSourceProof,sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,sourceAfterScope:'complete original facet-brep.test.mjs SHA from admitted loader',callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent})),producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,groups:capture.producerGroups.map(row=>({ordinal:row.ordinal,call:row.call,callback:row.callback,api:row.api,kind:row.kind,complete:row.complete})),models:capture.producerGroups.filter(row=>row.kind==='model').length,directBReps:capture.producerGroups.filter(row=>row.kind==='brep').length,brepArrayGroups:capture.producerGroups.filter(row=>row.kind==='breps').length,brepArrayOccurrences:capture.producerGroups.filter(row=>row.kind==='breps').reduce((n,row)=>n+(row.breps?.length??0),0),indexedOBJGroups:capture.producerGroups.filter(row=>row.api==='readObj').length,outwardMeshGroups:capture.producerGroups.filter(row=>row.api==='tessellateBrep').length,snapshotBRepOccurrences:capture.outputs.length,retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,constantBindings:capture.constantBindings,nativeConstants,actualCadPartErrorSameNamespace:capture.sourceProof?.actualCadPartError===nativeAPI.CadPartError,classAndConstantsAreNativeInvocations:false,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,selectorValuesRetained:capture.selectorValuesRetained,selectorThrows:capture.selectorThrows.map(row=>({invocation:row.invocation,callback:row.callback,api:row.api,module:row.module,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),exchangeCalls:capture.exchangeRows.map(row=>({ordinal:row.ordinal,callback:row.callback,api:row.name,outcome:row.outcome,reasonPresent:row.reasonPresent===true,reasonType:row.reasonPresent?typeof row.reason:undefined})),exchangeFiles,exchangeRecords:recordMetadata(exchangeRecords),evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,opaquePrivateProof:false,allOriginalReportRefsRemainInMemory:true,ordinaryJSONRetainsEveryArgumentAndResult:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Persist available original text files/compact facts even on native failure; no lossless graph claim.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All nine original callbacks, criteria/refusals and observer/source/cleanup must pass before2D.');
assert.equal(capture.callbacks.length,9);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
assert.equal(capture.sourceProof.unit,'facet9');assert.equal(capture.sourceProof.owner,FACET9_OWNER.name);assert.equal(capture.sourceProof.sha256,FACET9_OWNER.sha256);assert.equal(capture.sourceProof.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceProof.registrations,9);
assert.equal(capture.sourceProof.actualCadPartError,nativeAPI.CadPartError);assert.deepEqual(capture.constantBindings.map(row=>row.name),constantNames);for(const row of capture.constantBindings){assert.equal(row.value,nativeConstants[row.name]);assert.equal(typeof row.value,'number');assert.ok(Number.isFinite(row.value));}
const result=await assertFacet9PublicImages(capture,projection,{
 document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
 asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);saveActual(filename,value,record,assets);},
});
const G=capture.producerGroups.length,checks=[];
function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
check('actual-original-inventory',()=>{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));assert.equal(nativeSummary.models,capture.snapshots.length);assert.equal(capture.selectorValuesRetained,false);
 assert.ok(capture.counters.every(row=>originalFunctionNames.includes(row.api)));assert.equal(capture.producerGroups.some(row=>row.api==='facetPieces'),false,'Original facetPieces reports are not geometry.');
 for(const group of capture.producerGroups){
  if(group.kind==='breps'){assert.equal(group.api,'facetBrepsFromTriangles');assert.equal(group.breps.length,group.length);assert.equal(group.occurrences.length,group.length);for(let i=0;i<group.length;i++){assert.equal(group.occurrences[i].index,i);assert.equal(group.occurrences[i].brep,group.breps[i]);}}
 }
});
check('all-required-scenes-and-renders',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);assert.equal(result.projectionAttempts,2*G);assert.equal(result.projectionReturns,2*G);assert.equal(result.projectionValidated,2*G);assert.equal(result.renderAttempts,6*G);assert.equal(result.renderReturns,6*G);assert.equal(result.renderValidated,6*G);assert.equal(result.assetAttempts,6*G);assert.equal(result.assetReturns,6*G);assert.equal(result.directBrepGroups,nativeSummary.directBReps);
 assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('every-actual-returned-evidence-sink',()=>{
 const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));
 const returned=capture.exchangeRows.filter(row=>row.outcome==='returned');assert.equal(exchangeRecords.length,returned.length);assert.ok(exchangeRecords.every(row=>row.written));for(let i=0;i<returned.length;i++){assert.equal(exchangeRecords[i].call,returned[i].ordinal);assert.equal(exchangeRecords[i].value,returned[i].value);}
});
// Diagnostic JSON omits full native/PNG state and never becomes native input or own-wire/private proof.
const receipt={...nativeSummary,overallAccepted:capture.nativePassed&&result.errors.length===0&&checks.length===0,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,directBrepGroups:result.directBrepGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:result.wholeImageQualified,generalPhysicalQualified:result.generalPhysicalQualified,sparseCIImplemented:result.sparseCIImplemented};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));
assert.equal(receipt.overallAccepted,true,'Every original native, actual group/image and source/inventory/sink check must pass.');
console.log('Packed complete original Facet9 and all measured BRep/array/mesh/model Scene groups passed; physical/whole-image scope remains unqualified.');
`;
  writeFileSync(join(temp,'facet9-smoke.mjs'),facet9Smoke);
  execFileSync(process.execPath,[join(temp,'facet9-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Whole SubD14 uses the genuine packed graph, including original private module URLs in that same package.
  const subd14Smoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {types} from 'node:util';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalSubd14,SUBD14_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/subd14-source.mjs')).href)};
import {assertSubd14PublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/subd14-images.mjs')).href)};
import {assertSubd14Graph} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/subd14-public-child.mjs')).href)};
assert.equal(process.version,'v22.19.0');assert.equal(process.env.NODE_OPTIONS??'','');assert.equal(process.env.NODE_PATH??'','');
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('No navigator or GPU is allowed');}});
const cadEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad'))),cadDist=dirname(cadEntry),packedCAD=dirname(cadDist);
const publicProjectionEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad-projection')));
const packedManifest=JSON.parse(readFileSync(join(packedCAD,'package.json'),'utf8'));assert.equal(packedManifest.exports['.'].import,'./dist/index.js');
const paths=Object.fromEntries([['builder','features/subd.js'],['report','features/subd-report.js'],['sd2','features/subd-sd2.js'],['tess','brep/brep-tessellate.js']].map(([name,path])=>[name,realpathSync(join(cadDist,path))]));
for(const path of Object.values(paths))assert.ok(path.startsWith(cadDist+'/'),'Original private URL must stay in this packed CAD dist graph.');
const builder=await import(pathToFileURL(paths.builder).href),report=await import(pathToFileURL(paths.report).href),sd2=await import(pathToFileURL(paths.sd2).href),tess=await import(pathToFileURL(paths.tess).href);
assertSubd14Graph(nativeAPI,builder,report,tess);assert.equal(nativeAPI.SubdError,sd2.SubdError);
const publicNames=['subdBrep','subdReport','tessellateBrep','evaluateSurfaceD1','checkBrep','brepMassProperties','brepSurfaceArea','evaluateCadPart','exportStep','importStep','evaluateSurface','outputOf','checkOutput','massPropertiesOf'];
const nativeBindings=Object.freeze(Object.fromEntries([...publicNames,'SubdError'].map(name=>[name,nativeAPI[name]])));
for(const [name,fn]of Object.entries(nativeBindings)){assert.equal(typeof fn,'function');assert.equal(fn,nativeAPI[name]);}
const internalAPI=Object.freeze({buildSubd:builder.buildSubd,tessellateBrepWithParameters:tess.tessellateBrepWithParameters});
const stages=await import(${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad/scripts/rb/stages.mjs')).href)});
const externalAPI=Object.freeze({openEdges:stages.openEdges,readFileSync});
const output='subd14-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'subd14-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],exchangeFiles=[],fileInputFiles=[],rawRecords=[],renderRecords=[],exchangeRecords=[],fileInputRecords=[];
const typed=Object.getPrototypeOf(Uint8Array.prototype),getBuffer=Object.getOwnPropertyDescriptor(typed,'buffer').get,getOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,getLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
function selectedBytes(value){assert.ok(types.isUint8Array(value));const byteOffset=Reflect.apply(getOffset,value,[]),byteLength=Reflect.apply(getLength,value,[]);return{byteOffset,byteLength,bytes:Buffer.from(Reflect.apply(getBuffer,value,[]),byteOffset,byteLength)};}
function persistFile(name,value,record){writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}}
function saveActual(name,value,record,names){try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}}
const capture=await runOriginalSubd14({repositoryRoot:${JSON.stringify(root)},nativeAPI:nativeBindings,internalAPI,externalAPI,onEvent(phase,row){
 // This branch performs no IO. The admitted owner suppresses build hooks during original timers.
 if(phase.startsWith('native-')&&row.name==='buildSubd')throw Error('Timed build must not invoke external observation.');
 if(phase==='native-returned'&&row.name==='exportStep'){
  const name='exchange-'+prefix(row.ordinal)+'-exportStep.step',record={call:row.ordinal,api:row.name,name,value:row.value,written:false};exchangeRecords.push(record);saveActual(name,row.value,record,exchangeFiles);
 }
 if(phase==='native-returned'&&row.name==='readFileSync'){
  const name='input-'+prefix(row.ordinal)+'-fixture-utf8.txt',record={call:row.ordinal,api:row.name,name,value:row.value,args:row.args,written:false};fileInputRecords.push(record);saveActual(name,row.value,record,fileInputFiles);
 }
}});
const recordMetadata=rows=>rows.map(({group,id,layout,format,call,api,name,byteOffset,byteLength,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,call,api,name,byteOffset,byteLength,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const models=capture.producerGroups.filter(g=>g.kind==='model'),direct=capture.producerGroups.filter(g=>g.kind==='brep'),meshes=capture.producerGroups.filter(g=>g.kind==='mesh');
const nativeSummary={unit:'subd14',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,
 sourceProof:capture.sourceProof?{...capture.sourceProof,actualSubdError:undefined,actualClassScope:'Actual class ref retained/compared in memory; omitted from ordinary JSON.'}:undefined,
 sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent,reasonType:row.reasonPresent?typeof row.reason:undefined})),
 producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,groups:capture.producerGroups.map(g=>({ordinal:g.ordinal,call:g.call,callback:g.callback,api:g.api,kind:g.kind,complete:g.complete,meshOpen:g.meshPolicy?.open})),models:models.length,
 publicDirectBReps:direct.filter(g=>g.api!=='buildSubd').length,internalBuildBReps:direct.filter(g=>g.api==='buildSubd').length,outwardMeshes:meshes.filter(g=>g.api==='tessellateBrep').length,internalTessellationWrappers:meshes.filter(g=>g.api==='tessellateBrepWithParameters').length,
 sheetMeshes:meshes.filter(g=>g.meshPolicy?.open===true).length,solidMeshes:meshes.filter(g=>g.meshPolicy?.open===false).length,modelOutputOccurrences:capture.outputs.length,brepOccurrences:direct.length+models.reduce((n,g)=>n+(g.breps?.length??0),0),
 retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,selectorValuesRetained:capture.selectorValuesRetained,
 selectorThrows:capture.selectorThrows.map(row=>({callback:row.callback,api:row.api,module:row.module,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),importBindings:capture.importBindings.map(row=>({ordinal:row.ordinal,callback:row.callback,specifier:row.specifier,outcome:row.outcome,namespaceImported:row.namespaceImported,nativeInvoked:row.nativeInvoked,reasonPresent:row.reasonPresent===true,reasonType:row.reasonPresent?typeof row.reason:undefined})),
 nativeModuleGraph:{cadEntry,publicProjectionEntry,...paths,actualPublicPrivateFunctionsAndSubdErrorSame:true,noPrivateExportsAdded:true},actualSubdErrorSameNamespace:capture.sourceProof?.actualSubdError===nativeAPI.SubdError,
 exchangeFiles,fileInputFiles,exchangeRecords:recordMetadata(exchangeRecords),fileInputRecords:recordMetadata(fileInputRecords),evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,opaquePrivateMapCacheURLProof:false,ordinaryJSONRetainsEveryArgumentAndResult:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Native memory acceptance is separate; native failures keep the available text files and compact diagnostics.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All14 original callbacks, criteria/refusals/timing and observer/source/cleanup must pass before2D.');
assert.equal(capture.callbacks.length,14);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
assert.equal(capture.sourceProof.unit,'subd14');assert.equal(capture.sourceProof.owner,SUBD14_OWNER.name);assert.equal(capture.sourceProof.sha256,SUBD14_OWNER.sha256);assert.equal(capture.sourceProof.wholeOriginalSourceInverseExact,true);assert.equal(capture.sourceProof.staticImportReplacements,5);assert.equal(capture.sourceProof.dynamicImportExpressionReplacements,3);assert.equal(capture.sourceProof.sourceURLExpressionReplacements,1);assert.equal(capture.sourceProof.actualSubdError,nativeAPI.SubdError);
let result;try{
 result=await assertSubd14PublicImages(capture,projection,{
  document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
  asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);if(typeof value==='string')saveActual(filename,value,record,assets);else{const view=selectedBytes(value);record.byteOffset=view.byteOffset;record.byteLength=view.byteLength;saveActual(filename,view.bytes,record,assets);}},
 });
}catch(reason){persistFile('unexpected-image-failure.json',JSON.stringify({nativePassed:capture.nativePassed,overallAccepted:false,reasonPresent:true,reasonType:typeof reason,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),assets,rawDocuments,losslessNativeFailureGraph:false},null,2)+String.fromCharCode(10));throw reason;}
const G=capture.producerGroups.length,checks=[];function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
check('all-actual-original-producers-and-bindings',()=>{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));assert.equal(models.length,capture.snapshots.length);assert.equal(models.reduce((n,g)=>n+g.occurrences.length,0),capture.outputs.length);
 for(const group of capture.producerGroups){const attempt=capture.producerAttempts[group.attempt];assert.equal(attempt.group,group);assert.equal(attempt.callRow.value,group.result);if(group.kind==='brep')assert.equal(group.breps[0],group.api==='buildSubd'?Object.getOwnPropertyDescriptor(group.result,'brep').value:group.result);if(group.kind==='mesh'){assert.equal(group.meshPolicy.sourceBrep,group.meshSourceBrep);assert.equal(group.meshSourceBrep,attempt.callRow.args[0]);assert.equal(typeof group.meshPolicy.open,'boolean');}}
 assert.equal(capture.importBindings.length,3);assert.deepEqual(capture.importBindings.map(row=>row.callback),[11,12,13]);assert.ok(capture.importBindings.every(row=>row.outcome==='returned'&&!row.namespaceImported&&!row.nativeInvoked));assert.equal(capture.importBindings[0].facade,capture.importBindings[1].facade);assert.equal(capture.selectorValuesRetained,false);
});
check('all-required-scenes-and-renders',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);for(const key of ['projectionAttempts','projectionReturns','projectionValidated'])assert.equal(result[key],2*G);for(const key of ['renderAttempts','renderReturns','renderValidated','assetAttempts','assetReturns'])assert.equal(result[key],6*G);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('all-returned-documents-assets-and-original-text-sinks',()=>{
 const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));
 for(const [nativeRows,records]of [[capture.exchangeRows,exchangeRecords],[capture.fileInputRows,fileInputRecords]]){const returned=nativeRows.filter(row=>row.outcome==='returned');assert.equal(records.length,returned.length);assert.ok(records.every(row=>row.written));for(let i=0;i<returned.length;i++){assert.equal(records[i].value,returned[i].value);assert.equal(records[i].call,returned[i].ordinal);}}
});
// Ordinary JSON omits full native/PNG state and private Maps. No native-input, parity or durable-failure-graph claim.
const receipt={...nativeSummary,overallAccepted:capture.nativePassed&&result.errors.length===0&&checks.length===0,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,directBrepGroups:result.directBrepGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));assert.equal(receipt.overallAccepted,true,'Every original native/timing, actual group/image, source/inventory and sink check must pass.');
console.log('Packed whole original SubD14 and all measured groups passed; physical and whole-image scope remain unqualified.');
`;
  writeFileSync(join(temp,'subd14-smoke.mjs'),subd14Smoke);
  execFileSync(process.execPath,[join(temp,'subd14-smoke.mjs')],{cwd:temp,stdio:'inherit'});
  // Complete original cache-owner3, including both owner orders, uses one genuine packed public graph.
  const cacheOwnerSmoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,realpathSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {types} from 'node:util';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalCacheOwner,CACHE_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/cache-owner-source.mjs')).href)};
import {assertCacheOwnerPublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/cache-owner-images.mjs')).href)};
assert.equal(process.version,'v22.19.0');assert.equal(process.env.NODE_OPTIONS??'','');assert.equal(process.env.NODE_PATH??'','');
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('No navigator or GPU is allowed');}});
const cadEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad'))),projectionEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad-projection')));
assert.equal(existsSync(join(dirname(dirname(projectionEntry)),'node_modules')),false,'No nested native dependency may split the packed graph.');
const names=['checkBrep','evaluateCadPart','massPropertiesOf','reevaluate','tessellateBrep'];
const nativeBindings=Object.freeze(Object.fromEntries(names.map(name=>[name,nativeAPI[name]])));
for(const [name,fn]of Object.entries(nativeBindings)){assert.equal(typeof fn,'function');assert.equal(fn,nativeAPI[name]);const descriptor=Object.getOwnPropertyDescriptor(nativeBindings,name);assert.ok(descriptor&&Object.hasOwn(descriptor,'value')&&!Object.hasOwn(descriptor,'get'));}
const output='cache-owner3-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'cache-owner3-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],rawRecords=[],renderRecords=[];
const typed=Object.getPrototypeOf(Uint8Array.prototype),getBuffer=Object.getOwnPropertyDescriptor(typed,'buffer').get,getOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,getLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
function selectedBytes(value){assert.ok(types.isUint8Array(value));const byteOffset=Reflect.apply(getOffset,value,[]),byteLength=Reflect.apply(getLength,value,[]);return{byteOffset,byteLength,bytes:Buffer.from(Reflect.apply(getBuffer,value,[]),byteOffset,byteLength)};}
function persistFile(name,value,record){writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}}
function saveActual(name,value,record,names){try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}}
const capture=await runOriginalCacheOwner({repositoryRoot:${JSON.stringify(root)},nativeAPI:nativeBindings});
const recordMetadata=rows=>rows.map(({group,id,layout,format,name,byteOffset,byteLength,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,name,byteOffset,byteLength,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const models=capture.producerGroups.filter(group=>group.kind==='model'),meshes=capture.producerGroups.filter(group=>group.kind==='mesh');
const nativeSummary={unit:'cache-owner3',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:capture.sourceProof,sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,
 callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent,reasonType:row.reasonPresent?typeof row.reason:undefined})),
 producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,models:models.length,outwardMeshes:meshes.length,modelOutputOccurrences:capture.outputs.length,brepOccurrences:models.reduce((n,g)=>n+(g.breps?.length??0),0),
 groups:capture.producerGroups.map(group=>({ordinal:group.ordinal,call:group.call,callback:group.callback,api:group.api,kind:group.kind,complete:group.complete,meshOpen:group.meshPolicy?.open,sourceOutputOccurrenceCandidates:group.sourceOutputOccurrences?.map(row=>({snapshot:row.snapshot,index:row.index}))})),
 retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,originalSelectorImports:capture.originalSelectorImports,originalPrivateImports:capture.originalPrivateImports,
 nativeModuleGraph:{cadEntry,projectionEntry,sameFiveActualPublicFunctionBindings:true,noPrivateOrClassImports:true},evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,privateWeakMapCacheProof:false,perStepWholeOldBrepImmutability:false,ordinaryJSONRetainsEveryArgumentAndResult:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Keep available compact native facts on failure. No complete native/private/failure graph proof is claimed.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All original3 assertions/refusals, observers, source and cleanup must pass before2D.');
assert.equal(capture.callbacks.length,3);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
assert.equal(capture.sourceProof.unit,'cache-owner3');assert.equal(capture.sourceProof.owner,CACHE_OWNER.name);assert.equal(capture.sourceProof.sha256,CACHE_OWNER.sha256);assert.equal(capture.sourceProof.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceProof.directRegistrations,1);assert.equal(capture.sourceProof.authoredTestCallSites,2);assert.equal(capture.sourceProof.queuedRegistrations,3);assert.equal(capture.sourceProof.imports.length,3);
let result;try{
 result=await assertCacheOwnerPublicImages(capture,projection,{
  document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
  asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);if(typeof value==='string')saveActual(filename,value,record,assets);else{const view=selectedBytes(value);record.byteOffset=view.byteOffset;record.byteLength=view.byteLength;saveActual(filename,view.bytes,record,assets);}},
 });
}catch(reason){try{persistFile('unexpected-image-failure.json',JSON.stringify({nativePassed:capture.nativePassed,overallAccepted:false,reasonPresent:true,reasonType:typeof reason,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),assets,rawDocuments,losslessNativeFailureGraph:false},null,2)+String.fromCharCode(10));}catch(storageReason){console.error('Cache-owner3 failure diagnostic storage also failed:',storageReason);}throw reason;}
const G=capture.producerGroups.length,checks=[];function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
check('every-actual-producer-and-source-bound-mesh',()=>{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));assert.equal(models.length,capture.snapshots.length);assert.equal(models.reduce((n,g)=>n+g.occurrences.length,0),capture.outputs.length);
 for(const group of capture.producerGroups){const attempt=capture.producerAttempts[group.attempt];assert.equal(attempt.group,group);assert.equal(attempt.callRow.value,group.result);
  if(group.kind==='mesh'){assert.equal(group.api,'tessellateBrep');assert.equal(attempt.callRow.args.length,1,'Original default tessellation q8 options remain omitted.');assert.equal(group.meshSourceBrep,attempt.callRow.args[0]);assert.equal(group.meshPolicy.sourceBrep,group.meshSourceBrep);assert.equal(group.meshPolicy.open,false);
   const prior=capture.outputs.filter(row=>row.brep===group.meshSourceBrep&&capture.snapshots[row.snapshot].call<group.call);assert.ok(prior.length>0);assert.equal(group.sourceOutputOccurrences.length,prior.length);assert.ok(group.sourceOutputOccurrences.every((row,index)=>row===prior[index]));
  }
 }
 assert.equal(capture.originalSelectorImports,0);assert.equal(capture.originalPrivateImports,0);assert.ok(capture.counters.every(row=>names.includes(row.api)));for(const row of capture.calls.filter(row=>row.name==='checkBrep'))assert.deepEqual(row.args[1],{strict:true});
});
check('all-required-scenes-and-renders',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);for(const key of ['projectionAttempts','projectionReturns','projectionValidated'])assert.equal(result[key],2*G);for(const key of ['renderAttempts','renderReturns','renderValidated','assetAttempts','assetReturns'])assert.equal(result[key],6*G);assert.equal(result.meshGroups,meshes.length);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('every-returned-raw-document-and-exact-asset-sink',()=>{
 const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));
});
// Compact ordinary JSON excludes full native/PNG state and is never fed to native APIs.
const receipt={...nativeSummary,overallAccepted:capture.nativePassed&&result.errors.length===0&&checks.length===0,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,meshGroups:result.meshGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));assert.equal(receipt.overallAccepted,true,'Every original native, actual group/image, source/inventory and sink check must pass.');
console.log('Packed whole original cache-owner3 and all measured groups passed; physical/whole-image scope remains unqualified.');
`;
  writeFileSync(join(temp,'cache-owner3-smoke.mjs'),cacheOwnerSmoke);
  execFileSync(process.execPath,[join(temp,'cache-owner3-smoke.mjs')],{cwd:temp,stdio:'inherit'});

  // Complete original full-round5, including all five original callbacks, uses one genuine packed public graph.
  const fullRound5Smoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,realpathSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {types} from 'node:util';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalFullRound5,FULL_ROUND5_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/full-round5-source.mjs')).href)};
import {assertFullRound5PublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/full-round5-images.mjs')).href)};
assert.equal(process.version,'v22.19.0');assert.equal(process.env.NODE_OPTIONS??'','');assert.equal(process.env.NODE_PATH??'','');
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('No navigator or GPU is allowed');}});
const cadEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad'))),projectionEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad-projection')));
assert.equal(existsSync(join(dirname(dirname(projectionEntry)),'node_modules')),false,'No nested native dependency may split the packed graph.');
const names=['evaluateCadPart','outputOf','massPropertiesOf','checkOutput','reevaluate','saveCadPart','loadCadPart'];
const nativeBindings=Object.freeze(Object.fromEntries([...names,'CadPartError'].map(name=>[name,nativeAPI[name]])));
for(const [name,fn]of Object.entries(nativeBindings)){assert.equal(typeof fn,'function');assert.equal(fn,nativeAPI[name]);const descriptor=Object.getOwnPropertyDescriptor(nativeBindings,name);assert.ok(descriptor&&Object.hasOwn(descriptor,'value')&&!Object.hasOwn(descriptor,'get'));}
const output='full-round5-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'full-round5-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],rawRecords=[],renderRecords=[],exchanges=[];
const typed=Object.getPrototypeOf(Uint8Array.prototype),getBuffer=Object.getOwnPropertyDescriptor(typed,'buffer').get,getOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,getLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
function selectedBytes(value){assert.ok(types.isUint8Array(value));const byteOffset=Reflect.apply(getOffset,value,[]),byteLength=Reflect.apply(getLength,value,[]);return{byteOffset,byteLength,bytes:Buffer.from(Reflect.apply(getBuffer,value,[]),byteOffset,byteLength)};}
function persistFile(name,value,record){writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}}
function saveActual(name,value,record,names){try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}}
const capture=await runOriginalFullRound5({repositoryRoot:${JSON.stringify(root)},nativeAPI:nativeBindings,onEvent(phase,row){
 if(phase==='native-returned'&&row.name==='saveCadPart'){
  assert.equal(typeof row.value,'string');const name='original-exchange-'+prefix(exchanges.length)+'.cad.json',record={call:row.ordinal,invocation:row.invocation,callback:row.callback,name,bytes:Buffer.byteLength(row.value,'utf8'),written:false};exchanges.push(record);
  // Actual original UTF8 return, before original caller load/checks. No parse/reimport/replay here.
  try{persistFile(name,row.value,record);record.written=true;}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
 }
}});
const recordMetadata=rows=>rows.map(({group,id,layout,format,name,byteOffset,byteLength,call,invocation,callback,bytes,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,name,byteOffset,byteLength,call,invocation,callback,bytes,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const models=capture.producerGroups;
const nativeSummary={unit:'full-round5',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:{...capture.sourceProof,actualCadPartError:undefined},sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,
 callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent,reasonType:row.reasonPresent?typeof row.reason:undefined})),
 producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,models:models.length,modelOutputOccurrences:capture.outputs.length,brepOccurrences:models.reduce((n,g)=>n+(g.breps?.length??0),0),
 groups:capture.producerGroups.map(group=>({ordinal:group.ordinal,call:group.call,callback:group.callback,api:group.api,kind:group.kind,complete:group.complete,outputOccurrences:group.occurrences?.length})),
 retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,exchangeRows:capture.exchangeRows.length,exchanges:recordMetadata(exchanges),selectorValuesRetained:capture.selectorValuesRetained,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,originalSelectorImports:capture.originalSelectorImports,originalPrivateImports:capture.originalPrivateImports,
 nativeModuleGraph:{cadEntry,projectionEntry,sameSevenActualPublicFunctionBindings:true,actualCadPartErrorSameNamespace:nativeBindings.CadPartError===nativeAPI.CadPartError,noPrivateImports:true},evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,privateWeakMapCacheProof:false,perStepWholeOldBrepImmutability:false,ordinaryJSONRetainsEveryArgumentAndResult:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Keep available compact native facts on failure. No complete native/private/failure graph proof is claimed.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All original5 assertions/refusals, observers, source and cleanup must pass before2D.');
assert.equal(capture.callbacks.length,5);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
assert.equal(capture.sourceProof.unit,'full-round5');assert.equal(capture.sourceProof.owner,FULL_ROUND5_OWNER.name);assert.equal(capture.sourceProof.sha256,FULL_ROUND5_OWNER.sha256);assert.equal(capture.sourceProof.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceProof.directRegistrations,5);assert.equal(capture.sourceProof.queuedRegistrations,5);assert.equal(capture.sourceProof.imports.length,3);assert.equal(capture.sourceProof.actualCadPartError,nativeAPI.CadPartError);assert.equal(capture.selectorValuesRetained,false);
let result;try{
 result=await assertFullRound5PublicImages(capture,projection,{
  document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
  asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);if(typeof value==='string')saveActual(filename,value,record,assets);else{const view=selectedBytes(value);record.byteOffset=view.byteOffset;record.byteLength=view.byteLength;saveActual(filename,view.bytes,record,assets);}},
 });
}catch(reason){try{persistFile('unexpected-image-failure.json',JSON.stringify({nativePassed:capture.nativePassed,overallAccepted:false,reasonPresent:true,reasonType:typeof reason,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),assets,rawDocuments,losslessNativeFailureGraph:false},null,2)+String.fromCharCode(10));}catch(storageReason){console.error('FullRound5 failure diagnostic storage also failed:',storageReason);}throw reason;}
const G=capture.producerGroups.length,checks=[];function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
check('every-actual-model-output-and-original-exchange',()=>{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));assert.equal(models.length,capture.snapshots.length);assert.equal(models.reduce((n,g)=>n+g.occurrences.length,0),capture.outputs.length);
 for(const group of models){const attempt=capture.producerAttempts[group.attempt];assert.equal(group.kind,'model');assert.equal(attempt.group,group);assert.equal(attempt.callRow.value,group.result);assert.equal(group.result,group.snapshot.snapshot);assert.equal(group.outputs,group.snapshot.outputs);}
 assert.ok(capture.exchangeRows.length>0);assert.equal(exchanges.length,capture.exchangeRows.length);
 for(const[index,row]of capture.exchangeRows.entries()){assert.equal(row.name,'saveCadPart');assert.equal(row.outcome,'returned');assert.equal(typeof row.value,'string');assert.equal(exchanges[index].call,row.ordinal);assert.equal(exchanges[index].written,true);assert.ok(capture.calls.some(call=>call.name==='loadCadPart'&&call.args[0]===row.value));}
 assert.equal(capture.originalSelectorImports,1);assert.equal(capture.originalPrivateImports,0);assert.ok(capture.counters.every(row=>names.includes(row.api)));
});
check('all-required-scenes-and-renders',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);for(const key of ['projectionAttempts','projectionReturns','projectionValidated'])assert.equal(result[key],2*G);for(const key of ['renderAttempts','renderReturns','renderValidated','assetAttempts','assetReturns'])assert.equal(result[key],6*G);assert.equal(result.meshGroups,0);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('every-returned-raw-document-and-exact-asset-sink',()=>{
 const expectedAssets=[],expectedRaw=[];for(const group of capture.producerGroups){for(const id of ['single','four'])expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));
});
// Compact ordinary JSON excludes full native/PNG state and is never fed to native APIs.
const receipt={...nativeSummary,overallAccepted:capture.nativePassed&&result.errors.length===0&&checks.length===0,groupsObserved:result.groupsObserved,projectionAttempts:result.projectionAttempts,projectionReturns:result.projectionReturns,projectionValidated:result.projectionValidated,renderAttempts:result.renderAttempts,renderReturns:result.renderReturns,renderValidated:result.renderValidated,assetAttempts:result.assetAttempts,assetReturns:result.assetReturns,emptyGroups:result.emptyGroups,meshGroups:result.meshGroups,errorCount:result.errors.length,errors:result.errors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),assets,rawDocuments,rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));assert.equal(receipt.overallAccepted,true,'Every original native, actual group/image, source/inventory and sink check must pass.');
console.log('Packed whole original full-round5 and all measured groups passed; physical/whole-image scope remains unqualified.');
`;
  writeFileSync(join(temp,'full-round5-smoke.mjs'),fullRound5Smoke);
  execFileSync(process.execPath,[join(temp,'full-round5-smoke.mjs')],{cwd:temp,stdio:'inherit'});


  // Whole original Drive8 only. The known failed FaceThread workflow remains unapplied.
  const drive8Smoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,realpathSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {types} from 'node:util';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalDrive8,DRIVE8_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/drive8-source.mjs')).href)};
import {assertDrive8PublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/drive8-images.mjs')).href)};
assert.equal(process.version,'v22.19.0');assert.equal(process.env.NODE_OPTIONS??'','');assert.equal(process.env.NODE_PATH??'','');
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('No navigator or GPU is allowed');}});
const repositoryRoot=${JSON.stringify(root)},conformance=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
const cadEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad'))),projectionEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad-projection')));
assert.equal(existsSync(join(dirname(dirname(projectionEntry)),'node_modules')),false,'No nested native dependency may split the packed graph.');
const names=['sprocket','sprocketPitchDiameter','timingPitchDiameter','pulley','openBeltLength','chainLinks','beltBand','couplingEnvelope','driveRowProblem','isDriveError','checkBrep','brepMassProperties','evaluateSurface','surfaceDomain','evaluateCadPart','outputOf'];
const nativeBindings=Object.freeze(Object.fromEntries(names.map(name=>[name,nativeAPI[name]])));
for(const [name,fn]of Object.entries(nativeBindings)){assert.equal(typeof fn,'function');assert.equal(fn,nativeAPI[name]);const descriptor=Object.getOwnPropertyDescriptor(nativeBindings,name);assert.ok(descriptor&&Object.hasOwn(descriptor,'value')&&!Object.hasOwn(descriptor,'get'));}
const output='drive8-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'drive8-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],savedRequests=[],requestRecords=[],rawRecords=[],renderRecords=[];
const typed=Object.getPrototypeOf(Uint8Array.prototype),getBuffer=Object.getOwnPropertyDescriptor(typed,'buffer').get,getOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,getLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
function selectedBytes(value){assert.ok(types.isUint8Array(value));const byteOffset=Reflect.apply(getOffset,value,[]),byteLength=Reflect.apply(getLength,value,[]);return{byteOffset,byteLength,bytes:Buffer.from(Reflect.apply(getBuffer,value,[]),byteOffset,byteLength)};}
function persistFile(name,value,record){writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}}
function saveActual(name,value,record,list){try{persistFile(name,value,record);record.written=true;list.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}}
const ids=new WeakMap();let nextId=1;
function ref(value){if(value===null||(typeof value!=='object'&&typeof value!=='function'))return{primitive:true,type:typeof value};if(!ids.has(value))ids.set(value,nextId++);return{primitive:false,id:ids.get(value)};}
const sourcePaths=[join(repositoryRoot,'packages/barocss-cad/test',DRIVE8_OWNER.name),...['drive8-owner.mjs','drive8-source.mjs','drive8-images.mjs','exact-owner.mjs','exact-source.mjs','exact-rewrite.mjs','step-cleanup.mjs','part-model-owner.mjs','part-model-source.mjs','part-model-images.mjs'].map(name=>join(conformance,name))];
const sourceSnapshot=()=>sourcePaths.map(path=>({path,sha256:createHash('sha256').update(readFileSync(path)).digest('hex')}));
const sourceBefore=sourceSnapshot(),errors=[],checks=[];let sourceAfter,sourceAfterExact=false,capture,result,nativeSummary,failurePresent=false,failureReason;
const recordMetadata=rows=>rows.map(({group,id,layout,format,name,byteOffset,byteLength,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,name,byteOffset,byteLength,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
function imageSummary(){if(!result)return undefined;const {cases,errors:imageErrors,...counts}=result;return{...counts,errors:imageErrors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,projectorInvoked:row.projectorInvoked,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),cases:cases.map(row=>({group:row.group,kind:row.kind,resultRef:ref(row.result),documents:row.documents.map(document=>({id:document.id,outcome:document.outcome,projectorInvoked:document.projectorInvoked,reasonPresent:document.reasonPresent,reasonType:typeof document.reason,documentRef:ref(document.document),requestItemsRef:ref(document.request?.items),requestOptionsRef:ref(document.request?.options)})),renders:row.renders.map(render=>({layout:render.layout,format:render.format,outcome:render.outcome,validated:render.validated,sinkReturned:render.sinkReturned,reasonPresent:render.reasonPresent,reasonType:typeof render.reason,sinkReasonPresent:render.sinkReasonPresent,sinkReasonType:typeof render.sinkReason}))}))};}
try{
 capture=await runOriginalDrive8({repositoryRoot,nativeAPI:nativeBindings});
 const groups=capture.producerGroups,models=groups.filter(group=>group.kind==='model'),direct=groups.filter(group=>group.kind==='direct-wrapper');
 nativeSummary={unit:'drive8',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:{...capture.sourceProof,actualIsDriveError:undefined},sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,
 callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent,reasonType:row.reasonPresent?typeof row.reason:undefined})),producerAttempts:capture.producerAttempts.length,groupsObserved:groups.length,models:models.length,directWrappers:direct.length,modelOutputOccurrences:capture.outputs.length,brepOccurrences:groups.reduce((n,group)=>n+(group.breps?.length??0),0),
 groups:groups.map(group=>({ordinal:group.ordinal,call:group.call,invocation:group.invocation,callback:group.callback,api:group.api,kind:group.kind,complete:group.complete,resultRef:ref(group.result),brepRef:ref(group.brep),reportRef:ref(group.report),outputsRef:ref(group.outputs),outputOccurrences:group.occurrences?.length,brepRefs:(group.breps??[]).map(ref)})),retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,predicateRows:capture.predicateRows.length,surfaceDomainReports:capture.reportRows.filter(row=>row.name==='surfaceDomain').length,surfacePointReports:capture.reportRows.filter(row=>row.name==='evaluateSurface').length,
 reportInventory:[...capture.reportRows,...capture.predicateRows].map(row=>({call:row.ordinal,invocation:row.invocation,callback:row.callback,api:row.name,outcome:row.outcome,argsRef:ref(row.args),resultRef:ref(row.value),reasonPresent:row.reasonPresent,reasonRef:ref(row.reason)})),selectorValuesRetained:capture.selectorValuesRetained,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,originalSelectorImports:capture.originalSelectorImports,originalPrivateImports:capture.originalPrivateImports,originalClassImports:capture.originalClassImports,importedExchangeAPIs:0,
 nativeModuleGraph:{cadEntry,projectionEntry,sameSixteenActualPublicFunctionBindings:true,actualPredicateSameNamespace:nativeBindings.isDriveError===nativeAPI.isDriveError,predicateInvokedByObserver:false,noPrivateOrClassImports:true},evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,privateWeakMapCacheProof:false,ordinaryJSONRetainsEveryArgumentAndResult:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
 persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
 assert.equal(capture.nativePassed,true,'All original8 criteria/refusals, observation, source and cleanup must pass before2D.');assert.equal(capture.callbacks.length,8);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
 assert.equal(capture.sourceProof.unit,'drive8');assert.equal(capture.sourceProof.owner,DRIVE8_OWNER.name);assert.equal(capture.sourceProof.sha256,DRIVE8_OWNER.sha256);assert.equal(capture.sourceProof.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceProof.directRegistrations,8);assert.equal(capture.sourceProof.queuedRegistrations,8);assert.equal(capture.sourceProof.imports.length,3);assert.equal(capture.sourceProof.actualIsDriveError,nativeAPI.isDriveError);
 // All actual source groups/outputs are reconciled before any public projection, without a guessed G/F.
 assert.ok(groups.length>0);assert.equal(groups.length,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(groups.every(group=>group.complete));assert.equal(models.length,capture.snapshots.length);assert.equal(models.reduce((n,group)=>n+group.occurrences.length,0),capture.outputs.length);
 for(const group of groups){const attempt=capture.producerAttempts[group.attempt];assert.equal(attempt.group,group);assert.equal(attempt.callRow.value,group.result);if(group.kind==='model'){assert.equal(group.result,group.snapshot.snapshot);assert.equal(group.outputs,group.snapshot.outputs);}else{assert.equal(group.kind,'direct-wrapper');assert.equal(group.result,group.binding.wrapper);assert.equal(group.brep,group.binding.brep);assert.equal(group.report,group.binding.report);assert.equal(group.breps.length,1);assert.equal(group.breps[0],group.brep);assert.equal(Object.hasOwn(group,'outputs'),false);}}
 assert.equal(capture.selectorValuesRetained,false);assert.equal(capture.originalSelectorImports,1);assert.equal(capture.originalPrivateImports,0);assert.equal(capture.originalClassImports,0);assert.equal(Object.hasOwn(capture,'exchangeRows'),false);assert.ok(capture.counters.every(row=>names.includes(row.api)));
 for(const row of [...capture.reportRows,...capture.predicateRows]){assert.equal(capture.calls[row.ordinal],row);assert.equal(groups.some(group=>group.call===row.ordinal),false);}
 result=await assertDrive8PublicImages(capture,projection,{
  request(group,id,items,options){const name=prefix(group)+'-'+id+'-request.json',record={group,id,name,items,options,written:false};requestRecords.push(record);const diagnostic={group,id,itemsRef:ref(items),optionsRef:ref(options),items:items.map(item=>({id:item.id,kind:item.kind,brepRef:ref(item.brep),reason:item.reason})),options,nativeInput:false,losslessNativeGraph:false};saveActual(name,JSON.stringify(diagnostic,null,2)+String.fromCharCode(10),record,savedRequests);},
  document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
  asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);if(typeof value==='string')saveActual(filename,value,record,assets);else{const view=selectedBytes(value);record.byteOffset=view.byteOffset;record.byteLength=view.byteLength;saveActual(filename,view.bytes,record,assets);}},
 });
 const G=groups.length;
 check('every-required-scene-and-render',()=>{assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);for(const key of ['projectionAttempts','projectionReturns','projectionValidated'])assert.equal(result[key],2*G);for(const key of ['renderAttempts','renderReturns','renderValidated','assetAttempts','assetReturns'])assert.equal(result[key],6*G);assert.ok(result.cases.every(row=>row.documents.every(document=>document.projectorInvoked===true&&document.outcome==='returned')));assert.equal(result.meshGroups,0);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);});
 check('every-request-raw-document-and-selected-asset-mirrored-before-checks',()=>{const expectedAssets=[],expectedRaw=[],expectedRequests=[];for(const group of groups){for(const id of ['single','four']){expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');expectedRequests.push(prefix(group.ordinal)+'-'+id+'-request.json');}for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.deepEqual([...savedRequests].sort(),expectedRequests.sort());assert.equal(requestRecords.length,2*G);assert.equal(rawRecords.length,2*G);assert.equal(renderRecords.length,6*G);assert.ok([...requestRecords,...rawRecords,...renderRecords].every(row=>row.written&&row.localWritten&&(!mirror||row.mirrorWritten)));});
}catch(reason){failurePresent=true;failureReason=reason;errors.push({stage:'native-or-public-pipeline',reasonPresent:true,reason});}
finally{
 try{sourceAfter=sourceSnapshot();assert.deepEqual(sourceAfter,sourceBefore);sourceAfterExact=true;}catch(reason){errors.push({stage:'source-after',reasonPresent:true,reason});}
 const overallAccepted=!!capture?.nativePassed&&!!result&&!failurePresent&&errors.length===0&&checks.length===0&&sourceAfterExact;
 const summary=imageSummary(),receipt={...nativeSummary,unit:'drive8',nativePassed:capture?.nativePassed===true,overallAccepted,sourceBefore,sourceAfter,sourceAfterExact,images:summary,projectorActuallyInvoked:result?.cases.reduce((count,row)=>count+row.documents.filter(document=>document.projectorInvoked===true).length,0)??0,requestRecords:recordMetadata(requestRecords),rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),assets,rawDocuments,savedRequests,unexpectedFailurePresent:failurePresent,unexpectedReasonType:typeof failureReason,errors:errors.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),sourceExpectationsNotForced:'9G/12BRepocc and68+98F are source expectations only; report Point/domain observations remain reports',originalNativeQueryCounterScope:'Original16 imported callback functions only; normal public projector internals are separate',extraOriginalNativeValidationQueries:0,diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false,nativeFailureGraphDurable:false},knownFaceThread864:'Separate failed workflow remains unapplied; this Drive run does not cover or qualify it',wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
 // No complete native state or PNG value arrays enter this compact diagnostic JSON.
 try{persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));}catch(reason){if(failurePresent){console.error('Drive8 diagnostic receipt IO also failed:',reason);throw failureReason;}throw reason;}
 if(failurePresent)throw failureReason;assert.equal(overallAccepted,true,'Every native, actual group/image, source and sink check must pass.');
}
console.log('Packed whole original Drive8 and all measured groups passed; drawing quality and physical/whole-image scope remain unqualified.');
`;
  writeFileSync(join(temp,'drive8-smoke.mjs'),drive8Smoke);
  execFileSync(process.execPath,[join(temp,'drive8-smoke.mjs')],{cwd:temp,stdio:'inherit'});


  // Complete original face-thread8, including all eight original callbacks, uses one genuine packed public graph.
  const faceThread8Smoke = `
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,realpathSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {types} from 'node:util';
import {createHash} from 'node:crypto';
import * as nativeAPI from '@barocss/cad';
import * as projection from '@barocss/cad-projection';
import {runOriginalFaceThread8,FACE_THREAD8_OWNER} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/face-thread8-source.mjs')).href)};
import {assertFaceThread8PublicImages} from ${JSON.stringify(pathToFileURL(join(root,'packages/barocss-cad-projection/conformance/face-thread8-images.mjs')).href)};
assert.equal(process.version,'v22.19.0');assert.equal(process.env.NODE_OPTIONS??'','');assert.equal(process.env.NODE_PATH??'','');
assert.equal(typeof document,'undefined');assert.equal(typeof window,'undefined');assert.equal(typeof OffscreenCanvas,'undefined');
Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('No navigator or GPU is allowed');}});
const repositoryRoot=${JSON.stringify(root)},conformance=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
const cadEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad'))),projectionEntry=realpathSync(fileURLToPath(import.meta.resolve('@barocss/cad-projection')));
assert.equal(existsSync(join(dirname(dirname(projectionEntry)),'node_modules')),false,'No nested native dependency may split the packed graph.');
const names=['evaluateCadPart','outputOf','massPropertiesOf','checkOutput','reevaluate','saveCadPart','loadCadPart','evaluateSurface','checkBrep','projectBrepHiddenLines'];
const {tessellateBrepWithEdgeParameters}=await import(new URL('./brep/brep-tessellate.js',import.meta.resolve('@barocss/cad')).href);
const nativeBindings=Object.freeze(Object.fromEntries([...names,'CadPartError'].map(name=>[name,nativeAPI[name]])));
for(const [name,fn]of Object.entries(nativeBindings)){assert.equal(typeof fn,'function');assert.equal(fn,nativeAPI[name]);const descriptor=Object.getOwnPropertyDescriptor(nativeBindings,name);assert.ok(descriptor&&Object.hasOwn(descriptor,'value')&&!Object.hasOwn(descriptor,'get'));}
const output='face-thread8-conformance';mkdirSync(output);
const mirror=${JSON.stringify(process.env.PROJECTION_OUT ? resolve(process.env.PROJECTION_OUT,'face-thread8-conformance') : null)};
if(mirror)mkdirSync(mirror,{recursive:true});
const prefix=ordinal=>String(ordinal).padStart(3,'0'),assets=[],rawDocuments=[],savedRequests=[],requestRecords=[],rawRecords=[],renderRecords=[],exchanges=[];
const typed=Object.getPrototypeOf(Uint8Array.prototype),getBuffer=Object.getOwnPropertyDescriptor(typed,'buffer').get,getOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,getLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
function selectedBytes(value){assert.ok(types.isUint8Array(value));const byteOffset=Reflect.apply(getOffset,value,[]),byteLength=Reflect.apply(getLength,value,[]);return{byteOffset,byteLength,bytes:Buffer.from(Reflect.apply(getBuffer,value,[]),byteOffset,byteLength)};}
function persistFile(name,value,record){writeFileSync(join(output,name),value,{flag:'wx'});if(record)record.localWritten=true;if(mirror){writeFileSync(join(mirror,name),value,{flag:'wx'});if(record)record.mirrorWritten=true;}}
function saveActual(name,value,record,names){try{persistFile(name,value,record);record.written=true;names.push(name);}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}}
const recordMetadata=rows=>rows.map(({group,id,layout,format,name,byteOffset,byteLength,call,invocation,callback,bytes,written,localWritten,mirrorWritten,reasonPresent})=>({group,id,layout,format,name,byteOffset,byteLength,call,invocation,callback,bytes,written,localWritten:localWritten===true,mirrorWritten:mirrorWritten===true,reasonPresent:reasonPresent===true}));
const ids=new WeakMap();let nextId=1;
function ref(value){if(value===null||(typeof value!=='object'&&typeof value!=='function'))return{primitive:true,type:typeof value};if(!ids.has(value))ids.set(value,nextId++);return{primitive:false,id:ids.get(value)};}
const sourcePaths=[join(repositoryRoot,'packages/barocss-cad/test',FACE_THREAD8_OWNER.name),...['face-thread8-owner.mjs','face-thread8-source.mjs','face-thread8-images.mjs','exact-owner.mjs','exact-source.mjs','exact-rewrite.mjs','step-cleanup.mjs','part-model-owner.mjs','part-model-source.mjs','part-model-images.mjs'].map(name=>join(conformance,name))];
const sourceSnapshot=()=>sourcePaths.map(path=>({path,sha256:createHash('sha256').update(readFileSync(path)).digest('hex')}));
const sourceBefore=sourceSnapshot(),errors=[],checks=[];let capture,result,nativeSummary,sourceAfter,sourceAfterExact=false,failurePresent=false,failureReason;
function check(stage,run){try{run();}catch(reason){checks.push({stage,reasonPresent:true,reason});}}
function imageSummary(){if(!result)return undefined;const{cases,errors:imageErrors,...counts}=result;return{...counts,errors:imageErrors.map(row=>({stage:row.stage,group:row.group,id:row.id,layout:row.layout,format:row.format,reasonPresent:row.reasonPresent,reasonType:typeof row.reason})),cases:cases.map(row=>({group:row.group,kind:row.kind,resultRef:ref(row.result),documents:row.documents.map(doc=>({id:doc.id,outcome:doc.outcome,reasonPresent:doc.reasonPresent,reasonType:typeof doc.reason,documentRef:ref(doc.document)})),renders:row.renders.map(render=>({layout:render.layout,format:render.format,outcome:render.outcome,validated:render.validated,sinkReturned:render.sinkReturned,reasonPresent:render.reasonPresent,reasonType:typeof render.reason,sinkReasonPresent:render.sinkReasonPresent,sinkReasonType:typeof render.sinkReason}))}))};}
try{
capture=await runOriginalFaceThread8({repositoryRoot,nativeAPI:nativeBindings,internalAPI:{tessellateBrepWithEdgeParameters},onEvent(phase,row){
 if(phase==='native-returned'&&row.name==='saveCadPart'){
  assert.equal(typeof row.value,'string');const name='original-exchange-'+prefix(exchanges.length)+'.cad.json',record={call:row.ordinal,invocation:row.invocation,callback:row.callback,name,bytes:Buffer.byteLength(row.value,'utf8'),written:false};exchanges.push(record);
  // Actual original UTF8 return, before original caller load/checks. No parse/reimport/replay here.
  try{persistFile(name,row.value,record);record.written=true;}catch(reason){record.reasonPresent=true;record.reason=reason;throw reason;}
 }
}});
const models=capture.producerGroups,pointReports=capture.reportRows.filter(row=>row.name==='evaluateSurface');
nativeSummary={unit:'face-thread8',node:process.version,browser:false,gpu:false,nativePassed:capture.nativePassed,acceptanceMode:capture.acceptanceMode,sourceProof:{...capture.sourceProof,actualCadPartError:undefined},sourceAfter:capture.sourceAfter,sourceAfterExact:capture.sourceAfterExact,
 callbacks:capture.callbacks.length,callbackResults:capture.callbacks.map(row=>({ordinal:row.ordinal,name:row.name,invoked:row.invoked,settled:row.settled,rejected:row.rejected,originalFailed:row.originalFailed,reasonPresent:row.reasonPresent,reasonType:row.reasonPresent?typeof row.reason:undefined})),
 producerAttempts:capture.producerAttempts.length,groupsObserved:capture.producerGroups.length,models:models.length,modelOutputOccurrences:capture.outputs.length,brepOccurrences:models.reduce((n,g)=>n+(g.breps?.length??0),0),
 groups:capture.producerGroups.map(group=>({ordinal:group.ordinal,call:group.call,callback:group.callback,api:group.api,kind:group.kind,complete:group.complete,outputOccurrences:group.occurrences?.length})),
 retainedOriginalRows:capture.calls.length,reports:capture.reportRows.length,originalSurfacePointReports:pointReports.map(row=>({call:row.ordinal,invocation:row.invocation,callback:row.callback,outcome:row.outcome,u:row.args[1],v:row.args[2],pointValue:row.value,actualSurfaceArgumentRetainedInMemory:true,surfaceAndPointJSONIsNotLosslessNativeProof:true})),exchangeRows:capture.exchangeRows.length,exchanges:recordMetadata(exchanges),selectorValuesRetained:capture.selectorValuesRetained,counters:capture.counters,originalImportedInvocations:capture.counters.reduce((n,row)=>n+row.invoked,0),observationScope:capture.observationScope,originalSelectorImports:capture.originalSelectorImports,originalPrivateImports:capture.originalPrivateImports,
 nativeModuleGraph:{cadEntry,projectionEntry,sameEightActualPublicFunctionBindings:true,actualCadPartErrorSameNamespace:nativeBindings.CadPartError===nativeAPI.CadPartError,noPrivateImports:true},evidenceScope:{memoryAcceptance:true,losslessNativeGraph:false,privateWeakMapCacheProof:false,perStepWholeOldBrepImmutability:false,ordinaryJSONRetainsEveryArgumentAndResult:false,diagnosticJSONIsNativeInput:false,nativeFailureGraphDurable:false},wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
// Keep available compact native facts on failure. No complete native/private/failure graph proof is claimed.
persistFile('native-receipt.json',JSON.stringify({...nativeSummary,overallAccepted:false,phase:'native-before-2D'},null,2)+String.fromCharCode(10));
assert.equal(capture.nativePassed,true,'All original8 assertions/refusals, observers, source and cleanup must pass before2D.');
assert.equal(capture.callbacks.length,9);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
assert.equal(capture.sourceProof.unit,'face-thread8');assert.equal(capture.sourceProof.owner,FACE_THREAD8_OWNER.name);assert.equal(capture.sourceProof.sha256,FACE_THREAD8_OWNER.sha256);assert.equal(capture.sourceProof.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceProof.directRegistrations,9);assert.equal(capture.sourceProof.queuedRegistrations,9);assert.equal(capture.sourceProof.imports.length,4);assert.equal(capture.sourceProof.actualCadPartError,nativeAPI.CadPartError);assert.equal(capture.selectorValuesRetained,false);
const G=capture.producerGroups.length;
{
 assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));assert.equal(models.length,capture.snapshots.length);assert.equal(models.reduce((n,g)=>n+g.occurrences.length,0),capture.outputs.length);
 for(const group of models){const attempt=capture.producerAttempts[group.attempt];assert.equal(group.kind,'model');assert.equal(attempt.group,group);assert.equal(attempt.callRow.value,group.result);assert.equal(group.result,group.snapshot.snapshot);assert.equal(group.outputs,group.snapshot.outputs);}
 assert.ok(capture.exchangeRows.length>0);assert.equal(exchanges.length,capture.exchangeRows.length);
 for(const[index,row]of capture.exchangeRows.entries()){assert.equal(row.name,'saveCadPart');assert.equal(row.outcome,'returned');assert.equal(typeof row.value,'string');assert.equal(exchanges[index].call,row.ordinal);assert.equal(exchanges[index].written,true);assert.ok(capture.calls.some(call=>call.name==='loadCadPart'&&call.args[0]===row.value));}
 assert.equal(pointReports.length,8,'Reconcile all original signed-rise reports after native acceptance.');for(const row of pointReports){assert.equal(row.outcome,'returned');assert.equal(capture.calls[row.ordinal],row);assert.equal(capture.producerGroups.some(group=>group.call===row.ordinal),false);assert.ok(row.args[1]===0.4||row.args[1]===0.45);assert.equal(row.args[2],0.5);}
 assert.equal(capture.originalSelectorImports,1);assert.equal(capture.originalPrivateImports,0);assert.ok(capture.counters.every(row=>names.includes(row.api)||row.api==='tessellateBrepWithEdgeParameters'));
}
// Request observation wraps only these two existing public calls, with exact original arguments and return references.
const requested={single:new Set(),four:new Set()};
function projectObserved(id,fn,args){
 const group=capture.producerGroups.find(candidate=>args[0][0]?.id.startsWith('original-'+candidate.ordinal+'-'));assert.ok(group,'Bind request to its actual source group, including later groups after failure.');assert.equal(requested[id].has(group.ordinal),false);requested[id].add(group.ordinal);assert.equal(args[0].length,Math.max(1,group.breps.length));for(const[index,item]of args[0].entries()){assert.equal(item.id,'original-'+group.ordinal+(group.breps.length?'-output-'+index:'-empty'));if(group.breps.length)assert.equal(item.brep,group.breps[index]);else assert.equal(item.kind,'empty');}const name=prefix(group.ordinal)+'-'+id+'-request.json',record={group:group.ordinal,id,name,items:args[0],options:args[1],written:false,projectorInvoked:false,outcome:'pending',stage:'request-sink'};requestRecords.push(record);
 try{const diagnostic={group:group.ordinal,id,itemsRef:ref(args[0]),optionsRef:ref(args[1]),items:args[0].map(item=>({id:item.id,kind:item.kind,brepRef:ref(item.brep),reason:item.reason})),options:args[1],nativeInput:false,losslessNativeGraph:false};saveActual(name,JSON.stringify(diagnostic,null,2)+String.fromCharCode(10),record,savedRequests);}catch(reason){record.outcome='request-sink-failed';record.reasonPresent=true;record.reason=reason;throw reason;}
 record.stage='projector';record.projectorInvoked=true;
 try{record.value=Reflect.apply(fn,projection,args);record.outcome='returned';return record.value;}catch(reason){record.outcome='threw';record.reasonPresent=true;record.reason=reason;throw reason;}
}
const projectionFacade=Object.freeze({...projection,projectGeometry(...args){return projectObserved('single',projection.projectGeometry,args);},projectGeometryFourViews(...args){return projectObserved('four',projection.projectGeometryFourViews,args);}});
 result=await assertFaceThread8PublicImages(capture,projectionFacade,{
  document(group,id,value){const name=prefix(group)+'-'+id+'-raw.json',record={group,id,name,value,written:false};rawRecords.push(record);saveActual(name,JSON.stringify(value,null,2)+String.fromCharCode(10),record,rawDocuments);},
  asset(group,name,value){const filename=prefix(group)+'-'+name,[layout,format]=name.split('.'),record={group,layout,format,name:filename,value,written:false};renderRecords.push(record);if(typeof value==='string')saveActual(filename,value,record,assets);else{const view=selectedBytes(value);record.byteOffset=view.byteOffset;record.byteLength=view.byteLength;saveActual(filename,view.bytes,record,assets);}},
 });
check('all-required-scenes-and-renders',()=>{
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);assert.equal(result.groupsObserved,G);for(const key of ['projectionAttempts','projectionReturns','projectionValidated'])assert.equal(result[key],2*G);for(const key of ['renderAttempts','renderReturns','renderValidated','assetAttempts','assetReturns'])assert.equal(result[key],6*G);assert.equal(result.meshGroups,0);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
check('every-returned-raw-document-and-exact-asset-sink',()=>{
 const expectedAssets=[],expectedRaw=[],expectedRequests=[];for(const group of capture.producerGroups){for(const id of ['single','four']){expectedRaw.push(prefix(group.ordinal)+'-'+id+'-raw.json');expectedRequests.push(prefix(group.ordinal)+'-'+id+'-request.json');}for(const layout of ['single','small','four'])for(const format of ['svg','png'])expectedAssets.push(prefix(group.ordinal)+'-'+layout+'.'+format);}
 assert.deepEqual([...assets].sort(),expectedAssets.sort());assert.deepEqual([...rawDocuments].sort(),expectedRaw.sort());assert.deepEqual([...savedRequests].sort(),expectedRequests.sort());assert.equal(requestRecords.length,2*G);assert.ok(requestRecords.every(row=>row.written&&row.projectorInvoked&&row.outcome==='returned'));assert.equal(rawRecords.length,2*G);assert.ok(rawRecords.every(row=>row.written));assert.equal(renderRecords.length,6*G);assert.ok(renderRecords.every(row=>row.written));assert.ok([...requestRecords,...rawRecords,...renderRecords,...exchanges].every(row=>row.localWritten&&(!mirror||row.mirrorWritten)));
});
}catch(reason){failurePresent=true;failureReason=reason;errors.push({stage:'native-or-public-pipeline',reasonPresent:true,reason});}
finally{
 try{sourceAfter=sourceSnapshot();assert.deepEqual(sourceAfter,sourceBefore);sourceAfterExact=true;}catch(reason){errors.push({stage:'source-after',reasonPresent:true,reason});}
 const overallAccepted=!!capture?.nativePassed&&!!result&&!failurePresent&&errors.length===0&&checks.length===0&&sourceAfterExact;
 const receipt={...nativeSummary,unit:'face-thread8',nativePassed:capture?.nativePassed===true,overallAccepted,sourceBefore,sourceAfter,sourceAfterExact,images:imageSummary(),requestRecords:requestRecords.map(row=>({...recordMetadata([row])[0],itemsRef:ref(row.items),optionsRef:ref(row.options),projectorInvoked:row.projectorInvoked,outcome:row.outcome,stage:row.stage,documentRef:ref(row.value),reasonType:typeof row.reason})),rawRecords:recordMetadata(rawRecords),renderRecords:recordMetadata(renderRecords),exchanges:recordMetadata(exchanges),assets,rawDocuments,savedRequests,unexpectedFailurePresent:failurePresent,unexpectedReasonType:typeof failureReason,errors:errors.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),acceptanceErrors:checks.map(row=>({stage:row.stage,reasonPresent:true,reasonType:typeof row.reason})),sourceGroupExpectationNotForced:27,originalNativeQueryCounterScope:'Original eight imported callback APIs only; normal public projector internals are separate',extraOriginalNativeValidationQueries:0,diagnosticJSON:{losslessOwnValue:false,nativeInput:false,fullSavedVerifierParity:false,nativeFailureGraphDurable:false},previousFailedCapturePreserved:true,wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false};
 // Full native graphs and PNG value arrays are excluded from compact ordinary diagnostics.
 try{persistFile('receipt.json',JSON.stringify(receipt,null,2)+String.fromCharCode(10));}catch(reason){if(failurePresent){console.error('FaceThread8 final diagnostic IO also failed:',reason);throw failureReason;}throw reason;}
 if(failurePresent)throw failureReason;assert.equal(overallAccepted,true,'All original native, measured image, inventory, source and sink checks must pass.');
}
console.log('Packed whole original FaceThread8 and all measured groups passed; drawing quality/whole-image/physical remain unqualified.');
`;
  writeFileSync(join(temp,'face-thread8-smoke.mjs'),faceThread8Smoke);
  execFileSync(process.execPath,[join(temp,'face-thread8-smoke.mjs')],{cwd:temp,stdio:'inherit'});

  if (process.env.PROJECTION_OUT) {
    const destination = resolve(process.env.PROJECTION_OUT);
    mkdirSync(destination, { recursive: true });
    cpSync(join(temp,'step-conformance'),join(destination,'step-conformance'),{recursive:true});
    cpSync(join(temp,'file-caller'),join(destination,'step-file-caller'),{recursive:true});
    cpSync(join(temp,'sweep-conformance'),join(destination,'sweep-conformance'),{recursive:true});
    for (const unit of ['arc', 'straight']) cpSync(join(temp,'exact-sweep-'+unit),join(destination,'exact-sweep-'+unit),{recursive:true});
    cpSync(join(temp,'band-conformance'),join(destination,'band-conformance'),{recursive:true});
    cpSync(join(temp,'part-model-conformance'),join(destination,'part-model-conformance'),{recursive:true});
    for (const unit of ['sew','shell-walls']) cpSync(join(temp,unit+'-conformance'),join(destination,unit+'-conformance'),{recursive:true});
    cpSync(join(temp,'mesh4-conformance'),join(destination,'mesh4-conformance'),{recursive:true});
    cpSync(join(temp,'facet9-conformance'),join(destination,'facet9-conformance'),{recursive:true});
    cpSync(join(temp,'subd14-conformance'),join(destination,'subd14-conformance'),{recursive:true});
    cpSync(join(temp,'cache-owner3-conformance'),join(destination,'cache-owner3-conformance'),{recursive:true});
    cpSync(join(temp,'full-round5-conformance'),join(destination,'full-round5-conformance'),{recursive:true});
    cpSync(join(temp,'drive8-conformance'),join(destination,'drive8-conformance'),{recursive:true});
    cpSync(join(temp,'face-thread8-conformance'),join(destination,'face-thread8-conformance'),{recursive:true});
    for (const name of ['selected-fill.svg', 'selected-fill.png', 'face-guides-continuous.svg', 'face-guides.svg', 'face-guides.png', 'mixed.svg', 'mixed.png', 'mixed-coverage.json', 'plate-camera.svg', 'plate-camera.png', 'plate-four.svg', 'plate-four.png', 'plate-four-hidden.svg', 'plate-four-hidden.png', 'plate-front.svg', 'plate-front.png', 'plate-top.svg', 'plate-top.png', 'plate-right.svg', 'plate-right.png', 'plate-iso.svg', 'plate-iso.png', 'plate-small.png', 'receipt.json']) cpSync(join(temp, name), join(destination, basename(name)));
  }
  process.stdout.write('Packed external TypeScript consumer passed (ES2022, no DOM types).\n');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
