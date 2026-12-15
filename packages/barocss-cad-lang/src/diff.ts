// Semantic parameter/feature diff and unified Code-CAD text diff between two StudioDoc revisions.
import { featureId, type StudioDoc } from '@barocss/cad-model/doc';
import { studioDocToCodeCad } from './emitter.js';

export interface CodeCadDiffReport {
  readonly identical: boolean;
  readonly addedParameters: readonly string[];
  readonly removedParameters: readonly string[];
  readonly changedParameters: readonly { readonly name: string; readonly before: number; readonly after: number }[];
  readonly addedNodes: readonly string[];
  readonly removedNodes: readonly string[];
  readonly changedNodes: readonly string[];
  readonly unifiedLines: readonly string[];
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter(k => obj[k] !== undefined)
    .sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** Compute both a semantic parameter/feature diff and a readable unified Code-CAD text diff. */
export function diffCodeCadDocs(docA: StudioDoc, docB: StudioDoc): CodeCadDiffReport {
  const codeA = studioDocToCodeCad(docA, { includeHeader: false }).trimEnd().split('\n');
  const codeB = studioDocToCodeCad(docB, { includeHeader: false }).trimEnd().split('\n');

  const addedParameters: string[] = [];
  const removedParameters: string[] = [];
  const changedParameters: { readonly name: string; readonly before: number; readonly after: number }[] = [];

  for (const k of Object.keys(docB.parameters)) {
    if (!Object.hasOwn(docA.parameters, k)) addedParameters.push(k);
    else if (Math.abs(docA.parameters[k] - docB.parameters[k]) > 1e-12) {
      changedParameters.push({ name: k, before: docA.parameters[k], after: docB.parameters[k] });
    }
  }
  for (const k of Object.keys(docA.parameters)) {
    if (!Object.hasOwn(docB.parameters, k)) removedParameters.push(k);
  }

  const mapA = new Map(docA.nodes.map((n, i) => [featureId(docA.nodes, i), canonicalJson(n)]));
  const mapB = new Map(docB.nodes.map((n, i) => [featureId(docB.nodes, i), canonicalJson(n)]));
  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const changedNodes: string[] = [];

  for (const [id, json] of mapB) {
    if (!mapA.has(id)) addedNodes.push(id);
    else if (mapA.get(id) !== json) changedNodes.push(id);
  }
  for (const id of mapA.keys()) {
    if (!mapB.has(id)) removedNodes.push(id);
  }

  // Exact LCS line diff for concise unified output
  const m = codeA.length;
  const n = codeB.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = codeA[i] === codeB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const unifiedLines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && codeA[i] === codeB[j]) {
      unifiedLines.push(`  ${codeA[i]}`);
      i++;
      j++;
    } else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
      unifiedLines.push(`+ ${codeB[j++]}`);
    } else {
      unifiedLines.push(`- ${codeA[i++]}`);
    }
  }

  const identical =
    addedParameters.length === 0
    && removedParameters.length === 0
    && changedParameters.length === 0
    && addedNodes.length === 0
    && removedNodes.length === 0
    && changedNodes.length === 0
    && canonicalJson(docA.outputs) === canonicalJson(docB.outputs);

  return {
    identical,
    addedParameters,
    removedParameters,
    changedParameters,
    addedNodes,
    removedNodes,
    changedNodes,
    unifiedLines,
  };
}
