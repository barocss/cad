import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

// Two skins of a 180 × 96 mm sensor cover. One seam is deliberately offset by only 0.0000001 mm.
const skin = (name, x, seam) => `@model ${name} { version:0; length-unit:mm;
 @surface #skin {type:nurbs; degree-u:2; degree-v:2;
 knots-u:[0,0,0,1,1,1]; knots-v:[0,0,0,1,1,1];
 control-points:[[[${x},0,${seam}],[${x},48,21],[${x},96,0]],[[${x+45},0,10],[${x+45},48,41],[${x+45},96,10]],[[${x+90},0,0],[${x+90},48,21],[${x+90},96,0]]];
 weights:[[1,1,1],[1,1,1],[1,1,1]]; }
}`;
const make = (spelling, hidden = false) => ({
  format:'barocss-cad-model', schema:3, units:'mm', parameters:{}, nodes:[], outputs:{}, nextId:1,
  direct: {sources:{left_cover:skin('left',0,'0'),right_cover:skin('right',90,spelling)},
    objects:[{id:'obj_1',name:'LH sensor cover skin',source:'left_cover',geometry:'skin'},
      {id:'obj_2',name:'RH sensor cover skin',source:'right_cover',geometry:'skin',...(hidden?{hidden:true}:{})}]},
});
const baselineOnly = process.env.DIRECT_SOURCE_OPEN_BASELINE === '1';
const filePath = 'apps/cad-studio/src/files/useStudioDocumentFiles.ts';
const f = await createFlow({
  name:'direct-source-open', envFrozen:'CAD_PROOF_FROZEN', output:process.argv[2],
  initialFiles:[filePath], requiredFrozen:[filePath],
  qualification:'Native Open distinguishes a failed visible Direct source from an intentionally hidden object.',
  limits:['Source0 remains decimal-only; the native file and original Direct source are not rewritten.'],
});
const open = async (name, expected) => {
  const file=join(f.output,name+'.bcad');
  await writeFile(file, JSON.stringify(expected,null,2)+'\n');
  await f.openFile(file, 0);
  await f.same(expected);
  await f.page.getByText('LH sensor cover skin',{exact:true}).waitFor();
  await f.page.getByTitle('Frame all (F)', {exact:true}).click();
  await f.page.waitForTimeout(350);
};
const diagnosis=/RH sensor cover skin \(source right_cover\).*Scientific notation.*plain decimal/;
await f.run(async () => {
  await f.newPage();
  await open('sensor-cover-exponent', make('1e-7'));
  if (baselineOnly) {
    assert.ok(!(await f.toasts()).some(s=>diagnosis.test(s)));
    await f.snapshot('01-before-silent');
    return;
  }
  await f.waitToast(diagnosis);
  await f.snapshot('02-after-named-warning');
  const accepted = make('1e-7');
  const saved = await f.save('unmodified-direct-source');
  await f.newPage();
  await f.openFile(saved.file, 0);
  await f.same(accepted);
  await f.waitToast(diagnosis);
  await open('sensor-cover-hidden', make('1e-7', true));
  assert.ok(!(await f.toasts()).some(s=>diagnosis.test(s)));
  await open('sensor-cover-decimal', make('0.0000001'));
  assert.ok(!(await f.toasts()).some(s=>diagnosis.test(s)));
  await f.snapshot('03-after-equivalent-decimal');
});
