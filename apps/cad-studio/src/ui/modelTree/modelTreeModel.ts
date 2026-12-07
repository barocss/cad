import type { AssemblyCut, PartInstance } from '@barocss/cad-model/doc';
import { hasNestedParts, nestedRows, type NestedRow } from '../../assembly/nestedSelection';

/**
 * The Studio Model tree as ONE flat list (#model-tree-unified-virtual-tree).
 *
 * Every row the left panel shows — section headers, bodies and their expanded feature steps, construction planes,
 * sketches, skeletons, placed parts with their open nested occurrences and bearings, cuts, direct geometry, section
 * views and reference canvases — is produced here, in display order, by a pure function of the document read-outs and
 * the expansion state. The panel renders this list through a single virtualizer, so 10,000+ bodies cost a bounded
 * number of DOM rows, and "Show selection in Tree" can find any row by key even when it is not mounted.
 *
 * Keys are stable and namespaced; `body:<bodyKey>` and `instance:<path>` match the reveal keys of
 * app/bodyBrowserReveal.ts so a reveal request resolves straight to a row index.
 */

/** Estimated heights (px) by row kind before measurement; the panel replaces them with measured heights once mounted. */
export const MODEL_TREE_ROW_PX = 26;
export const MODEL_TREE_HEAD_PX = 22;
export const MODEL_TREE_HEAD_ACTION_PX = 32;

export type ModelTreeSection = 'bodies' | 'planes' | 'sketches' | 'skeletons' | 'instances' | 'cuts' | 'direct' | 'sections' | 'canvases';

export type ModelTreeRowData =
  | { kind: 'head'; section: ModelTreeSection; count: number }
  | { kind: 'body-group'; group: string; bodyIndices: number[] }
  | { kind: 'body'; bodyIndex: number; bodyKey: string }
  | { kind: 'body-step'; bodyIndex: number; bodyKey: string; node: number }
  | { kind: 'plane'; node: number }
  | { kind: 'sketch'; node: number }
  | { kind: 'skeleton'; itemIndex: number }
  | { kind: 'instance'; instIndex: number; path: string }
  | { kind: 'instance-nested'; instIndex: number; path: string; nested: NestedRow }
  | { kind: 'instance-bearing'; instIndex: number; path: string; node: number }
  | { kind: 'cut'; cutIndex: number; id: string }
  | { kind: 'direct'; objectIndex: number; id: string }
  | { kind: 'section-add' }
  | { kind: 'section-view'; viewIndex: number; id: string }
  | { kind: 'canvas'; canvasIndex: number; id: string };

export type ModelTreeRowKind = ModelTreeRowData['kind'];

export interface ModelTreeRow {
  readonly key: string;
  /** aria-level: 1 for section headers, 2 for their items, deeper for nested occurrences and steps. */
  readonly level: number;
  readonly parentKey: string | null;
  /** Estimated height in px (the panel may override with the measured height). */
  readonly height: number;
  /** True / false when the row can expand; undefined when the row is a leaf or the renderer decides (bodies). */
  readonly expandable?: boolean;
  readonly expanded?: boolean;
  /** aria-posinset / aria-setsize among rows with the same parent (1-based). */
  posInSet: number;
  setSize: number;
  readonly data: ModelTreeRowData;
}

export interface ModelTreeInput {
  bodies: readonly { key: string }[];
  /** Bodies are current; a stale list shows no feature steps. */
  fresh: boolean;
  expandedBodies: ReadonlySet<string>;
  /** A body's feature steps (only called for expanded bodies). */
  bodySteps(bodyIndex: number): readonly number[];
  /** Optional collapsible folder/group name for each body (BodyLook.group). */
  bodyGroupOf?(bodyIndex: number): string | undefined;
  /** Body group names currently collapsed in the tree. */
  collapsedBodyGroups?: ReadonlySet<string>;
  planes: readonly number[];
  sketches: readonly number[];
  skeletons: readonly { key: string }[];
  instances: readonly PartInstance[];
  openPaths: ReadonlySet<string>;
  /** The only selected top-level part: its bearings are listed under it. */
  singleSelectedInstance: string | null;
  cuts: readonly AssemblyCut[];
  direct: readonly { id: string }[];
  /** Section views (undefined: no section-view controller, no section). */
  sectionViews?: { views: readonly { id: string }[]; adding: boolean };
  canvases?: readonly { id: string }[];
  /** Standalone section lists (one section rendered on its own) have no header rows; their items start at level 1. */
  omitHeads?: boolean;
}

const NO_STEPS: readonly number[] = [];

