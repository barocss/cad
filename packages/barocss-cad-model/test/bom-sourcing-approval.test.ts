import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOM_SOURCING_LEDGER_SCHEMA,
  BOM_SOURCING_ROLLUP_SCHEMA,
  SourcingApprovalError,
  approveSubstitutePart,
  attachSourcingRecord,
  compareSourcingSpecs,
  computePackCost,
  createSourcingLedger,
  createSourcingRecord,
  evaluateSourcingFreshness,
  exportSourcingPurchaseCsv,
  proposeSubstitutePart,
  rejectSubstitutePart,
  rollupApprovedSourcingTotals,
  verifySourcingRecordIntegrity,
  type BomSourcingLineInput,
  type SourcingRecord,
} from '../src/api';

const NOW = '2026-04-15T12:00:00Z';

test('#4913: pack-unit cost separates actual pack purchase cost from prorated unit cost and reports surplus qty', () => {
  const smallNeed = computePackCost(3, 10, 25.0);
  assert.equal(smallNeed.packsRequired, 1);
  assert.equal(smallNeed.purchasedQty, 10);
  assert.equal(smallNeed.surplusQty, 7);
  assert.equal(smallNeed.unitPrice, 2.5);
  assert.equal(smallNeed.actualPurchaseCost, 25.0);
  assert.equal(smallNeed.proratedUnitCost, 7.5);

  const multiPack = computePackCost(25, 10, 12.0);
  assert.equal(multiPack.packsRequired, 3);
  assert.equal(multiPack.purchasedQty, 30);
  assert.equal(multiPack.surplusQty, 5);
  assert.equal(multiPack.unitPrice, 1.2);
  assert.equal(multiPack.actualPurchaseCost, 36.0);
  assert.equal(multiPack.proratedUnitCost, 30.0);

  const exactPack = computePackCost(20, 10, 12.0);
  assert.equal(exactPack.packsRequired, 2);
  assert.equal(exactPack.surplusQty, 0);
  assert.equal(exactPack.actualPurchaseCost, 24.0);
  assert.equal(exactPack.proratedUnitCost, 24.0);
});

test('#4913: structured spec comparison reports mismatches and treats missing/blank attributes as unspecified (never match)', () => {
  const cmp = compareSourcingSpecs(
    { thread: 'M4x12', grade: 'A4-80', finish: 'passivated', lengthMm: 12 },
    { thread: ' m4x12 ', grade: 'A2-70', finish: '   ', lengthMm: 12.0, headStyle: 'socket' },
  );

  assert.equal(cmp.compatible, false);
  assert.equal(cmp.hasSpecGap, true);
  assert.deepEqual(cmp.matchedKeys, ['lengthMm', 'thread']);
  assert.deepEqual(cmp.mismatchedKeys, ['grade']);
  assert.deepEqual(cmp.unspecifiedKeys, ['finish']);
  assert.deepEqual(cmp.extraStatedKeys, ['headStyle']);

  const finishItem = cmp.items.find(i => i.key === 'finish');
  assert.equal(finishItem?.status, 'unspecified');
  assert.equal(finishItem?.stated, null);
});

