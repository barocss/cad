// The drawing's breaks (CG5, DR-2, #1670): each a band along a model axis left out of the front, top and right views,
// with manual axis/end controls and Add break (middle third) preserved unchanged, plus a separate read-only
// feature- and anchor-aware break interval preview with revision-guarded Apply / non-mutating Cancel.
import { useState } from 'react';
import type { DrawingSettings, DrawingViews } from '@barocss/cad-model/drawing/types';
import { BREAK_AXES, breaksMeet, suggestBreak, type DrawingBreak } from '@barocss/cad-model/drawing/breaks';
import {
  applyFeatureSafeBreakProposal,
  proposeFeatureSafeBreak,
  type FeatureSafeBreakProposal,
} from '@barocss/cad-model/drawing';
import { Icon } from '../atoms';
import { CONTROL, FIELD } from './sheetShared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

export function BreaksList({
  settings,
  views,
  revision,
  ready = true,
  preview = null,
  onPreviewChange,
  onChange,
  onRefused,
}: {
  settings: DrawingSettings;
  views: DrawingViews | null;
  revision?: string;
  ready?: boolean;
  preview?: FeatureSafeBreakProposal | null;
  onPreviewChange?(next: FeatureSafeBreakProposal | null): void;
  onChange(next: DrawingSettings): void;
  onRefused(why: string): void;
}) {
  const list = settings.breaks ?? [], [draft, setDraft] = useState<{ k: number; end: 'from' | 'to'; text: string } | null>(null);
  const set = (next: DrawingBreak[]) => { const rest = { ...settings }; delete rest.breaks; onChange(next.length ? { ...rest, breaks: next } : rest); };
  // (A change that would reverse a break or make two on one axis meet is not made, and said.)
  const edit = (k: number, b: DrawingBreak) => {
    if (!(b.from < b.to)) { onRefused('A break runs from a smaller value to a larger one.'); return; }
    if (list.some((o, i) => i !== k && breaksMeet(o, b))) { onRefused(`It would overlap another break along ${b.axis.toUpperCase()}.`); return; }
    set(list.map((o, i) => i === k ? b : o));
  };
  const offer = views ? suggestBreak(views, list) : null;
  const previewStale = !!(preview && preview.revision !== undefined && revision !== undefined && preview.revision !== revision);

  const requestPreview = () => {
    if (!ready || !views) {
      onPreviewChange?.(null);
      onRefused('Drawing views are still updating. Try Preview safe break once projections are ready.');
      return;
    }
    const proposal = proposeFeatureSafeBreak(views, settings, { ...(revision !== undefined ? { revision } : {}) });
    if (!proposal.valid || !proposal.break) {
      onPreviewChange?.(null);
      onRefused(proposal.reason ?? 'No clear break interval preserves all projected features and annotation anchors.');
      return;
    }
    onPreviewChange?.(proposal);
  };

  const applyPreview = () => {
    if (!preview) return;
    if (!ready) {
      onPreviewChange?.(null);
      onRefused('Drawing views are updating or stale. Re-run Preview safe break before applying.');
      return;
    }
    const res = applyFeatureSafeBreakProposal(settings, preview, revision);
    if (!res.ok) {
      onPreviewChange?.(null);
      onRefused(res.reason);
      return;
    }
    onPreviewChange?.(null);
    onChange(res.settings);
  };

  return <>
    <div className="card-title">BREAKS</div>
    {list.map((b, k) => <div key={k} className={`${FIELD} flex-wrap justify-start`} aria-label={`Break ${k + 1}`}>
      <NativeSelect className={CONTROL} aria-label={`Break ${k + 1} axis`} value={b.axis} onChange={e => edit(k, { ...b, axis: e.target.value as DrawingBreak['axis'] })}>
        {BREAK_AXES.map(a => <option key={a} value={a}>{a.toUpperCase()}</option>)}
      </NativeSelect>
      {(['from', 'to'] as const).map(end => <span key={end} className="num flex items-center gap-1"><Input type="number" className="w-16 text-right" step="any" aria-label={`Break ${k + 1} ${end}`} value={draft?.k === k && draft.end === end ? draft.text : b[end]}
        onChange={e => setDraft({ k, end, text: e.target.value })}
        onBlur={() => { const v = Number(draft?.text); if (draft?.k === k && draft.end === end && draft.text.trim() !== '' && Number.isFinite(v)) edit(k, { ...b, [end]: v }); setDraft(null); }}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(null); } else if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} /></span>)}
      <em>mm</em>
      <Button variant="ghost" size="xs" aria-label={`Remove break ${k + 1}`} title="Remove this break" onClick={() => set(list.filter((_, i) => i !== k))}><Icon name="close" small /></Button>
    </div>)}
    <div className="flex flex-wrap items-center gap-1.5">
      <Button variant="ghost" className="self-start" aria-label="Add break" disabled={!offer} title="Leave the middle third of the part's longest axis out of the views (change its ends after)" onClick={() => { if (offer) set([...list, offer]); }}>Add break</Button>
      <Button variant="outline" size="xs" className="self-start" aria-label="Preview safe break" disabled={!views} title="Preview a break interval that preserves projected holes, features, and dimension anchors across Front/Top/Right views" onClick={requestPreview}>Preview safe break</Button>
    </div>
    {preview?.valid && preview.break && <div className="mt-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs space-y-1.5" role="group" aria-label="Safe break preview">
      <div className="font-medium text-amber-200">
        Preview {preview.break.axis.toUpperCase()}: {preview.break.from}–{preview.break.to} mm
      </div>
      <div className="text-[11px] opacity-80">
        Views: {preview.viewsConsidered.join(', ')} · clears {preview.normalizedProtected.length} protected zone{preview.normalizedProtected.length === 1 ? '' : 's'}
      </div>
      {previewStale && <div className="text-[11px] text-amber-400">Drawing revision changed — Apply will refuse until re-previewed.</div>}
      <div className="flex items-center gap-1.5">
        <Button variant="default" size="xs" aria-label="Apply safe break" onClick={applyPreview}>Apply break</Button>
        <Button variant="ghost" size="xs" aria-label="Cancel safe break preview" onClick={() => onPreviewChange?.(null)}>Cancel</Button>
      </div>
    </div>}
  </>;
}
