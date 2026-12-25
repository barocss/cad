import test from 'node:test';
import assert from 'node:assert/strict';
import { cellText, headerText, tableLayout, type TableContent } from '../src/drawing/table';
import { bomSource, DEFAULT_BOM_TABLE_LABELS, resolveBomTableLabels, tableContent } from '../src/drawing/tables';
import { emptyDoc } from '../src/engine/doc';
import { readDrawing, type TableColumn } from '../src/drawing/types';

// Numeric-limit and snapshot cases only. These are not physical experiment inputs,
// native geometry, exported files or evidence of manufacturing accuracy.
const column: TableColumn = { key: 'value', label: 'VALUE', unit: 'mm' };

test('finite saved table cells retain finite text when default decimal scaling would overflow', () => {
  const settings = readDrawing({ tables: [{ id: 'limits', columns: [column], rows: [[1e308], [-1e308], [Number.MAX_VALUE], [-Number.MAX_VALUE]] }] });
  assert.equal(settings.tables?.length, 1, 'the existing reader accepts finite numeric cells without a magnitude cap');
  const saved = settings.tables![0];
  assert.deepEqual(saved.rows, [[1e308], [-1e308], [Number.MAX_VALUE], [-Number.MAX_VALUE]]);
  assert.deepEqual(saved.rows!.map(row => cellText(row[0], saved.columns![0])), [
    '1e+308', '-1e+308', '1.7976931348623157e+308', '-1.7976931348623157e+308',
  ]);
  assert.equal(headerText(saved.columns![0]), 'VALUE [mm]', 'formatting does not convert or relabel the quantity');
});

test('a table with large finite values keeps finite sheet geometry and the actual cell text', () => {
  const content: TableContent = { columns: [column], rows: [[1e308], [-1e308]] };
  const laid = tableLayout(content, [120, 80], 'bottom-right');
  assert.deepEqual(laid.marks.flatMap(mark => mark.kind === 'text' ? [mark.text] : []), ['VALUE [mm]', '1e+308', '-1e+308']);
  assert.ok(laid.widths.every(Number.isFinite)); assert.ok(laid.box.every(Number.isFinite));
  assert.ok(Math.abs(laid.box[2] - 120) < 1e-9); assert.ok(Math.abs(laid.box[3] - 80) < 1e-9);
  assert.equal(laid.box[1], 65, 'header and two rows keep the existing 5 mm row height');
  for (const mark of laid.marks) {
    const points = mark.kind === 'line' ? [mark.a, mark.b] : mark.kind === 'text' ? [mark.at] : [];
    for (const point of points) assert.ok(point.every(Number.isFinite));
  }
});

test('ordinary rounding, explicit digits, strings, null and negative zero keep their existing display', () => {
  assert.deepEqual([0.1 + 0.2, 7.256, -0.001, -0, 0].map(value => cellText(value, column)), ['0.3', '7.26', '0', '0', '0']);
  assert.equal(cellText(7.25, { ...column, digits: 1 }), '7.3');
  assert.equal(cellText(-0.001, { ...column, digits: 2 }), '0.00');
  assert.equal(cellText(120, { ...column, digits: 1 }), '120.0');
  assert.equal(cellText(1e308, { ...column, digits: 2 }), '1e+308');
  assert.equal(cellText('NOT MEASURED', column), 'NOT MEASURED');
  assert.equal(cellText(null, column), '—');
});

test('saved NaN and infinities remain invalid rather than becoming accepted finite values', () => {
  const settings = readDrawing({ tables: [
    { id: 'finite', columns: [column], rows: [[1e308]] },
    { id: 'nan', columns: [column], rows: [[NaN]] },
    { id: 'positive-infinity', columns: [column], rows: [[Infinity]] },
    { id: 'negative-infinity', columns: [column], rows: [[-Infinity]] },
  ] });
  assert.deepEqual(settings.tables?.map(table => table.id), ['finite']);
  assert.deepEqual(settings.tables![0].rows, [[1e308]]);
});

