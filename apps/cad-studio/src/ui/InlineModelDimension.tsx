import { useEffect, useMemo, useRef, useState } from 'react';
import { inlineDimensionLayout } from './inlineDimensionLayout';
import type { ScreenBox } from './sketchConstraintMarkLayout';
import {
  formatModelDimNumber,
  parseModelDimensionInput,
  type ModelSketchDimCallout,
} from '../viewport/modelSketchDimensions';

export interface InlineModelDimensionProps {
  callout: ModelSketchDimCallout;
  at: readonly [number, number];
  area: ScreenBox;
  parameters?: Readonly<Record<string, number>>;
  error?: string | null;
  onCommit(raw: string): boolean | void | Promise<boolean | void>;
  onCancel(): void;
}

/**
 * Compact inline numeric / formula / unit popover rendered over a 3D viewport
 * driving sketch dimension callout. Escape or outside focus loss cancels cleanly;
 * Enter applies once after model validation.
 */
export function InlineModelDimension({
  callout,
  at,
  area,
  parameters = {},
  error = null,
  onCommit,
  onCancel,
}: InlineModelDimensionProps) {
  const [text, setText] = useState(callout.editText);
  const [localError, setLocalError] = useState<string | null>(error);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    setText(callout.editText);
    setLocalError(error);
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

  const preview = useMemo(() => {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const parsed = parseModelDimensionInput(trimmed, callout.kind, parameters, !!callout.allowSigned);
    if (!parsed.ok) return null;
    if (!parsed.expr && trimmed === callout.editText) return null;
    return `= ${formatModelDimNumber(parsed.value)} ${callout.unit}`;
  }, [text, callout.kind, callout.allowSigned, callout.unit, callout.editText, parameters]);

  const layout = inlineDimensionLayout(text || callout.text, false, at, area);
  const shownError = localError;

  const submit = async () => {
    if (doneRef.current) return;
    const parsed = parseModelDimensionInput(text, callout.kind, parameters, !!callout.allowSigned);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    doneRef.current = true;
    const ok = await onCommit(text);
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
