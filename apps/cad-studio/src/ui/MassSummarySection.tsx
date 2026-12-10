import { fmt } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { cadContractAttrs } from './cadContract';
import {
  formatMassBodyLabel,
  type ExcludedMassBody,
  type GroupMassSummary,
  type PendingMassBody,
} from './massSummary';
import { quantityText } from './quantityText';

export interface MassSummaryBadge {
  label: string;
  tone: 'partial' | 'warn' | 'muted';
}

const MASS_BADGE_UPDATING: MassSummaryBadge = { label: 'UPDATING', tone: 'muted' };
const MASS_BADGE_STALE: MassSummaryBadge = { label: 'STALE', tone: 'warn' };
const MASS_SUMMARY_KIND_BADGES: Readonly<Partial<Record<GroupMassSummary['kind'], MassSummaryBadge>>> = {
  pending: { label: 'PENDING', tone: 'muted' },
  partial: { label: 'PARTIAL', tone: 'partial' },
  incomplete: { label: 'INCOMPLETE', tone: 'warn' },
  unavailable: { label: 'UNAVAILABLE', tone: 'warn' },
  excluded: { label: 'NO SOLIDS', tone: 'muted' },
};

export function massSummaryBadge(
  summary: GroupMassSummary | null,
  state: { fresh: boolean; busy: boolean },
): MassSummaryBadge | null {
  if (!state.fresh) return state.busy ? MASS_BADGE_UPDATING : MASS_BADGE_STALE;
  if (!summary) return null;
  return MASS_SUMMARY_KIND_BADGES[summary.kind] ?? null;
}

const formatMassG = (mass: number) => `${quantityText(mass, fmt(Math.round(mass * 10) / 10))} g`;
const formatCentroid = (centroid: readonly [number, number, number]) =>
  centroid.map(v => fmt(Math.round(v * 100) / 100)).join(', ');

type ListEntry = ExcludedMassBody | PendingMassBody;

