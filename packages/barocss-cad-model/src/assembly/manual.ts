/**
 * Assembly Instruction Manual Exporter (`@barocss/cad-model/assembly/manual`).
 *
 * Converts `doc.assemblySteps` (from `assembly/steps.ts`) and placed occurrences into:
 * - Structured `AssemblyManualData` with per-step Delta BOM, full aggregated BOM, and completeness report.
 * - Print-ready standalone HTML (`@page` + one page per step + cover/BOM/report page).
 *
 * Reuses `assembly/steps.ts` reporting rules directly:
 * - Unassigned parts (not introduced in any step) are explicitly listed in the report.
 * - Missing/deleted part references are kept and reported, never silently dropped.
 * - Read-only: never mutates `StudioDoc`.
 */
import type { AssemblyStep, StudioDoc } from '../doc/types';
import {
  assemblyStepProblems,
  resolveOccurrence,
  stepsOf,
  stepStateOf,
  type AssemblyStepProblem,
} from './steps';

export interface AssemblyManualOptions {
  readonly title?: string;
  readonly subtitle?: string;
  readonly generatedAt?: string;
}

export interface ManualPartLine {
  readonly key: string;
  readonly name: string;
  readonly qty: number;
  readonly occurrenceIds: readonly string[];
  readonly unresolved: boolean;
}

export interface ManualTotalBomLine {
  readonly key: string;
  readonly name: string;
  readonly qty: number;
  readonly occurrenceIds: readonly string[];
  readonly stepNumbers: readonly number[];
}

export interface AssemblyManualStep {
  readonly number: number;
  readonly id: string;
  readonly name: string;
  readonly note?: string;
  readonly explode: number;
  readonly view?: AssemblyStep['view'];
  readonly deltaParts: readonly ManualPartLine[];
  readonly installedIds: readonly string[];
  readonly activeIds: readonly string[];
  readonly waitingIds: readonly string[];
  readonly unresolvedIds: readonly string[];
  readonly problems: readonly AssemblyStepProblem[];
}

export interface AssemblyManualSummary {
  readonly stepCount: number;
  readonly totalUnits: number;
  readonly totalBomLines: number;
  readonly assignedCount: number;
  readonly unassignedCount: number;
  readonly missingCount: number;
  readonly problemCount: number;
}

export interface AssemblyManualData {
  readonly title: string;
  readonly subtitle?: string;
  readonly generatedAt?: string;
  readonly steps: readonly AssemblyManualStep[];
  readonly totalBom: readonly ManualTotalBomLine[];
  readonly unassignedParts: readonly ManualPartLine[];
  readonly missingReferences: readonly { readonly stepId: string; readonly stepNumber: number; readonly partId: string }[];
  readonly problems: readonly AssemblyStepProblem[];
  readonly summary: AssemblyManualSummary;
}

export interface AssemblyManualExportResult {
  readonly manual: AssemblyManualData;
  readonly html: string;
}

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const occurrenceDisplayName = (doc: Pick<StudioDoc, 'instances'>, id: string): string => {
  const resolved = resolveOccurrence(doc, id);
  if (!resolved) return id;
  return resolved.chain.map((inst) => inst.name || inst.id).join(' › ');
};

