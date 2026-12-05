import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const out=process.argv[2], url=process.env.VIEWER_URL, fallback=process.env.VIEWER_TEST_WEBGL2==='1';
assert.ok(out && url && process.env.PW_DIR && process.env.CHROME);
const require=createRequire(join(process.env.PW_DIR,'package.json'));
const { chromium }=require('playwright');
const { PNG }=require('playwright-core/lib/utilsBundle');
const bundled=await build({ stdin:{ contents:"export { evaluateCadPart, exportStep } from '@barocss/cad'; export { createSampleReviewDocument } from './src/review/studioReview';",
  resolveDir:new URL('..',import.meta.url).pathname },bundle:true,write:false,platform:'node',format:'esm'});
const {evaluateCadPart,exportStep,createSampleReviewDocument}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const source=evaluateCadPart({format:'barocss-cad-part',version:1,units:'mm',parameters:{},features:[
  {id:'s',kind:'sketch',profile:'rectangle',min:[0,0],max:[10,8]},{id:'pad',kind:'extrude',sketch:'s',height:3},
]}).outputs[0];
const step=exportStep(source,{name:'preview plate',timestamp:'2026-12-05T00:00:00'});
const stl=Buffer.alloc(134); stl.writeUInt32LE(1,80); stl.writeFloatLE(1,92); stl.writeFloatLE(10,108); stl.writeFloatLE(8,124);
await mkdir(out,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME,headless:false,args:['--enable-unsafe-webgpu']});
try{
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const origin=new URL(url).origin;
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  if (fallback) await page.addInitScript(() => { delete Navigator.prototype.gpu; });
  await page.goto(url);
  await page.getByRole('button',{name:'Open CAD or .bcad file'}).waitFor();
  await page.getByRole('button',{name:fallback?'Open STEP / STL / .bcad':'Open CAD / .bcad',exact:true}).waitFor();
  const open=(name,data)=>page.locator('#document-file').setInputFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(data)});
  const fixture=(kind)=>page.locator('[data-exchange-preview="'+kind+'"]');
  async function verifyRendered(kind, filename) {
    const canvas=fixture(kind).locator('canvas'); await canvas.waitFor();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
    const rect=await canvas.boundingBox();
    assert.ok(rect?.height>100 && rect?.width>150);
    const screenshot=PNG.sync.read(await canvas.screenshot());
    const {width,height,data}=screenshot;
    const rgb=(x,y)=>data.slice((x+y*width)*4,(x+y*width)*4+3);
    const bg=rgb(10,10);
    let changed=0;
    for(let y=height*.25|0;y<height*.75;y+=5) for(let x=width*.25|0;x<width*.75;x+=5){
      if(rgb(x,y).some((v,i)=>Math.abs(v-bg[i])>18))changed++;
    }
    assert.ok(changed>30,'expected visible shaded geometry, got '+changed);
    await page.screenshot({path:join(out,filename)});
    return PNG.sync.write(screenshot);
  }
  if (fallback) {
    const status=page.locator('#status');
    assert.equal(await page.evaluate(()=>typeof navigator.gpu),'undefined');
    await open('preview-plate.step',step);
    await page.getByText('10 × 8 × 3 mm',{exact:true}).waitFor();
    assert.equal(await fixture('STEP').getAttribute('data-exchange-backend'),'webgl2');
    const canvas=fixture('STEP').locator('canvas');
    assert.equal(await canvas.evaluate(el=>el.getContext('webgl2') instanceof WebGL2RenderingContext),true);
    const original=await verifyRendered('STEP','webgl2-step.png');
    await canvas.press('ArrowRight');
    await canvas.press('ArrowUp');
    const orbited=await verifyRendered('STEP','webgl2-step-orbit.png');
    assert.notDeepEqual(original,orbited);
    const supportsLoss=await canvas.evaluate(el=>{
      const ext=el.getContext('webgl2').getExtension('WEBGL_lose_context');
      if (!ext) return false;
      window.restoreTestWebGL2=()=>ext.restoreContext();
      ext.loseContext();
      return true;
    });
    if (supportsLoss) {
      await status.filter({hasText:/WebGL2 context lost/}).waitFor();
      assert.equal(await fixture('STEP').count(),1);
      await page.evaluate(()=>window.restoreTestWebGL2());
      await status.filter({hasText:/STEP display-only preview/}).waitFor();
      await verifyRendered('STEP','webgl2-step-restored.png');
      console.log('PASS: WebGL2 context loss and mesh redraw on restore');
    }
    await open('invalid.step','no geometry');
    await status.filter({hasText:/Preview not opened/}).waitFor();
    assert.equal(await fixture('STEP').count(),1);
    await verifyRendered('STEP','webgl2-step-retained.png');
    await open('triangle.stl',stl);
    await page.getByText('10 × 8 × 0 mm',{exact:true}).waitFor();
    assert.equal(await fixture('STEP').count(),0);
    assert.equal(await fixture('STL').getAttribute('data-exchange-backend'),'webgl2');
    assert.equal(await status.getAttribute('data-level'),'info');
    await verifyRendered('STL','webgl2-stl.png');
    await page.getByRole('button',{name:'Review .bcad sample'}).click();
    await page.locator('[data-review-viewport=active]').waitFor();
    assert.equal(await fixture('STL').count(),0);

    const no3d=await browser.newPage({viewport:{width:1440,height:960}});
    await no3d.addInitScript(()=>{
      delete Navigator.prototype.gpu;
      const originalGetContext=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,...args){
        return type==='webgl2'?null:originalGetContext.call(this,type,...args);
      };
    });
    await no3d.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await no3d.goto(url);
    await no3d.getByRole('button',{name:'Review .bcad sample'}).click();
    await no3d.locator('[data-review-viewport=active]').waitFor();
    await no3d.locator('#document-file').setInputFiles({name:'triangle.stl',mimeType:'application/octet-stream',buffer:stl});
    await no3d.locator('#status').filter({hasText:'STEP/STL preview requires WebGPU or WebGL2.'}).waitFor();
    assert.equal(await no3d.locator('[data-review-viewport=active]').count(),1);
    assert.equal(await no3d.locator('[data-exchange-preview]').count(),0);
    const unexpected=errors.filter(s=>!/WebGPU/.test(s));
    assert.deepEqual(unexpected,[]);
    console.log('PASS: actual WebGL2 STEP/STL pixels, keyboard orbit, invalid-file retention, .bcad transition, no-3D refusal preserves review');
  } else {
  await open('preview-plate.step',step);
  await page.getByText('10 × 8 × 3 mm',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Save review'}).isDisabled(),true);
  assert.equal(await page.locator('#document-title').innerText(),'preview-plate.step');
  await verifyRendered('STEP','step-preview.png');
  await open('invalid.step','no geometry');
  await page.getByText(/Preview not opened/).waitFor();
  assert.equal(await fixture('STEP').count(),1);
  assert.equal(await page.locator('#document-tab-title').innerText(),'preview-plate.step');
  await page.evaluate(bytes=>{
    const original=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function(){
      if(this.name!=='slow.step') return original.call(this);
      return new Promise(resolve=>{
        window.releaseExchangeRead=()=>original.call(this).then(resolve);
      });
    };
    const dt=new DataTransfer();
    dt.items.add(new File([Uint8Array.from(bytes)],'slow.step'));
    const field=document.querySelector('#document-file');
    field.files=dt.files;
    field.dispatchEvent(new Event('change',{bubbles:true}));
  },[...Buffer.from(step)]);
  await page.waitForFunction(()=>typeof window.releaseExchangeRead==='function');
  await open('triangle.stl',stl);
  await page.getByText('10 × 8 × 0 mm',{exact:true}).waitFor();
  await page.evaluate(()=>window.releaseExchangeRead());
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert.equal(await page.locator('#document-tab-title').innerText(),'triangle.stl');
  assert.match(await fixture('STL').innerText(),/mm assumed/);
  await verifyRendered('STL','stl-preview.png');
  const status = page.locator('#status');
  const title = () => page.locator('#document-tab-title').innerText();
  const review = page.locator('[data-review-viewport=active]');
  await open('invalid.bcad','not a CAD document');
  await status.filter({hasText:/Studio review not opened/}).waitFor();
  assert.equal(await status.getAttribute('data-level'),'error');
  assert.equal(await status.getAttribute('aria-live'),'polite');
  assert.equal(await title(),'triangle.stl');
  await verifyRendered('STL','invalid-bcad-stl-retained.png');

  await open('valid-review.bcad',JSON.stringify(createSampleReviewDocument()));
  await review.waitFor();
  assert.equal(await title(),'valid-review.bcad');
  assert.equal(await fixture('STL').count(),0);
  assert.equal(await status.getAttribute('data-level'),'info');
  const selectedProposal = page.locator('button[aria-pressed=true]').filter({hasText:'Thicken plate'});
  await selectedProposal.waitFor();
  await open('invalid.json','not a CAD document');
  await status.filter({hasText:'Document not opened: The CAD file is not valid JSON.'}).waitFor();
  assert.equal(await status.getAttribute('data-level'),'error');
  assert.equal(await status.getAttribute('aria-live'),'polite');
  assert.equal(await title(),'valid-review.bcad');
  assert.equal(await review.isVisible(),true);
  assert.equal(await selectedProposal.isVisible(),true);
  await page.screenshot({path:join(out,'invalid-json-review-retained.png')});

  await page.getByRole('button',{name:'Document sample'}).click();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await title(),'valid-review.bcad');
  assert.equal(await selectedProposal.isVisible(),true);
  await page.getByRole('button',{name:'Document sample'}).click();
  await page.getByRole('button',{name:'Load bodies'}).click();
  await page.waitForFunction(()=>document.querySelector('#viewport').hidden===false);
  assert.equal(await review.count(),0);
  assert.equal(await status.getAttribute('data-level'),'info');
  assert.match(await status.innerText(),/Document opened/);
  assert.deepEqual(errors,[]);
  console.log('PASS: exact STEP preview extents, invalid-file retention, late file refusal, binary STL pixels, rejection preserves STL and selected review, candidate cancellation, native commit');
  }
} finally { await browser.close(); }

