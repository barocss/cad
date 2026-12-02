import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isValidElement, type ReactElement } from 'react';
import { evaluateCurve } from '@barocss/cad';
import { directOps, domainsOf, geometryOf, importSource, type DirectGeometry } from '@barocss/cad-model/engine';

type Props = { children?: unknown; [key: string]: unknown };
type View = ReactElement<Props>;
type CurveToolsProps = { id: string; direct: DirectGeometry; run(op: () => DirectGeometry, select?: (next: DirectGeometry) => string[]): void; added(next: DirectGeometry): string[] };
type Hooks = { useState(value: unknown): [unknown, (next: unknown) => void] };

const shared = globalThis as typeof globalThis & { __curveParamHooks?: Hooks };
const studio = existsSync(resolve('src/ui/DirectPanel.tsx')) ? process.cwd() : resolve('apps/cad-studio');
const { build } = createRequire(join(studio, 'package.json'))('esbuild') as typeof import('esbuild');
const temporary = await mkdtemp(join(tmpdir(), 'cad-curve-param-'));

let CurveTools: (props: CurveToolsProps) => View;
let Analysis: (props: Props) => View;
try {
  const outfile = join(temporary, 'panel.mjs');
  await build({
    entryPoints: [join(studio, 'src/ui/DirectPanel.tsx')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    plugins: [{
      name: 'curve-param-hooks',
      setup(builder) {
        builder.onLoad({ filter: /DirectPanel\.tsx$/ }, args => ({
          contents: readFileSync(args.path, 'utf8') + '\nexport { CurveTools, Analysis };',
          loader: 'tsx',
          resolveDir: dirname(args.path),
        }));
        builder.onResolve({ filter: /^react$/ }, args => args.importer.endsWith('/DirectPanel.tsx')
          ? { path: 'react', namespace: 'curve-param-hooks' }
          : undefined);
        builder.onLoad({ filter: /.*/, namespace: 'curve-param-hooks' }, () => ({
          contents: 'export const useState=(...a)=>globalThis.__curveParamHooks.useState(...a);',
        }));
      },
    }],
  });
  ({ CurveTools, Analysis } = await import(pathToFileURL(outfile).href));
} finally {
  await rm(temporary, { recursive: true, force: true });
}

function elements(node: unknown): View[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function text(node: unknown): string {
  if (Array.isArray(node)) return node.map(text).join('');
  if (isValidElement<Props>(node)) return text(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}

function harness<P>(component: (props: P) => View, props: P) {
  const previous = shared.__curveParamHooks;
  const states: unknown[] = [];
  let cursor = 0;
  let dirty = false;
  shared.__curveParamHooks = {
    useState(value) {
      const index = cursor++;
      if (!(index in states)) states[index] = value;
      return [
        states[index],
        next => {
          if (!Object.is(states[index], next)) {
            states[index] = next;
            dirty = true;
          }
        },
      ];
    },
  };
  return {
    props,
    render() {
      for (let i = 0; i < 10; i++) {
        cursor = 0;
        dirty = false;
        const view = component(props);
        if (!dirty) return view;
      }
      throw new Error('CurveTools render did not settle');
    },
    cleanup() {
      shared.__curveParamHooks = previous;
    },
  };
}

const cubicPoles = [[25, 10, 0], [43, -2, 6], [47, 7, 5], [55, 21, 0]] as const;
const curveSource = `@model test { version: 0; length-unit: mm;
  @curve #cubic { type: nurbs; degree: 3; knots: [2,2,2,2,4,4,4,4]; control-points: ${JSON.stringify(cubicPoles)}; weights: [1,1,1,1]; }
  @curve #line { type: nurbs; degree: 1; knots: [10,10,14,14]; control-points: [[0,0,0],[20,0,0]]; weights: [1,1]; }
}`;

function seed() {
  return importSource({ sources: {}, objects: [] }, curveSource, 'Curve tools');
}

function field(view: View, label: string) {
  const node = elements(view).find(element => element.props['aria-label'] === label);
  assert.ok(node, label);
  return node.props;
}

function change(view: View, label: string, value: string) {
  (field(view, label).onChange as (event: unknown) => void)({ target: { value } });
}

function button(view: View, label: string) {
  const node = elements(view).find(element => (text(element) === label || element.props['aria-label'] === label) && element.props.onClick);
  assert.ok(node, label);
  return node.props;
}

function measurement(view: View) {
  return elements(view).find(element => element.type === Analysis);
}

function statusText(view: View, id: unknown): string {
  const node = elements(view).find(element => element.props.id === id);
  assert.ok(node, `status element ${String(id)}`);
  return text(node);
}

test('blank and non-finite At t inputs clear curve inspection, keep authored geometry, and disable Split/knot edits', () => {
  const direct = seed(), before = structuredClone(direct), calls: (() => DirectGeometry)[] = [];
  const props: CurveToolsProps = {
    id: direct.objects[0].id,
    direct,
    run: op => calls.push(op),
    added: next => next.objects.slice(direct.objects.length).map(o => o.id),
  };
  const h = harness(CurveTools, props);
  try {
    let view = h.render();
    assert.equal(field(view, 'At t').value, '3');
    assert.ok(measurement(view));
    assert.match(text(Analysis(measurement(view)!.props)), /Point/);
    assert.equal(button(view, 'Split').disabled, false);
    assert.equal(button(view, 'Insert knot').disabled, false);
    assert.equal(button(view, 'Remove the knot').disabled, false);

    // Move to a non-default parameter first to ensure clearing cannot silently fall back to it or mid.
    change(view, 'At t', '2.5');
    view = h.render();
    assert.match(text(Analysis(measurement(view)!.props)), /Point/);

    for (const invalid of ['', ' ', '\t', 'NaN', 'Infinity', '-Infinity', '1e309', 'abc']) {
      change(h.render(), 'At t', invalid);
      view = h.render();
      const input = field(view, 'At t');
      assert.equal(input.value, invalid);
      assert.equal(input['aria-invalid'], true);
      assert.equal(statusText(view, input['aria-describedby']), 'Enter a finite t from 2 to 4 (inclusive).');
      assert.equal(measurement(view), undefined, 'must not evaluate old or default parameter while invalid');

      for (const name of ['Split', 'Insert knot', 'Remove the knot']) {
        const action = button(view, name);
        assert.equal(action.disabled, true, `${name} must be disabled for ${JSON.stringify(invalid)}`);
        (action.onClick as () => void)();
      }
      assert.equal(calls.length, 0, 'guarded handlers must not execute while At t is invalid');
      assert.equal(button(view, 'Reverse').disabled, undefined);
      assert.equal(button(view, 'Raise degree').disabled, undefined);
      assert.equal(field(h.render(), 'At t').value, invalid, 're-render does not restore default');
    }

    // Endpoints remain valid for At t inspection while strictly excluding Split.
    for (const endpoint of ['2', '4']) {
      change(h.render(), 'At t', endpoint);
      view = h.render();
      assert.equal(field(view, 'At t')['aria-invalid'], undefined);
      assert.ok(measurement(view), `endpoint ${endpoint} remains inspectable`);
      const splitBtn = button(view, 'Split');
      assert.equal(splitBtn.disabled, true, `Split disabled at endpoint ${endpoint}`);
      assert.equal(statusText(view, splitBtn['aria-describedby']), 'Split requires 2 < t < 4 (endpoints excluded).');
      (splitBtn.onClick as () => void)();
      assert.equal(calls.length, 0);
    }

    // Finite out-of-domain At t suppresses raw kernel error and blocks Split.
    for (const outside of ['1.5', '4.5']) {
      change(h.render(), 'At t', outside);
      view = h.render();
      assert.equal(field(view, 'At t')['aria-invalid'], true);
      assert.equal(measurement(view), undefined);
      assert.equal(button(view, 'Split').disabled, true);
      (button(view, 'Split').onClick as () => void)();
      assert.equal(calls.length, 0);
    }

    // Corrected valid authored parameter executes exact split and preserves original source ownership.
    change(h.render(), 'At t', '2.75');
    view = h.render();
    assert.equal(field(view, 'At t')['aria-invalid'], undefined);
    assert.ok(measurement(view));
    assert.equal(button(view, 'Split').disabled, false);
    (button(view, 'Split').onClick as () => void)();
    assert.equal(calls.length, 1);
    const split = calls.pop()!();
    assert.deepEqual(direct, before);

    const originalObj = split.objects.find(o => o.id === props.id)!;
    assert.equal(originalObj.hidden, true);
    assert.equal(split.sources[originalObj.source], before.sources[before.objects[0].source]);
    const children = split.objects.slice(direct.objects.length);
    assert.equal(children.length, 2);
    assert.deepEqual(domainsOf(split, children[0].id), { kind: 'curve', t: [2, 2.75] });
    assert.deepEqual(domainsOf(split, children[1].id), { kind: 'curve', t: [2.75, 4] });
    const originalGeom = geometryOf(direct, before.objects[0]);
    const lowerGeom = geometryOf(split, children[0]);
    const upperGeom = geometryOf(split, children[1]);
    assert.equal(originalGeom.kind, 'curve');
    assert.equal(lowerGeom.kind, 'curve');
    assert.equal(upperGeom.kind, 'curve');
    assert.deepEqual(evaluateCurve(lowerGeom, 2.75), evaluateCurve(originalGeom, 2.75));
    assert.deepEqual(evaluateCurve(upperGeom, 2.75), evaluateCurve(originalGeom, 2.75));
  } finally {
    h.cleanup();
  }
});

test('CurveTools resets cleared drafts on Undo/Redo (direct change), selection switch, and domain change', () => {
  const direct = seed(), moved = directOps.move(direct, [direct.objects[0].id], [0, 0, 5]);
  const props: CurveToolsProps = { id: direct.objects[0].id, direct, run() {}, added: () => [] };
  const h = harness(CurveTools, props);
  try {
    change(h.render(), 'At t', '');
    assert.equal(field(h.render(), 'At t').value, '');
    assert.equal(button(h.render(), 'Split').disabled, true);

    // Same-ID direct change (Move / Undo / Redo) discards blank draft immediately on first render.
    props.direct = moved;
    let view = h.render();
    assert.equal(field(view, 'At t').value, '3');
    assert.equal(field(view, 'At t')['aria-invalid'], undefined);
    assert.ok(measurement(view));
    assert.equal(button(view, 'Split').disabled, false);

    // Undo back to original snapshot after clearing draft also resets immediately.
    change(view, 'At t', 'NaN');
    props.direct = direct;
    view = h.render();
    assert.equal(field(view, 'At t').value, '3');
    assert.equal(button(view, 'Split').disabled, false);

    // Switching to another curve owns its own domain midpoint immediately.
    change(view, 'At t', '');
    props.id = direct.objects[1].id;
    view = h.render();
    assert.equal(field(view, 'At t').value, '12');
    assert.equal(field(view, 'From t').value, '10');
    assert.equal(field(view, 'To t').value, '14');
    assert.equal(button(view, 'Split').disabled, false);
  } finally {
    h.cleanup();
  }
});

test('From t, To t, Within mm, and Poles reject blank and non-finite drafts without blocking unrelated curve tools', () => {
  const direct = seed(), before = structuredClone(direct), calls: (() => DirectGeometry)[] = [];
  const props: CurveToolsProps = { id: direct.objects[0].id, direct, run: op => calls.push(op), added: () => [] };
  const h = harness(CurveTools, props);
  try {
    for (const [label, target] of [['From t', 'Trim to interval'], ['To t', 'Trim to interval'], ['Within mm', 'Remove the knot'], ['Poles', 'Refit the curve']] as const) {
      for (const invalid of ['', ' ', 'NaN', 'Infinity', '-Infinity']) {
        change(h.render(), label, invalid);
        const view = h.render();
        assert.equal(field(view, label).value, invalid);
        assert.equal(field(view, label)['aria-invalid'], true);
        assert.equal(button(view, target).disabled, true);
        (button(view, target).onClick as () => void)();
        assert.equal(calls.length, 0);
        // Unrelated Split remains enabled while interval/simplify fields are blank.
        assert.equal(button(view, 'Split').disabled, false);
      }
      props.direct = structuredClone(direct);
      h.render();
    }

    // Negative tolerance is rejected, while 0 remains finite non-negative.
    change(h.render(), 'Within mm', '-0.01');
    assert.equal(field(h.render(), 'Within mm')['aria-invalid'], true);
    assert.equal(button(h.render(), 'Remove the knot').disabled, true);
    (button(h.render(), 'Remove the knot').onClick as () => void)();
    assert.equal(calls.length, 0);

    change(h.render(), 'Within mm', '0');
    assert.equal(field(h.render(), 'Within mm')['aria-invalid'], undefined);
    assert.equal(button(h.render(), 'Remove the knot').disabled, false);

    // Valid interval trims exact domain and leaves original source immutable.
    change(h.render(), 'From t', '2.25');
    change(h.render(), 'To t', '3.5');
    assert.equal(button(h.render(), 'Trim to interval').disabled, false);
    (button(h.render(), 'Trim to interval').onClick as () => void)();
    assert.equal(calls.length, 1);
    const trimmed = calls.pop()!();
    assert.deepEqual(domainsOf(trimmed, props.id), { kind: 'curve', t: [2.25, 3.5] });
    assert.deepEqual(direct, before);
  } finally {
    h.cleanup();
  }
});

test('joined line-to-cubic curve preserves tangent angle inspection after recovering from blank At t', () => {
  const line = [[19, 1, -18], [25, 10, 0]] as const;
  const joinDoc = importSource({ sources: {}, objects: [] }, `@model join_input { version: 0; length-unit: mm;
    @curve #a { type: nurbs; degree: 1; knots: [2,2,4,4]; control-points: ${JSON.stringify(line)}; weights: [1,1]; }
    @curve #b { type: nurbs; degree: 3; knots: [10,10,10,10,14,14,14,14]; control-points: ${JSON.stringify(cubicPoles)}; weights: [1,1,1,1]; }
  }`, 'Join');
  const joined = directOps.joinCurves(joinDoc, joinDoc.objects[0].id, joinDoc.objects[1].id);
  const id = joined.objects.at(-1)!.id;
  const props: CurveToolsProps = { id, direct: joined, run() {}, added: () => [] };
  const h = harness(CurveTools, props);
  try {
    change(h.render(), 'At t', '4');
    let view = h.render();
    assert.match(text(Analysis(measurement(view)!.props)), /76\.757°/);
    change(view, 'At t', '');
    view = h.render();
    assert.equal(measurement(view), undefined);
    assert.equal(button(view, 'Split').disabled, true);
    change(view, 'At t', '4');
    view = h.render();
    assert.match(text(Analysis(measurement(view)!.props)), /76\.757°/);
    assert.equal(button(view, 'Split').disabled, false);
  } finally {
    h.cleanup();
  }
});
