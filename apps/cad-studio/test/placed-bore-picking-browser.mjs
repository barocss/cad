import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { placedBrackets } from './bench/placed-brackets.mjs';

const { chromium } = createRequire(join(process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright', 'package.json'))('playwright');
const output = process.argv[2];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: false, args: ['--enable-unsafe-webgpu'] });
const fixture = placedBrackets();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(process.env.STUDIO_URL ?? 'http://127.0.0.1:5199');
  await page.locator('.viewport[data-renderer="webgpu"]').waitFor();
  const input = page.getByLabel('Model file', { exact: true });
  await input.setInputFiles({ name: 'placed-brackets.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
  await page.waitForFunction(() => window.__studioFresh && window.__studioInstanceBounds?.().length === 120);
  const view = name => page.getByRole('group', { name: 'Views', exact: true }).getByRole('button', { name, exact: true });
  await view('Top').click();
  if (await view('Ortho').getAttribute('aria-pressed') !== 'true') await view('Ortho').click();
  await page.getByTitle('Frame all (F)', { exact: true }).click();
  const canvas = page.locator('canvas.vp-canvas');
  await page.waitForFunction(() => window.__studioCamera().ortho && window.__studioCameraBasis().forward[2] < -0.99999);
  await page.locator('.left-nav-scroll').evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
  const row = page.locator('button[data-browser-instance-path="i60"]');
  await row.waitFor();
  const frame = () => page.evaluate(() => new Promise(resolve => {
    let n = 0; let prev = '';
    const loop = () => {
      const now = JSON.stringify(window.__studioCamera());
      n = now === prev ? n + 1 : 0; prev = now;
      if (n >= 8) resolve(); else requestAnimationFrame(loop);
    };
    loop();
  }));
  await frame();
  const sample = await page.evaluate(() => {
    const center = [206, 106, 6];
    const witness = [206 - 1.997*Math.cos(Math.PI/32),106 - 1.997*Math.sin(Math.PI/32),6];
    return { hit:window.__studioInstanceAt(witness), center:window.__studioInstanceAt(center),
      broad:window.__studioInstanceAt([215,106,6]), outside:window.__studioInstanceAt([208.01,106,6]) };
  });
  console.log(JSON.stringify(sample));
  assert.equal(sample.center, null);
  assert.equal(sample.broad?.id,'i60');
  assert.equal(sample.outside?.id,'i60');
  assert.equal(sample.hit,null,'A ray inside the native circle must pass, not pick the inscribed tessellation');

  // Find a real integer CSS click inside both native rims but outside the 32-sided entrance polygon.
  // Compute it from the independently authored circle, before reading any renderer pick.
  const findClick = () => page.evaluate(() => {
    const center = [206,106,6], a = window.__studioProject(center);
    const b = window.__studioProject([206,106,0]);
    const x = window.__studioProject([207,106,6]), y = window.__studioProject([206,107,6]);
    const bx = [x[0]-a[0],x[1]-a[1]], by = [y[0]-a[0],y[1]-a[1]];
    const scale = Math.hypot(...bx), d = bx[0]*by[1]-bx[1]*by[0];
    const r = document.querySelector('canvas.vp-canvas').getBoundingClientRect();
    const insideCanvas = (x,y) => document.elementFromPoint(x,y)?.matches('canvas.vp-canvas');
    const normalize = (px,py,c) => [((px-r.x-c[0])*by[1]-(py-r.y-c[1])*by[0])/d,
      (bx[0]*(py-r.y-c[1])-bx[1]*(px-r.x-c[0]))/d];
    const step = Math.PI/16, polygonLimit = 2*Math.cos(step/2);
    for (let px=Math.floor(r.x+a[0]-2*scale);px<=r.x+a[0]+2*scale;px++) {
      for (let py=Math.floor(r.y+a[1]-2*scale);py<=r.y+a[1]+2*scale;py++) {
        const p=normalize(px,py,a), q=normalize(px,py,b);
        const t=Math.atan2(p[1],p[0]), m=(Math.floor(t/step)+.5)*step;
        if (Math.hypot(...p)<1.9999 && Math.hypot(...q)<1.9999 &&
          p[0]*Math.cos(m)+p[1]*Math.sin(m)>polygonLimit+1e-5 && insideCanvas(px,py))
          return { px,py, at:[206+p[0],106+p[1],6], radii:[Math.hypot(...p),Math.hypot(...q)] };
      }
    }
    return null;
  });
  let chosen = null;
  for (let zoom=0;zoom<8 && !chosen;zoom++) {
    chosen = await findClick();
    if (!chosen) {
      const bounds = await canvas.boundingBox();
      const p = await page.evaluate(() => window.__studioProject([206,106,6]));
      await page.mouse.move(bounds.x+p[0],bounds.y+p[1]);
      await page.mouse.wheel(0,-110);
      await frame();
    }
  }
  assert.ok(chosen,'native circle must have an integer around-rim witness');
  console.log(JSON.stringify(chosen));
  assert.equal(await page.evaluate(p=>window.__studioInstanceAt(p),chosen.at),null);
  await row.click();
  assert.match(await row.getAttribute('class'),/\bsel\b/);
  await page.screenshot({ path:join(output,'placed-bore-before-click.png') });
  const before = await page.evaluate(()=>JSON.stringify(window.__studioDoc));
  await page.mouse.click(chosen.px,chosen.py);
  await page.waitForFunction(()=>!document.querySelector('button[data-browser-instance-path="i60"]').classList.contains('sel'));
  assert.equal(await page.evaluate(()=>JSON.stringify(window.__studioDoc)),before);
  await page.screenshot({ path:join(output,'placed-bore-canvas.png') });

  const behind = {
    id:'behind', name:'catch plate', position:[202,102,-4], rotation:[0,0,0], part:{id:'catch',rev:'A'},
    doc:{...fixture.instances[0].doc,nodes:[
      {kind:'sketch',profile:'rectangle',min:[0,0],max:[8,8]},
      {kind:'extrude',sketch:0,height:2},
    ],outputs:{b1:{node:1,side:'solid'}}},
  };
  const withBehind = {...fixture,instances:[...fixture.instances,behind]};
  await input.setInputFiles({name:'placed-brackets-with-catch.bcad',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(withBehind))});
  await page.waitForFunction(()=>window.__studioFresh && window.__studioInstanceBounds?.().length===121);
  await view('Top').click();
  await frame();
  const rear = await page.evaluate(() => {
    const a=Math.PI/32;
    return window.__studioInstanceAt([206-1.995*Math.cos(a),106-1.995*Math.sin(a),6]);
  });
  assert.equal(rear?.id,'behind','the rear solid must remain pickable through the analytic hole');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
