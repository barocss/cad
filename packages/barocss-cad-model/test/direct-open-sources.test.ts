import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc } from '../src/engine/doc';
import { directDisplay, geometryOf } from '../src/engine/direct';
import { directOpenProblems } from '../src/engine/directModel';

const panel = (z: string) => `@model sensor_cover {version:0; length-unit:mm;
  @surface #skin {type:nurbs; degree-u:1; degree-v:1;
    knots-u:[0,0,1,1]; knots-v:[0,0,1,1];
    control-points:[[[0,0,${z}],[0,64,0]],[[100,0,7],[100,64,7]]];
    weights:[[1,1],[1,1]];
  }
}`;

test('native Open preserves unsupported exponent source and still shows a valid sibling', async () => {
  const base = { ...emptyDoc(), direct: {
    sources: { layer: panel('1e-7'), datum: panel('0.0000001') },
    objects: [
      {id:'obj_1',name:'Sensor cover skin',source:'layer',geometry:'skin'},
      {id:'obj_2',name:'Reference skin',source:'datum',geometry:'skin'},
      {id:'obj_3',name:'Hidden alternate',source:'layer',geometry:'skin',hidden:true},
    ],
  } };
  for (const bytes of [new TextEncoder().encode(JSON.stringify(base)), encodeStudioFile(base)]) {
    const read = await readStudioFile(bytes);
    assert.ok('doc' in read);
    const d = read.doc.direct!;
    assert.deepEqual(d, base.direct);
    const problems = directOpenProblems(d);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Sensor cover skin \(source layer\).*Scientific notation.*plain decimal/);
    assert.deepEqual(directDisplay(d).map(x => x.id), ['obj_2']);
    const repairedSpelling = {...d, sources: {...d.sources, layer: panel('0.0000001')}};
    assert.deepEqual(directOpenProblems(repairedSpelling), []);
    assert.deepEqual(directDisplay(repairedSpelling).map(x => x.id), ['obj_1', 'obj_2']);
    assert.deepEqual(geometryOf(repairedSpelling, d.objects[0]), geometryOf(d, d.objects[1]));
  }
});

test('missing source and missing geometry are named, hidden failures are not', () => {
  const direct = {sources: {valid: panel('0')}, objects: [
    {id:'1', name:'No source', source:'missing', geometry:'skin'},
    {id:'2', name:'No surface', source:'valid', geometry:'missing'},
    {id:'3', name:'Hidden missing source', source:'missingsource', geometry:'skin', hidden:true},
    {id:'4', name:'Sibling from same source', source:'valid', geometry:'skin'},
  ]};
  assert.deepEqual(directOpenProblems(direct), [
    'No source (source missing): The CAD source is missing.',
    'No surface (source valid): Curve or surface #missing is missing.',
  ]);
  assert.deepEqual(directDisplay(direct).map(x => x.id), ['4']);
});
