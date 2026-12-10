import { Profiler, useCallback, useMemo, type ComponentProps, type ReactNode, type Ref } from 'react';
import { constructionPlaneIndices } from '@barocss/cad-model/engine';
import { ToolIconButton } from '@/components/ui/tool-button';
import { BODY_REVEAL_SCOPE } from '../app/bodyBrowserReveal';
import { NO_CUTS, NO_INSTANCES } from '../app/studioConstants';
import type { useBrowserActions } from '../app/useBrowserActions';
import { onBlockRender } from '../devRenders';
import { renderBodyTreeRow, useBodyRowRenderers, type BodyBrowserRows } from './BodyBrowserRows';
import { BodySelectionQuery } from './BodySelectionQuery';
import { SavedBodySelections } from './SavedBodySelections';
import { ConstructionPlaneRow, DirectRow, SkeletonRow, SketchRow, type DirectBrowserRows, type SkeletonBrowserRows, type SketchBrowserRows } from './BrowserGeometryRows';
import { CutRow, type OutlinerCuts } from './OutlinerCuts';
import { CanvasesHead, CanvasRow } from './OutlinerCanvases';
import { renderInstanceTreeRow, useInstanceRowState, type OutlinerInstances } from './OutlinerInstances';
import { SectionViewAddRow, SectionViewRow, SectionViewsHead, useSectionViewsUi } from './OutlinerSectionViews';
import { ModelTree } from './modelTree/ModelTree';
import { flattenModelTree, type ModelTreeRow, type ModelTreeSection } from './modelTree/modelTreeModel';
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
      <ModelTreeRows key={`model-tree:${generation}`} model={model} reveal={reveal} isolationAction={isolationAction} geometry={geometry} sectionViews={sectionViews} referenceCanvases={referenceCanvases}
        label={embedded ? 'Model tree' : 'Browser'} hideBodiesHead={embedded} />
      <div className="ol-tools-footer">
        <BodySelectionQuery key={generation} doc={doc} bodies={bodies} owner={queryOwner} blocked={blocked} onSelect={selectQueryMatches} />
        <SavedBodySelections
          doc={doc}
          bodies={bodies}
          selectedBodyIndices={geometry.bodies.selection.bodies}
          owner={queryOwner}
          blocked={blocked}
          onSelect={selectQueryMatches}
          onCommit={geometry.bodies.changes.commit}
        />
      </div>
      {children}
    </>
  );
  if (embedded) {
    return (
      <Profiler id="outliner" onRender={onBlockRender}>
        <section ref={ref} className="left-tree-panel" aria-label="Model tree">
          <div className="card-title">
            <span className="inline-flex items-center gap-1.5">
              <span>BODIES</span>
              <span className="left-nav-badge" aria-busy={!readout.fresh}>{readout.fresh ? `${count}` : readout.busy ? '…' : 'stale'}</span>
            </span>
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


const NO_SKELETONS: readonly never[] = [];
const NO_DIRECT: readonly never[] = [];
const HEAD_LABELS: Record<Exclude<ModelTreeSection, 'sections' | 'canvases' | 'instances' | 'cuts'>, string> = {
  bodies: 'Bodies', planes: 'Construction planes', sketches: 'Sketches', skeletons: 'Skeletons', direct: 'Curves and surfaces',
};

/**
 * Every Model tree section as ONE flattened, virtualized tree (modelTree/modelTreeModel.ts + ModelTree.tsx). Each row
 * is drawn by the section's own row component, so looks, labels, data attributes and behaviors are those of the
 * per-section lists this replaces.
 */
function ModelTreeRows({ model, reveal, isolationAction, geometry, sectionViews, referenceCanvases, label, hideBodiesHead = false }: Pick<ModelBrowserProps, 'model' | 'geometry' | 'sectionViews' | 'referenceCanvases'> & {
  reveal: ModelBrowserProps['actions']['reveal'];
  isolationAction: ModelBrowserProps['actions']['isolationAction'];
  label: string;
  hideBodiesHead?: boolean;
}) {
  const { doc, bodies, fresh } = model;
  const body = useBodyRowRenderers({ model, registerBodyRow: reveal.register, ...geometry.bodies });
  const instances = doc.instances ?? NO_INSTANCES, cuts = doc.assemblyCuts ?? NO_CUTS;
  const instanceSelection = geometry.instances.selection;
  const instanceState = useInstanceRowState(instanceSelection);
  const sectionUi = useSectionViewsUi(sectionViews);
  const planes = useMemo(() => constructionPlaneIndices(doc.nodes), [doc.nodes]);
  const skeletons = geometry.skeletons?.items ?? NO_SKELETONS;
  const direct = doc.direct?.objects ?? NO_DIRECT;
  const sketchReaders = useMemo(() => new Set(geometry.sketches.highlightedIndices ?? []), [geometry.sketches.highlightedIndices]);
  const views = sectionViews?.views;
  const rows = useMemo(() => flattenModelTree({
    bodies, fresh, expandedBodies: body.expandedSet, bodySteps: body.stepsOf,
    bodyGroupOf: body.groupOf, collapsedBodyGroups: body.collapsedGroups,
    planes, sketches: geometry.sketches.indices, skeletons,
    instances, openPaths: reveal.openPaths, singleSelectedInstance: instanceState.singleSelectedId,
    cuts, direct, sectionViews: views && { views, adding: sectionUi.adding }, canvases: referenceCanvases?.canvases,
  }), [bodies, fresh, body.expandedSet, body.stepsOf, body.groupOf, body.collapsedGroups, planes, geometry.sketches.indices, skeletons, instances, reveal.openPaths,
    instanceState.singleSelectedId, cuts, direct, views, sectionUi.adding, referenceCanvases?.canvases]);

  const instanceProps = { instances, locked: geometry.locked, iconFor, open: reveal.openPaths, onToggle: reveal.togglePath, registerRow: reveal.registerInstance,
    isolationAction, ...geometry.instances };
  const renderRow = (row: ModelTreeRow): ReactNode => {
    const { data } = row;
    switch (data.kind) {
      case 'head':
        switch (data.section) {
          case 'bodies': return hideBodiesHead ? null : <div className="ol-head">{HEAD_LABELS.bodies}</div>;
          case 'instances': return <div className="ol-head">Instances <span className="muted">{data.count}</span></div>;
          case 'cuts': return <div className="ol-head">Cuts <span className="muted">{data.count}</span></div>;
          case 'sections': return sectionViews ? <SectionViewsHead sectionViews={sectionViews} locked={geometry.locked} ui={sectionUi} /> : null;
          case 'canvases': return referenceCanvases ? <CanvasesHead controller={referenceCanvases} locked={geometry.locked} /> : null;
          default: return <div className="ol-head">{HEAD_LABELS[data.section]}</div>;
        }
      case 'body-group': case 'body': case 'body-step': return renderBodyTreeRow(body, row);
      case 'plane': return <ConstructionPlaneRow doc={doc} index={data.node} editNode={geometry.bodies.rows.editNode} locked={geometry.locked}
        onEdit={(index, event) => geometry.bodies.changes.editFeature(index, -1, event)} />;
      case 'sketch': return <SketchRow index={data.node} selected={geometry.sketches.selected} readers={sketchReaders} onPick={geometry.sketches.onPick} />;
      case 'skeleton': return geometry.skeletons ? <SkeletonRow item={skeletons[data.itemIndex]} selected={geometry.skeletons.selected} onPick={geometry.skeletons.onPick}
        onToggleHidden={geometry.skeletons.onToggleHidden} onEdit={geometry.skeletons.onEdit} /> : null;
      case 'instance': case 'instance-nested': case 'instance-bearing': return renderInstanceTreeRow(instanceProps, instanceState, row);
      case 'cut': return <CutRow cut={cuts[data.cutIndex]} instances={instances} locked={geometry.locked} {...geometry.cuts} />;
      case 'direct': return <DirectRow doc={doc} object={direct[data.objectIndex]} {...geometry.direct} />;
      case 'section-add': return sectionViews ? <SectionViewAddRow sectionViews={sectionViews} locked={geometry.locked} ui={sectionUi} /> : null;
      case 'section-view': return sectionViews ? <SectionViewRow view={sectionViews.views[data.viewIndex]} sectionViews={sectionViews} locked={geometry.locked} ui={sectionUi} /> : null;
      case 'canvas': return referenceCanvases ? <CanvasRow canvas={referenceCanvases.canvases[data.canvasIndex]} controller={referenceCanvases} locked={geometry.locked} /> : null;
    }
  };

  // Inline editors stay mounted while scrolled away (their input owns focus and pending text).
  const pinned = useMemo(() => [
    ...(body.renaming ? [`body:${body.renaming}`] : []),
    ...(sectionUi.adding ? ['section-add'] : []),
    ...(sectionUi.editingId ? [`section:${sectionUi.editingId}`] : []),
  ], [body.renaming, sectionUi.adding, sectionUi.editingId]);
  const { setOpen, setGroupOpen, expandable } = body, { togglePath } = reveal;
  const expandableOf = useCallback((row: ModelTreeRow) => (
    row.data.kind === 'body' ? expandable(row.data.bodyIndex)
      : row.data.kind === 'body-group' ? true
      : undefined
  ), [expandable]);
  const onExpand = useCallback((row: ModelTreeRow, expand: boolean) => {
    const { data } = row;
    if (data.kind === 'body-group') {
      setGroupOpen(data.group, expand);
      return true;
    }
    if (data.kind === 'body') {
      if (!expandable(data.bodyIndex)) return false;
      setOpen(data.bodyKey, expand);
      return true;
    }
    if ((data.kind === 'instance' || data.kind === 'instance-nested') && row.expandable && !!row.expanded !== expand) {
      togglePath(data.path);
      return true;
    }
    return false;
  }, [expandable, setGroupOpen, setOpen, togglePath]);
  return <ModelTree label={label} rows={rows} renderRow={renderRow} pinnedKeys={pinned} expandableOf={expandableOf} onExpand={onExpand} handleRef={reveal.registerTree} />;
}
