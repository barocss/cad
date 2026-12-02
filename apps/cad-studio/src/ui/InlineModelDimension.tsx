import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { inlineDimensionLayout } from './inlineDimensionLayout';
import type { ScreenBox } from './sketchConstraintMarkLayout';
import {
  dimSupportsParameters,
  fixedNumericCalloutParameterRefusal,
  formatModelDimNumber,
  type ModelSketchDimCallout,
} from '../viewport/modelSketchDimensions';
import {
  allocateNextDimensionSymbol,
  evaluateInlineFieldInput,
  wouldReferenceCreateCycle,
} from '../app/inlineDimensionHelper';
import {
  registerActiveExpressionEditor,
  restoreInputCaret,
  spliceTokenAtSelection,
  type StagedDimensionPromotion,
} from '../app/expressionReferenceBridge';

export interface InlineModelDimensionProps {
  callout: ModelSketchDimCallout;
  at: readonly [number, number];
  area: ScreenBox;
  parameters?: Readonly<Record<string, number>>;
  doc?: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  error?: string | null;
  onCommit(raw: string, promotions?: readonly StagedDimensionPromotion[]): boolean | void | Promise<boolean | void>;
  onCancel(): void;
}

/**
 * Compact inline numeric / formula / assignment popover rendered over a 3D viewport
 * driving sketch dimension callout. Escape or outside focus loss cancels cleanly;
 * Enter applies once after model validation. Supports Click-to-Reference from other
 * visible dimensions and parameter chips while preserving focus & caret position.
 */
export function InlineModelDimension({
  callout,
  at,
  area,
  parameters = {},
  doc,
  error = null,
  onCommit,
  onCancel,
}: InlineModelDimensionProps) {
  const [text, setText] = useState(callout.editText);
  const [localError, setLocalError] = useState<string | null>(error);
  const [stagedPromotions, setStagedPromotions] = useState<ReadonlyMap<string, StagedDimensionPromotion>>(() => new Map());
  const inputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const stagedRef = useRef(stagedPromotions);
  stagedRef.current = stagedPromotions;
  const doneRef = useRef(false);

  const effectiveDoc = useMemo(
    () => doc ?? { parameters, parameterExpressions: undefined, drivenDimensions: undefined, nodes: [] },
    [doc, parameters],
  );

  useEffect(() => {
    setText(callout.editText);
    setLocalError(error);
    setStagedPromotions(new Map());
    doneRef.current = false;
  }, [callout.id, callout.editText]);

  useEffect(() => {
    setLocalError(error);
  }, [error]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(id);
  }, [callout.id]);

  const supportsParameters = callout.supportsParameters ?? dimSupportsParameters(callout.key);

  useEffect(() => {
    const editorId = `model-dim:${callout.id}`;
    return registerActiveExpressionEditor({
      editorId,
      editingSourceId: `model:${callout.id}`,
      targetParameterName: callout.boundParameter ?? null,
      targetUnitKind: callout.kind,
      getInput: () => inputRef.current,
      isCycleDependency: (symbol, deps) =>
        wouldReferenceCreateCycle(effectiveDoc, callout.boundParameter, symbol, deps),
      resolveOrAllocateSymbol: source => {
        for (const p of stagedRef.current.values()) {
          if (p.sourceId === source.sourceId) return p.symbol;
        }
        return allocateNextDimensionSymbol(effectiveDoc, stagedRef.current.keys());
      },
      insertReference: (token, promotion) => {
        if (!supportsParameters) {
          setLocalError(`${callout.label} uses a fixed numeric dimension and cannot bind parameters.`);
          return;
        }
        const input = inputRef.current;
        const current = textRef.current;
        const { nextText, nextCaret } = spliceTokenAtSelection(
          current,
          input?.selectionStart ?? current.length,
          input?.selectionEnd ?? current.length,
          token,
        );
        if (promotion) {
          setStagedPromotions(prev => {
            const next = new Map(prev);
            next.set(promotion.symbol, promotion);
            return next;
          });
        }
        setText(nextText);
        setLocalError(null);
        restoreInputCaret(input, nextCaret);
      },
      reportError: msg => setLocalError(msg),
    });
  }, [callout.id, callout.kind, callout.label, callout.boundParameter, supportsParameters, effectiveDoc]);

  const evalState = useMemo(() => {
    if (!text.trim()) return null;
    return evaluateInlineFieldInput({
      raw: text,
      doc: effectiveDoc,
      unitKind: callout.kind,
      targetParameterName: callout.boundParameter ?? null,
      extraParameters: parameters,
      stagedPromotions,
      allowNegative: !!callout.allowSigned,
    });
  }, [text, effectiveDoc, parameters, stagedPromotions, callout.kind, callout.boundParameter, callout.allowSigned]);

  const fixedParamError = useMemo(() => {
    if (supportsParameters || !evalState || evalState.error) return null;
    return fixedNumericCalloutParameterRefusal(callout.label, evalState.parsed, parameters, evalState.usedPromotions);
  }, [supportsParameters, evalState, callout.label, parameters]);

  const preview = useMemo(() => {
    if (!evalState || evalState.error || fixedParamError) return null;
    if (!evalState.previewText) return null;
    if (text.trim() === callout.editText && evalState.parsed.kind !== 'assign') return null;
    return evalState.previewText;
  }, [evalState, fixedParamError, text, callout.editText]);

  const layout = inlineDimensionLayout(text || callout.text, false, at, area);
  const shownError = localError;

  const submit = async () => {
    if (doneRef.current) return;
    const result = evaluateInlineFieldInput({
      raw: text,
      doc: effectiveDoc,
      unitKind: callout.kind,
      targetParameterName: callout.boundParameter ?? null,
      extraParameters: parameters,
      stagedPromotions,
      allowNegative: !!callout.allowSigned,
    });
    if (result.parsed.kind === 'empty' || result.parsed.kind === 'error') {
      setLocalError(result.error ?? result.parsed.error);
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    const guardError = supportsParameters
      ? null
      : fixedNumericCalloutParameterRefusal(callout.label, result.parsed, parameters, result.usedPromotions);
    if (guardError) {
      setLocalError(guardError);
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    doneRef.current = true;
    const ok = await onCommit(text, result.usedPromotions);
    if (ok === false) {
      doneRef.current = false;
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  };

  return (
    <div
      className="dim-editor model-dim-editor"
      data-model-dim-editor={callout.key}
      style={{ left: layout.left, top: layout.top, flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onKeyDown={e => e.stopPropagation()}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <input
          ref={inputRef}
          className="dim-edit model-dim-input"
          type="text"
          value={text}
          aria-label={`Edit ${callout.label} (${callout.unit})`}
          aria-invalid={shownError ? true : undefined}
          style={{ width: layout.inputWidth, flexBasis: layout.inputWidth }}
          onChange={e => {
            setText(e.target.value);
            if (localError) setLocalError(null);
          }}
          onBlur={() => {
            if (doneRef.current) return;
            doneRef.current = true;
            onCancel();
          }}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              void submit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              doneRef.current = true;
              onCancel();
            }
          }}
        />
        {preview && !shownError && (
          <span className="model-dim-preview" aria-live="polite">
            {preview}
          </span>
        )}
      </div>
      {shownError && (
        <div className="model-dim-error" role="alert">
          {shownError}
        </div>
      )}
    </div>
  );
}
