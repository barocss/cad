import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OPERATOR_SAFETY_LIMITS,
  OPERATOR_TICKET_ACTION_KINDS,
  OPERATOR_TICKET_COLLECTION_SCHEMA,
  OPERATOR_TICKET_ERROR_CODES,
  OPERATOR_TICKET_SCHEMA,
  OperatorTicketError,
  appendOperatorTicketToDoc,
  cancelOperatorTicket,
  collectOperatorTicketResult,
  createOperatorCollectionTemplate,
  evaluateOperatorTicketVerdict,
  evaluateTicketTimeliness,
  expireOperatorTicket,
  findOperatorTicket,
  issueOperatorTicket,
  listOperatorTickets,
  markOperatorTicketOverdue,
  parseOperatorCollectionSubmission,
  part,
  reconstructOperatorTicketTrace,
  startOperatorTicket,
  upsertOperatorTicketInDoc,
  validateOperatorTicketSafety,
  verifyOperatorTicketIntegrity,
  type OperatorTicket,
} from '../src/api';
import { digestOf, documentRevision, partDigests, requirementEvidenceRevision } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';
import { carryOver, withNode } from '../src/doc/graph';
import { decodeStudioFile, encodeStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import type { StudioDoc } from '../src/doc/types';

function makeBracketDoc(width = 40, depth = 30, height = 10): StudioDoc {
  return part('bracket').box({ w: width, d: depth, h: height }).doc;
}

function makeAssemblyDoc(pinHeight = 12, baseWidth = 40): StudioDoc {
  const base = makeBracketDoc(baseWidth, 30, 10);
  const pin = part('pin').box({ w: 8, d: 8, h: pinHeight }).doc;
  return {
    ...base,
    instances: [
      {
        id: 'inst_pin_1',
        name: 'Alignment Pin',
        doc: pin,
        position: [15, 10, 10],
        rotation: [0, 0, 0],
      },
    ],
  };
}

test('#4926 operator ticket supports all 4 action kinds, pins StudioDoc revision without mutating doc hashes, and verifies SHA-256 integrity', () => {
  const doc = makeBracketDoc(40, 30, 10);
  const revBefore = documentRevision(doc);
  const fnvBefore = revisionOf(doc);
  const reqRevBefore = requirementEvidenceRevision(doc);

  let currentDoc = doc;
  const issuedIds: string[] = [];

  for (const action of OPERATOR_TICKET_ACTION_KINDS) {
    const ticket = issueOperatorTicket({
      action,
      doc: currentDoc,
      partId: 'base',
      measurementPoint: {
        id: `mp_${action}`,
        label: `Check point for ${action}`,
        datum: 'datum-A',
        face: 'n1.top',
        coordinatesMM: [20, 15, 10],
      },
      instruction: `Perform ${action} step on bracket datum-A.`,
      expected:
        action === 'assemble'
          ? { kind: 'boolean', value: true, description: 'Pin seats flush without binding' }
          : { value: 40.0, unit: 'mm', tolerance: 0.2 },
      issuedAt: '2026-12-20T09:00:00.000Z',
      dueAt: '2026-12-20T18:00:00.000Z',
      issuedBy: { kind: 'agent', id: 'cad-agent-1', model: 'barocss-planner' },
    });

    assert.equal(ticket.schema, OPERATOR_TICKET_SCHEMA);
    assert.equal(ticket.action, action);
    assert.equal(ticket.status, 'issued');
    assert.equal(ticket.pin.designRevision, revBefore);
    assert.equal(ticket.pin.docRevisionFnv, fnvBefore);
    assert.equal(ticket.pin.partDigest, partDigests(doc).base);
    assert.match(ticket.pin.pinDigest, /^[a-f0-9]{64}$/);
    assert.match(ticket.digest, /^[a-f0-9]{64}$/);
    assert.equal(ticket.safetyCheck.status, 'pass');
    assert.equal(ticket.trace.length, 1);
    assert.equal(ticket.trace[0].kind, 'ticket_issued');
    assert.equal(ticket.trace[0].prevHash, null);

    const integrity = verifyOperatorTicketIntegrity(ticket);
    assert.equal(integrity.valid, true, `integrity errors: ${integrity.errors.join('; ')}`);

    currentDoc = appendOperatorTicketToDoc(currentDoc, ticket);
    issuedIds.push(ticket.id);
  }

  assert.equal(currentDoc.operatorTickets?.length, 4);
  // Storing tickets on StudioDoc must NOT mutate documentRevision, revisionOf, or requirementEvidenceRevision
  assert.equal(documentRevision(currentDoc), revBefore);
  assert.equal(revisionOf(currentDoc), fnvBefore);
  assert.equal(requirementEvidenceRevision(currentDoc), reqRevBefore);

  // Duplicate ticket ID is refused
  const first = findOperatorTicket(currentDoc, issuedIds[0])!;
  assert.throws(
    () => appendOperatorTicketToDoc(currentDoc, first),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.DUPLICATE_TICKET_ID,
  );
});

test('#4926 safety gate refuses non-finite values, negative tolerances, inverted bounds, out-of-bounds operating params, hazardous instructions, and bad targets', () => {
  const doc = makeAssemblyDoc();

  const cases: Array<{
    readonly label: string;
    readonly input: Parameters<typeof issueOperatorTicket>[0];
    readonly expectedCode: string;
  }> = [
    {
      label: 'invalid action kind',
      input: {
        action: 'mill' as never,
        doc,
        measurementPoint: 'mp1',
        instruction: 'Mill pocket',
        expected: { value: 10, unit: 'mm', tolerance: 0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.INVALID_ACTION_KIND,
    },
    {
      label: 'NaN expected value',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: Number.NaN, unit: 'mm', tolerance: 0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
    },
    {
      label: 'Infinity tolerance',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: 40, unit: 'mm', tolerance: Number.POSITIVE_INFINITY },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
    },
    {
      label: 'negative symmetric tolerance',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: 40, unit: 'mm', tolerance: -0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.NEGATIVE_TOLERANCE,
    },
    {
      label: 'negative lowerTolerance',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: 40, unit: 'mm', lowerTolerance: -0.05, upperTolerance: 0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.NEGATIVE_TOLERANCE,
    },
    {
      label: 'inverted min > max',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: 40, unit: 'mm', min: 41, max: 39 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.INVALID_TOLERANCE_RANGE,
    },
    {
      label: 'nominal outside min/max',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: 42, unit: 'mm', min: 39, max: 41 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.INVALID_TOLERANCE_RANGE,
    },
    {
      label: 'nonexistent instanceId in StudioDoc',
      input: {
        action: 'measure',
        doc,
        instanceId: 'inst_missing',
        measurementPoint: 'mp1',
        instruction: 'Measure missing pin',
        expected: { value: 12, unit: 'mm', tolerance: 0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
    },
    {
      label: 'missing designRevision without doc',
      input: {
        action: 'measure',
        partId: 'base',
        measurementPoint: 'mp1',
        instruction: 'Measure without revision',
        expected: { value: 12, unit: 'mm', tolerance: 0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
    },
    {
      label: 'dueAt earlier than issuedAt',
      input: {
        action: 'measure',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Measure width',
        expected: { value: 40, unit: 'mm', tolerance: 0.1 },
        issuedAt: '2026-12-20T12:00:00.000Z',
        dueAt: '2026-12-20T11:00:00.000Z',
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE,
    },
    {
      label: 'nozzle temperature exceeds hard safety limit',
      input: {
        action: 'print',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Print bracket in PETG',
        expected: { value: 40, unit: 'mm', tolerance: 0.3 },
        operatingParams: { temperatureC: 450 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
    },
    {
      label: 'probe speed non-positive',
      input: {
        action: 'probe',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Touch probe top face',
        expected: { value: 10, unit: 'mm', tolerance: 0.05 },
        operatingParams: { probeSpeedMmS: 0 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
    },
    {
      label: 'build envelope exceeds printer volume',
      input: {
        action: 'print',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Print oversized beam',
        expected: { value: 100, unit: 'mm', tolerance: 0.5 },
        operatingParams: { buildEnvelopeMM: [750, 100, 50] },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
    },
    {
      label: 'hazardous instruction disabling safety interlock',
      input: {
        action: 'probe',
        doc,
        measurementPoint: 'mp1',
        instruction: 'Bypass safety interlock on enclosure door before probing.',
        expected: { value: 10, unit: 'mm', tolerance: 0.1 },
      },
      expectedCode: OPERATOR_TICKET_ERROR_CODES.HAZARDOUS_INSTRUCTION,
    },
  ];

  for (const tc of cases) {
    const report = validateOperatorTicketSafety(tc.input);
    assert.equal(report.status, 'refused', `expected refused for ${tc.label}`);
    assert.ok(
      report.findings.some(f => f.severity === 'error' && f.code === tc.expectedCode),
      `expected error code ${tc.expectedCode} for ${tc.label}, got ${JSON.stringify(report.findings)}`,
    );
    assert.throws(
      () => issueOperatorTicket(tc.input),
      (err: unknown) => err instanceof OperatorTicketError && err.code === tc.expectedCode,
      `issueOperatorTicket must throw ${tc.expectedCode} for ${tc.label}`,
    );
  }

  // Warnings (non-blocking) for near-limit temperature, tight tolerance, and missing deadline
  const warnTicket = issueOperatorTicket({
    action: 'print',
    doc,
    measurementPoint: 'mp_warn',
    instruction: 'Print high-temp polycarbonate coupon.',
    expected: { value: 20, unit: 'mm', tolerance: 0.002 },
    operatingParams: { temperatureC: Math.round(DEFAULT_OPERATOR_SAFETY_LIMITS.maxTemperatureC * 0.9) },
    issuedAt: '2026-12-20T09:00:00.000Z',
  });
  assert.equal(warnTicket.safetyCheck.status, 'warn');
  const warnCodes = new Set(warnTicket.safetyCheck.findings.map(f => f.code));
  assert.ok(warnCodes.has('NEAR_SAFETY_LIMIT_WARNING'));
  assert.ok(warnCodes.has('TIGHT_TOLERANCE_WARNING'));
  assert.ok(warnCodes.has('MISSING_DEADLINE'));
});

test('#4926 full lifecycle (issued -> in_progress -> collected -> verdict) pins measurement across doc evolution and detects staleness & part-level change', () => {
  const docV1 = makeAssemblyDoc(12, 40);
  const revV1 = documentRevision(docV1);

  const issued = issueOperatorTicket({
    action: 'measure',
    doc: docV1,
    instanceId: 'inst_pin_1',
    measurementPoint: {
      id: 'mp_pin_height',
      datum: 'datum-B',
      axis: 'z',
      coordinatesMM: [15, 10, 22],
    },
    instruction: 'Measure printed alignment pin height with digital micrometer.',
    expected: { value: 12.0, unit: 'mm', tolerance: 0.1 },
    issuedAt: '2026-12-20T09:00:00.000Z',
    dueAt: '2026-12-20T15:00:00.000Z',
    issuedBy: { kind: 'agent', id: 'cad-agent' },
  });

  // Start physical action
  const started = startOperatorTicket(issued, {
    startedBy: { kind: 'human', id: 'op-alice', name: 'Alice' },
    startedAt: '2026-12-20T10:15:00.000Z',
    note: 'Pin removed from build plate and cooled to 22C.',
  });
  assert.equal(started.status, 'in_progress');
  assert.equal(started.trace.length, 2);
  assert.equal(started.trace[1].kind, 'action_started');
  assert.equal(started.trace[1].prevHash, started.trace[0].hash);

  // Collect exact boundary measurement in cm (1.21 cm == 12.1 mm -> right on +0.1 mm tolerance boundary => PASS)
  const collected = collectOperatorTicketResult(started, {
    collectedBy: { kind: 'human', id: 'op-alice', name: 'Alice' },
    collectedAt: '2026-12-20T10:30:00.000Z',
    measuredValue: 1.21,
    measuredUnit: 'cm',
    instrument: 'Mitutoyo 293-340 micrometer',
    notes: 'Measured 3x average; slight elephant foot trimmed.',
    attachments: [
      {
        name: 'pin-height-photo.jpg',
        kind: 'photo',
        path: 'evidence/pin-height-photo.jpg',
        mimeType: 'image/jpeg',
        sha256: 'a'.repeat(64),
        sizeBytes: 245120,
      },
    ],
  });

  assert.equal(collected.status, 'collected');
  assert.equal(collected.verdict?.status, 'pass');
  assert.equal(collected.verdict?.withinTolerance, true);
  assert.ok(Math.abs((collected.verdict?.delta ?? 999) - 0.1) < 1e-12);
  assert.ok(Math.abs((collected.verdict?.absDelta ?? 999) - 0.1) < 1e-12);
  assert.equal(collected.verdict?.exceedance, 0);
  assert.equal(collected.collection?.pinnedDesignRevision, revV1);
  assert.equal(collected.collection?.pinnedPointId, 'mp_pin_height');
  assert.equal(collected.trace.length, 4);
  assert.deepEqual(
    collected.trace.map(e => e.kind),
    ['ticket_issued', 'action_started', 'measurement_collected', 'verdict_recorded'],
  );
  assert.equal(verifyOperatorTicketIntegrity(collected).valid, true);

  // Against V1 doc: NOT stale
  const v1Report = evaluateOperatorTicketVerdict(collected, { currentDoc: docV1 });
  assert.equal(v1Report.staleAgainstCurrentRevision, false);
  assert.equal(v1Report.partDigestChanged, false);
  assert.equal(v1Report.verdictStatus, 'pass');

  // Evolve ONLY base plate width (pin unchanged): doc revision changes (stale=true), pinned pin partDigest unchanged (false)!
  const docV2BaseOnly = makeAssemblyDoc(12, 48);
  const v2Report = evaluateOperatorTicketVerdict(collected, { currentDoc: docV2BaseOnly });
  assert.equal(v2Report.pinnedDesignRevision, revV1);
  assert.equal(v2Report.currentDesignRevision, documentRevision(docV2BaseOnly));
  assert.equal(v2Report.staleAgainstCurrentRevision, true);
  assert.equal(v2Report.partDigestChanged, false);

  // Evolve pinned pin height (12 -> 14): both doc revision AND partDigest changed!
  const docV3PinChanged = makeAssemblyDoc(14, 48);
  const v3Trace = reconstructOperatorTicketTrace(collected, { currentDoc: docV3PinChanged });
  assert.equal(v3Trace.staleness.staleAgainstCurrentRevision, true);
  assert.equal(v3Trace.staleness.partDigestChanged, true);
  assert.equal(v3Trace.failureStage, 'none');
  assert.equal(v3Trace.stages.measurement.attachmentCount, 1);
  assert.equal(v3Trace.integrity.valid, true);
  assert.match(v3Trace.traceDigest, /^[a-f0-9]{64}$/);
});

test('#4926 out_of_tolerance, physical action failure, unit mismatch, and non-finite measurement refusals', () => {
  const doc = makeBracketDoc(40, 30, 10);
  const baseTicket = issueOperatorTicket({
    action: 'measure',
    doc,
    measurementPoint: 'mp_bore',
    instruction: 'Measure mounting bore diameter with pin gauge.',
    expected: { value: 6.0, unit: 'mm', lowerTolerance: 0.05, upperTolerance: 0.15 },
    issuedAt: '2026-12-20T09:00:00.000Z',
    dueAt: '2026-12-20T12:00:00.000Z',
  });

  // Non-finite measured value refused
  assert.throws(
    () =>
      collectOperatorTicketResult(baseTicket, {
        collectedBy: { kind: 'human', id: 'op-bob' },
        measuredValue: Number.NaN,
      }),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
  );

  // Incompatible unit refused
  assert.throws(
    () =>
      collectOperatorTicketResult(baseTicket, {
        collectedBy: { kind: 'human', id: 'op-bob' },
        measuredValue: 6.0,
        measuredUnit: 'deg',
      }),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.UNIT_MISMATCH,
  );

  // Out of tolerance (asymmetric [5.95, 6.15], measured 5.80 -> exceedance 0.15)
  const oot = collectOperatorTicketResult(baseTicket, {
    collectedBy: { kind: 'human', id: 'op-bob' },
    collectedAt: '2026-12-20T10:00:00.000Z',
    measuredValue: 5.8,
    measuredUnit: 'mm',
    notes: 'Hole undersized due to horizontal expansion.',
  });
  assert.equal(oot.verdict?.status, 'out_of_tolerance');
  assert.equal(oot.verdict?.withinTolerance, false);
  assert.ok(Math.abs((oot.verdict?.delta ?? 0) - -0.2) < 1e-12);
  assert.ok(Math.abs((oot.verdict?.absDelta ?? 0) - 0.2) < 1e-12);
  assert.ok(Math.abs((oot.verdict?.exceedance ?? 0) - 0.15) < 1e-12);

  const ootTrace = reconstructOperatorTicketTrace(oot, { currentDoc: doc });
  assert.equal(ootTrace.failureStage, 'tolerance_verdict');
  assert.ok(ootTrace.failureSummary?.includes('outside allowable range'));

  // Physical action failure (e.g. part warped / detached from bed)
  const failed = collectOperatorTicketResult(baseTicket, {
    collectedBy: { kind: 'human', id: 'op-bob' },
    collectedAt: '2026-12-20T10:00:00.000Z',
    executionOutcome: 'failed',
    notes: 'Print detached at layer 18 before bore formed.',
  });
  assert.equal(failed.verdict?.status, 'fail');
  assert.equal(failed.verdict?.measured, null);
  const failTrace = reconstructOperatorTicketTrace(failed, { currentDoc: doc });
  assert.equal(failTrace.failureStage, 'physical_action');
  assert.ok(failTrace.failureSummary?.includes('detached'));

  // Terminal ticket refuses re-collection
  assert.throws(
    () =>
      collectOperatorTicketResult(oot, {
        collectedBy: { kind: 'human', id: 'op-bob' },
        measuredValue: 6.0,
      }),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
  );
});

test('#4926 overdue, expired, and cancelled states have zero silent coercion and enforce transition guards', () => {
  const doc = makeBracketDoc();
  const ticket = issueOperatorTicket({
    action: 'probe',
    doc,
    measurementPoint: 'mp_z_top',
    instruction: 'Probe top Z surface height.',
    expected: { value: 10.0, unit: 'mm', tolerance: 0.05 },
    issuedAt: '2026-12-20T09:00:00.000Z',
    dueAt: '2026-12-20T10:00:00.000Z',
  });

  // Before dueAt: not overdue, verdictStatus is explicitly 'uncollected'
  const beforeDue = evaluateOperatorTicketVerdict(ticket, {
    currentDoc: doc,
    now: '2026-12-20T09:30:00.000Z',
  });
  assert.equal(beforeDue.timeliness.isOverdue, false);
  assert.equal(beforeDue.effectiveStatus, 'issued');
  assert.equal(beforeDue.verdictStatus, 'uncollected');
  assert.throws(
    () => markOperatorTicketOverdue(ticket, { at: '2026-12-20T09:59:59.000Z' }),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
  );

  // After dueAt: timeliness reports overdue without mutating stored status
  const afterDue = evaluateTicketTimeliness(ticket, '2026-12-20T10:15:00.000Z');
  assert.equal(afterDue.isOverdue, true);
  assert.equal(afterDue.effectiveStatus, 'overdue');
  assert.equal(afterDue.overdueByMs, 15 * 60 * 1000);

  const overdueReport = evaluateOperatorTicketVerdict(ticket, {
    currentDoc: doc,
    now: '2026-12-20T10:15:00.000Z',
  });
  assert.equal(overdueReport.verdictStatus, 'overdue');

  // Explicitly mark overdue, then collect late (allowed before expiration, preserving overdueAt)
  const markedOverdue = markOperatorTicketOverdue(ticket, { at: '2026-12-20T10:15:00.000Z' });
  assert.equal(markedOverdue.status, 'overdue');
  assert.equal(markedOverdue.overdueAt, '2026-12-20T10:15:00.000Z');
  const lateCollected = collectOperatorTicketResult(markedOverdue, {
    collectedBy: { kind: 'human', id: 'op-late' },
    collectedAt: '2026-12-20T10:20:00.000Z',
    measuredValue: 10.01,
  });
  assert.equal(lateCollected.status, 'collected');
  assert.equal(lateCollected.overdueAt, '2026-12-20T10:15:00.000Z');
  assert.equal(lateCollected.verdict?.status, 'pass');

  // Expire from overdue -> terminal, refuses collection
  const expired = expireOperatorTicket(markedOverdue, {
    at: '2026-12-20T14:00:00.000Z',
    reason: 'Shift ended without measurement.',
  });
  assert.equal(expired.status, 'expired');
  assert.equal(evaluateOperatorTicketVerdict(expired, { currentDoc: doc }).verdictStatus, 'expired');
  assert.equal(reconstructOperatorTicketTrace(expired, { currentDoc: doc }).failureStage, 'expired');
  assert.throws(
    () =>
      collectOperatorTicketResult(expired, {
        collectedBy: { kind: 'human', id: 'op-late' },
        measuredValue: 10.0,
      }),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
  );

  // Cancel from issued -> terminal, refuses collection
  const cancelled = cancelOperatorTicket(ticket, {
    by: { kind: 'agent', id: 'cad-agent' },
    reason: 'Superseded by revision 2.',
    at: '2026-12-20T09:45:00.000Z',
  });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(evaluateOperatorTicketVerdict(cancelled, { currentDoc: doc }).verdictStatus, 'cancelled');
  assert.equal(reconstructOperatorTicketTrace(cancelled, { currentDoc: doc }).failureStage, 'cancelled');
  assert.throws(
    () =>
      collectOperatorTicketResult(cancelled, {
        collectedBy: { kind: 'human', id: 'op-late' },
        measuredValue: 10.0,
      }),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
  );
});

test('#4926 tamper detection catches modified measurements, broken hash chains, and pin mismatches in human JSON submissions', async () => {
  const doc = makeBracketDoc();
  const ticket = issueOperatorTicket({
    action: 'measure',
    doc,
    measurementPoint: 'mp_len',
    instruction: 'Measure overall length.',
    expected: { value: 40, unit: 'mm', tolerance: 0.2 },
    issuedAt: '2026-12-20T09:00:00.000Z',
    dueAt: '2026-12-20T18:00:00.000Z',
  });

  // Human JSON template round-trip
  const template = createOperatorCollectionTemplate(ticket);
  assert.equal(template.schema, OPERATOR_TICKET_COLLECTION_SCHEMA);
  assert.equal(template.ticketId, ticket.id);
  assert.equal(template.pinnedDesignRevision, ticket.pin.designRevision);
  assert.equal(template.pinDigest, ticket.pin.pinDigest);

  // Tampered pinDigest in human submission is refused
  const wrongPinSubmission = parseOperatorCollectionSubmission({
    ...template,
    pinDigest: 'f'.repeat(64),
    measuredValue: 40.05,
  });
  assert.throws(
    () => collectOperatorTicketResult(ticket, wrongPinSubmission),
    (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
  );

  // Valid submission succeeds
  const validSubmission = parseOperatorCollectionSubmission({
    ...template,
    measuredValue: 40.05,
    collectedBy: { kind: 'human', id: 'op-lee', name: 'Lee' },
    notes: 'Caliper zeroed prior to reading.',
  });
  const collected = collectOperatorTicketResult(ticket, validSubmission);
  assert.equal(verifyOperatorTicketIntegrity(collected).valid, true);

  // Tampering with collected measurement breaks digest verification
  const tampered: OperatorTicket = {
    ...collected,
    collection: {
      ...collected.collection!,
      measuredValue: 40.0,
    },
  };
  const checkTampered = verifyOperatorTicketIntegrity(tampered);
  assert.equal(checkTampered.valid, false);
  assert.ok(checkTampered.errors.some(e => e.includes('ticket.digest mismatch')));

  // Tampering with trace event breaks chain verification
  const tamperedTrace: OperatorTicket = {
    ...collected,
    trace: collected.trace.map((ev, idx) => (idx === 1 ? { ...ev, summary: 'forged' } : ev)),
  };
  const checkTrace = verifyOperatorTicketIntegrity(tamperedTrace);
  assert.equal(checkTrace.valid, false);
  assert.ok(checkTrace.errors.some(e => e.includes('trace[1].hash mismatch')));

  // Filtering helpers with doc upsert
  const docWithTicket = upsertOperatorTicketInDoc(doc, collected);
  const evolvedDoc = makeBracketDoc(42, 30, 10);
  assert.equal(listOperatorTickets(docWithTicket, { verdictStatus: 'pass' }).length, 1);
  assert.equal(listOperatorTickets(docWithTicket, { staleOnly: true, currentDoc: doc }).length, 0);
  assert.equal(listOperatorTickets(docWithTicket, { staleOnly: true, currentDoc: evolvedDoc }).length, 1);

  // StudioDoc carryOver and .bcad container serialization preserve operatorTickets losslessly
  const carried = carryOver(withNode(doc, { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [5, 0, 0] }), doc, docWithTicket);
  assert.deepEqual(carried.operatorTickets, docWithTicket.operatorTickets);
  const decoded = await decodeStudioFile(encodeStudioFile(docWithTicket));
  const roundTripped = readStudioDoc(decoded.text);
  assert.ok('doc' in roundTripped, 'readStudioDoc must succeed for doc with operatorTickets');
  assert.deepEqual(roundTripped.doc.operatorTickets, docWithTicket.operatorTickets);
});

test('#4926 R2 adversarial guards: forged schema/empty trace, blank pinDigest bypass, and metadata prototype keys', () => {
  const doc = makeBracketDoc();
  const ticket = issueOperatorTicket({
    action: 'measure',
    doc,
    measurementPoint: 'mp_r2',
    instruction: 'Measure overall width.',
    expected: { value: 40, unit: 'mm', tolerance: 0.2 },
    issuedAt: '2026-12-20T09:00:00.000Z',
    dueAt: '2026-12-20T18:00:00.000Z',
  });

  // 1. Forged schema (even with recomputed digest) MUST fail verifyOperatorTicketIntegrity
  const forgedSchemaBody = {
    ...ticket,
    schema: 'evil/v99' as unknown as typeof OPERATOR_TICKET_SCHEMA,
  };
  delete (forgedSchemaBody as Record<string, unknown>).digest;
  const forgedSchemaTicket: OperatorTicket = {
    ...forgedSchemaBody,
    digest: digestOf(forgedSchemaBody),
  };
  const schemaCheck = verifyOperatorTicketIntegrity(forgedSchemaTicket);
  assert.equal(schemaCheck.valid, false);
  assert.ok(schemaCheck.errors.some(e => e.includes('schema mismatch')));

  // 2. Stripped empty trace: [] (even with recomputed digest) MUST fail verifyOperatorTicketIntegrity
  const strippedTraceBody = {
    ...ticket,
    trace: [],
  };
  delete (strippedTraceBody as Record<string, unknown>).digest;
  const strippedTraceTicket: OperatorTicket = {
    ...strippedTraceBody,
    digest: digestOf(strippedTraceBody),
  };
  const emptyTraceCheck = verifyOperatorTicketIntegrity(strippedTraceTicket);
  assert.equal(emptyTraceCheck.valid, false);
  assert.ok(emptyTraceCheck.errors.some(e => e.includes('ticket_issued')));

  // 3. Blank / whitespace pinDigest or pinnedDesignRevision in human submission MUST throw PIN_MISMATCH (never silently stripped)
  const template = createOperatorCollectionTemplate(ticket);
  for (const badPin of ['', '   ']) {
    assert.throws(
      () =>
        parseOperatorCollectionSubmission({
          ...template,
          pinDigest: badPin,
          measuredValue: 40.0,
        }),
      (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
      `blank pinDigest "${badPin}" must be refused with PIN_MISMATCH`,
    );
    assert.throws(
      () =>
        parseOperatorCollectionSubmission({
          ...template,
          pinnedDesignRevision: badPin,
          measuredValue: 40.0,
        }),
      (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
      `blank pinnedDesignRevision "${badPin}" must be refused with PIN_MISMATCH`,
    );
    assert.throws(
      () =>
        collectOperatorTicketResult(ticket, {
          collectedBy: { kind: 'human', id: 'op-1' },
          measuredValue: 40.0,
          pinDigest: badPin,
        }),
      (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
    );
  }

  // 4. Prototype-pollution metadata keys (__proto__, constructor, prototype) MUST be rejected
  const protoPayloads = [
    JSON.parse('{"__proto__":"polluted"}') as Record<string, string>,
    { constructor: 'polluted' },
    { prototype: 'polluted' },
  ];
  for (const metadata of protoPayloads) {
    assert.throws(
      () =>
        issueOperatorTicket({
          action: 'measure',
          doc,
          measurementPoint: 'mp_meta',
          instruction: 'Measure width.',
          expected: { value: 40, unit: 'mm', tolerance: 0.2 },
          metadata,
        }),
      (err: unknown) => err instanceof OperatorTicketError && err.code === OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      `metadata with forbidden key ${Object.getOwnPropertyNames(metadata).join(',')} must be refused`,
    );
  }
});
