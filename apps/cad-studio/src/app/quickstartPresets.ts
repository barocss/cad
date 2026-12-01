// First-60s Quickstart starter presets & startup preference storage (#929).
// Every parametric preset builds a real StudioDoc that evaluates cleanly through `@barocss/cad-model`
// and exposes top-level `doc.parameters` for instant FloatingParamSliders adjustment.
import type { Command } from '@barocss/cad-model/app/commands';
import { emptyDoc, prefixDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { StorageLike } from '../chat/runtimeConfig';

export const QUICKSTART_HIDDEN_STORAGE_KEY = 'studio.quickstart.hidden.v1';

export interface QuickstartParamBound {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly label?: string;
}

export const QUICKSTART_PARAM_BOUNDS: Readonly<Record<string, QuickstartParamBound>> = {
  width: { min: 46, max: 96, step: 1, label: 'Plate width' },
  thickness: { min: 3, max: 18, step: 0.5, label: 'Thickness' },
  pilot_radius: { min: 6, max: 14, step: 0.5, label: 'Pilot radius' },
  board_width: { min: 32, max: 140, step: 1, label: 'Board width' },
  board_depth: { min: 26, max: 120, step: 1, label: 'Board depth' },
  enclosure_height: { min: 10, max: 60, step: 1, label: 'Height' },
  wall_thickness: { min: 1, max: 5, step: 0.5, label: 'Wall thickness' },
};

/**
 * Parametric NEMA-17 stepper motor mounting plate:
 * - Plate footprint: [0, 0] to [width, 46] mm (default 56 × 46 mm)
 * - Plate thickness: `thickness` mm (default 6 mm)
 * - Central NEMA-17 pilot bore at [23, 23] with radius `pilot_radius` mm (default 11 mm = Ø22 mm)
 * - 4× M3 clearance mounting holes (Ø3.4 mm) on the exact 31 mm × 31 mm NEMA-17 pattern around [23, 23]
 */
export function createNema17BracketDoc(): StudioDoc {
  const base = emptyDoc();
  const doc: StudioDoc = {
    ...base,
    parameters: {
      width: 56,
      thickness: 6,
      pilot_radius: 11,
    },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 46] },
      { kind: 'extrude', sketch: 0, height: { parameter: 'thickness' } },
      { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [23, 23], radius: { parameter: 'pilot_radius' } },
      {
        kind: 'hole',
        parent: { node: 2, side: 'solid' },
        center: [7.5, 7.5],
        radius: 1.7,
        pattern: { count: 4, about: [23, 23] },
      },
    ],
  };
  return prefixDoc(doc, doc.nodes.length);
}

/**
 * Parametric Sensor Board Enclosure (Quick-Fit):
 * - Outer footprint: `board_width` × `board_depth` mm (default 68 × 48 mm)
 * - Outer height: `enclosure_height` mm (default 24 mm)
 * - Top-open hollow shell with `wall_thickness` mm walls & floor (default 2.5 mm)
 */
export function createSensorEnclosureDoc(): StudioDoc {
  const base = emptyDoc();
  const doc: StudioDoc = {
    ...base,
    parameters: {
      board_width: 68,
      board_depth: 48,
      enclosure_height: 24,
      wall_thickness: 2.5,
    },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'board_width' }, { parameter: 'board_depth' }] },
      { kind: 'extrude', sketch: 0, height: { parameter: 'enclosure_height' } },
      { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: { parameter: 'wall_thickness' }, open: ['n1.top'] },
    ],
  };
  return prefixDoc(doc, doc.nodes.length);
}

export type QuickstartCardKind = 'prompt-or-template' | 'template' | 'import' | 'sketch';

export interface QuickstartCardSpec {
  readonly id: 'nema17-bracket' | 'sensor-enclosure' | 'import-file' | 'blank-sketch';
  readonly title: string;
  readonly badge: string;
  readonly description: string;
  readonly icon: 'build' | 'view_in_ar' | 'folder_open' | 'draw';
  readonly kind: QuickstartCardKind;
  readonly fileName?: string;
  readonly aiPrompt?: string;
  readonly buildDoc?: () => StudioDoc;
}

export const QUICKSTART_CARDS: readonly QuickstartCardSpec[] = [
  {
    id: 'nema17-bracket',
    title: 'NEMA-17 Motor Bracket',
    badge: 'Parametric / AI',
    description: 'Ø22 mm pilot bore + 4× M3 31 mm pattern with live width, thickness, and pilot sliders.',
    icon: 'build',
    kind: 'prompt-or-template',
    fileName: 'NEMA-17 Motor Bracket',
    aiPrompt: 'Build a parametric NEMA-17 motor mounting bracket (56×46×6 mm plate with Ø22 mm central pilot bore and four Ø3.4 mm M3 holes on a 31 mm square pattern). Expose width, thickness, and pilot_radius parameters.',
    buildDoc: createNema17BracketDoc,
  },
  {
    id: 'sensor-enclosure',
    title: 'Sensor Board Enclosure',
    badge: 'Quick-Fit',
    description: 'Hollow electronics housing with live board_width, board_depth, and wall_thickness sliders.',
    icon: 'view_in_ar',
    kind: 'template',
    fileName: 'Sensor Board Enclosure',
    buildDoc: createSensorEnclosureDoc,
  },
  {
    id: 'import-file',
    title: 'Import .step / .bcad / Photo',
    badge: 'Bring Your Own',
    description: 'Open an existing STEP, STL, or .bcad file — or drop a reference photo into AI Chat.',
    icon: 'folder_open',
    kind: 'import',
  },
  {
    id: 'blank-sketch',
    title: 'Blank Sketch',
    badge: 'Direct CAD',
    description: 'Start from an empty canvas and jump straight into 2D parametric Sketch mode.',
    icon: 'draw',
    kind: 'sketch',
  },
];

export const QUICKSTART_COMMAND: Command = {
  id: 'quickstart',
  label: 'Quickstart guide',
  icon: 'lightbulb',
  group: 'inspect',
  keywords: 'quickstart start template onboarding bracket enclosure ai prompt welcome',
  hint: 'Open the First-60s Quickstart overlay with parametric templates, AI prompt bar, import, and blank sketch',
  available: () => ({ ok: true }),
};

function defaultLocalStorage(): StorageLike | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

export function isQuickstartDismissedOnStartup(storage?: StorageLike | null): boolean {
  const store = storage === undefined ? defaultLocalStorage() : storage;
  try { return store?.getItem(QUICKSTART_HIDDEN_STORAGE_KEY) === '1'; } catch { return false; }
}

export function setQuickstartDismissedOnStartup(hidden: boolean, storage?: StorageLike | null): void {
  const store = storage === undefined ? defaultLocalStorage() : storage;
  try {
    if (hidden) store?.setItem(QUICKSTART_HIDDEN_STORAGE_KEY, '1');
    else store?.removeItem(QUICKSTART_HIDDEN_STORAGE_KEY);
  } catch {
    // Ignore blocked storage.
  }
}
