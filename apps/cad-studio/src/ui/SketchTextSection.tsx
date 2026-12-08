import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  createSketchTextShape,
  sketchTextShapeError,
  type SketchTextShape,
} from '@barocss/cad-model/sketch';
type FontSource = SketchTextShape['font'];
import type { SketchShape, SketchState } from '../viewport/Viewport';
import { FontUpload } from '../app/fontUpload';
import { DEFAULT_SKETCH_FONT_NAME, loadDefaultSketchFont } from '../app/defaultSketchFont';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InfoTip } from './InfoTip';
import { FIELD, NUM } from './panelStyles';

interface SketchTextSectionProps {
  sketch: SketchState;
  doc: StudioDoc;
  anchorHint: readonly [number, number];
  hasText: boolean;
  onShape(shape: SketchShape | null): void;
  onAddAnother?(current: SketchTextShape): void;
  onExplodeText?(): void;
}

function firstDocumentFont(doc: StudioDoc): FontSource | null {
  for (const node of doc.nodes) {
    if (node.kind === 'text' || node.kind === 'text-relief') return node.font;
    if (node.kind === 'sketch' && node.texts?.length) return node.texts[0].font;
  }
  return null;
}

function stopEnter(event: React.KeyboardEvent<HTMLInputElement>) {
  if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
  }
}

function NumberTextField({
  label,
  value,
  min,
  step = 'any',
  unit,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  step?: string;
  unit?: string;
  onCommit(value: number): void;
}) {
  const [draft, setDraft] = useState<{ base: number; text: string } | null>(null);
  const shown = draft && draft.base === value ? draft.text : String(Math.round(value * 1000) / 1000);
  const apply = () => {
    if (!draft || draft.base !== value) return;
    const n = Number(draft.text);
    setDraft(null);
    if (!Number.isFinite(n)) return;
    if (min !== undefined && n < min) return;
    onCommit(n);
  };
  return (
    <span className={unit ? NUM : undefined}>
      <Input
        type="number"
        step={step}
        min={min}
        aria-label={label}
        value={shown}
        onChange={e => setDraft({ base: value, text: e.target.value })}
        onBlur={apply}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            apply();
          }
        }}
      />
      {unit ? <em>{unit}</em> : null}
    </span>
  );
}

