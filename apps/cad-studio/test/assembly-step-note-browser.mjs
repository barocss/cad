import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const output = process.argv[2];
const flow = await createFlow({
  name: 'assembly-step-note', envFrozen: 'STEP_NOTE_FROZEN', output, studioOriginOnly: true,
  initialFiles: ['apps/cad-studio/test/assembly-step-note-browser.mjs', 'apps/cad-studio/test/fixtures/assembly-steps.bcad'],
  qualification: 'Note edit lifetime and equal pointer and keyboard results through native Save, Undo and fresh Open.',
});
const fixture = JSON.parse(await readFile(new URL('./fixtures/assembly-steps.bcad', import.meta.url)));
fixture.assemblySteps = [
  { id: 'blocks', name: 'Mount blocks', add: ['b1', 'b2'], note: 'Seat both blocks on the base.' },
  { id: 'post', name: 'Fit post and cap', add: ['post', 'cap'] },
];
const instruction = 'Check both blocks before fitting the post.';
const panel = () => flow.page.getByRole('complementary', { name: 'Assembly steps panel' });
const button = name => panel().getByRole('button', { name, exact: true });
const details = () => panel().getByRole('button', { name: /^Details/ });
const note = () => panel().getByRole('textbox', { name: 'Step note', exact: true });
const pending = () => panel().locator('#step-takeout-pending-text');
const file = buffer => ({ name: 'assembly-instructions.bcad', mimeType: 'application/octet-stream', buffer });
const settled = () => flow.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
async function same(expected) {
  await settled();
  await flow.ready();
  assert.deepEqual(await flow.doc(), expected, flow.phase);
}
async function openPanel() {
  await flow.page.keyboard.press('Meta+Shift+k');
  await flow.page.locator('.palette input').fill('Assembly steps');
  await flow.page.getByRole('option').filter({ hasText: 'Assembly steps' }).first().click();
  await panel().waitFor();
}
async function openBytes(bytes, expected) {
  await flow.newPage();
  await flow.openFile(file(bytes), expected.nodes.length);
  await flow.page.waitForFunction(name => window.__studioDoc?.assemblySteps?.[0]?.name === name, expected.assemblySteps[0].name);
  await flow.ready();
}
async function setup(seed = fixture) {
  await openBytes(Buffer.from(JSON.stringify(seed)), seed);
  const original = await flow.doc();
  await openPanel();
  await details().click();
  return original;
}
async function nativeSave() {
  // Capture the bytes written by Studio's Save action without opening a system dialog.
  await flow.page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      createWritable: async () => {
        let bytes;
        return {
          write: async data => { bytes = Array.from(new Uint8Array(await new Blob([data]).arrayBuffer())); },
          close: async () => { window.__stepNoteSaved = bytes; },
        };
      },
    });
  });
  await flow.page.getByRole('button', { name: 'Save', exact: true }).click();
  const result = await flow.page.waitForFunction(() => window.__stepNoteSaved);
  return Buffer.from(await result.jsonValue());
}
const nativeBounds = [
  { id: 'b1', min: [10, 10, 0], max: [30, 30, 10] },
  { id: 'b2', min: [70, 10, 0], max: [90, 30, 10] },
  { id: 'post', min: [47, 17, 0], max: [53, 23, 30] },
  { id: 'cap', min: [15, 10, 30], max: [85, 30, 33] },
];
async function checkBounds() {
  const bounds = await flow.page.waitForFunction(() => {
    const boxes = window.__studioInstanceBounds?.();
    return boxes?.length === 4 && boxes.every(box => box.max) ? boxes : false;
  });
  const byId = boxes => [...boxes].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(byId(await bounds.jsonValue()), byId(nativeBounds));
}

