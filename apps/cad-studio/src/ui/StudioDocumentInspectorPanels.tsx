import type { ComponentProps, ReactNode } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { StudioNotice } from '../app/studioNotice';
import { BomPanel } from './BomPanel';
import { LibraryPanel } from './LibraryPanel';
import { ParametersPanel } from './ParametersPanel';
import { RebuildPanel } from './RebuildPanel';
import { VariantsPanel } from './VariantsPanel';

type Panel = 'bom' | 'rebuild' | 'variants' | 'library' | 'parameters';
interface Props {
  model: { doc: StudioDoc; name: string; session: number; showPanels: boolean };
  open: Record<Panel, boolean>;
  setOpen: Record<Panel, (open: boolean) => void>;
  evaluate: ComponentProps<typeof BomPanel>['evaluate'];
  rebuild: Omit<ComponentProps<typeof RebuildPanel>, 'onClose'>;
  variants: ComponentProps<typeof VariantsPanel>['variants'];
  parameters: Pick<ComponentProps<typeof ParametersPanel>, 'onChange' | 'onError'>;
  library: { applyFitTables(next: StudioDoc): void; exportQuote(): void };
  commit(next: StudioDoc, capture?: boolean): boolean;
  notice(next: StudioNotice): void;
  children: ReactNode;
}

export function StudioDocumentInspectorPanels({ model, open, setOpen, evaluate, rebuild, variants, parameters, library, commit, notice, children }: Props) {
  const { doc, name, session, showPanels } = model;
  const diagnostics = showPanels && !open.library && !open.parameters;
  const rebuildAndVariants = diagnostics && !open.bom;
  return <>
    {diagnostics && open.bom && <BomPanel doc={doc} name={name} evaluate={evaluate}
      onCommit={next => commit(next, false)} onClose={() => setOpen.bom(false)}
      onError={(title, hint) => notice({ title, hint, detail: '', documentSource: { doc, name } })} />}
    {rebuildAndVariants && open.rebuild && <RebuildPanel {...rebuild} onClose={() => setOpen.rebuild(false)} />}
    {children}
    {rebuildAndVariants && open.variants && <VariantsPanel doc={doc} variants={variants}
      onCommit={next => commit(next, false)} onError={hint => notice({ title: 'Variants: refused', hint, detail: '' })}
      onClose={() => setOpen.variants(false)} />}
    {showPanels && open.library && !open.parameters && <LibraryPanel doc={doc} documentSession={session}
      onCommit={next => commit(next)} onFitTableCommit={next => { void library.applyFitTables(next); }}
      onClose={() => setOpen.library(false)} onError={(title, hint) => notice({ title, hint, detail: '' })}
      onQuote={() => { void library.exportQuote(); }} />}
    {showPanels && open.parameters && <ParametersPanel doc={doc} {...parameters} onClose={() => setOpen.parameters(false)} />}
  </>;
}