function MassBodyList({
  title,
  tone,
  ariaLabel,
  items,
  bodies,
  onSelectBody,
}: {
  title: string;
  tone: 'muted' | 'warn';
  ariaLabel: string;
  items: readonly ListEntry[];
  bodies: readonly BodyResult[];
  onSelectBody?: (bodyIndex: number) => void;
}) {
  if (!items.length) return null;
  return (
    <div className={`mass-list ${tone}`}>
      <div className="mass-list-head">{title}</div>
      <ul className="mass-list-items" aria-label={ariaLabel}>
        {items.map(item => {
          const label = formatMassBodyLabel(item);
          const reason = item.hidden ? `${item.reasonLabel} · hidden` : item.reasonLabel;
          const idx = !item.hidden && onSelectBody ? bodies.findIndex(b => b.key === item.key) : -1;
          const content = (
            <>
              <span className="mass-list-name">{label}</span>
              <span className="mass-list-reason">{reason}</span>
            </>
          );
          return (
            <li key={item.key} className="mass-list-row" data-body-key={item.key}>
              {idx >= 0 ? (
                <button
                  type="button"
                  className="mass-list-btn"
                  aria-label={`Select ${label}`}
                  onClick={() => onSelectBody?.(idx)}
                >
                  {content}
                </button>
              ) : (
                <div className="mass-list-static">{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function MassSummarySection({
  scope,
  summary,
  bodies,
  onSelectBody,
}: {
  scope: 'selection' | 'part';
  summary: GroupMassSummary;
  bodies: readonly BodyResult[];
  onSelectBody?: (bodyIndex: number) => void;
}) {
  if (summary.kind === 'empty') return null;
  const primaryLabel = scope === 'selection' ? 'Together' : 'Mass';

  if (summary.kind === 'pending') {
    return (
      <div
        className="mass-summary"
        aria-busy="true"
        {...cadContractAttrs({
          status: 'busy',
          scope: `${scope}-mass`,
          count: summary.pending.length || undefined,
        })}
      >
        <div className="kv">
          {primaryLabel} <b aria-label="Mass pending">…</b>
        </div>
        <MassBodyList
          title={`Pending (${summary.pending.length}/${summary.totalBodies})`}
          tone="muted"
          ariaLabel="Pending mass bodies"
          items={summary.pending}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
        <MassBodyList
          title={`Unavailable (${summary.unavailable.length})`}
          tone="warn"
          ariaLabel="Unavailable from mass"
          items={summary.unavailable}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
        <MassBodyList
          title={`Excluded (${summary.excluded.length})`}
          tone="muted"
          ariaLabel="Excluded from mass"
          items={summary.excluded}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
      </div>
    );
  }

  if (summary.kind === 'complete' && summary.properties) {
    return (
      <div className="mass-summary" {...cadContractAttrs({ status: 'ready', scope: `${scope}-mass` })}>
        <div className="kv">
          {primaryLabel} <b>{formatMassG(summary.properties.mass)}</b>
        </div>
        <div className="kv">
          Centre of mass <b>{formatCentroid(summary.properties.centroid)}</b>
        </div>
      </div>
    );
  }

  if (summary.kind === 'partial' && summary.properties) {
    const ratio = `${summary.included.length}/${summary.totalBodies}`;
    return (
      <div
        className="mass-summary"
        {...cadContractAttrs({
          status: 'ready',
          scope: `${scope}-mass-partial`,
          severity: 'info',
          count: summary.excluded.length,
        })}
      >
        <div className="kv" aria-label="Partial mass total">
          <span>
            Partial mass <span className="muted">({ratio})</span>
          </span>
          <b>{formatMassG(summary.properties.mass)}</b>
        </div>
        <div className="kv" aria-label="Partial centre of mass">
          <span>
            Centre of mass <span className="muted">({ratio})</span>
          </span>
          <b>{formatCentroid(summary.properties.centroid)}</b>
        </div>
        <MassBodyList
          title={`Excluded (${summary.excluded.length})`}
          tone="muted"
          ariaLabel="Excluded from mass"
          items={summary.excluded}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
      </div>
    );
  }

  if (summary.kind === 'incomplete' && summary.properties) {
    const ratio = `${summary.included.length}/${summary.totalBodies}`;
    return (
      <div
        className="mass-summary"
        {...cadContractAttrs({
          status: 'invalid',
          scope: `${scope}-mass-incomplete`,
          severity: 'warning',
          count: summary.unavailable.length + summary.excluded.length,
        })}
      >
        <div className="kv warn" aria-label="Mass status">
          {primaryLabel} <b>{summary.hasUnresolvedMaterial ? 'Unknown' : 'Incomplete'}</b>
        </div>
        <div className="kv muted" aria-label="Partial mass subtotal">
          <span>Partial subtotal ({ratio})</span>
          <b>{formatMassG(summary.properties.mass)}</b>
        </div>
        <MassBodyList
          title={`Unavailable (${summary.unavailable.length})`}
          tone="warn"
          ariaLabel="Unavailable from mass"
          items={summary.unavailable}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
        <MassBodyList
          title={`Excluded (${summary.excluded.length})`}
          tone="muted"
          ariaLabel="Excluded from mass"
          items={summary.excluded}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
      </div>
    );
  }

  if (summary.kind === 'unavailable') {
    return (
      <div
        className="mass-summary"
        {...cadContractAttrs({
          status: 'invalid',
          scope: `${scope}-mass-unavailable`,
          severity: 'warning',
          count: summary.unavailable.length + summary.excluded.length,
        })}
      >
        <div className="kv warn" aria-label="Mass status">
          {primaryLabel} <b>{summary.hasUnresolvedMaterial ? 'Unknown' : 'Unavailable'}</b>
        </div>
        <MassBodyList
          title={`Unavailable (${summary.unavailable.length})`}
          tone="warn"
          ariaLabel="Unavailable from mass"
          items={summary.unavailable}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
        <MassBodyList
          title={`Excluded (${summary.excluded.length})`}
          tone="muted"
          ariaLabel="Excluded from mass"
          items={summary.excluded}
          bodies={bodies}
          onSelectBody={onSelectBody}
        />
      </div>
    );
  }

  return (
    <div
      className="mass-summary"
      {...cadContractAttrs({
        status: 'ready',
        scope: `${scope}-mass-excluded`,
        count: summary.excluded.length,
      })}
    >
      <div className="kv muted" aria-label="Mass status">
        {primaryLabel} <b>No solid mass</b>
      </div>
      <MassBodyList
        title={`Excluded (${summary.excluded.length})`}
        tone="muted"
        ariaLabel="Excluded from mass"
        items={summary.excluded}
        bodies={bodies}
        onSelectBody={onSelectBody}
      />
    </div>
  );
}
