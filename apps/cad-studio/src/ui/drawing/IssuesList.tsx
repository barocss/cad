// The drawing's ISSUES (R14.2; O16, split from DrawingWorkspace): what is wrong on the sheet, then what is missing; fixes.
import type { DrawingIssue } from '@barocss/cad-model/drawing/issues';
import type { useDrawingSheet } from '../useDrawingSheet';
import { Icon } from '../atoms';
import { InfoTip } from '../InfoTip';
import { cadContractAttrs } from '../cadContract';
import { Button } from '@/components/ui/button';

type Sheet = ReturnType<typeof useDrawingSheet>;
export function IssuesList({ issues, scope, views, fixIssue, fixEvery, onSelectDimension, onSelectTarget, sheetLabel }: {
  /** 11 ④: the sheet these are on, when the drawing has several. */ sheetLabel?: string;
  issues: readonly DrawingIssue[]; scope: Sheet['scope']; views: Sheet['views']; fixIssue(x: DrawingIssue): void; fixEvery(): void; onSelectDimension(id: string): void; onSelectTarget(id: string): void;
}) {
  return <>
        <div className="card-title" style={{ marginTop: 8 }}>ISSUES <span className="muted" aria-label="Issue count">{issues.length}</span>{sheetLabel && <span className="muted" aria-label="Issues sheet"> · {sheetLabel}</span>}
          {issues.some(x => x.fix) && <Button variant="ghost" disabled={!issues.some(x => x.fix && (scope.kind !== 'assembly' || x.fix.kind !== 'auto-dimension'))} onClick={fixEvery} aria-label="Fix all issues" data-tip="Fix all" data-tip-desc="Run available fixes (excludes assembly auto-dims)">Fix all</Button>}</div>
        <div className="dw-issues" aria-label="Drawing issues" {...cadContractAttrs({ status: issues.length ? 'invalid' : 'ready', count: issues.length })}>
          {issues.map((x, k) => <div key={k} className={'dw-issue ' + x.severity} role="button" tabIndex={0} title={x.code}
            {...cadContractAttrs({ errorCode: x.code, severity: x.severity })}
            onClick={() => { const t = x.datumTargets?.[0], d = x.dims?.[0]; if (t) onSelectTarget(t); else if (d) onSelectDimension(d); }}
            onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click(); } }}>
            <Icon name={x.severity === 'error' ? 'error' : 'warning'} small className="flex-none" />
            <span className="min-w-0 flex-1">{x.message}</span>
            {x.code === 'DATUM_TARGET_OUTSIDE' && (
              <InfoTip
                title="Reposition datum target"
                desc="Select row, remove target, and re-add at new points. Move symbol only shifts the glyph."
                auditId="datum-target-outside-help"
              />
            )}
            {x.fix && <Button variant="ghost" size="xs" disabled={scope.kind === 'assembly' && x.fix.kind === 'auto-dimension'} aria-label={`Fix: ${x.message}`} onClick={e => { e.stopPropagation(); fixIssue(x); }}>{x.fix.kind === 'auto-dimension' ? 'Auto' : x.fix.kind === 'add-section' ? `Add ${x.fix.id}–${x.fix.id}` : x.fix.kind === 'remove' ? 'Remove' : x.fix.kind === 'accept' ? 'Accept' : x.fix.kind === 'scale' ? (x.fix.sheet ? 'A3' : x.fix.scale !== undefined ? (x.fix.scale >= 1 ? `${x.fix.scale}:1` : `1:${Math.round(1 / x.fix.scale)}`) : 'Auto scale') : 'Move'}</Button>}
          </div>)}
          {!issues.length && views && (
            <div className="empty cad-scope-row" {...cadContractAttrs({ status: 'ready' })}>
              <span>All checks passed</span>
              <InfoTip title="Drawing checks" desc="No overlaps, lost references, or missing key sizes." auditId="drawing-issues-clean" />
            </div>
          )}
        </div>
  </>;
}
