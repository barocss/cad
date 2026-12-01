import type { Conflict, Side } from '@barocss/cad-model/versions/merge';
import { inspectConflict, type ConflictOverlayMode } from './mergeConflictPreview';

/** Preserve the existing compact scalar display for non-body conflicts. */
const shown = (value: unknown) => value === undefined ? ' (deleted)' : typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= 24) ? ` (${String(value)})` : '';
function bodyName(value: unknown): string {
  if (value === undefined) return 'Body metadata deleted';
  const name = value && typeof value === 'object' && 'name' in value ? value.name : undefined;
  return typeof name === 'string' ? name === '' ? 'Name: "" (empty)' : `Name: ${JSON.stringify(name)}` : 'Name: (not set)';
}

const OVERLAY_MODES: readonly { mode: Exclude<ConflictOverlayMode, 'none'>; label: string; desc: string }[] = [
  { mode: 'ours', label: '3D Ours', desc: 'ours' },
  { mode: 'theirs', label: '3D Theirs', desc: 'theirs' },
  { mode: 'both', label: '3D Diff', desc: 'ours vs theirs diff' },
];

/** The radios choose the entire conflict value; details never edit a property. */
export function MergeConflictChoices({ conflict, ours, theirs, answer, onAnswer, previewMode, onPreviewMode, manualValue, onManualValue }: {
  conflict: Conflict; ours: string; theirs: string; answer?: Side; onAnswer(side: Side): void;
  /** Active 3D overlay preview mode for this conflict (`'none' | 'ours' | 'theirs' | 'both'`). */
  previewMode?: ConflictOverlayMode;
  /** Toggle 3D Ours / Theirs / Ours-vs-Theirs geometry overlay in the viewport. */
  onPreviewMode?(mode: ConflictOverlayMode): void;
  /** Optional manual scalar override string (for parameter conflicts). */
  manualValue?: string;
  /** Update optional manual scalar override value for this conflict. */
  onManualValue?(value: string): void;
}) {
  const body = conflict.where.startsWith('bodies:');
  const info = inspectConflict(conflict);
  const activeMode = previewMode ?? 'none';
  const showManual = Boolean(onManualValue && info.supportsManualScalar);
  return <div className="py-1" aria-label={`Conflict ${conflict.where}`} data-conflict-category={info.category}>
    <div className="flex flex-col gap-1">
      <div title={conflict.message} className="leading-snug">{conflict.message.replace(/^\[[A-Z_]+\] /, '')}</div>
      {onPreviewMode && (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`3D overlay for ${conflict.where}`}>
          {OVERLAY_MODES.map(opt => {
            const pressed = activeMode === opt.mode;
            return <button
              key={opt.mode}
              type="button"
              className={`rounded border px-1 py-0.5 text-[10px] leading-tight transition-colors ${pressed ? 'border-[var(--accent)] bg-[var(--accent)]/15 font-medium text-[var(--accent)]' : 'border-[var(--line)] text-muted-foreground hover:text-foreground'}`}
              aria-label={`Preview ${conflict.where} ${opt.desc} in 3D`}
              aria-pressed={pressed}
              onClick={() => onPreviewMode(pressed ? 'none' : opt.mode)}
            >{opt.label}</button>;
          })}
        </div>
      )}
    </div>
    {body && <div className="text-muted-foreground">Choose all body settings, not only the name.</div>}
    {(['ours', 'theirs'] as const).map(side => <div key={side} className={body ? 'my-1' : 'mr-2 inline-block'}>
      <label className="inline-flex items-start gap-1" style={{ maxWidth: '100%' }}>
        <input type="radio" name={conflict.where} aria-label={`${conflict.where} ${side}`} checked={answer === side} onChange={() => onAnswer(side)} />
        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{side === 'ours' ? ours : theirs}{body ? <> · <span style={{ whiteSpace: 'pre-wrap' }}>{bodyName(conflict[side])}</span></> : shown(conflict[side])}</span>
      </label>
      {body && conflict[side] !== undefined && <details aria-label={`${conflict.where} ${side} body settings`}>
        <summary>Body settings</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 160, overflowY: 'auto', margin: '2px 0' }}>{JSON.stringify(conflict[side], null, 2)}</pre>
      </details>}
    </div>)}
    {showManual && (
      <div className="mt-1 flex items-center gap-1.5 text-[10px]">
        <span className="text-muted-foreground">Manual override</span>
        <input
          type="text"
          className="h-5 w-24 rounded border border-[var(--line)] bg-transparent px-1.5 text-[10px]"
          aria-label={`${conflict.where} manual value`}
          placeholder={info.oursDisplay ?? 'custom'}
          value={manualValue ?? ''}
          onChange={e => onManualValue?.(e.target.value)}
          onKeyDown={e => e.stopPropagation()}
        />
      </div>
    )}
  </div>;
}