const groupParts = (
  doc: Pick<StudioDoc, 'instances'>,
  ids: readonly string[],
  unresolvedSet: ReadonlySet<string>,
): ManualPartLine[] => {
  const buckets = new Map<string, { name: string; ids: string[]; unresolved: boolean }>();
  for (const id of ids) {
    const unresolved = unresolvedSet.has(id);
    const name = unresolved ? id : occurrenceDisplayName(doc, id);
    const key = `${unresolved ? 'missing:' : 'ok:'}${name}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.ids.push(id);
    } else {
      buckets.set(key, { name, ids: [id], unresolved });
    }
  }
  return [...buckets.entries()].map(([key, bucket]) => ({
    key,
    name: bucket.name,
    qty: bucket.ids.length,
    occurrenceIds: bucket.ids,
    unresolved: bucket.unresolved,
  }));
};

const formatVec3 = (v: readonly [number, number, number]): string =>
  `[${v[0].toFixed(1)}, ${v[1].toFixed(1)}, ${v[2].toFixed(1)}]`;

/**
 * Builds structured assembly manual data from a `StudioDoc` with `assemblySteps`.
 * Pure and read-only.
 */
export function buildAssemblyManual(
  doc: Pick<StudioDoc, 'instances' | 'assemblySteps'>,
  options: AssemblyManualOptions = {},
): AssemblyManualData {
  const rawSteps = stepsOf(doc);
  const allProblems = assemblyStepProblems(doc);
  const title = options.title?.trim() || 'Assembly Instructions';
  const subtitle = options.subtitle?.trim();
  const generatedAt = options.generatedAt?.trim();

  const manualSteps: AssemblyManualStep[] = [];
  const missingReferences: { stepId: string; stepNumber: number; partId: string }[] = [];
  const stepByOccurrence = new Map<string, number>();

  for (let i = 0; i < rawSteps.length; i++) {
    const state = stepStateOf(doc, i);
    const step = state.step;
    const stepNumber = i + 1;
    const unresolvedInStep = step.add.filter((id) => !resolveOccurrence(doc, id));
    const unresolvedSet = new Set(unresolvedInStep);

    for (const id of step.add) {
      if (unresolvedSet.has(id)) {
        missingReferences.push({ stepId: step.id, stepNumber, partId: id });
      } else {
        stepByOccurrence.set(id, stepNumber);
      }
    }

    const deltaParts = groupParts(doc, step.add, unresolvedSet);
    const stepProblems = allProblems.filter((p) => p.step === step.id);

    manualSteps.push({
      number: stepNumber,
      id: step.id,
      name: step.name,
      ...(step.note !== undefined ? { note: step.note } : {}),
      explode: step.explode ?? 0,
      ...(step.view !== undefined ? { view: step.view } : {}),
      deltaParts,
      installedIds: [...state.installed],
      activeIds: [...state.active],
      waitingIds: [...state.waiting],
      unresolvedIds: unresolvedInStep,
      problems: stepProblems,
    });
  }

  // Compute full BOM across placed units (using last step state when steps exist, else top-level instances)
  let assignedUnits: string[] = [];
  let unassignedIds: string[] = [];
  if (rawSteps.length > 0) {
    const lastState = stepStateOf(doc, rawSteps.length - 1);
    unassignedIds = [...lastState.unassigned];
    const shownSet = new Set([...lastState.installed, ...lastState.active]);
    assignedUnits = [...shownSet].filter((id) => !unassignedIds.includes(id));
  } else {
    unassignedIds = (doc.instances ?? []).map((inst) => inst.id);
  }

  const allPlacedIds = [...assignedUnits, ...unassignedIds];
  const bomBuckets = new Map<string, { name: string; ids: string[]; steps: Set<number> }>();
  for (const id of allPlacedIds) {
    const name = occurrenceDisplayName(doc, id);
    const stepNum = stepByOccurrence.get(id);
    const existing = bomBuckets.get(name);
    if (existing) {
      existing.ids.push(id);
      if (stepNum !== undefined) existing.steps.add(stepNum);
    } else {
      const steps = new Set<number>();
      if (stepNum !== undefined) steps.add(stepNum);
      bomBuckets.set(name, { name, ids: [id], steps });
    }
  }

  const totalBom: ManualTotalBomLine[] = [...bomBuckets.entries()].map(([name, bucket]) => ({
    key: name,
    name,
    qty: bucket.ids.length,
    occurrenceIds: bucket.ids,
    stepNumbers: [...bucket.steps].sort((a, b) => a - b),
  }));

  const unassignedParts = groupParts(doc, unassignedIds, new Set());

  return {
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(generatedAt ? { generatedAt } : {}),
    steps: manualSteps,
    totalBom,
    unassignedParts,
    missingReferences,
    problems: allProblems,
    summary: {
      stepCount: manualSteps.length,
      totalUnits: allPlacedIds.length,
      totalBomLines: totalBom.length,
      assignedCount: assignedUnits.length,
      unassignedCount: unassignedIds.length,
      missingCount: missingReferences.length,
      problemCount: allProblems.length,
    },
  };
}

const renderProgressSvg = (installed: number, active: number, waiting: number): string => {
  const total = Math.max(1, installed + active + waiting);
  const width = 420;
  const instW = Math.round((installed / total) * width);
  const actW = Math.round((active / total) * width);
  const waitW = Math.max(0, width - instW - actW);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 28" width="${width}" height="28" role="img" aria-label="Assembly progress">
  <rect x="0" y="6" width="${instW}" height="16" fill="#475569" rx="2"/>
  <rect x="${instW}" y="6" width="${actW}" height="16" fill="#2563eb" rx="2"/>
  <rect x="${instW + actW}" y="6" width="${waitW}" height="16" fill="#e2e8f0" rx="2"/>
</svg>`;
};

/**
 * Renders an `AssemblyManualData` object into a print-ready standalone HTML document.
 * Each assembly step renders as its own page (`data-step-page`).
 */
export function exportAssemblyManualHtml(manual: AssemblyManualData): string {
  const coverBomRows = manual.totalBom.length
    ? manual.totalBom
      .map(
        (line) =>
          `<tr><td>${escapeHtml(line.name)}</td><td class="num">${line.qty}</td><td>${escapeHtml(line.occurrenceIds.join(', '))}</td><td>${line.stepNumbers.length ? line.stepNumbers.join(', ') : 'Unassigned'}</td></tr>`,
      )
      .join('\n')
    : '<tr><td colspan="4" class="muted">No placed parts found.</td></tr>';

  const reportItems: string[] = [];
  if (manual.unassignedParts.length > 0) {
    reportItems.push(
      `<li><strong>Unassigned parts (${manual.summary.unassignedCount}):</strong> ${escapeHtml(manual.unassignedParts.flatMap((p) => p.occurrenceIds).join(', '))}</li>`,
    );
  }
  if (manual.missingReferences.length > 0) {
    const desc = manual.missingReferences
      .map((m) => `Step ${m.stepNumber} (${m.stepId}): ${m.partId}`)
      .join('; ');
    reportItems.push(
      `<li><strong>Missing part references (${manual.summary.missingCount}):</strong> ${escapeHtml(desc)}</li>`,
    );
  }
  for (const problem of manual.problems) {
    reportItems.push(
      `<li><strong>${escapeHtml(problem.kind)}:</strong> ${escapeHtml(problem.message)}</li>`,
    );
  }

  const reportSection = reportItems.length
    ? `<section class="report warn">
      <h2>Completeness Report</h2>
      <ul>${reportItems.join('\n')}</ul>
    </section>`
    : `<section class="report ok">
      <h2>Completeness Report</h2>
      <p>All placed parts are assigned to a step with zero missing references.</p>
    </section>`;

  const stepPages = manual.steps
    .map((step) => {
      const partRows = step.deltaParts.length
        ? step.deltaParts
          .map(
            (part) =>
              `<tr class="${part.unresolved ? 'missing' : ''}"><td>${escapeHtml(part.name)}${part.unresolved ? ' <span class="badge-warn">missing</span>' : ''}</td><td class="num">${part.qty}</td><td>${escapeHtml(part.occurrenceIds.join(', '))}</td></tr>`,
          )
          .join('\n')
        : '<tr><td colspan="3" class="muted">No parts introduced in this step.</td></tr>';

      const cameraMeta = step.view
        ? `<div class="meta-item"><span>Camera</span> eye ${escapeHtml(formatVec3(step.view.eye))} → target ${escapeHtml(formatVec3(step.view.target))}</div>`
        : '';

      const stepProblemsHtml = step.problems.length
        ? `<div class="step-warn"><strong>Step notes:</strong> ${escapeHtml(step.problems.map((p) => p.message).join(' | '))}</div>`
        : '';

      return `<article class="page step-page" data-step-page="${step.number}" data-step-id="${escapeHtml(step.id)}">
    <header class="step-header">
      <div class="step-badge">Step ${step.number} / ${manual.summary.stepCount}</div>
      <h1>${escapeHtml(step.name)}</h1>
      ${step.note ? `<p class="step-note">${escapeHtml(step.note)}</p>` : ''}
    </header>
    <div class="meta-bar">
      <div class="meta-item"><span>Explode scale</span> ${step.explode}</div>
      <div class="meta-item"><span>Installed</span> ${step.installedIds.length}</div>
      <div class="meta-item"><span>Active (this step)</span> ${step.activeIds.length}</div>
      <div class="meta-item"><span>Remaining</span> ${step.waitingIds.length}</div>
      ${cameraMeta}
    </div>
    <div class="progress-wrap">${renderProgressSvg(step.installedIds.length, step.activeIds.length, step.waitingIds.length)}</div>
    <section>
      <h2>Parts Added in Step ${step.number} (Delta BOM)</h2>
      <table>
        <thead><tr><th>Part</th><th class="num">Qty</th><th>Occurrence IDs</th></tr></thead>
        <tbody>${partRows}</tbody>
      </table>
    </section>
    ${stepProblemsHtml}
  </article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${escapeHtml(manual.title)}</title>
  <style>
    @page { size: A4 landscape; margin: 14mm; }
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 16px; line-height: 1.45; }
    .page { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 6px; padding: 24px; margin: 0 auto 20px; max-width: 980px; page-break-after: always; break-after: page; }
    .page:last-child { page-break-after: auto; break-after: auto; }
    h1 { margin: 4px 0 8px; font-size: 24px; }
    h2 { margin: 18px 0 8px; font-size: 16px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .subtitle, .step-note, .muted { color: #475569; margin: 4px 0; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 16px 0; }
    .kpi { border: 1px solid #e2e8f0; border-radius: 4px; padding: 10px 12px; background: #f8fafc; }
    .kpi .label { font-size: 11px; text-transform: uppercase; color: #64748b; }
    .kpi .value { font-size: 20px; font-weight: 700; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
    th { background: #f1f5f9; font-weight: 600; }
    td.num, th.num { text-align: right; width: 64px; }
    tr.missing { background: #fef2f2; }
    .badge-warn { font-size: 11px; padding: 1px 6px; border-radius: 10px; background: #fee2e2; color: #991b1b; }
    .step-badge { display: inline-block; font-size: 12px; font-weight: 700; color: #1d4ed8; background: #dbeafe; padding: 2px 8px; border-radius: 4px; }
    .meta-bar { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0 8px; font-size: 12px; color: #334155; }
    .meta-item span { font-weight: 600; color: #0f172a; margin-right: 4px; }
    .progress-wrap { margin: 8px 0 12px; }
    .report { margin-top: 16px; padding: 12px 14px; border-radius: 4px; font-size: 13px; }
    .report.warn, .step-warn { background: #fffbeb; border: 1px solid #fcd34d; color: #78350f; }
    .report.ok { background: #f0fdf4; border: 1px solid #86efac; color: #14532d; }
    .step-warn { margin-top: 12px; padding: 8px 10px; border-radius: 4px; font-size: 12px; }
    @media print { body { background: #ffffff; padding: 0; } .page { border: none; border-radius: 0; margin: 0; padding: 0; max-width: none; } }
  </style>
</head>
<body>
  <article class="page cover-page" data-cover-page="true">
    <header>
      <h1>${escapeHtml(manual.title)}</h1>
      ${manual.subtitle ? `<p class="subtitle">${escapeHtml(manual.subtitle)}</p>` : ''}
      ${manual.generatedAt ? `<p class="subtitle">Generated: ${escapeHtml(manual.generatedAt)}</p>` : ''}
    </header>
    <div class="kpi-grid">
      <div class="kpi"><div class="label">Steps</div><div class="value">${manual.summary.stepCount}</div></div>
      <div class="kpi"><div class="label">Placed Units</div><div class="value">${manual.summary.totalUnits}</div></div>
      <div class="kpi"><div class="label">Unassigned</div><div class="value">${manual.summary.unassignedCount}</div></div>
      <div class="kpi"><div class="label">Missing Refs</div><div class="value">${manual.summary.missingCount}</div></div>
    </div>
    <section>
      <h2>Complete Bill of Materials (BOM)</h2>
      <table>
        <thead><tr><th>Part</th><th class="num">Qty</th><th>Occurrence IDs</th><th>Step(s)</th></tr></thead>
        <tbody>${coverBomRows}</tbody>
      </table>
    </section>
    ${reportSection}
  </article>
  ${stepPages}
</body>
</html>`;
}

/**
 * Convenience wrapper returning both structured `manual` data and print-ready `html`.
 */
export function generateAssemblyManualHtml(
  doc: Pick<StudioDoc, 'instances' | 'assemblySteps'>,
  options: AssemblyManualOptions = {},
): AssemblyManualExportResult {
  const manual = buildAssemblyManual(doc, options);
  const html = exportAssemblyManualHtml(manual);
  return { manual, html };
}