test('#4913: cheaper substitute with spec gap is excluded from committed total & budget until user approves, then enters at pack cost', () => {
  const requiredSpecs = { thread: 'M4x12', grade: 'A4-80', finish: 'passivated' };
  const lines: BomSourcingLineInput[] = [
    { partId: 'bolt-m4', item: 'M4x12 Socket Screw', qty: 14, currency: 'USD', requiredSpecs },
    { partId: 'bearing-608', item: '608-2RS Bearing', qty: 2, currency: 'USD', requiredSpecs: { boreMm: 8, shield: '2RS' } },
  ];

  let ledger = createSourcingLedger();
  assert.equal(ledger.schema, BOM_SOURCING_LEDGER_SCHEMA);
  assert.equal(ledger.approvalPolicy, 'user_only');

  // Primary spec-matched bearing listing (pack of 10 -> surplus 8)
  const bearingRes = attachSourcingRecord(
    ledger,
    {
      id: 'rec-bearing-primary',
      partId: 'bearing-608',
      vendor: 'BearingSupply',
      mpn: '608-2RS-ABEC5',
      listingUrl: 'https://vendor.example/bearing/608-2rs',
      packSize: 10,
      packPrice: 18.0,
      currency: 'USD',
      leadTimeDays: 3,
      statedSpecs: { boreMm: 8, shield: '2RS' },
      requiredSpecs: { boreMm: 8, shield: '2RS' },
      capturedAt: '2026-04-10T09:00:00Z',
      recordedBy: 'catalog',
    },
    { now: NOW },
  );
  ledger = bearingRes.ledger;
  assert.equal(bearingRes.record.approvalStatus, 'not_required');
  assert.match(bearingRes.record.digest, /^[a-f0-9]{64}$/);

  // Attach cheaper substitute bolt with spec mismatch (grade A2-70) AND unspecified finish
  const subRes = proposeSubstitutePart(
    ledger,
    {
      id: 'rec-bolt-cheap-sub',
      partId: 'bolt-m4',
      vendor: 'FastenerOutlet',
      sku: 'FO-M4-12-A2',
      specSource: 'Catalog 2026 p.42',
      packSize: 20,
      packPrice: 6.0,
      currency: 'USD',
      leadTimeDays: 2,
      statedSpecs: { thread: 'M4x12', grade: 'A2-70' },
      requiredSpecs,
      capturedAt: '2026-04-12T10:00:00Z',
      recordedBy: 'agent',
    },
    { now: NOW },
  );
  ledger = subRes.ledger;
  assert.equal(subRes.record.isSubstitute, true);
  assert.equal(subRes.record.approvalStatus, 'pending_approval');
  assert.deepEqual(subRes.record.specComparison.mismatchedKeys, ['grade']);
  assert.deepEqual(subRes.record.specComparison.unspecifiedKeys, ['finish']);

  // BEFORE approval: substitute MUST be excluded from committed total and budget!
  const before = rollupApprovedSourcingTotals(lines, ledger, {
    targetCurrency: 'USD',
    budgetLimit: { amount: 20.0, currency: 'USD' },
    now: NOW,
  });
  assert.equal(before.schema, BOM_SOURCING_ROLLUP_SCHEMA);
  assert.equal(before.approvalPolicy, 'user_only');
  assert.equal(before.committedLineCount, 1);
  assert.equal(before.pendingApprovalLineCount, 1);
  assert.equal(before.excludedUnapprovedCount, 1);
  assert.equal(before.excludedPendingCount, 1);
  assert.equal(before.pendingSubstitutes.length, 1);
  assert.equal(before.pendingSubstitutes[0].recordId, 'rec-bolt-cheap-sub');
  // Only bearing pack ($18.00) is committed; bolt ($6.00) is excluded
  assert.equal(before.totalsByCurrency.USD.actualPurchaseTotal, 18.0);
  assert.equal(before.totalsByCurrency.USD.proratedUnitTotal, 3.6);
  assert.equal(before.totalsByCurrency.USD.totalSurplusUnits, 8);
  assert.equal(before.budget?.withinBudget, true);
  assert.equal(before.budget?.committedActualTotal, 18.0);
  assert.equal(before.budget?.excludedPendingCount, 1);

  // CSV export before approval must match rollup exclusion state 1-for-1
  const csvBefore = exportSourcingPurchaseCsv(before);
  const csvBeforeLines = csvBefore.trim().split('\n');
  assert.equal(csvBeforeLines.length, 3);
  assert.ok(csvBeforeLines[1].includes('bolt-m4,M4x12 Socket Screw,14,pending_approval,pending_approval,true,'));
  assert.ok(csvBeforeLines[2].includes('bearing-608,608-2RS Bearing,2,priced_primary,not_required,false,BearingSupply'));

  // Agents MUST NOT be allowed to self-approve substitutes
  assert.throws(
    () =>
      approveSubstitutePart(
        ledger,
        {
          recordId: 'rec-bolt-cheap-sub',
          actor: 'copilot-agent',
          actorRole: 'agent',
          reason: 'Cheaper option',
          approvedAt: '2026-04-13T10:00:00Z',
        },
        { now: NOW },
      ),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'AGENT_APPROVAL_FORBIDDEN',
  );

  // User explicitly approves substitute
  const approved = approveSubstitutePart(
    ledger,
    {
      recordId: 'rec-bolt-cheap-sub',
      actor: 'alice@engineering',
      actorRole: 'user',
      reason: 'Indoor enclosure does not require A4 marine grade',
      approvedAt: '2026-04-13T14:30:00Z',
    },
    { now: NOW },
  );
  ledger = approved.ledger;
  assert.equal(approved.record.approvalStatus, 'approved');
  assert.equal(approved.decision.actorRole, 'user');
  assert.match(approved.decision.digest, /^[a-f0-9]{64}$/);
  assert.equal(ledger.auditLog.at(-1)?.action, 'substitute_approved');

  // AFTER approval: substitute enters committed total at pack cost ($6.00 for pack of 20, surplus 6)
  // Total becomes $18 + $6 = $24 > $20 budget!
  const after = rollupApprovedSourcingTotals(lines, ledger, {
    targetCurrency: 'USD',
    budgetLimit: { amount: 20.0, currency: 'USD' },
    now: NOW,
  });
  assert.equal(after.committedLineCount, 2);
  assert.equal(after.pendingApprovalLineCount, 0);
  assert.equal(after.excludedUnapprovedCount, 0);
  assert.equal(after.pendingSubstitutes.length, 0);
  assert.equal(after.totalsByCurrency.USD.actualPurchaseTotal, 24.0);
  assert.equal(after.totalsByCurrency.USD.proratedUnitTotal, 7.8); // 3.6 + (6/20)*14 = 3.6 + 4.2
  assert.equal(after.totalsByCurrency.USD.totalSurplusUnits, 14); // 8 + 6
  assert.equal(after.budget?.withinBudget, false);
  assert.equal(after.budget?.overageAmount, 4.0);

  const boltLine = after.lines.find(l => l.partId === 'bolt-m4');
  assert.equal(boltLine?.pricingStatus, 'priced_substitute_approved');
  assert.equal(boltLine?.packCost?.packsRequired, 1);
  assert.equal(boltLine?.packCost?.surplusQty, 6);
  assert.equal(boltLine?.packCost?.actualPurchaseCost, 6.0);
  assert.equal(boltLine?.packCost?.proratedUnitCost, 4.2);

  const csvAfter = exportSourcingPurchaseCsv(after);
  assert.ok(csvAfter.includes('bolt-m4,M4x12 Socket Screw,14,priced_substitute_approved,approved,false,FastenerOutlet'));
  assert.ok(csvAfter.includes(',20,6,0.3,1,20,6,6,4.2,'));
});