/** Flatten the model tree to display rows. Pure; O(rows). */
export function flattenModelTree(input: ModelTreeInput): ModelTreeRow[] {
  const rows: ModelTreeRow[] = [];
  const omit = !!input.omitHeads;
  const push = (key: string, level: number, parentKey: string | null, height: number, data: ModelTreeRowData, expandable?: boolean, expanded?: boolean) => {
    if (omit) {
      level -= 1;
      if (parentKey?.startsWith('head:')) parentKey = null;
    }
    rows.push({ key, level, parentKey, height, data, expandable, expanded, posInSet: 0, setSize: 0 });
  };
  const head = (section: ModelTreeSection, count: number, height = MODEL_TREE_HEAD_PX) => {
    const key = `head:${section}`;
    if (omit) return key;
    // Section headers are fixed groups: always expanded, never collapsed by the keyboard.
    push(key, 1, null, height, { kind: 'head', section, count }, undefined, true);
    return key;
  };

  const { bodies } = input;
  if (bodies.length) {
    const parent = head('bodies', bodies.length);
    const pushBody = (i: number, level: number, parentKey: string) => {
      const bodyKey = bodies[i].key, key = `body:${bodyKey}`;
      const open = input.fresh && input.expandedBodies.has(bodyKey);
      const steps = open ? input.bodySteps(i) : NO_STEPS;
      push(key, level, parentKey, MODEL_TREE_ROW_PX, { kind: 'body', bodyIndex: i, bodyKey }, open ? steps.length > 0 : undefined, open);
      for (const node of steps) push(`step:${bodyKey}:${node}`, level + 1, key, MODEL_TREE_ROW_PX, { kind: 'body-step', bodyIndex: i, bodyKey, node });
    };
    const grouped = new Map<string, number[]>();
    const ungrouped: number[] = [];
    if (input.bodyGroupOf) {
      for (let i = 0; i < bodies.length; i++) {
        const g = input.bodyGroupOf(i)?.trim();
        if (g) {
          let list = grouped.get(g);
          if (!list) { list = []; grouped.set(g, list); }
          list.push(i);
        } else {
          ungrouped.push(i);
        }
      }
    }
    if (grouped.size > 0) {
      for (const [group, indices] of grouped) {
        const gKey = `group:${group}`;
        const expanded = !(input.collapsedBodyGroups?.has(group));
        push(gKey, 2, parent, MODEL_TREE_ROW_PX, { kind: 'body-group', group, bodyIndices: indices }, true, expanded);
        if (expanded) {
          for (const i of indices) pushBody(i, 3, gKey);
        }
      }
      for (const i of ungrouped) pushBody(i, 2, parent);
    } else {
      for (let i = 0; i < bodies.length; i++) pushBody(i, 2, parent);
    }
  }
  if (input.planes.length) {
    const parent = head('planes', input.planes.length);
    for (const node of input.planes) push(`plane:${node}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'plane', node });
  }
  if (input.sketches.length) {
    const parent = head('sketches', input.sketches.length);
    for (const node of input.sketches) push(`sketch:${node}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'sketch', node });
  }
  if (input.skeletons.length) {
    const parent = head('skeletons', input.skeletons.length);
    input.skeletons.forEach((item, itemIndex) => push(`skeleton:${item.key}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'skeleton', itemIndex }));
  }
  const { instances, openPaths } = input;
  if (instances.length) {
    const parent = head('instances', instances.length);
    for (let instIndex = 0; instIndex < instances.length; instIndex++) {
      const inst = instances[instIndex], path = inst.id, key = `instance:${path}`;
      const expandable = hasNestedParts(inst), open = expandable && openPaths.has(path);
      const bearings = input.singleSelectedInstance === path ? inst.doc.nodes : null;
      push(key, 2, parent, MODEL_TREE_ROW_PX, { kind: 'instance', instIndex, path }, expandable || undefined, expandable ? open : undefined);
      if (open) {
        for (const nested of nestedRows(inst, openPaths)) {
          const cut = nested.path.lastIndexOf('/');
          push(`instance:${nested.path}`, 2 + nested.depth, `instance:${nested.path.slice(0, cut)}`, MODEL_TREE_ROW_PX,
            { kind: 'instance-nested', instIndex, path: nested.path, nested }, nested.expandable || undefined, nested.expandable ? nested.open : undefined);
        }
      }
      if (bearings) bearings.forEach((node, index) => {
        if (node.kind === 'bearing') push(`bearing:${path}:${index}`, 3, key, MODEL_TREE_ROW_PX, { kind: 'instance-bearing', instIndex, path, node: index });
      });
    }
  }
  if (input.cuts.length) {
    const parent = head('cuts', input.cuts.length);
    input.cuts.forEach((cut, cutIndex) => push(`cut:${cut.id}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'cut', cutIndex, id: cut.id }));
  }
  if (input.direct.length) {
    const parent = head('direct', input.direct.length);
    input.direct.forEach((object, objectIndex) => push(`direct:${object.id}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'direct', objectIndex, id: object.id }));
  }
  if (input.sectionViews) {
    const parent = head('sections', input.sectionViews.views.length, MODEL_TREE_HEAD_ACTION_PX);
    if (input.sectionViews.adding) push('section-add', 2, parent, MODEL_TREE_ROW_PX, { kind: 'section-add' });
    input.sectionViews.views.forEach((view, viewIndex) => push(`section:${view.id}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'section-view', viewIndex, id: view.id }));
  }
  if (input.canvases) {
    const parent = head('canvases', input.canvases.length, MODEL_TREE_HEAD_ACTION_PX);
    input.canvases.forEach((canvas, canvasIndex) => push(`canvas:${canvas.id}`, 2, parent, MODEL_TREE_ROW_PX, { kind: 'canvas', canvasIndex, id: canvas.id }));
  }
  assignSetPositions(rows);
  return rows;
}

/** aria-posinset / aria-setsize per parent, in one pass plus one fix-up pass. */
function assignSetPositions(rows: ModelTreeRow[]): void {
  const counts = new Map<string | null, number>();
  for (const row of rows) {
    const n = (counts.get(row.parentKey) ?? 0) + 1;
    counts.set(row.parentKey, n);
    row.posInSet = n;
  }
  for (const row of rows) row.setSize = counts.get(row.parentKey) ?? 1;
}

/** Index of a row by key (Map built once per row list). */
export function modelTreeIndex(rows: readonly ModelTreeRow[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) index.set(rows[i].key, i);
  return index;
}

/** The row a Left key goes to: the parent. */
export function parentRowIndex(rows: readonly ModelTreeRow[], index: number, keys: ReadonlyMap<string, number>): number {
  const parent = rows[index]?.parentKey;
  return parent === null || parent === undefined ? -1 : keys.get(parent) ?? -1;
}