/** Sketch Text entity editor: font upload, live glyph parameters, placement at canvas anchor, and Explode text action. */
export function SketchTextSection({
  sketch,
  doc,
  anchorHint,
  hasText,
  onShape,
  onAddAnother,
  onExplodeText,
}: SketchTextSectionProps) {
  const active = sketch.shape?.kind === 'text' ? sketch.shape : null;
  const fallbackFont = useMemo(() => firstDocumentFont(doc), [doc]);
  const [loadedFont, setLoadedFont] = useState<FontSource | null>(fallbackFont);
  const [usingBuiltInFont, setUsingBuiltInFont] = useState<boolean>(false);
  const [loadingDefaultFont, setLoadingDefaultFont] = useState<boolean>(false);
  const [fontError, setFontError] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<string>(active?.text ?? 'CAD');
  const [size, setSize] = useState<number>(active?.size ?? 12);
  const [at, setAt] = useState<[number, number]>(active ? [...active.at] : [anchorHint[0], anchorHint[1]]);
  const [angle, setAngle] = useState<number>(active?.angle ?? 0);
  const [tracking, setTracking] = useState<number>(active?.tracking ?? 0);
  const [tolerance, setTolerance] = useState<number>(active?.tolerance ?? 0.01);

  const font = active?.font ?? loadedFont ?? fallbackFont;
  const uploadRef = useRef<FontUpload | null>(null);
  const sessionTokenRef = useRef<object>({});
  const fontInputId = useId();

  useEffect(() => {
    const uploader = new FontUpload();
    uploadRef.current = uploader;
    const token = sessionTokenRef.current;
    uploader.sync(token);
    let cancelled = false;
    if (!active && !fallbackFont) {
      setLoadingDefaultFont(true);
      void loadDefaultSketchFont(uploader, token)
        .then(defaultFont => {
          if (cancelled || !defaultFont) return;
          setLoadedFont(prev => {
            if (prev) return prev;
            setUsingBuiltInFont(true);
            return defaultFont;
          });
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingDefaultFont(false);
        });
    }
    return () => {
      cancelled = true;
      uploader.sync(null);
      uploadRef.current = null;
    };
  }, [active, fallbackFont]);

  useEffect(() => {
    if (!active) return;
    setLoadedFont(active.font);
    setTextDraft(active.text);
    setSize(active.size);
    setAt([active.at[0], active.at[1]]);
    setAngle(active.angle ?? 0);
    setTracking(active.tracking ?? 0);
    setTolerance(active.tolerance ?? 0.01);
  }, [active]);

  useEffect(() => {
    if (!active) {
      setAt([anchorHint[0], anchorHint[1]]);
    }
  }, [anchorHint, active]);

  const emitShape = (patch: Partial<{
    text: string;
    font: FontSource | null;
    size: number;
    at: [number, number];
    angle: number;
    tracking: number;
    tolerance: number;
  }>, forceCreate = false) => {
    const nextFont = patch.font !== undefined ? patch.font : font;
    if (!nextFont) return;
    const nextText = patch.text ?? textDraft;
    const nextSize = patch.size ?? size;
    const nextAt = patch.at ?? at;
    const nextAngle = patch.angle ?? angle;
    const nextTracking = patch.tracking ?? tracking;
    const nextTolerance = patch.tolerance ?? tolerance;
    if (!nextText.trim()) {
      setFontError(active || forceCreate ? 'Sketch text must contain at least one non-whitespace character.' : null);
      return;
    }
    try {
      setFontError(null);
      const candidate: SketchTextShape = {
        ...createSketchTextShape({
          text: nextText,
          font: nextFont,
          size: nextSize > 0 ? nextSize : 12,
          at: nextAt,
          angle: nextAngle,
          tracking: nextTracking,
          tolerance: nextTolerance > 0 ? nextTolerance : 0.01,
          ...(sketch.construct ? { construction: true } : active?.construction ? { construction: true } : {}),
        }),
        ...(active?.ids ? { ids: active.ids } : {}),
      };
      onShape(candidate);
    } catch (error) {
      setFontError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleFontFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !uploadRef.current) return;
    setFontError(null);
    try {
      const uploaded = await uploadRef.current.load(sessionTokenRef.current, file);
      if (!uploaded) return;
      setUsingBuiltInFont(false);
      setLoadedFont(uploaded);
      emitShape({ font: uploaded }, true);
    } catch (error) {
      setFontError(error instanceof Error ? error.message : String(error));
    }
  };

  const shapeError = active ? sketchTextShapeError(active) : null;

  return (
    <section aria-label="Sketch text">
      <div className="card-title cad-scope-row" style={{ marginTop: 10 }}>
        SKETCH TEXT{' '}
        <InfoTip
          title="Sketch Text"
          desc="Click the canvas to place the text anchor, choose a .ttf font, then run Explode text to convert glyphs into editable closed curves."
          auditId="sketch-text-help"
        />
      </div>

      <label className={FIELD}>
        <span>Text</span>
        <Input
          type="text"
          aria-label="Sketch text"
          placeholder="Enter text…"
          value={textDraft}
          onKeyDown={stopEnter}
          onChange={e => {
            const v = e.target.value;
            setTextDraft(v);
            if (active || font) emitShape({ text: v });
          }}
        />
      </label>

      <label className={FIELD} htmlFor={fontInputId}>
        <span>Font (.ttf)</span>
        <span className="flex flex-col gap-1 min-w-0 flex-1">
          <input
            id={fontInputId}
            type="file"
            accept=".ttf,font/ttf,application/font-sfnt"
            aria-label="Sketch text font"
            className="text-xs file:mr-2 file:rounded file:border file:border-border file:bg-muted file:px-2 file:py-0.5 file:text-xs"
            onChange={handleFontFile}
          />
          <span className="muted small truncate">
            {font
              ? (usingBuiltInFont && font.filename === DEFAULT_SKETCH_FONT_NAME
                ? `${font.filename} (Built-in default)`
                : font.filename)
              : loadingDefaultFont ? 'Loading default font…' : 'No TrueType font selected'}
          </span>
        </span>
      </label>

      <div className="pts" role="group" aria-label="Text placement" style={{ gridTemplateColumns: '64px minmax(0, 1fr)' }}>
        <span>Size</span>
        <NumberTextField
          label="Text size"
          value={size}
          min={0.1}
          unit="mm"
          onCommit={v => { setSize(v); emitShape({ size: v }); }}
        />
        <span>Anchor X</span>
        <NumberTextField
          label="Anchor X"
          value={at[0]}
          unit="mm"
          onCommit={v => { const next: [number, number] = [v, at[1]]; setAt(next); emitShape({ at: next }); }}
        />
        <span>Anchor Y</span>
        <NumberTextField
          label="Anchor Y"
          value={at[1]}
          unit="mm"
          onCommit={v => { const next: [number, number] = [at[0], v]; setAt(next); emitShape({ at: next }); }}
        />
        <span>Angle</span>
        <NumberTextField
          label="Text angle"
          value={angle}
          unit="°"
          onCommit={v => { setAngle(v); emitShape({ angle: v }); }}
        />
        <span>Tracking</span>
        <NumberTextField
          label="Text tracking"
          value={tracking}
          unit="mm"
          onCommit={v => { setTracking(v); emitShape({ tracking: v }); }}
        />
        <span>Tol</span>
        <NumberTextField
          label="Curve tolerance"
          value={tolerance}
          min={0.001}
          unit="mm"
          onCommit={v => { setTolerance(v); emitShape({ tolerance: v }); }}
        />
      </div>

      {fontError && <p className="sk-band-err" role="alert">{fontError}</p>}
      {shapeError && <p className="sk-band-err" role="alert">{shapeError}</p>}

      <div className="flex flex-wrap gap-1.5 mt-2">
        {!active && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Place text"
            disabled={!font || !textDraft.trim()}
            onClick={() => emitShape({}, true)}
          >
            Place text
          </Button>
        )}
        {active && onAddAnother && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Add another text"
            onClick={() => onAddAnother(active)}
          >
            Add another
          </Button>
        )}
        {hasText && onExplodeText && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            aria-label="Explode text"
            data-tip="Explode text"
            data-tip-desc="Convert sketch text into editable closed curves (lines, arcs, and cubic splines)"
            onClick={onExplodeText}
          >
            Explode text
          </Button>
        )}
      </div>
    </section>
  );
}
