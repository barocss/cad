import type { ComponentProps } from 'react';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { Button } from '@/components/ui/button';
import { MANUFACTURE_TABS, type ManufactureTab } from '../app/workspaceIa';
import { CamPanel } from '../viewport/CamPanel';
import { PrintPanel } from '../viewport/PrintPanel';
import type { MapKind } from '../viewport/scalarMaps';
import { Icon } from './atoms';
import { commandIconName } from './commandIcons';

export interface ManufactureWorkspacePanelProps {
  tab: ManufactureTab;
  onTab(tab: ManufactureTab): void;
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  ctx: Ctx;
  onStartCommand(command: Command): void;
  print: ComponentProps<typeof PrintPanel>;
  cam: ComponentProps<typeof CamPanel>;
  exports: {
    threeMf(): void;
    stl(): void;
  };
  sheet: {
    openFlatPattern(): void;
    hasSheetBody: boolean;
  };
  frame: {
    openCutList(): void;
    hasFrameBody: boolean;
  };
  mould: {
    mapKind: MapKind | 'parting' | 'halves' | null;
    onMapKind(kind: MapKind | 'parting' | 'halves' | null): void;
    hasPull: boolean;
  };
}

const findCmd = (id: string) => commands.find(c => c.id === id);

function QuickCommandButtons({
  ids,
  ctx,
  onStart,
}: {
  ids: readonly string[];
  ctx: Ctx;
  onStart(command: Command): void;
}) {
  return (
    <div className="mfg-cmd-grid">
      {ids.map(id => {
        const cmd = findCmd(id);
        if (!cmd) return null;
        const avail = cmd.available(ctx);
        return (
          <Button
            key={id}
            size="sm"
            variant="outline"
            disabled={!avail.ok}
            title={avail.ok ? cmd.hint ?? cmd.label : avail.reason}
            className="mfg-cmd-btn"
            onClick={() => onStart(cmd)}
          >
            <Icon name={commandIconName(cmd.id, cmd.icon)} small />
            <span>{cmd.label}</span>
          </Button>
        );
      })}
    </div>
  );
}

/**
 * Single-purpose Manufacture Workspace Inspector (#934):
 * Consolidates 3D Print / 3MF / Hollow / Lattice / Bed-Split, Sheet Metal Flat Pattern,
 * Frame Cut-List, Mould/Casting, and CAM (badged Beta Preview · Not for Production).
 */
export function ManufactureWorkspacePanel({
  tab,
  onTab,
  ctx,
  onStartCommand,
  print,
  cam,
  exports,
  sheet,
  frame,
  mould,
}: ManufactureWorkspacePanelProps) {
  return (
    <aside className="card props mfg-panel" aria-label="Manufacture" data-manufacture-panel>
      <div className="card-title">
        <span>MANUFACTURE</span>
        {tab === 'cam' && <span className="mfg-beta-pill">Beta</span>}
      </div>

      <div className="mfg-tabs" role="tablist" aria-label="Manufacture discipline">
        {MANUFACTURE_TABS.map(item => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={'mfg-tab' + (active ? ' on' : '')}
              onClick={() => onTab(item.id)}
            >
              <span>{item.label}</span>
              {item.badge && <span className="mfg-beta-pill">{item.badge}</span>}
            </button>
          );
        })}
      </div>

      {tab === 'print' && (
        <div className="mfg-section" role="tabpanel" aria-label="Print">
          <QuickCommandButtons ids={['hollow', 'lattice', 'split-bed']} ctx={ctx} onStart={onStartCommand} />
          <div className="mfg-actions-row">
            <Button size="sm" variant="default" onClick={exports.threeMf}>
              <Icon name="download" small /> Export 3MF
            </Button>
            <Button size="sm" variant="outline" onClick={exports.stl}>
              <Icon name="download" small /> STL
            </Button>
          </div>
          <PrintPanel {...print} />
        </div>
      )}

      {tab === 'cam' && (
        <div className="mfg-section" role="tabpanel" aria-label="CAM">
          <div className="mfg-beta-banner" role="note">
            <span className="nfp-chip">Beta Preview · Not for Production</span>
            <span className="muted">Display simulation only</span>
          </div>
          <CamPanel {...cam} />
        </div>
      )}

      {tab === 'sheet' && (
        <div className="mfg-section" role="tabpanel" aria-label="Sheet Metal">
          <div className="mfg-actions-row">
            <Button size="sm" variant="default" disabled={!sheet.hasSheetBody} onClick={sheet.openFlatPattern}>
              <Icon name="square_foot" small /> Flat Pattern
            </Button>
          </div>
          <QuickCommandButtons
            ids={['sheet-plate', 'sheet-profile', 'sheet-flange', 'sheet-path-flange', 'sheet-bead', 'sheet-corner-relief', 'tab-and-slot', 'finger-joint', 'dogbone']}
            ctx={ctx}
            onStart={onStartCommand}
          />
        </div>
      )}

      {tab === 'frame' && (
        <div className="mfg-section" role="tabpanel" aria-label="Structural Frames">
          <div className="mfg-actions-row">
            <Button size="sm" variant="default" disabled={!frame.hasFrameBody} onClick={frame.openCutList}>
              <Icon name="list" small /> Cut List
            </Button>
          </div>
          <QuickCommandButtons
            ids={['frame', 'frame-member', 'gusset', 'end-cap', 'weld-bead']}
            ctx={ctx}
            onStart={onStartCommand}
          />
        </div>
      )}

      {tab === 'mould' && (
        <div className="mfg-section" role="tabpanel" aria-label="Mould & Casting">
          <div className="mfg-actions-row">
            <Button
              size="sm"
              variant={mould.mapKind === 'draft' ? 'default' : 'outline'}
              disabled={!mould.hasPull}
              onClick={() => mould.onMapKind(mould.mapKind === 'draft' ? null : 'draft')}
            >
              Draft Map
            </Button>
            <Button
              size="sm"
              variant={mould.mapKind === 'parting' ? 'default' : 'outline'}
              disabled={!mould.hasPull}
              onClick={() => mould.onMapKind(mould.mapKind === 'parting' ? null : 'parting')}
            >
              Parting
            </Button>
            <Button
              size="sm"
              variant={mould.mapKind === 'halves' ? 'default' : 'outline'}
              disabled={!mould.hasPull}
              onClick={() => mould.onMapKind(mould.mapKind === 'halves' ? null : 'halves')}
            >
              Halves
            </Button>
          </div>
          <QuickCommandButtons ids={['draft', 'split']} ctx={ctx} onStart={onStartCommand} />
        </div>
      )}
    </aside>
  );
}
