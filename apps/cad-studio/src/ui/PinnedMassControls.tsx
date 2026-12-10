import type { PinnedMassResult } from '../app/pinnedMass';
import { Button } from '@/components/ui/button';

export function PinnedMassControls({ pinned, result, canPin, onPin, onClear }: { pinned: boolean; result: PinnedMassResult | null; canPin: boolean; onPin(): void; onClear(): void }) {
  return (
    <aside className="card props" aria-label="Pinned centre of mass">
      <div className="card-title">CENTRE OF MASS</div>
      <div className="flex flex-col gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-full"
          disabled={!canPin}
          data-tip="Pin Centre of Mass"
          data-tip-desc="Select 1–2 solid bodies with qualified mass to pin their centre of mass marker"
          onClick={onPin}
        >
          Pin selected bodies’ COM
        </Button>
        {pinned && (
          <>
            <Button type="button" variant="outline" size="xs" className="self-start" onClick={onClear}>
              Clear COM marker
            </Button>
            <p className="muted small m-0">Accepted model only. Selection and visibility do not change this set. Not a balance or safety approval.</p>
            {result?.ok ? (
              <>
                <div className="kv">Mass <b>{result.mass} g</b></div>
                <div className="kv">X Y Z <b>{result.centroid.join(', ')} mm</b></div>
                {result.members.map(m => (
                  <p key={m.key} className="muted small m-0">
                    {m.name} ({m.key}){m.hidden ? ' · hidden, still included' : ''}<br />{m.basis}
                  </p>
                ))}
              </>
            ) : (
              <p role="status" className="warn small m-0">COM unavailable: {result && !result.ok ? result.reason : 'No current result.'}</p>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
