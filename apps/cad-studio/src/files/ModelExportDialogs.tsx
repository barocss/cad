import { Icon } from '../ui/atoms';
import { AuditDisclosure } from '../ui/AuditDisclosure';
import { InfoTip } from '../ui/InfoTip';
import { cadContractAttrs } from '../ui/cadContract';
import type { ModelExportController } from './useModelExports';

/** Export options presented by the model export controller. */
export function ModelExportDialogs({ controller }: { controller: ModelExportController }) {
  const { stlAsk, stlQuality, stlBusy, stlLossHint, stlApproximation, stlTargets, stlCancelButton, changeStlQuality, cancelStlExport, exportStl } = controller;
  const hiddenCount = stlTargets.filter(body => body.hidden).length;
  const hasOpen = stlTargets.some(body => body.open);
  const compatIds = [
    ...(hiddenCount > 0 ? ['includes-hidden-roots'] : []),
    ...(hasOpen ? ['open-surface'] : []),
  ];
  return <>
      {stlAsk && <div className="toast card recovery" role="dialog" aria-label="STL export" {...cadContractAttrs({ status: stlBusy ? 'busy' : 'ready', compatIds })} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); cancelStlExport(); } }}>
        <Icon name="download" className="accent" />
        <div><div className="toast-title cad-scope-row">
          <span>STL export</span>
          <InfoTip
            title="STL quality"
            desc="Automatic falls back to screen mesh; Draft/Standard/Fine require BRep bodies."
            auditId="stl-quality-help"
          />
        </div>
          <label className="kv"><span>Quality</span><select autoFocus aria-label="STL export quality" value={stlQuality} disabled={stlBusy} onChange={e => changeStlQuality(e.target.value)}>
            <option value="automatic">Automatic</option><option value="8">Draft 8</option><option value="16">Standard 16</option><option value="32">Fine 32</option>
          </select></label>
          <div className="toast-hint">
            {stlTargets.length} {stlTargets.length === 1 ? 'body' : 'bodies'}
            {hiddenCount > 0 ? ` (${hiddenCount} hidden)` : ''}
            {hasOpen ? ' · open surface' : ''}
            {stlApproximation ? ` · ${stlApproximation.compactSummary}` : ''}
          </div>
          <AuditDisclosure
            auditId="stl-export-targets"
            kind="scope"
            summary={`Included bodies & notes (${stlTargets.length})`}
            count={hasOpen ? 1 : undefined}
            compatIds={compatIds}
          >
            {stlLossHint && <div className="cad-audit-item">{stlLossHint}</div>}
            {stlApproximation && <div className="cad-audit-item" aria-label="STL approximation report">
              {stlApproximation.approximationLines.map((line, i) => <div key={i}>{line}</div>)}
            </div>}
            <div className="cad-audit-item" aria-label="STL target boundaries">Root bodies: {stlTargets.length}, including {hiddenCount} hidden. Hidden bodies are included; not selection-only:
              <ul className="max-h-32 overflow-y-auto">{stlTargets.map(body => <li key={body.key}>{body.name} ({body.key}){body.hidden ? ' [hidden]' : ''}: {body.type} · {body.boundaries}</li>)}</ul>
              Native boundary counts are not STL mesh edge counts.{hasOpen && ' Open surfaces may produce open STL mesh boundaries. Check the downloaded mesh before use.'}
            </div>
          </AuditDisclosure>
          <div className="row-actions"><button className="primary" disabled={stlBusy} onClick={() => void exportStl()}>{stlBusy ? 'Preparing…' : 'Export'}</button><button ref={stlCancelButton} className="ghost" onClick={cancelStlExport}>Cancel</button></div>
        </div>
      </div>}
  </>;
}
