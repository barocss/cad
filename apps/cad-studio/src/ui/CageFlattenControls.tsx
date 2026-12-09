import type { CageFlattenInput } from '../subd/cageInsetDraft';
import type { CageEditor } from '../subd/useCageEditor';
import { CONTROL, FIELD } from './panelStyles';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

export function CageFlattenControls({ editor }: { editor: CageEditor }) {
  const draft = editor.flattenDraft;
  if (!draft) return null;
  const { input } = draft;
  return (
    <div className="space-y-2" role="group" aria-label="Flatten SubD selection preview">
      <div className="flex items-center gap-1" role="group" aria-label="Flatten axis">
        <span className="muted small mr-1">Axis</span>
        {(['x', 'y', 'z'] as const).map(axis => (
          <Button
            key={axis}
            variant={input.axis === axis ? 'default' : 'ghost'}
            aria-label={`Flatten along ${axis.toUpperCase()}`}
            aria-pressed={input.axis === axis}
            onClick={() => editor.previewFlatten({ ...input, axis })}
          >
            {axis.toUpperCase()}
          </Button>
        ))}
      </div>
      <label className={FIELD}>
        <span>Target plane</span>
        <NativeSelect
          className={CONTROL}
          aria-label="Flatten target mode"
          value={input.mode}
          onChange={e => editor.previewFlatten({ ...input, mode: e.target.value as CageFlattenInput['mode'] })}
        >
          <option value="average">Selection average</option>
          <option value="zero">Origin (0 mm)</option>
          <option value="custom">Custom coordinate</option>
        </NativeSelect>
      </label>
      {input.mode === 'custom' && (
        <label className={FIELD}>
          <span>{input.axis.toUpperCase()} coordinate (mm)</span>
          <input
            className={CONTROL}
            aria-label="Flatten coordinate mm"
            type="number"
            step="1"
            value={input.coordinate}
            onChange={e => editor.previewFlatten({ ...input, coordinate: e.target.value })}
          />
        </label>
      )}
      <div className="muted small">Aligns picked cage vertices to an exact world X, Y, or Z plane (SetPt).</div>
      {draft.error ? (
        <div className="warn" role="status">{draft.error}</div>
      ) : !editor.flattenReady && (
        <div className="muted small" role="status">{editor.loopStatus}</div>
      )}
      <div className="flex gap-1">
        <Button variant="ghost" onClick={editor.cancelFlatten}>Cancel flatten preview</Button>
        <Button disabled={!editor.flattenReady} onClick={editor.applyFlatten}>Apply flatten</Button>
      </div>
    </div>
  );
}
