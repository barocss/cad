// A row section's empty state: concise 1-line prompt with schema details behind AuditDisclosure.
import type { ReactNode } from 'react';
import { AuditDisclosure } from './AuditDisclosure';
import { InfoTip } from './InfoTip';
import { cadContractAttrs } from './cadContract';

export function RowsEmpty({ none, holds, after = 'None is built in.' }: { none: string; holds: ReactNode; after?: string }) {
  return (
    <div className="empty" {...cadContractAttrs({ status: 'empty' })}>
      <div className="cad-scope-row">
        <span>{none} — load a file.</span>
        {after && <InfoTip title={none} desc={after} auditId="rows-empty-note" />}
      </div>
      <AuditDisclosure auditId="rows-empty-format" kind="scope" summary="What the file holds">
        {holds}
      </AuditDisclosure>
    </div>
  );
}
