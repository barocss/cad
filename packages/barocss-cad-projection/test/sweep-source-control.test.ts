// Protocol and source-fixed witness controls only. No native CAD or render import.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const repositoryRoot=resolve(process.cwd(),'../..'),source=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
test('sweep owner retains repeated actual output occurrences, reports and falsey partial failures',async()=>{
 const {createSweepOwner}:typeof import('../conformance/sweep-owner.mjs')=await import(pathToFileURL(join(source,'sweep-owner.mjs')).href);
 const brep={token:'pure'},output={id:'w',brep},snapshot={outputs:[output,output]},report={issues:[]},mass={volume:1},owner=createSweepOwner();owner.test('pure',()=>{owner.call('evaluateCadPart',()=>snapshot,[]);owner.call('checkBrep',(_value:object)=>report,[brep]);owner.call('massPropertiesOf',(_value:object)=>mass,[output]);});const capture=await owner.run();assert.equal(capture,owner.inspect());assert.equal(capture.nativePassed,true);assert.equal(capture.snapshots[0].outputs,snapshot.outputs);assert.equal(capture.outputs.length,2);assert.equal(capture.outputs[0],capture.outputs[1]);assert.equal(capture.breps[0],brep);assert.equal(capture.breps[1],brep);assert.equal(capture.calls[1].value,report);assert.equal(capture.calls[2].value,mass);
 for(const reason of [undefined,null,false,0]){const partial=createSweepOwner();partial.test('pure falsey',async()=>{partial.call('evaluateCadPart',()=>snapshot,[]);await Promise.resolve();throw reason;});const value=await partial.run();assert.equal(value.callbackReasonPresent,true);assert.equal(value.callbackReason,reason);assert.equal(value.originalFailed,true);assert.equal(value.outputs[0],output);assert.equal(value.nativePassed,false);}
});
test('whole sweep source pin rejects changed path or weakened native assertion',async()=>{
 const {assertSweepSource}:typeof import('../conformance/sweep-source.mjs')=await import(pathToFileURL(join(source,'sweep-source.mjs')).href);const text=readFileSync(join(repositoryRoot,'packages/barocss-cad/test/sweep-solid.test.mjs'),'utf8');assertSweepSource(text);const changedPath=text.replace('[[20, 0, 0], [20, 0, 20], [0, 0, 20]]','[[20, 0, 0], [20, 0, 10], [0, 0, 20]]'),weakened=text.replace('Math.abs(v - want) / want < 0.01','Math.abs(v - want) / want < 0.5');assert.notEqual(changedPath,text);assert.notEqual(weakened,text);assert.throws(()=>assertSweepSource(changedPath));assert.throws(()=>assertSweepSource(weakened));
});
test('FRONT witnesses reject straight-rod, filled-disk and mirrored raw-fill substitutes',async()=>{
 const {assertRawSweepFront}:typeof import('../conformance/sweep-images.mjs')=await import(pathToFileURL(join(source,'sweep-images.mjs')).href);
 const document=(polygon:number[][])=>({views:[{id:'front',projection:{right:[1,0,0],up:[0,0,1]},fills:[{polygons:[polygon]}]}]});assert.equal(assertRawSweepFront(document([[13,13],[15,13],[15,15],[13,15]])).length,2);
 for(const polygon of [[[19,0],[22,0],[22,22],[19,22]],[[0,0],[22,0],[22,22],[0,22]],[[-15,-15],[-13,-15],[-13,-13],[-15,-13]]])assert.throws(()=>assertRawSweepFront(document(polygon)));
});
