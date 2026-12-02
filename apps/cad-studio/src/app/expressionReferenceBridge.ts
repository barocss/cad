import type { DimensionUnitKind } from '@barocss/cad-model/engine';

export interface StagedDimensionPromotion {
  sourceId: string;
  symbol: string;
  value: number;
  unitKind: DimensionUnitKind;
  /** Descriptor passed back to the surface commit handler to bind the promoted source dimension atomically. */
  payload?: unknown;
}

export interface DimensionReferenceSource {
  sourceId: string;
  /** Bound single parameter name (e.g. "boxW"), or null if unbound driving dim that needs an auto-symbol like `d1`. */
  symbol: string | null;
  value: number;
  unitKind: DimensionUnitKind | 'neutral';
  /** Direct or transitive parameter dependencies of this source dimension (used for cycle prevention on click). */
  dependsOnParameters?: readonly string[];
  /** Optional descriptor stored on `StagedDimensionPromotion.payload` when auto-promoting an unbound dim. */
  payload?: unknown;
}

export interface ActiveExpressionEditor {
  editorId: string;
  editingSourceId: string | null;
  targetParameterName: string | null;
  targetUnitKind: DimensionUnitKind;
  getInput: () => HTMLInputElement | null;
  /** Already-known cycle parameters (e.g. upstream deps in `parameterExpressions`). */
  isCycleDependency?: (candidateSymbol: string, sourceDeps?: readonly string[]) => string | null;
  /** Allocate the next free auto-symbol (e.g. `d1`), or reuse if `sourceId` was already staged in this session. */
  resolveOrAllocateSymbol: (source: DimensionReferenceSource) => string | null;
  insertReference: (token: string, promotion?: StagedDimensionPromotion) => void;
  reportError: (message: string) => void;
}

let activeEditor: ActiveExpressionEditor | null = null;
const bridgeListeners = new Set<() => void>();

function notifyBridgeListeners(): void {
  for (const listener of bridgeListeners) listener();
}

/** Subscribe to changes in which dimension/expression input is actively accepting Click-to-Reference tokens. */
export function subscribeActiveExpressionEditor(listener: () => void): () => void {
  bridgeListeners.add(listener);
  return () => {
    bridgeListeners.delete(listener);
  };
}

/** Snapshot string representing the active Click-to-Reference editor ID (or null). */
export function getActiveExpressionEditorId(): string | null {
  if (!activeEditor) return null;
  const input = activeEditor.getInput();
  if (!input || !input.isConnected) return null;
  return activeEditor.editorId;
}

/** Register the currently focused dimension or expression input for Click-to-Reference capture. */
export function registerActiveExpressionEditor(editor: ActiveExpressionEditor): () => void {
  activeEditor = editor;
  notifyBridgeListeners();
  return () => {
    if (activeEditor?.editorId === editor.editorId) {
      activeEditor = null;
      notifyBridgeListeners();
    }
  };
}

/** Whether any dimension or expression input is currently accepting Click-to-Reference tokens. */
export function hasActiveExpressionEditor(excludeSourceId?: string | null): boolean {
  if (!activeEditor) return false;
  if (excludeSourceId && activeEditor.editingSourceId === excludeSourceId) return false;
  const input = activeEditor.getInput();
  if (!input || !input.isConnected) return false;
  return true;
}

/** Compute next text and caret position when inserting a reference token at the active selection. */
export function spliceTokenAtSelection(
  currentText: string,
  selectionStart: number | null,
  selectionEnd: number | null,
  token: string,
): { nextText: string; nextCaret: number } {
  const start = selectionStart === null ? currentText.length : Math.max(0, Math.min(currentText.length, selectionStart));
  const end = selectionEnd === null ? start : Math.max(start, Math.min(currentText.length, selectionEnd));
  const before = currentText.slice(0, start);
  const after = currentText.slice(end);
  const nextText = before + token + after;
  const nextCaret = start + token.length;
  return { nextText, nextCaret };
}

/** Focus and position caret right after inserting a token inside a controlled `<input>`. */
export function restoreInputCaret(input: HTMLInputElement | null, caret: number): void {
  if (!input || !input.isConnected) return;
  const apply = () => {
    if (!input.isConnected) return;
    if (typeof document !== 'undefined' && document.activeElement !== input) {
      input.focus?.();
    }
    try {
      input.setSelectionRange?.(caret, caret);
    } catch {
      // Ignore selection errors on numeric inputs transitioning to text.
    }
  };
  apply();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(apply);
  }
}

function checkReferenceUnitCompatible(
  sourceUnit: DimensionUnitKind | 'neutral',
  targetUnit: DimensionUnitKind,
): string | null {
  if (sourceUnit === 'neutral') return null;
  if (targetUnit === 'linear' && sourceUnit === 'angle') {
    return 'Incompatible unit: angle dimension cannot be referenced inside a linear dimension.';
  }
  if (targetUnit === 'angle' && sourceUnit === 'linear') {
    return 'Incompatible unit: linear dimension cannot be referenced inside an angle dimension.';
  }
  if (targetUnit === 'unitless' && (sourceUnit === 'linear' || sourceUnit === 'angle')) {
    return 'Incompatible unit: expected a unitless value or ratio.';
  }
  return null;
}

/**
 * Attempt to route a click on a visible dimension badge or parameter chip into the currently active
 * dimension/expression editor. Returns `true` if handled (whether inserted or rejected with an inline error),
 * or `false` if no expression editor is active (caller should proceed with normal click/open behavior).
 */
export function tryInsertDimensionReference(source: DimensionReferenceSource): boolean {
  const editor = activeEditor;
  if (!editor) return false;
  const input = editor.getInput();
  if (!input || !input.isConnected) {
    activeEditor = null;
    return false;
  }

  const fallbackCaret = input.selectionEnd ?? input.value?.length ?? 0;

  if (editor.editingSourceId && source.sourceId === editor.editingSourceId) {
    editor.reportError('Cannot reference a dimension inside its own expression.');
    restoreInputCaret(input, fallbackCaret);
    return true;
  }

  const unitProblem = checkReferenceUnitCompatible(source.unitKind, editor.targetUnitKind);
  if (unitProblem) {
    editor.reportError(unitProblem);
    restoreInputCaret(input, fallbackCaret);
    return true;
  }

  const deps = source.dependsOnParameters ?? (source.symbol ? [source.symbol] : []);
  if (editor.targetParameterName && deps.includes(editor.targetParameterName)) {
    editor.reportError(`Circular dependency: referencing that dimension would cycle through "${editor.targetParameterName}".`);
    restoreInputCaret(input, fallbackCaret);
    return true;
  }

  if (source.symbol && editor.isCycleDependency) {
    const cycleErr = editor.isCycleDependency(source.symbol, deps);
    if (cycleErr) {
      editor.reportError(cycleErr);
      restoreInputCaret(input, fallbackCaret);
      return true;
    }
  }

  if (source.symbol) {
    editor.insertReference(source.symbol);
    return true;
  }

  if (!Number.isFinite(source.value)) {
    editor.reportError('Selected dimension does not have a finite value to reference.');
    restoreInputCaret(input, fallbackCaret);
    return true;
  }

  const symbol = editor.resolveOrAllocateSymbol(source);
  if (!symbol) {
    editor.reportError('Could not assign a symbol for this dimension.');
    return true;
  }

  editor.insertReference(symbol, {
    sourceId: source.sourceId,
    symbol,
    value: source.value,
    unitKind: source.unitKind === 'neutral' ? 'unitless' : source.unitKind,
    ...(source.payload !== undefined ? { payload: source.payload } : {}),
  });
  return true;
}
