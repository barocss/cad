import type { CageThickenInput } from '../subd/cageInsetDraft';
import type { CageEditor } from '../subd/useCageEditor';
import { CONTROL, FIELD } from './panelStyles';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

export function CageThickenControls({ editor }: { editor: CageEditor }) {
  const draft = editor.thickenDraft;
  if (!draft) return null;
  const { input } = draft;
  return (
    <div className="space-y-2" role="group" aria-label="Thicken SubD shell preview">
      <label className={FIELD}>
        <span>Thickness (mm)</span>
        <input
          className={CONTROL}
          aria-label="SubD thicken thickness"
          type="number"
          step="0.5"
          min="0.1"
          max="500"
          value={input.thickness}
          onChange={e => editor.previewThicken({ ...input, thickness: e.target.value })}
        />
      </label>
      <div className="flex flex-wrap gap-1">
        {(['1', '2', '3', '5'] as const).map(preset => (
          <Button
            key={preset}
            variant="ghost"
            aria-label={`Set SubD thickness ${preset} mm`}
            onClick={() => editor.previewThicken({ ...input, thickness: preset })}
          >
            {preset} mm
          </Button>
        ))}
      </div>
      <label className={FIELD}>
        <span>Direction</span>
        <NativeSelect
          className={CONTROL}
          aria-label="SubD thicken direction"
          value={input.direction}
          onChange={e => editor.previewThicken({ ...input, direction: e.target.value as CageThickenInput['direction'] })}
        >
          <option value="outward">Outward</option>
          <option value="inward">Inward</option>
          <option value="symmetric">Symmetric</option>
        </NativeSelect>
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          aria-label="Crease rim edges"
          checked={input.creaseRim}
          onChange={e => editor.previewThicken({ ...input, creaseRim: e.target.checked })}
        />
        Crease rim edges
      </label>
      <div className="muted small">Gives an open SubD shell uniform closed wall thickness with stitched quad rims.</div>
      {draft.error ? (
        <div className="warn" role="status">{draft.error}</div>
      ) : !editor.thickenReady && (
        <div className="muted small" role="status">{editor.loopStatus}</div>
      )}
      <div className="flex gap-1">
        <Button variant="ghost" onClick={editor.cancelThicken}>Cancel thicken preview</Button>
        <Button disabled={!editor.thickenReady} onClick={editor.applyThicken}>Apply thicken</Button>
      </div>
    </div>
  );
}
