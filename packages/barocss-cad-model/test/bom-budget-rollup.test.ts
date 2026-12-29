import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BOM_BUDGET_ROLLUP_SCHEMA,
  bomToCostLineInputs,
  evaluateBomBudgetRollup,
  formatBomBudgetCsv,
  verifyBomBudgetRollupDigest,
  type BomCostLineInput,
} from '../src/bom/bomBudgetRollup.ts';
import type { Bom } from '../src/bom/core.ts';

describe('BOM Unit Price, Subtotal & Budget Rollup (#4911)', () => {
  it('rolls up purchased (unit + pack-rounded) and fabricated (unit + setup) rows, separates unpriced items, and verifies SHA-256 digest', () => {
    const items: BomCostLineInput[] = [
      {
        id: 'm4_bolt',
        name: 'M4x12 SHCS',
        partNumber: 'ISO4762-M4x12',
        kind: 'purchased',
        quantity: 12,
        packSize: 10, // 12 items -> 2 packs of 10!
        packPrice: 4.5,
        currency: 'USD',
        priceSource: 'catalog',
        priceDate: '2026-12-20',
        supplier: 'FastenerCo',
        subassembly: 'chassis',
        category: 'fasteners',
      },
      {
        id: 'bearing_608',
        name: '608-2RS Ball Bearing',
        partNumber: 'BRG-608-2RS',
        kind: 'purchased',
        quantity: 4,
        unitPrice: 3.25,
        currency: 'USD',
        priceSource: 'catalog',
        priceDate: '2026-12-20',
        subassembly: 'drivetrain',
        category: 'bearings',
      },
      {
        id: 'cnc_housing',
        name: 'Main Housing (Al 6061)',
        partNumber: 'HSG-001',
        kind: 'fabricated',
        quantity: 2,
        unitPrice: 45,
        currency: 'USD',
        priceSource: 'estimate',
        subassembly: 'chassis',
        category: 'cnc_machined',
        fabrication: { process: 'cnc', batchQty: 10, setupCost: 30, material: 'Al-6061' },
      },
      {
        id: 'custom_gasket',
        name: 'Silicone Gasket (TBD)',
        kind: 'purchased',
        quantity: 2,
        subassembly: 'chassis',
        category: 'seals',
      },
    ];

    // Snapshot input to prove pure immutability
    const beforeJson = JSON.stringify(items);

    const report = evaluateBomBudgetRollup(items);
    assert.equal(JSON.stringify(items), beforeJson, 'caller inputs must never be mutated');

    assert.equal(report.schema, BOM_BUDGET_ROLLUP_SCHEMA);
    assert.equal(report.totalLineCount, 4);
    assert.equal(report.pricedCount, 3);
    assert.equal(report.unpricedCount, 1);
    assert.equal(report.pricingCompleteness, 'partial');
    assert.deepEqual(report.currencies, ['USD']);
    assert.equal(report.mixedCurrenciesWithoutRates, false);

    // Purchased: 2 packs * $4.50 ($9) + 4 * $3.25 ($13) = $22
    // Fabricated: 2 * $45 + $30 setup = $120
    // Grand total: $142
    assert.equal(report.totalsByCurrency.USD.purchasedSubtotal, 22);
    assert.equal(report.totalsByCurrency.USD.fabricatedSubtotal, 120);
    assert.equal(report.totalsByCurrency.USD.grandTotal, 142);
    assert.equal(report.convertedSummary?.grandTotal, 142);

    // Unpriced item explicitly separated (never coerced to 0)
    assert.equal(report.unpricedItems.length, 1);
    assert.equal(report.unpricedItems[0].id, 'custom_gasket');
    const gasketLine = report.lines.find((l) => l.id === 'custom_gasket')!;
    assert.equal(gasketLine.priced, false);
    assert.equal(gasketLine.lineSubtotal, null);

    // Pack rounding verification
    const boltLine = report.lines.find((l) => l.id === 'm4_bolt')!;
    assert.equal(boltLine.packsOrdered, 2);
    assert.equal(boltLine.lineSubtotal, 9);
    assert.equal(boltLine.effectiveUnitPrice, 0.75);

    // Subassembly breakdown & top cost drivers
    assert.equal(report.bySubassembly[0].key, 'chassis');
    assert.equal(report.bySubassembly[0].convertedTotal, 129);
    assert.equal(report.bySubassembly[0].unpricedCount, 1);
    assert.equal(report.topCostDrivers[0].id, 'cnc_housing');
    assert.equal(report.topCostDrivers[0].lineSubtotal, 120);

    // SHA-256 integrity digest verification
    assert.match(report.digest, /^[a-f0-9]{64}$/);
    assert.equal(verifyBomBudgetRollupDigest(report).valid, true);
    const tampered = { ...report, pricedCount: 999 };
    assert.equal(verifyBomBudgetRollupDigest(tampered).valid, false);
  });

  it('evaluates budget caps honestly across within_budget, over_budget (with top contributors), and incomplete_pricing', () => {
    const baseItems: BomCostLineInput[] = [
      { id: 'motor', name: 'BLDC Motor', kind: 'purchased', quantity: 2, unitPrice: 60, currency: 'USD' },
      { id: 'frame', name: 'Machined Frame', kind: 'fabricated', quantity: 1, unitPrice: 80, currency: 'USD', fabrication: { process: 'cnc', batchQty: 1 } },
    ];

    // 1. Complete & within budget ($200 <= $250)
    const within = evaluateBomBudgetRollup(baseItems, {
      budget: { limit: 250, currency: 'USD', label: 'Prototype v1' },
    });
    assert.equal(within.pricingCompleteness, 'complete');
    assert.equal(within.budget?.status, 'within_budget');
    assert.equal(within.budget?.withinBudget, true);
    assert.equal(within.budget?.remainingBudget, 50);
    assert.equal(within.budget?.overageAmount, 0);
    assert.equal(within.budget?.utilizationRatio, 0.8);
    assert.deepEqual(within.budget?.topOverageContributors, []);

    // 2. Quantity increase pushes over budget ($320 > $250)
    const scaled = evaluateBomBudgetRollup(
      baseItems.map((it) => (it.id === 'motor' ? { ...it, quantity: 4 } : it)),
      { budget: { limit: 250, currency: 'USD' } },
    );
    assert.equal(scaled.budget?.status, 'over_budget');
    assert.equal(scaled.budget?.withinBudget, false);
    assert.equal(scaled.budget?.overageAmount, 70);
    assert.equal(scaled.budget?.remainingBudget, 0);
    assert.equal(scaled.budget?.utilizationRatio, 1.28);
    assert.equal(scaled.budget?.topOverageContributors[0].id, 'motor');
    assert.equal(scaled.budget?.topOverageContributors[0].lineSubtotal, 240);

    // 3. Known spend under cap ($200 <= $250) BUT unpriced item present -> incomplete_pricing (withinBudget: null!)
    const partial = evaluateBomBudgetRollup(
      [...baseItems, { id: 'sensor', name: 'IMU Module', kind: 'purchased', quantity: 1 }],
      { budget: { limit: 250, currency: 'USD' } },
    );
    assert.equal(partial.budget?.status, 'incomplete_pricing');
    assert.equal(partial.budget?.withinBudget, null);
    assert.equal(partial.budget?.unpricedCount, 1);

    // 4. Zero-budget cap never emits Infinity or NaN utilizationRatio
    const zeroCap = evaluateBomBudgetRollup(baseItems, {
      budget: { limit: 0, currency: 'USD' },
    });
    assert.equal(zeroCap.budget?.status, 'over_budget');
    assert.equal(zeroCap.budget?.utilizationRatio, null);
  });

  it('never silently adds mixed currencies without exchange rates, and converts accurately when explicit rates are provided', () => {
    const mixed: BomCostLineInput[] = [
      { id: 'pcb', name: 'Controller PCB', kind: 'purchased', quantity: 2, unitPrice: 25, currency: 'USD' },
      { id: 'plate', name: 'Laser Plate', kind: 'fabricated', quantity: 1, unitPrice: 65000, currency: 'KRW', fabrication: { process: 'sheet_metal', batchQty: 5 } },
      { id: 'connector', name: 'DIN Connector', kind: 'purchased', quantity: 5, unitPrice: 4, currency: 'EUR' },
    ];

    // Without targetCurrency / exchangeRates: strictly separated per currency, convertedSummary = null
    const separated = evaluateBomBudgetRollup(mixed);
    assert.equal(separated.mixedCurrenciesWithoutRates, true);
    assert.equal(separated.convertedSummary, null);
    assert.deepEqual(separated.currencies, ['EUR', 'KRW', 'USD']);
    assert.equal(separated.totalsByCurrency.USD.grandTotal, 50);
    assert.equal(separated.totalsByCurrency.KRW.grandTotal, 65000);
    assert.equal(separated.totalsByCurrency.EUR.grandTotal, 20);

    // Requesting targetCurrency or budget without complete exchange rates MUST refuse
    assert.throws(
      () => evaluateBomBudgetRollup(mixed, { targetCurrency: 'USD', exchangeRates: { EUR: 1.1 } }),
      /missing exchange rate.*KRW/i,
    );
    assert.throws(
      () => evaluateBomBudgetRollup(mixed, { budget: { limit: 200, currency: 'USD' } }),
      /missing exchange rate/i,
    );

    // With explicit exchange rates -> accurate converted total & budget verdict
    // 50 USD + (65000 * 0.00075 = 48.75 USD) + (20 * 1.1 = 22 USD) = 120.75 USD
    const converted = evaluateBomBudgetRollup(mixed, {
      targetCurrency: 'USD',
      exchangeRates: { KRW: 0.00075, EUR: 1.1 },
      budget: { limit: 150, currency: 'USD' },
    });
    assert.equal(converted.mixedCurrenciesWithoutRates, false);
    assert.equal(converted.convertedSummary?.currency, 'USD');
    assert.equal(converted.convertedSummary?.purchasedSubtotal, 72);
    assert.equal(converted.convertedSummary?.fabricatedSubtotal, 48.75);
    assert.equal(converted.convertedSummary?.grandTotal, 120.75);
    assert.equal(converted.budget?.status, 'within_budget');
    assert.equal(converted.budget?.remainingBudget, 29.25);
  });

  it('bridges Bom lines via bomToCostLineInputs and exports formula-safe CSV matching JSON totals', () => {
    const mockBom: Pick<Bom, 'lines'> = {
      lines: [
        { item: '=HYPERLINK("bad") Bolt', qty: 4, parts: ['p1'], kind: 'fastener', size: 'M5x10', row: 'iso4762-m5', source: 'catalog', mass: 8, material: 'steel' },
        { item: 'Custom Bracket', qty: 2, parts: ['p2'], source: null, mass: 120, material: 'al-6061' },
        { item: 'Mystery Shim', qty: 1, parts: ['p3'], kind: 'washer', source: 'catalog', mass: 1, material: 'steel' },
      ],
    };

    const inputs = bomToCostLineInputs(mockBom, {
      'iso4762-m5': { unitPrice: 0.5, currency: 'USD', priceSource: 'catalog', priceDate: '2026-12-29' },
      'Custom Bracket': { unitPrice: 18, currency: 'USD', priceSource: 'estimate', fabrication: { process: 'cnc', batchQty: 10 } },
    });

    const report = evaluateBomBudgetRollup(inputs, { budget: { limit: 50, currency: 'USD' } });
    assert.equal(report.totalsByCurrency.USD.purchasedSubtotal, 2);
    assert.equal(report.totalsByCurrency.USD.fabricatedSubtotal, 36);
    assert.equal(report.totalsByCurrency.USD.grandTotal, 38);
    assert.equal(report.unpricedCount, 1);

    const csv = formatBomBudgetCsv(report);
    // Formula-injection guard prefixes leading '=' with apostrophe
    assert.ok(csv.includes(`"'=HYPERLINK(""bad"") Bolt"`));
    assert.ok(csv.includes('PURCHASED_SUBTOTAL (USD)'));
    assert.ok(csv.includes('FABRICATED_SUBTOTAL (USD)'));
    assert.ok(csv.includes('GRAND_TOTAL (USD)'));
    assert.ok(csv.includes('UNPRICED_ITEMS'));
    assert.ok(csv.includes('BUDGET (incomplete_pricing)'));
    // Exact totals match JSON
    assert.ok(csv.includes(',38,USD,'));
  });

  it('rejects negative/NaN/Infinity numbers, invalid currencies, duplicate ids, and prototype-pollution keys', () => {
    const badInputs: Array<[string, () => unknown]> = [
      ['negative unitPrice', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, unitPrice: -1, currency: 'USD' }])],
      ['NaN unitPrice', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, unitPrice: Number.NaN, currency: 'USD' }])],
      ['Infinity unitPrice', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, unitPrice: Infinity, currency: 'USD' }])],
      ['zero quantity', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 0, unitPrice: 1, currency: 'USD' }])],
      ['fractional quantity', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1.5, unitPrice: 1, currency: 'USD' }])],
      ['missing currency on priced line', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, unitPrice: 10 }])],
      ['invalid currency code', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, unitPrice: 10, currency: 'US' }])],
      ['duplicate item id', () => evaluateBomBudgetRollup([
        { id: 'dup', name: 'A', kind: 'purchased', quantity: 1 },
        { id: 'dup', name: 'B', kind: 'purchased', quantity: 1 },
      ])],
      ['negative budget limit', () => evaluateBomBudgetRollup([], { budget: { limit: -10, currency: 'USD' } })],
      ['NaN exchange rate', () => evaluateBomBudgetRollup([], { targetCurrency: 'USD', exchangeRates: { EUR: Number.NaN } })],
      ['zero exchange rate', () => evaluateBomBudgetRollup([], { targetCurrency: 'USD', exchangeRates: { EUR: 0 } })],
      ['__proto__ id', () => evaluateBomBudgetRollup([{ id: '__proto__', name: 'A', kind: 'purchased', quantity: 1 }])],
      ['constructor category', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, category: 'constructor' }])],
      ['prototype subassembly', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, subassembly: 'prototype' }])],
      ['packPrice without packSize', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, packPrice: 5, currency: 'USD' }])],
      ['mismatched targetCurrency vs budget.currency', () => evaluateBomBudgetRollup([], { targetCurrency: 'EUR', budget: { limit: 100, currency: 'USD' } })],
      ['self exchangeRate != 1', () => evaluateBomBudgetRollup([], { targetCurrency: 'USD', exchangeRates: { USD: 2 } })],
      ['non-string subassembly', () => evaluateBomBudgetRollup([{ id: 'a', name: 'A', kind: 'purchased', quantity: 1, subassembly: 123 as unknown as string }])],
      ['__proto__ exchangeRates key', () => evaluateBomBudgetRollup([], { targetCurrency: 'USD', exchangeRates: JSON.parse('{"__proto__": 1.5}') as Record<string, number> })],
    ];

    for (const [label, fn] of badInputs) {
      assert.throws(fn, RangeError, `expected RangeError for: ${label}`);
    }
  });
});
