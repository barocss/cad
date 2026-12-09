import type { CageEditor } from '../subd/useCageEditor';
import { CONTROL, FIELD } from './panelStyles';
import { Button } from '@/components/ui/button';

export function CageBevelControls({ editor }: { editor: CageEditor }) {
  const draft = editor.bevelDraft;
  if (!draft) return null;
  const count = draft.base.sel.edges.length;
  return (
    <div className="space-y-2" role="group" aria-label={count > 1 ? 'Bevel edges preview' : 'Bevel edge preview'}>
      <label className={FIELD}>
        <span>Bevel ratio</span>
        <input
          className={CONTROL}
          aria-label="Bevel width ratio"
          type="number"
          step="0.05"
          min="0.05"
          max="0.45"
          value={draft.value}
          onChange={e => editor.previewBevel(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-1">
        {(['0.15', '0.25', '0.35'] as const).map(preset => (
          <Button key={preset} variant="ghost" aria-label={`Set bevel ratio ${preset}`} onClick={() => editor.previewBevel(preset)}>
            {preset}
          </Button>
        ))}
      </div>
      <div className="muted small">Fraction of adjacent edge length (0.05–0.45). Splits each picked edge into a quad bevel strip.</div>
      {draft.error ? (
        <div className="warn" role="status">{draft.error}</div>
      ) : !editor.bevelReady && (
        <div className="muted small" role="status">{editor.loopStatus}</div>
      )}
      <div className="flex gap-1">
        <Button variant="ghost" onClick={editor.cancelBevel}>Cancel bevel preview</Button>
        <Button disabled={!editor.bevelReady} onClick={editor.applyBevel}>Apply bevel</Button>
      </div>
    </div>
  );
}
