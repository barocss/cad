import { useMemo } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { noteBaselineStatus } from '../state/noteBaselineStatus';
import { AuditDisclosure } from './AuditDisclosure';
import { cadContractAttrs } from './cadContract';

export function NoteBaselineStatus({ doc }: { doc: StudioDoc }) {
  const rows = useMemo(() => noteBaselineStatus(doc), [doc]);
  if (!rows.length) return null;
  const hasIssue = rows.some(row => row.state !== 'matching');
  return <section aria-label="Saved approval record status" className="muted small" {...cadContractAttrs({ status: hasIssue ? 'invalid' : 'ready', count: rows.length })}>
    {rows.map(row => <p key={row.id} role="status" {...cadContractAttrs({ status: row.state === 'matching' ? 'ready' : 'invalid' })}>
      {row.id}: {row.state === 'matching' ? 'Record intact; pinned part inputs and interfaces match.'
        : row.state === 'changed' ? 'Record intact; pinned part inputs or interfaces changed. Explicit review is needed.'
          : 'Record cannot be verified; do not treat it as current.'}
      {row.details.length > 0 && <> {row.details.join('; ')}.</>}
    </p>)}
    <AuditDisclosure auditId="note-baseline-disclaimer" kind="disclaimer" summary="Verification scope">
      <p className="cad-audit-item">Saved approval records: pinned part inputs and interfaces only, not manufacturing approval or verification of cited analyses. Digest consistency is not signer authentication. Editing notes does not rewrite these records.</p>
    </AuditDisclosure>
  </section>;
}