test('#4913: rejection prevents silent re-approval, and late spec gaps cannot bypass the approval gate', () => {
  let ledger = createSourcingLedger();
  const prop = proposeSubstitutePart(
    ledger,
    {
      id: 'sub-rej-1',
      partId: 'motor-1',
      vendor: 'AltMotors',
      listingUrl: 'https://alt.example/m1',
      packSize: 1,
      packPrice: 35,
      currency: 'USD',
      statedSpecs: { voltageV: 12 },
      requiredSpecs: { voltageV: 24 },
      capturedAt: '2026-04-10',
    },
    { now: NOW },
  );
  ledger = prop.ledger;

  const rej = rejectSubstitutePart(
    ledger,
    {
      recordId: 'sub-rej-1',
      actor: 'bob',
      reason: '12V motor incompatible with 24V bus',
      rejectedAt: '2026-04-11T09:00:00Z',
    },
    { now: NOW },
  );
  ledger = rej.ledger;
  assert.equal(rej.record.approvalStatus, 'rejected');

  // Rejected proposal cannot be silently re-approved
  assert.throws(
    () =>
      approveSubstitutePart(
        ledger,
        {
          recordId: 'sub-rej-1',
          actor: 'bob',
          reason: 'Re-trying rejected record',
          approvedAt: '2026-04-12T09:00:00Z',
        },
        { now: NOW },
      ),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'CANNOT_APPROVE_REJECTED',
  );

  // Attach listing WITHOUT requiredSpecs initially (approvalStatus='not_required'), then evaluate
  // against a BOM line that specifies stricter requiredSpecs -> MUST still be gated as pending_approval!
  const late = attachSourcingRecord(
    ledger,
    {
      id: 'rec-late-gap',
      partId: 'motor-1',
      vendor: 'MotorHub',
      listingUrl: 'https://motorhub.example/m2',
      packSize: 1,
      packPrice: 40,
      currency: 'USD',
      statedSpecs: { voltageV: 24 }, // torqueNm missing -> unspecified!
      capturedAt: '2026-04-12',
    },
    { now: NOW },
  );
  ledger = late.ledger;
  assert.equal(late.record.approvalStatus, 'not_required');

  const lines: BomSourcingLineInput[] = [
    { partId: 'motor-1', qty: 1, currency: 'USD', requiredSpecs: { voltageV: 24, torqueNm: 1.5 } },
  ];
  const gated = rollupApprovedSourcingTotals(lines, ledger, { now: NOW });
  assert.equal(gated.committedLineCount, 0);
  assert.equal(gated.pendingApprovalLineCount, 1);
  assert.equal(gated.excludedPendingCount, 1);
  assert.equal(gated.excludedRejectedCount, 1);
  assert.equal(gated.excludedUnapprovedCount, 2);
  assert.deepEqual(gated.pendingSubstitutes[0].specComparison.unspecifiedKeys, ['torqueNm']);

  // User can explicitly approve the late-gapped record by passing the line's requiredSpecs
  const approvedLate = approveSubstitutePart(
    ledger,
    {
      recordId: 'rec-late-gap',
      actor: 'bob',
      reason: 'Datasheet confirmed 1.6 Nm rated torque',
      approvedAt: '2026-04-14T09:00:00Z',
      requiredSpecs: { voltageV: 24, torqueNm: 1.5 },
    },
    { now: NOW },
  );
  const committed = rollupApprovedSourcingTotals(lines, approvedLate.ledger, { now: NOW });
  assert.equal(committed.committedLineCount, 1);
  assert.equal(committed.totalsByCurrency.USD.actualPurchaseTotal, 40);
});

