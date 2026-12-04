import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const points = [[[0,0,0],[0,4,2],[0,8,0]], [[10,0,1],[10,4,7],[10,8,3]]];
const weights = [[1,2,1],[3,1,4]];
const panelSource = '@model isoFixture { version:0; length-unit:mm; @surface #plate { type:nurbs; degree-u:1; degree-v:2; '
  + 'knots-u:[2,2,6,6]; knots-v:[-3,-3,-3,5,5,5]; control-points:' + JSON.stringify(points)
  + '; weights:' + JSON.stringify(weights) + '; } }';
const seed = {
  format:'barocss-cad-model', schema:3, units:'mm', parameters:{}, nodes:[], outputs:{}, nextId:0,
  direct:{ sources:{panel:panelSource}, objects:[{id:'rational-surface', name:'Rational panel', source:'panel', geometry:'plate'}] },
};
const f = await createFlow({
  name:'rational-isocurve-roundtrip', output:process.argv[2], envFrozen:'RATIONAL_ISOCURVE_FROZEN',
  initialFiles:['apps/cad-studio/test/rational-isocurve-roundtrip-browser.mjs','apps/cad-studio/src/ui/DirectPanel.tsx',
    'packages/barocss-cad-model/src/engine/direct.ts','packages/barocss-cad/src/nurbs/surfaces/surface-isocurve.ts'],
  qualification:'Verify both editable Iso-curve paths on a weighted surface in its original knots.',
  limits:['Untrimmed U1/V2 positive-weight single-span patch with original parameter domains. No general continuity or exchange claims.'],
  headless:false, studioOriginOnly:true,
  inspectorSource:`
import { readFileSync } from 'node:fs';
import { geometryOf, domainsOf } from '@barocss/cad-model/engine/direct';
import { evaluateCurveD1 } from '@barocss/cad';
const d=JSON.parse(readFileSync(process.argv[2], 'utf8'));
console.log(JSON.stringify(d.direct.objects.map(o=>{
  const g=geometryOf(d.direct,o), domain=domainsOf(d.direct,o.id);
  if(g.kind!=='curve') return {id:o.id,name:o.name,domain};
  const ts=domain.t[0]===-3?[-3,-1,1,3,5]:[2,3,4,5,6];
  return {id:o.id,name:o.name,domain,degree:g.degree,weights:g.weights,
    samples:ts.map(t=>({t,...evaluateCurveD1(g,t)}))};
})));
`,
});
const panel = () => f.page.getByRole('complementary',{name:'Direct geometry'});
const select = name => f.page.locator('.ol.direct').filter({hasText:name}).first().click();
const as3 = (point,expected) => point.forEach((v,k)=>assert.ok(Math.abs(v-expected[k])<1e-10, `${v} != ${expected[k]}`));

/** Direct homogeneous Bernstein formula for the independent fixture; no CAD evaluator in oracle. */
function surfaceAt(u,v){
  const a=(u-2)/4,b=(v+3)/8, bu=[1-a,a], bv=[(1-b)**2,2*b*(1-b),b*b];
  let w=0;
  const nums=[0,0,0];
  for(let i=0;i<2;i++)for(let j=0;j<3;j++){
    const c=bu[i]*bv[j]*weights[i][j]; w+=c;
    for(let k=0;k<3;k++) nums[k]+=c*points[i][j][k];
  }
  return nums.map(x=>x/w);
}
function proof(checked){
  assert.equal(checked.length,3);
  assert.deepEqual(checked[0].domain,{kind:'surface',u:[2,6],v:[-3,5]});
  const U=checked.find(o=>o.name==='Rational panel · u = 3'),V=checked.find(o=>o.name==='Rational panel · v = 1');
  assert.ok(U&&V&&U.id!==V.id);
  assert.deepEqual(U.domain,{kind:'curve',t:[-3,5]});
  assert.deepEqual(V.domain,{kind:'curve',t:[2,6]});
  assert.equal(U.degree,2);assert.equal(V.degree,1);
  assert.deepEqual(U.weights,[1.5,1.75,1.75]);assert.deepEqual(V.weights,[1.5,2.25]);
  for(const s of U.samples){as3(s.point,surfaceAt(3,s.t));assert.ok(s.derivative[1]>0);}
  for(const s of V.samples){as3(s.point,surfaceAt(s.t,1));assert.ok(s.derivative[0]>0);}
  as3(U.samples.find(s=>s.t===1).point,[10/3,112/27,53/27]);
  return {uCurve:U.id,vCurve:V.id,uDomain:U.domain.t,vDomain:V.domain.t};
}
async function createIso(axis,value) {
  await select('Rational panel');
  await panel().getByLabel('Surface direction',{exact:true}).selectOption(axis);
  await panel().getByLabel('At '+axis,{exact:true}).fill(String(value));
  await panel().getByRole('button',{name:'Iso-curve',exact:true}).click();
}
await f.run(async()=>{
  await f.newPage();
  const [open]=await Promise.all([f.page.waitForEvent('filechooser'),f.page.getByRole('button',{name:'Open',exact:true}).click()]);
  await open.setFiles({name:'rational-isocurve.bcad',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(seed))});
  await f.same(seed);
  await createIso('u',3);
  await f.changed(seed);
  const first=await f.doc();
  assert.equal(first.direct.objects.length,2);
  await createIso('v',1);
  await f.changed(first);
  const accepted=await f.doc();
  assert.equal(accepted.direct.sources.panel,panelSource);
  assert.deepEqual(accepted.direct.objects[0],seed.direct.objects[0]);
  const check=await f.inspect('02-created',accepted);
  f.report.observations.push(proof(check));
  await f.undo();await f.same(first);
  await f.redo();await f.same(accepted);
  const saved=await f.save('rational-isocurves');
  await f.freshOpen(saved.file,accepted,'03-fresh-open-both-curves');
  assert.deepEqual(await f.inspect('03-reopened',await f.doc()),check);
  await select('· u = 3');
  const domain=panel().locator('.kv').filter({hasText:/^Domain/});
  await domain.getByText(/-3.*5/).waitFor();
  await f.snapshot('04-reopened-editable-curve');
  await panel().getByLabel('At t',{exact:true}).fill('3');
  await panel().getByRole('button',{name:'Insert knot',exact:true}).click();
  await f.changed(accepted);
  const refined=await f.doc();
  assert.equal(refined.direct.sources.panel,panelSource);
  const reedited=(await f.inspect('05-native-knot-edit',refined)).find(o=>o.name==='Rational panel · u = 3');
  const original=check.find(o=>o.name==='Rational panel · u = 3');
  assert.ok(reedited&&original);
  assert.equal(reedited.id,original.id);
  assert.deepEqual(reedited.domain,original.domain);
  assert.equal(reedited.weights.length,original.weights.length+1);
  for(const sample of reedited.samples){
    const before=original.samples.find(row=>row.t===sample.t);
    as3(sample.point,before.point);
    as3(sample.derivative,before.derivative);
  }
  await f.undo();await f.same(accepted);
  f.report.observations.push({ reopenedKnotEdit:3, sourceUnchanged:true, curveId:reedited.id });
});
