import assert from 'node:assert/strict';
import { createFlow, sha256 } from './flow-helper.mjs';

const legacy = process.argv.includes('--legacy');
const seed = { format:'barocss-cad-model', schema:3, units:'mm', parameters:{}, nodes:[], outputs:{}, nextId:0 };
const f = await createFlow({
  name:'step-trim-shell-validation', output:process.argv[2], envFrozen:'STEP_TRIM_SHELL_FROZEN',
  qualification:'Actual Studio Open preserves the valid trimmed solid and refuses malformed STEP siblings.',
  limits:['One exact 10 mm box with a cylindrical through-hole and two deliberately malformed Part 21 copies. Not a healing or external CAD qualification.'],
  initialFiles:['apps/cad-studio/test/step-trim-shell-validation-browser.mjs','apps/cad-studio/src/files/importedFile.ts','packages/barocss-cad/src/io/step-import.ts'],
  headless:false, studioOriginOnly:true,
  inspectorSource:`
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateCadPart, exportStep, importStep, checkBrep, brepSurfaceArea, brepMassProperties } from '@barocss/cad';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
const doc=JSON.parse(readFileSync(process.argv[2], 'utf8'));
if(!doc.nodes.length){
  const features=[
    {id:'s',kind:'sketch',profile:'rectangle',min:[0,0],max:[10,10]},
    {id:'e',kind:'extrude',sketch:'s',height:10},
    {id:'h',kind:'hole',target:'e',center:[5,5],radius:2},
  ];
  const model=evaluateCadPart({format:'barocss-cad-part',version:1,units:'mm',parameters:{},features});
  assert.equal(model.outputs.length,1);
  const good=exportStep(model.outputs[0],{name:'Trimmed through-hole coupon',timestamp:'2026-12-04T00:00:00Z',validationProperties:false});
  const entities=new Map([...good.matchAll(/^#(\\d+)=(.*);$/gm)].map(([,id,text])=>['#'+id,text]));
  const faces=[...good.matchAll(/^#(\\d+)=ADVANCED_FACE\\('[^']*',\\(([^)]*)\\),[^;]*;$/gm)];
  const cap=faces.find(m=>m[2].split(',').length===2);
  assert.ok(cap,'the coupon has a cap with an inner trim');
  const keep=cap[2].split(',').find(id=>entities.get(id)?.startsWith('FACE_OUTER_BOUND('));
  assert.ok(keep,'retain the outer trim');
  const missingTrim=good.replace(cap[0],cap[0].replace('('+cap[2]+')','('+keep+')'));
  const shell=good.match(/^#\\d+=CLOSED_SHELL\\('[^']*',\\(([^)]*)\\)\\);$/m);
  assert.ok(shell);
  const refs=shell[1].split(',');
  const withoutCap=refs.filter(ref=>ref!=='#'+cap[1]);
  assert.equal(withoutCap.length,refs.length-1);
  const missingCap=good.replace(shell[0],shell[0].replace('('+shell[1]+')','('+withoutCap.join(',')+')'));
  const errorOf=text=>{try{return {issues:checkBrep(importStep(text)).issues};}catch(error){return {code:error.code,message:error.message};}};
  console.log(JSON.stringify({good,missingTrim,missingCap,kernel:{missingTrim:errorOf(missingTrim),missingCap:errorOf(missingCap)}}));
}else{
  const [{brep}]=partBreps(doc);
  const check=checkBrep(brep,{strict:true});
  const inner=brep.loops.filter(l=>l.kind==='inner').length;
  console.log(JSON.stringify({valid:check.valid,closed:brep.shells.every(s=>s.closed),
    solids:brep.bodies.filter(b=>b.kind==='solid').length,inner,faces:brep.faces.length,
    volume:brepMassProperties(brep,1).volume,area:brepSurfaceArea(brep)}));
}
`,
});
const open=async (name,text)=>{
  const [picker]=await Promise.all([f.page.waitForEvent('filechooser'),f.page.getByRole('button',{name:'Open',exact:true}).click()]);
  await picker.setFiles({name,mimeType:'application/step',buffer:Buffer.from(text)});
};
const verify = proof => {
  assert.ok(proof.valid && proof.closed);
  assert.equal(proof.solids,1);
  assert.equal(proof.inner,2);
  assert.ok(Math.abs(proof.volume-(1000-40*Math.PI))<1e-6);
  assert.ok(Math.abs(proof.area-(600+32*Math.PI))<1e-6);
};
await f.run(async()=>{
  const fixture=await f.inspect('00-generate-fixture',seed);
  f.report.observations.push({nativeRefusals:fixture.kernel});
  for(const x of Object.values(fixture.kernel)) {
    if(legacy) assert.ok(x.issues?.some(issue=>/twin|closed shell|coedge/i.test(issue)),JSON.stringify(x));
    else assert.match(x.message??'',/closed.shell.*(?:boundary|unpaired|coedge)/i);
  }
  assert.notEqual(sha256(fixture.good),sha256(fixture.missingTrim));
  assert.notEqual(sha256(fixture.good),sha256(fixture.missingCap));
  await f.newPage();
  f.phase='Open valid through-hole STEP';
  await open('valid-coupon.step',fixture.good);
  await f.waitToast(/STEP opened.*1 solid.*millimetres/);
  await f.ready();
  const accepted=await f.doc();
  assert.equal(accepted.nodes[0].step,fixture.good);
  const proof=await f.inspect('01-valid-native',accepted);
  verify(proof);
  await f.snapshot('01-valid-trimmed-solid');
  for(const [index,key] of ['missingTrim','missingCap'].entries()){
    f.phase='Refuse '+key;
    await open(key+'.step',fixture[key]);
    if(legacy){
      await f.page.waitForFunction(text=>window.__studioDoc?.nodes?.[0]?.step===text,fixture[key],{timeout:20000});
      await f.snapshot(`0${index+2}-${key}-legacy-admitted`);
      await open('valid-coupon.step',fixture.good);
      await f.same(accepted);
    }else{
      await f.waitToast(/Could not open this file.*Your part is unchanged/i);
      await f.same(accepted);
      await f.snapshot(`0${index+2}-${key}-refused`);
    }
  }
  const saved=await f.save('valid-coupon-after-refusals');
  await f.freshOpen(saved.file,accepted,'04-valid-native-fresh-open');
  assert.deepEqual(await f.inspect('04-reopened-native',await f.doc()),proof);
  f.report.observations.push({validDigest:sha256(fixture.good),retainedNative:proof});
});
