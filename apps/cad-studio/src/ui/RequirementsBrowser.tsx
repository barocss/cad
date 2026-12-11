import type { Dispatch, SetStateAction } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Outcome } from '@barocss/cad-model/engine/schema/spec';
import type { Selection } from '@barocss/cad-model/app/commands';
import { resolveNames } from '@barocss/cad-model/chat/names';
import { expectedOf } from '@barocss/cad-model/chat';
import { ToolIconButton } from '@/components/ui/tool-button';
import { useOptionalViewportSelector } from '../state/store';
import { Icon } from './atoms';
import { Button } from '@/components/ui/button';
type RequirementReport = { summary: { pass: number; fail: number; unknown: number }; outcomes: Record<string, Outcome> };
interface RequirementsBrowserProps {
  doc: StudioDoc;
  bodies: BodyResult[];
  spec: RequirementReport | null;
  specRunning: boolean;
  specStale: boolean;
  failingOnly: boolean;
  setFailingOnly: Dispatch<SetStateAction<boolean>>;
  setSelection: Dispatch<SetStateAction<Selection>>;
  setRequirement(id: string, value: number): void;
}
export function RequirementsBrowser({ doc, bodies, spec, specRunning, specStale, failingOnly: failingOnlyProp, setFailingOnly, setSelection, setRequirement }: RequirementsBrowserProps) {
  const failingOnly = useOptionalViewportSelector(s => s.failingOnly, failingOnlyProp);
  const current = specStale ? null : spec;
  const status = specRunning ? 'checking…' : specStale ? 'stale' : '';
  const summaryParts = current
    ? [
        `${current.summary.pass} ✓`,
        ...(current.summary.fail > 0 ? [`${current.summary.fail} ✗`] : []),
        ...(current.summary.unknown > 0 ? [`${current.summary.unknown} ?`] : []),
      ].join(' · ')
    : '';
  return <>
        {!!doc.requirements?.length && <><div className="ol-head req-head">Requirements <span className="muted">{summaryParts}{summaryParts && status && ' · '}{status}</span>
          <ToolIconButton size="tiny" state={failingOnly ? 'on' : 'idle'} aria-label="Failing only" data-tip={failingOnly ? 'Show all' : 'Failing only'} onClick={() => setFailingOnly(f => !f)}><Icon name="filter_list" small /></ToolIconButton></div>
        {doc.requirements.map(q => {
          const o = current?.outcomes[q.id], st = o?.status ?? 'unknown';
          if (failingOnly && st === 'pass') return null;
          const editable = q.basis === 'assumed' || q.basis === 'ambiguous';
          const metaParts = [
            !q.hard ? 'optional' : null,
            editable ? q.basis : null,
          ].filter(Boolean);
          const provenance = `${q.hard ? 'hard' : 'soft'} · ${q.basis ?? 'stated'}${q.confirmed ? ` (confirmed by ${q.confirmed.by})` : ''}`;
          const tip = [o?.why ?? o?.hint ?? q.source, provenance].filter(Boolean).join(' — ');
          return <div key={q.id} className={'req ' + st} role="listitem" aria-label={`Requirement ${q.id}`}>
            <button className="req-row" title={tip} onClick={() => { if (o?.entities?.length) setSelection(resolveNames(bodies, { faces: o.entities, edges: o.entities }).selection); }}>
              <span className="req-mark">{st === 'pass' ? '✓' : st === 'fail' ? '✗' : '?'}</span><b>{q.id}</b> {q.source}
              {st === 'fail' && <span className="muted"> · {String(o?.measured)} (want {expectedOf(q.check)})</span>}
              {st === 'unknown' && o?.why && <span className="muted"> · {o.why}</span>}
              {metaParts.length > 0 && <span className="muted"> · {metaParts.join(' · ')}</span>}</button>
            {editable && <span className="req-edit"><span className="muted">{q.basis}</span>
              <input aria-label={`${q.id} value`} type="number" step="any" defaultValue={'kind' in q.check ? (q.check.minMarginMm ?? 0) : (q.check.value ?? q.check.max ?? q.check.min)}
                onKeyDown={e => { if (e.key === 'Enter') setRequirement(q.id, Number(e.currentTarget.value)); e.stopPropagation(); }} />
              <Button variant="outline" size="xs" aria-label={`Confirm ${q.id}`} onClick={e => { const v = (e.currentTarget.previousSibling as HTMLInputElement).value; setRequirement(q.id, Number(v)); }}>Confirm</Button></span>}
          </div>;
        })}</>}
  </>;
}
