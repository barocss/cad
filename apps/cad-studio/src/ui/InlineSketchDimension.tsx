import { inlineDimensionLayout } from './inlineDimensionLayout';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { expressionParameterNames } from '@barocss/cad-model/engine';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { keepsDimensionDraft } from '../sketch/constraintInspection';
import {
  registerActiveExpressionEditor,
  restoreInputCaret,
  spliceTokenAtSelection,
  type StagedDimensionPromotion,
} from '../app/expressionReferenceBridge';
import {
  allocateNextDimensionSymbol,
  evaluateInlineFieldInput,
  wouldReferenceCreateCycle,
} from '../app/inlineDimensionHelper';
import type { ScreenBox } from './sketchConstraintMarkLayout';

type ArcMode = 'radius' | 'diameter';
export type DimensionAxis = 'a' | 'h' | 'v';

export interface InlineSketchDimensionConfirmMeta {
  assignment?: { name: string; value: number; expr: string | null; isUpdate: boolean };
  expr?: string | null;
  usedPromotions?: readonly StagedDimensionPromotion[];
}

interface Props {
  at: readonly [number, number];
  area: ScreenBox;
  value: number;
  label: string;
  driving: boolean;
  arc: boolean;
  sourceId?: string;
  doc?: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  extraParameters?: Readonly<Record<string, number>>;
  extraExpressions?: Readonly<Record<string, string>>;
  initialExpr?: string | null;
  boundParameter?: string | null;
  onConfirm(value: number, meta?: InlineSketchDimensionConfirmMeta): void;
  onClose(): void;
  onAxis?(axis: DimensionAxis): void;
  onTabNext?(direction: 1 | -1): void;
}