test('#4913: mixed currencies separate cleanly without FX rate+asOf, and convert accurately with FX rate+asOf', () => {
  let ledger = createSourcingLedger();
  ledger = attachSourcingRecord(
    ledger,
    {
      id: 'rec-usd',
      partId: 'p-usd',
      vendor: 'UsVendor',
      listingUrl: 'https://us.example/1',
      packSize: 1,
      packPrice: 50,
      currency: 'USD',
      capturedAt: '2026-04-10',
    },
    { now: NOW },
  ).ledger;

  // Foreign EUR listing WITHOUT fxRate
  ledger = attachSourcingRecord(
    ledger,
    {
      id: 'rec-eur-nofx',
      partId: 'p-eur-nofx',
      vendor: 'EuVendor',
      listingUrl: 'https://eu.example/1',
      packSize: 2,
      packPrice: 20,
      currency: 'EUR',
      capturedAt: '2026-04-10',
    },
    { now: NOW },
  ).ledger;

  // Foreign EUR listing WITH explicit fxRate + asOf date
  ledger = attachSourcingRecord(
    ledger,
    {
      id: 'rec-eur-fx',
      partId: 'p-eur-fx',
      vendor: 'EuVendorFx',
      listingUrl: 'https://eu.example/2',
      packSize: 2,
      packPrice: 20,
      currency: 'EUR',
      fxRate: { rate: 1.1, toCurrency: 'USD', asOf: '2026-04-09' },
      capturedAt: '2026-04-10',
    },
    { now: NOW },
  ).ledger;

  const lines: BomSourcingLineInput[] = [
    { partId: 'p-usd', qty: 1, currency: 'USD' },
    { partId: 'p-eur-nofx', qty: 3, currency: 'USD' }, // 2 packs = 40 EUR (unconverted!)
    { partId: 'p-eur-fx', qty: 3, currency: 'USD' }, // 2 packs = 40 EUR * 1.1 = 44 USD
  ];

  const rollup = rollupApprovedSourcingTotals(lines, ledger, {
    targetCurrency: 'USD',
    budgetLimit: { amount: 200, currency: 'USD' },
    now: NOW,
  });

  assert.equal(rollup.mixedCurrencyDetected, true);
  assert.equal(rollup.totalsByCurrency.USD.actualPurchaseTotal, 94.0); // 50 + 44
  assert.equal(rollup.totalsByCurrency.USD.committedLineCount, 2);
  assert.equal(rollup.totalsByCurrency.EUR.actualPurchaseTotal, 40.0); // Kept separate!
  assert.equal(rollup.totalsByCurrency.EUR.committedLineCount, 1);
  assert.equal(rollup.unconvertedForeignLines.length, 1);
  assert.equal(rollup.unconvertedForeignLines[0].partId, 'p-eur-nofx');
  assert.equal(rollup.budget?.unconvertedForeignCount, 1);
  assert.equal(rollup.budget?.withinBudget, false);
});

