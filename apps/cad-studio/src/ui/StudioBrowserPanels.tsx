import type { ComponentProps } from 'react';
import { readBrief } from '@barocss/cad-model/chat/brief';
import { confirmDimension, liveDrafts } from '@barocss/cad-model/chat/drafts';
import { readReferences } from '@barocss/cad-model/chat/references';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { StudioNotice } from '../app/studioNotice';
import { assumptionsOf } from '@barocss/cad-model/chat/questions';
import { BriefPanel } from './BriefPanel';
import { DesignHistory } from './DesignHistory';
import { DraftsPanel } from './DraftsPanel';
import { ReferenceDecisions } from './ReferenceDecisions';
import { ReferencesPanel } from './ReferencesPanel';
import { RequirementsBrowser } from './RequirementsBrowser';
import { SpecifyPanel } from './SpecifyPanel';

interface StudioBrowserPanelsProps {
  section?: 'all' | 'specs' | 'history';
  doc: StudioDoc;
  bodies: BodyResult[];
  specification: Omit<ComponentProps<typeof SpecifyPanel>, 'doc'> & {
    confirmBrief: ComponentProps<typeof BriefPanel>['onConfirm'];
  };
  drafts: {
    addDrawing(file: File): void;
    commit(next: StudioDoc, capture?: boolean): void;
    notice(value: StudioNotice): void;
  };
  references: Omit<ComponentProps<typeof ReferencesPanel>, 'set' | 'resetKey'>;
  requirements: Omit<ComponentProps<typeof RequirementsBrowser>, 'doc' | 'bodies'>;
  history: Omit<ComponentProps<typeof DesignHistory>, 'doc'>;
  decisions: Omit<ComponentProps<typeof ReferenceDecisions>, 'doc'> | null;
}

/** Render the model Browser's document panels, partitioned into Specs or Versions tabs (#934). */
export function StudioBrowserPanels({ section = 'all', doc, bodies, specification, drafts, references, requirements, history, decisions }: StudioBrowserPanelsProps) {
  const { confirmBrief, ...answers } = specification;
  const brief = readBrief(doc.brief);

  const setUnderlay = (id: string, hidden: boolean) => {
    drafts.commit({ ...doc, underlays: (doc.underlays ?? []).map(underlay => underlay.id === id ? { ...underlay, hidden } : underlay) }, false);
  };
  const confirm = (key: string, value: number | undefined) => {
    try {
      drafts.commit(confirmDimension(doc, key, value, new Date().toISOString()));
    } catch (error) {
      const hint = error instanceof Error ? error.message.replace(/^\[[A-Z_]+\] /, '') : String(error);
      drafts.notice({ title: 'Dimension not changed', hint, detail: '' });
    }
  };

  if (section === 'history') {
    return <DesignHistory doc={doc} {...history} />;
  }

  const hasSpecifyAssumptions = assumptionsOf(doc).length > 0;
  return <>
    <SpecifyPanel doc={doc} {...answers} />
    <DraftsPanel drafts={liveDrafts(doc)} underlays={doc.underlays ?? []}
      onUnderlay={setUnderlay} onAddDrawing={drafts.addDrawing} onConfirm={confirm} />
    <ReferencesPanel set={readReferences(doc.references)} resetKey={doc} {...references} />
    {brief && (
      hasSpecifyAssumptions ? (
        <details className="specs-brief-details">
          <summary className="ol-head specify-head specs-brief-summary">
            Brief details <span className="muted">optional · confirm per field</span>
          </summary>
          <BriefPanel brief={brief} onConfirm={confirmBrief} />
        </details>
      ) : (
        <BriefPanel brief={brief} onConfirm={confirmBrief} />
      )
    )}
    <RequirementsBrowser doc={doc} bodies={bodies} {...requirements} />
    {section === 'all' && <DesignHistory doc={doc} {...history} />}
    {decisions && <ReferenceDecisions doc={doc} {...decisions} />}
  </>;
}