await flow.run(async () => {
  let keyboardDoc;
  for (const input of ['keyboard', 'pointer']) {
    flow.phase = input + ' closes Details and commits one Note edit';
    const original = await setup();
    const accepted = structuredClone(original);
    accepted.assemblySteps[0].note = instruction;
    await note().fill(instruction);
    await pending().waitFor();
    await same(original);
    if (input === 'keyboard') {
      await note().press('Shift+Tab');
      assert.equal(await details().evaluate(el => el === document.activeElement), true);
      await details().press('Enter');
    } else {
      // A press released outside Details must leave the draft available for the next click.
      await details().scrollIntoViewIfNeeded();
      const box = await details().boundingBox();
      assert.ok(box);
      await flow.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await flow.page.mouse.down();
      await flow.page.mouse.move(5, 5);
      await flow.page.mouse.up();
      assert.equal(await details().getAttribute('aria-expanded'), 'true');
      assert.equal(await note().inputValue(), instruction);
      await same(original);
      await details().click();
    }
    await same(accepted);
    assert.equal(await details().getAttribute('aria-expanded'), 'false');
    assert.equal(await pending().count(), 0);
    await flow.page.screenshot({ path: join(output, input + '-closed.png') });
    if (input === 'keyboard') keyboardDoc = accepted;
    else assert.deepEqual(accepted, keyboardDoc);
    await flow.undo();
    await same(original);
    await flow.redo();
    await same(accepted);
    const bytes = await nativeSave();
    await openBytes(bytes, accepted);
    await same(accepted);
    await checkBounds();
    await openPanel();
    await details().click();
    assert.equal(await note().inputValue(), instruction);
    await note().scrollIntoViewIfNeeded();
    await flow.page.screenshot({ path: join(output, input + '-reopened.png') });
    flow.report.observations.push({ input, closed: true, undo: true, redo: true, freshOpen: true, nativeBounds });
  }

  flow.phase = 'cancel a pending Note';
  const original = await setup();
  await note().fill('Discard this change');
  await note().press('Escape');
  assert.equal(await note().inputValue(), original.assemblySteps[0].note);
  assert.equal(await pending().count(), 0);
  await note().press('Tab');
  await same(original);

  flow.phase = 'retain a pending Note during another document edit';
  await note().fill(instruction);
  // Change another saved field without moving focus. A pointer would blur the Note first.
  await panel().getByLabel('Step explode', { exact: true }).selectOption('0.5');
  const scaled = structuredClone(original);
  scaled.assemblySteps[0].explode = 0.5;
  await same(scaled);
  assert.equal(await note().inputValue(), instruction);
  assert.equal(await note().evaluate(el => el === document.activeElement), true);
  await note().press('Tab');
  const annotated = structuredClone(scaled);
  annotated.assemblySteps[0].note = instruction;
  await same(annotated);
  await flow.undo();
  await same(scaled);
  await flow.undo();
  await same(original);

  flow.phase = 'normalized text with no change preserves Redo';
  const redo = flow.page.getByRole('button', { name: 'Redo', exact: true });
  assert.equal(await redo.isEnabled(), true);
  await button('Next step').click();
  await note().fill('   ');
  await note().press('Tab');
  assert.equal(await note().inputValue(), '');
  const name = panel().getByRole('textbox', { name: 'Step name', exact: true });
  await name.fill('  Fit post and cap  ');
  await name.press('Enter');
  assert.equal(await name.inputValue(), original.assemblySteps[1].name);
  assert.equal(await pending().count(), 0);
  await same(original);
  assert.equal(await redo.isEnabled(), true);
  await button('Previous step').click();

  flow.phase = 'discard an unmounted draft';
  await note().fill('Unmounted draft');
  // Activate the panel command without a pointer blur to isolate unmount.
  await button('Close steps').evaluate(el => el.click());
  await panel().waitFor({ state: 'hidden' });
  await same(original);
  await openPanel();
  await details().click();
  assert.equal(await note().inputValue(), original.assemblySteps[0].note);
  assert.equal(await pending().count(), 0);

  flow.phase = 'replace the document while its Note is focused';
  await note().fill('Old document draft');
  const replacement = structuredClone(original);
  replacement.assemblySteps[0].name = 'Replacement assembly';
  // Both documents deliberately reuse the step ID and the original accepted note.
  await flow.page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = read;
      // Blur in the same task as Open, before React can refresh the draft owner.
      document.querySelector('textarea[aria-label="Step note"]').blur();
      await new Promise(done => { window.__releaseStepRead = done; });
      return read.call(this);
    };
  });
  await flow.page.setInputFiles('input[aria-label="Model file"]', file(Buffer.from(JSON.stringify(replacement))));
  await flow.page.waitForFunction(() => typeof window.__releaseStepRead === 'function');
  await note().press('Tab');
  await same(original);
  await flow.page.evaluate(() => window.__releaseStepRead());
  await flow.page.waitForFunction(() => window.__studioDoc?.assemblySteps?.[0]?.name === 'Replacement assembly');
  await same(replacement);
  assert.equal(await note().inputValue(), replacement.assemblySteps[0].note);
  await note().press('Tab');
  await same(replacement);
  assert.equal(await pending().count(), 0);

  flow.phase = 'refuse an edit to a legacy step with an overlong name';
  const legacy = structuredClone(fixture);
  legacy.assemblySteps[0].name = 'A'.repeat(61);
  const refused = await setup(legacy);
  await note().fill('Refused draft');
  await note().press('Shift+Tab');
  await flow.waitToast(/Step not changed.*at most 60/i);
  await same(refused);
  await details().press('Enter');
  await details().click();
  assert.equal(await note().inputValue(), refused.assemblySteps[0].note);
  assert.equal(await pending().count(), 0);

  flow.phase = 'refuse removal of a referenced part';
  const beforeRemoval = await setup();
  await button('Select step part Block 1 (b1)').click();
  await button('Close steps').click();
  await flow.page.getByRole('complementary', { name: 'Instance', exact: true }).getByRole('button', { name: 'Remove', exact: true }).click();
  const diagnostic = await flow.waitToast(/Block 1 \(b1\).*Mount blocks \(blocks\).*take it out of that step/i);
  await same(beforeRemoval);
  flow.report.observations.push({ diagnostic });
  assert.deepEqual(flow.report.downloads, []);
});