test('#4913: adversarial input guards reject invalid prices/packs/dates/prototype-pollution/tampering and warn on stale listings', () => {
  const base = {
    partId: 'part-1',
    vendor: 'VendorA',
    listingUrl: 'https://vendor.example/1',
    packSize: 10,
    packPrice: 15,
    currency: 'USD',
    capturedAt: '2026-04-10',
  };

  // Price guards: negative, NaN, Infinity
  for (const badPrice of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => createSourcingRecord({ ...base, packPrice: badPrice }, { now: NOW }),
      (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_PRICE',
    );
  }

  // Pack size guards: 0, negative, float, NaN
  for (const badPack of [0, -5, 2.5, Number.NaN]) {
    assert.throws(
      () => createSourcingRecord({ ...base, packSize: badPack }, { now: NOW }),
      (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_PACK_SIZE',
    );
  }

  // Lead time guards
  assert.throws(
    () => createSourcingRecord({ ...base, leadTimeDays: -1 }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_LEAD_TIME',
  );
  assert.throws(
    () => createSourcingRecord({ ...base, leadTimeDays: Number.NaN }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_LEAD_TIME',
  );

  // Blank vendor / missing source
  assert.throws(
    () => createSourcingRecord({ ...base, vendor: '   ' }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => createSourcingRecord({ ...base, listingUrl: undefined, specSource: '  ' }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_INPUT',
  );

  // Future capturedAt & invalid calendar rollover date
  assert.throws(
    () => createSourcingRecord({ ...base, capturedAt: '2026-04-16T00:00:00Z' }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'FUTURE_CAPTURED_DATE',
  );
  assert.throws(
    () => createSourcingRecord({ ...base, capturedAt: '2026-02-31' }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_DATE',
  );

  // Prototype pollution keys via JSON.parse
  const pollutedSpecs = JSON.parse('{"__proto__":{"polluted":true},"grade":"A4"}') as Record<string, string>;
  assert.throws(
    () => createSourcingRecord({ ...base, statedSpecs: pollutedSpecs }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'UNSAFE_KEY',
  );
  assert.throws(
    () => createSourcingRecord({ ...base, partId: 'constructor' }, { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'UNSAFE_KEY',
  );

  // Tampered pre-approved record cannot sneak past attachSourcingRecord or rollupApprovedSourcingTotals
  const legitSub = createSourcingRecord({ ...base, isSubstitute: true }, { now: NOW });
  const forgedApproved = {
    ...legitSub,
    approvalStatus: 'approved',
    packPrice: 1,
  } as unknown as SourcingRecord;
  assert.throws(
    () => verifySourcingRecordIntegrity(forgedApproved),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => rollupApprovedSourcingTotals([{ partId: 'part-1', qty: 1 }], [forgedApproved], { now: NOW }),
    (err: unknown) => err instanceof SourcingApprovalError && err.code === 'INVALID_INPUT',
  );

  // Stale capturedAt emits freshness warning without failing, and CSV escapes formula-like vendor names
  const staleCheck = evaluateSourcingFreshness('2026-01-01', { now: NOW, staleAfterDays: 30 });
  assert.equal(staleCheck.stale, true);
  assert.ok(staleCheck.ageDays > 100);
  assert.ok(staleCheck.warning?.includes('exceeds 30-day'));

  const staleRec = createSourcingRecord(
    { ...base, vendor: '=HYPERLINK("https://evil.example","Deal")', capturedAt: '2026-01-01' },
    { now: NOW },
  );
  const rollup = rollupApprovedSourcingTotals([{ partId: 'part-1', qty: 2 }], [staleRec], { now: NOW, staleAfterDays: 30 });
  assert.equal(rollup.freshnessWarnings.length, 1);
  const csv = exportSourcingPurchaseCsv(rollup);
  assert.ok(csv.includes(`"'=HYPERLINK(""https://evil.example"",""Deal"")"`));
  assert.ok(csv.includes('exceeds 30-day'));
});
