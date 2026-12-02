import { Profiler, type ComponentProps, type ReactNode, type Ref } from 'react';
import { ToolIconButton } from '@/components/ui/tool-button';
import { BODY_REVEAL_SCOPE } from '../app/bodyBrowserReveal';
import { NO_CUTS, NO_INSTANCES } from '../app/studioConstants';
import type { useBrowserActions } from '../app/useBrowserActions';
import { onBlockRender } from '../devRenders';
import { BodyBrowserRows } from './BodyBrowserRows';
import { BodySelectionQuery } from './BodySelectionQuery';
import { ConstructionPlaneBrowserRows, DirectBrowserRows, SkeletonBrowserRows, SketchBrowserRows } from './BrowserGeometryRows';
import { OutlinerCuts } from './OutlinerCuts';
import { OutlinerCanvases } from './OutlinerCanvases';
import { OutlinerInstances } from './OutlinerInstances';
import { OutlinerSectionViews } from './OutlinerSectionViews';
import type { NamedSectionViewsController } from '../state/useNamedSectionViews';
import type { ReferenceCanvasesController } from '../state/useReferenceCanvases';
import { iconFor } from './featureIcon';
import { Icon } from './atoms';
import { resolveBrowserBodyReadout } from './studioBodyReadout';

interface ModelBrowserProps {
  ref: Ref<HTMLElement>;
  embedded?: boolean;
  model: ComponentProps<typeof BodyBrowserRows>['model'] & {
    generation: number;
    renderedInstanceBodyCount?: number;
    instancesBusy?: boolean;
  };
  state: { open: boolean; toggle(): void; blocked: string | null; onCollapse(): void };
  actions: Pick<ReturnType<typeof useBrowserActions>, 'reveal' | 'queryOwner' | 'selectQueryMatches' | 'isolationAction'>;
  geometry: {
    bodies: Pick<ComponentProps<typeof BodyBrowserRows>, 'selection' | 'rows' | 'changes'>;
    sketches: ComponentProps<typeof SketchBrowserRows>;
    skeletons?: ComponentProps<typeof SkeletonBrowserRows>;
    instances: Pick<ComponentProps<typeof OutlinerInstances>, 'selection' | 'edit' | 'onPick' | 'onEdit' | 'onEditInPlace' | 'onToggleHidden' | 'onToggleGhost'>;
    cuts: Pick<ComponentProps<typeof OutlinerCuts>, 'editing' | 'onEdit' | 'onDelete'>;
    direct: Omit<ComponentProps<typeof DirectBrowserRows>, 'doc'>;
    locked: boolean;
  };
  sectionViews?: NamedSectionViewsController;
  referenceCanvases?: ReferenceCanvasesController;
  children?: ReactNode;
}

export function ModelBrowser({ ref, embedded = false, model, state, actions, geometry, sectionViews, referenceCanvases, children }: ModelBrowserProps) {
  const { doc, bodies, generation, fresh, busy, renderedInstanceBodyCount, instancesBusy } = model;
  const { open, toggle, blocked, onCollapse } = state;
  const { reveal, queryOwner, selectQueryMatches, isolationAction } = actions;
  const readout = resolveBrowserBodyReadout({
    rootBodyCount: bodies.length,
    instanceCount: doc.instances?.length ?? 0,
    renderedInstanceBodyCount,
    fresh,
    busy,
    instancesBusy,
  });
  const count = readout.count;
  const bodyRows = (
    <>
      <BodySelectionQuery key={generation} doc={doc} bodies={bodies} owner={queryOwner} blocked={blocked} onSelect={selectQueryMatches} />
      <BodyBrowserRows model={model} registerBodyRow={reveal.register} {...geometry.bodies} />
      <ConstructionPlaneBrowserRows doc={doc} editNode={geometry.bodies.rows.editNode} locked={geometry.locked} onEdit={(index, event) => geometry.bodies.changes.editFeature(index, -1, event)} />
      <SketchBrowserRows {...geometry.sketches} />
      {geometry.skeletons && <SkeletonBrowserRows {...geometry.skeletons} />}
      {!!doc.instances?.length && <div className="ol-head">Instances <span className="muted">{doc.instances.length}</span></div>}
      <OutlinerInstances instances={doc.instances ?? NO_INSTANCES} locked={geometry.locked} iconFor={iconFor}
        open={reveal.openPaths} onToggle={reveal.togglePath} registerRow={reveal.registerInstance} isolationAction={isolationAction} {...geometry.instances} />
      {!!doc.assemblyCuts?.length && <div className="ol-head">Cuts <span className="muted">{doc.assemblyCuts.length}</span></div>}
      <OutlinerCuts cuts={doc.assemblyCuts ?? NO_CUTS} instances={doc.instances ?? NO_INSTANCES} locked={geometry.locked} {...geometry.cuts} />
      <DirectBrowserRows doc={doc} {...geometry.direct} />
      {sectionViews && <OutlinerSectionViews sectionViews={sectionViews} locked={geometry.locked} />}
      {referenceCanvases && <OutlinerCanvases controller={referenceCanvases} locked={geometry.locked} />}
      {children}
    </>
  );
  if (embedded) {
    return (
      <Profiler id="outliner" onRender={onBlockRender}>
        <section ref={ref} className="left-tree-panel" aria-label="Model tree">
          <div className="card-title">
            <span>BODIES</span>
            <span className="muted" aria-busy={!readout.fresh}>{readout.fresh ? `${count}` : readout.busy ? '…' : 'stale'}</span>
            <ToolIconButton size="tiny" aria-label="Show selection in Tree" title={blocked ?? BODY_REVEAL_SCOPE}
              onPointerDown={reveal.pointerDown} onClick={reveal.reveal}><Icon name="search" small /></ToolIconButton>
          </div>
          {reveal.feedback && <div role="status" className="small muted" aria-label="Find selection in Tree">{reveal.feedback}</div>}
          {bodyRows}
        </section>
      </Profiler>
    );
  }
  return <Profiler id="outliner" onRender={onBlockRender}>
    <aside ref={ref} className={'card outliner' + (open ? '' : ' closed')} aria-label="Browser">
      <div className="card-title">BROWSER <span className="muted" aria-busy={!readout.fresh}>{readout.scopeLabel} · {readout.fresh ? `${count} bod${count === 1 ? 'y' : 'ies'}` : readout.busy ? 'evaluating…' : 'not up to date'}</span>
        <ToolIconButton size="tiny" aria-label="Show selection in Browser" title={blocked ?? BODY_REVEAL_SCOPE}
          onPointerDown={reveal.pointerDown} onClick={reveal.reveal}><Icon name="search" small /></ToolIconButton>
        <ToolIconButton data-reference-return size="tiny" aria-label={open ? 'Collapse the browser' : 'Expand the browser'} onClick={() => {
          if (open) onCollapse();
          toggle();
        }}><Icon name={open ? 'left_panel_close' : 'left_panel_open'} small /></ToolIconButton>
      </div>
      {reveal.feedback && <div role="status" className="small muted" aria-label="Find selection in Browser">{reveal.feedback}</div>}
      {open && bodyRows}
    </aside>
  </Profiler>;
}