const PURE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function InlineSketchDimension({
  at,
  area,
  value,
  label,
  driving,
  arc,
  sourceId,
  doc,
  extraParameters,
  extraExpressions,
  initialExpr,
  boundParameter,
  onConfirm,
  onClose,
  onAxis,
  onTabNext,
}: Props) {
  const initialText = initialExpr && initialExpr.trim().length > 0 ? initialExpr : String(value);
  const initialTextRef = useRef(initialText);
  const tabbingRef = useRef(false);
  const [entry, setEntry] = useState<{ mode: ArcMode; text: string }>({ mode: 'radius', text: initialText });
  const [submittedError, setSubmittedError] = useState<string | null>(null);
  const [refError, setRefError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stagedPromotionsRef = useRef<Map<string, StagedDimensionPromotion>>(new Map());
  const textRef = useRef(entry.text);
  textRef.current = entry.text;

  const inputLabel = entry.mode === 'diameter' ? label.replace(/^Radius/, 'Diameter') : label;
  const { inputWidth, width, height, left, top } = inlineDimensionLayout(entry.text, arc, at, area);
  const allowZero = /^(Distance|Horizontal|Vertical|Center distance)/i.test(label);
  const effectiveDoc = doc ?? {
    parameters: {},
    parameterExpressions: undefined,
    drivenDimensions: undefined,
    nodes: [],
  };

  const evalText = useCallback((rawText: string) => evaluateInlineFieldInput({
    raw: rawText,
    doc: effectiveDoc,
    unitKind: 'linear',
    targetParameterName: boundParameter ?? null,
    extraParameters,
    extraExpressions,
    stagedPromotions: stagedPromotionsRef.current,
    allowZero,
    allowNegative: false,
  }), [effectiveDoc, boundParameter, extraParameters, extraExpressions, allowZero]);

  const liveEval = evalText(entry.text);
  const displayError = refError ?? submittedError;
  const previewHint = !displayError ? liveEval.previewText : null;

  useEffect(() => registerActiveExpressionEditor({
    editorId: sourceId ?? 'inline-sketch-dim',
    editingSourceId: sourceId ?? null,
    targetParameterName: boundParameter ?? null,
    targetUnitKind: 'linear',
    getInput: () => inputRef.current,
    isCycleDependency: (candidateSymbol, sourceDeps) =>
      wouldReferenceCreateCycle(effectiveDoc, boundParameter ?? null, candidateSymbol, sourceDeps, extraExpressions),
    resolveOrAllocateSymbol: source => {
      const existing = stagedPromotionsRef.current.get(source.sourceId);
      if (existing) return existing.symbol;
      const taken = new Set<string>(Object.keys(extraParameters ?? {}));
      for (const p of stagedPromotionsRef.current.values()) taken.add(p.symbol);
      return allocateNextDimensionSymbol(effectiveDoc, taken);
    },
    insertReference: (token, promotion) => {
      setRefError(null);
      setSubmittedError(null);
      if (promotion) {
        stagedPromotionsRef.current.set(promotion.sourceId, promotion);
      }
      const input = inputRef.current;
      const { nextText, nextCaret } = spliceTokenAtSelection(
        textRef.current,
        input?.selectionStart ?? null,
        input?.selectionEnd ?? null,
        token,
      );
      setEntry(current => ({ ...current, text: nextText }));
      restoreInputCaret(input, nextCaret);
    },
    reportError: msg => {
      setRefError(msg);
      setSubmittedError(msg);
    },
  }), [sourceId, boundParameter, effectiveDoc, extraParameters, extraExpressions]);

  function changeMode(mode: ArcMode) {
    setRefError(null);
    setSubmittedError(null);
    setEntry(current => {
      if (mode === current.mode) return current;
      const trimmed = current.text.trim();
      if (trimmed === '') return { mode, text: '' };
      if (PURE_NUMBER_RE.test(trimmed)) {
        const number = Number(trimmed);
        const converted = mode === 'diameter' ? number * 2 : number / 2;
        return { mode, text: Number.isFinite(converted) ? String(converted) : '' };
      }
      if (!trimmed.includes('=')) {
        const convertedExpr = mode === 'diameter' ? `(${trimmed}) * 2` : `(${trimmed}) * 0.5`;
        return { mode, text: convertedExpr };
      }
      return { mode, text: current.text };
    });
  }

  function commitCurrentInput(): boolean {
    const trimmed = entry.text.trim();
    const evaluation = evalText(entry.text);
    if (evaluation.error || evaluation.parsed.kind === 'empty' || evaluation.parsed.kind === 'error') {
      setSubmittedError(evaluation.error ?? 'Enter a numeric value or expression.');
      return false;
    }
    const { parsed, usedPromotions } = evaluation;
    if (parsed.kind === 'assign') {
      const numeric = entry.mode === 'diameter' ? parsed.value / 2 : parsed.value;
      const boundExpr = arc && entry.mode === 'diameter' ? `(${parsed.name}) * 0.5` : parsed.name;
      const extra = usedPromotions.filter(p => expressionParameterNames(boundExpr).includes(p.symbol) || (parsed.expr !== null && expressionParameterNames(parsed.expr).includes(p.symbol)));
      onConfirm(numeric, {
        assignment: { name: parsed.name, value: parsed.value, expr: parsed.expr, isUpdate: parsed.isUpdate },
        expr: boundExpr,
        usedPromotions: extra.length ? extra : usedPromotions,
      });
      return true;
    }
    if (parsed.kind === 'expr') {
      const numeric = entry.mode === 'diameter' ? parsed.value / 2 : parsed.value;
      const boundExpr = arc && entry.mode === 'diameter' ? `(${parsed.expr}) * 0.5` : parsed.expr;
      onConfirm(numeric, { expr: boundExpr, usedPromotions });
      return true;
    }
    // Preserve exact IEEE-754 numeric literals (e.g. high-precision decimals in tests).
    const rawNum = PURE_NUMBER_RE.test(trimmed) ? Number(trimmed) : parsed.value;
    const numeric = entry.mode === 'diameter' ? rawNum / 2 : rawNum;
    onConfirm(numeric, initialExpr ? { expr: null } : undefined);
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (event.key === 'Tab' && onTabNext) {
      event.preventDefault();
      if (!commitCurrentInput()) return;
      tabbingRef.current = true;
      onTabNext(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!commitCurrentInput()) return;
      input.blur();
    } else if (
      onAxis
      && /^[ahv]$/i.test(event.key)
      && !event.metaKey
      && !event.ctrlKey
      && !event.altKey
      && entry.text === initialTextRef.current
      && input.selectionStart === 0
      && input.selectionEnd === input.value.length
    ) {
      event.preventDefault();
      onAxis(event.key.toLowerCase() as DimensionAxis);
    }
  }

  return (
    <div
      className="dim-editor"
      data-sketch-dimension-focus
      style={{ left, top, width, height }}
      onKeyDown={onKeyDown}
      onBlur={event => {
        if (tabbingRef.current) {
          tabbingRef.current = false;
          return;
        }
        if (!keepsDimensionDraft(event.relatedTarget)) onClose();
      }}
    >
      <input
        ref={inputRef}
        className="dim-edit"
        data-sketch-action
        type="text"
        inputMode="decimal"
        step="any"
        autoFocus
        value={entry.text}
        style={{ width: inputWidth, flexBasis: inputWidth }}
        aria-label={inputLabel}
        title={
          (arc ? 'Enter expression, name = value, or toggle R / Ø · Escape cancels'
            : (driving ? 'Edit driving dimension, name = value, or click another dim · Escape cancels' : 'Enter value, name = value, or click another dim · Escape cancels'))
          + (onTabNext ? ' · Tab next dim' : '')
          + (onAxis ? ' · A aligned · H horizontal · V vertical' : '')
        }
        onFocus={event => {
          event.currentTarget.select();
          event.currentTarget.scrollLeft = 0;
        }}
        onChange={event => {
          const text = event.currentTarget.value;
          setRefError(null);
          setSubmittedError(null);
          setEntry(current => ({ ...current, text }));
        }}
      />
      {arc && (
        <span className="dim-mode" role="group" aria-label="Arc size mode">
          <button
            type="button"
            className={entry.mode === 'radius' ? 'active' : undefined}
            aria-label="Radius mode"
            title="Edit radius"
            onMouseDown={e => e.preventDefault()}
            onClick={() => changeMode('radius')}
          >
            R
          </button>
          <button
            type="button"
            className={entry.mode === 'diameter' ? 'active' : undefined}
            aria-label="Diameter mode"
            title="Edit diameter"
            onMouseDown={e => e.preventDefault()}
            onClick={() => changeMode('diameter')}
          >
            Ø
          </button>
        </span>
      )}
      {(displayError || previewHint) && (
        <div
          className={displayError ? 'dim-inline-feedback error' : 'dim-inline-feedback'}
          role={displayError ? 'alert' : 'status'}
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            whiteSpace: 'nowrap',
            padding: '2px 7px',
            borderRadius: 4,
            fontSize: 11,
            fontWeight: 500,
            pointerEvents: 'none',
            zIndex: 30,
            background: displayError ? '#3b1518' : '#141a24',
            color: displayError ? '#fca5a5' : '#93c5fd',
            border: `1px solid ${displayError ? 'rgba(248,113,113,0.55)' : 'rgba(96,165,250,0.4)'}`,
            boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
          }}
        >
          {displayError ?? previewHint}
        </div>
      )}
    </div>
  );
}