test('table layout preserves caller input and snapshots text, units, values and anchor coordinates', () => {
  const content: TableContent = { title: 'Read only', columns: [{ ...column }], rows: [[1e308], [null]], notes: ['Source revision unchanged'] };
  const at: [number, number] = [30, 40], inputBefore = structuredClone({ content, at });
  const laid = tableLayout(content, at), before = structuredClone(laid);
  assert.deepEqual({ content, at }, inputBefore, 'layout does not rewrite its input');
  content.title = 'Changed'; content.columns[0].label = 'Changed'; content.columns[0].unit = 'm';
  content.rows[0][0] = 2; content.notes![0] = 'Changed'; at[0] = 99; at[1] = 99;
  assert.deepEqual(laid, before, 'caller mutation cannot alter the already generated marks or placement');
  assert.deepEqual(laid.marks.flatMap(mark => mark.kind === 'text' ? [mark.text] : []), [
    'Read only', 'VALUE [mm]', '1e+308', '—', 'Source revision unchanged',
  ]);
  assert.equal(laid.box[0], 30); assert.equal(laid.box[1], 40);
});

test('BOM table source supports locale-aware Korean labels and custom label overrides (#5428)', () => {
  const sampleBom = {
    lines: [
      { item: 'Bracket', qty: 2, material: 'Steel', row: null, catalogue: null, source: null, estimate: false, kind: undefined, override: false, mass: 85.1, parts: ['p1'], level: 0, parent: undefined, assembly: false },
      { item: 'M6 Bolt', qty: 4, material: 'Stainless', row: 'M6x16', catalogue: 'DIN 912', source: 'shop', estimate: true, kind: 'fastener', override: true, mass: 12.4, parts: ['p2'], level: 0, parent: undefined, assembly: false },
    ],
    totalQty: 2,
    elementQty: 4,
    totalMass: 97.5,
  } as unknown as NonNullable<Parameters<typeof bomSource>[0]['bom']>;

  // Default English preserved
  const en = bomSource({ doc: emptyDoc(), bom: sampleBom });
  assert.ok(!('error' in en));
  assert.equal(en.title, DEFAULT_BOM_TABLE_LABELS.en.title);
  assert.deepEqual(en.columns.map(c => c.label), ['NO.', 'ITEM', 'QTY', 'MATERIAL', 'ROW', 'SOURCE', 'BOUGHT', 'MASS']);
  assert.equal(en.rows[0][6], 'made');
  assert.equal(en.rows[1][5], 'estimate');
  assert.equal(en.rows[1][6], 'bought (set)');
  assert.match(en.notes![0], /^2 parts, 4 bought elements; the mass is each line's whole/);

  // Korean locale ('ko' and 'ko-KR')
  for (const locale of ['ko', 'ko-KR']) {
    const ko = tableContent({ id: 'bom', from: 'bom' }, { doc: emptyDoc(), bom: sampleBom, locale });
    assert.ok(!('error' in ko));
    assert.equal(ko.title, '부품표 (BOM)');
    assert.deepEqual(ko.columns.map(c => c.label), ['번호', '품목', '수량', '재질', '규격', '출처', '구분', '질량']);
    assert.equal(ko.rows[0][6], '제작품');
    assert.equal(ko.rows[1][5], '추정치');
    assert.equal(ko.rows[1][6], '구매품 (지정)');
    assert.match(ko.notes![0], /총 부품 2개, 구매 요소 4개/);
    assert.match(ko.notes![1], /제조 적합성은 검증되지 않았습니다/);
  }

  // Korean error messages
  const koMissing = bomSource({ doc: emptyDoc(), locale: 'ko' });
  assert.ok('error' in koMissing && /계산되지 않았습니다/.test(koMissing.error));

  // Custom overrides merge cleanly over locale base
  const custom = bomSource({
    doc: emptyDoc(),
    bom: sampleBom,
    locale: 'ko',
    bomLabels: { title: 'CUSTOM BOM', columns: { item: '부품명' }, notes: { disclaimer: '사내 검토용' } },
  });
  assert.ok(!('error' in custom));
  assert.equal(custom.title, 'CUSTOM BOM');
  assert.equal(custom.columns[1].label, '부품명');
  assert.equal(custom.columns[0].label, '번호');
  assert.equal(custom.notes![1], '사내 검토용');
  assert.equal(resolveBomTableLabels('en').columns.mass, 'MASS');
});
