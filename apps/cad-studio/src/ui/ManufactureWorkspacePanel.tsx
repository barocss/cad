import { useState, type ComponentProps } from 'react';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type { ThreeMfObjectsMode } from '@barocss/cad-model/mfg';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { MANUFACTURE_TABS, type ManufactureTab } from '../app/workspaceIa';
import {
  SLICER_PRESETS,
  buildSlicerHandoffUri,
  type SlicerHandoffConfig,
  type SlicerHandoffRecord,
  type SlicerId,
  type SlicerHandoffFormat,
} from '../files/slicerHandoff';
import { CamPanel } from '../viewport/CamPanel';
import { PrintPanel } from '../viewport/PrintPanel';
import type { MapKind } from '../viewport/scalarMaps';
import { Icon } from './atoms';
import { commandIconName } from './commandIcons';
import {
  DEFAULT_MANUFACTURE_COST_QUOTE,
  ManufactureCostDfmPanel,
  type ManufactureCostQuoteState,
} from './ManufactureCostDfmPanel';
import { ManufactureCamAdvancedPanel } from './ManufactureCamAdvancedPanel';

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
    threeMfObjectsMode?: ThreeMfObjectsMode;
    onThreeMfObjectsMode?(mode: ThreeMfObjectsMode): void;
    threeMfEmbedThumbnail?: boolean;
    onThreeMfEmbedThumbnail?(embed: boolean): void;
    slicer?: {
      config: SlicerHandoffConfig;
      busy: boolean;
      lastHandoff: SlicerHandoffRecord | null;
      fileName: string;
      onConfig(patch: Partial<SlicerHandoffConfig>): void;
      onSend(): void;
    };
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
  doc,
  bodies,
  ctx,
  onStartCommand,
  print,
  cam,
  exports,
  sheet,
  frame,
  mould,
}: ManufactureWorkspacePanelProps) {
  const [costQuote, setCostQuote] = useState<ManufactureCostQuoteState>(DEFAULT_MANUFACTURE_COST_QUOTE);
  return (
    <aside className="card props mfg-panel" aria-label="Manufacture" data-manufacture-panel>
      <div className="card-title">
        <span>MANUFACTURE</span>
        {tab === 'cam' && <span className="mfg-beta-pill">Beta</span>}
      </div>

      <div
        className="mfg-tabs"
        role="tablist"
        aria-label="Manufacture discipline"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}
      >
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
          {(exports.onThreeMfObjectsMode || exports.onThreeMfEmbedThumbnail) && (
            <div className="card" aria-label="3MF options" style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {exports.onThreeMfObjectsMode && (
                <label className="kv" style={{ alignItems: 'center' }}>
                  <span>3MF objects</span>
                  <NativeSelect
                    className="w-[152px] max-w-[62%] min-w-0"
                    aria-label="3MF object structure"
                    value={exports.threeMfObjectsMode ?? 'body'}
                    onChange={e => exports.onThreeMfObjectsMode!(e.target.value as ThreeMfObjectsMode)}
                  >
                    <option value="body">Per body</option>
                    <option value="component">Component (multi-material)</option>
                  </NativeSelect>
                </label>
              )}
              {exports.onThreeMfEmbedThumbnail && (
                <label className="kv" style={{ alignItems: 'center' }}>
                  <span>3MF thumbnail</span>
                  <input
                    type="checkbox"
                    aria-label="Embed PNG thumbnail in 3MF"
                    checked={exports.threeMfEmbedThumbnail ?? true}
                    onChange={e => exports.onThreeMfEmbedThumbnail!(e.target.checked)}
                  />
                </label>
              )}
            </div>
          )}
          {exports.slicer && (() => {
            const { config, busy: slicerBusy, lastHandoff, fileName, onConfig, onSend } = exports.slicer!;
            const uriPreview = buildSlicerHandoffUri(config, `${fileName}.${config.format}`);
            return (
              <div className="card" aria-label="Send to Slicer" style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="card-title" style={{ marginBottom: 0 }}>SEND TO SLICER</div>
                <label className="kv" style={{ alignItems: 'center' }}>
                  <span>Slicer app</span>
                  <NativeSelect
                    className="w-[152px] max-w-[62%] min-w-0"
                    aria-label="Slicer target"
                    value={config.slicer}
                    disabled={slicerBusy}
                    onChange={e => onConfig({ slicer: e.target.value as SlicerId })}
                  >
                    {SLICER_PRESETS.map(preset => (
                      <option key={preset.id} value={preset.id}>{preset.label}</option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="kv" style={{ alignItems: 'center' }}>
                  <span>Package</span>
                  <NativeSelect
                    className="w-[164px] max-w-[66%] min-w-0"
                    aria-label="Slicer package format"
                    title="Multi-material component 3MF (.3mf) or oriented STL (.stl)"
                    value={config.format}
                    disabled={slicerBusy}
                    onChange={e => onConfig({ format: e.target.value as SlicerHandoffFormat })}
                  >
                    <option value="3mf">Component 3MF (.3mf)</option>
                    <option value="stl">Oriented STL (.stl)</option>
                  </NativeSelect>
                </label>
                <label className="kv" title="Attempt custom protocol URI launch in addition to downloading the oriented file">
                  <span>Auto-launch URI</span>
                  <input
                    type="checkbox"
                    aria-label="Auto-launch external slicer URI"
                    checked={config.autoLaunchUri}
                    disabled={slicerBusy}
                    onChange={e => onConfig({ autoLaunchUri: e.target.checked })}
                  />
                </label>
                <div className="muted" style={{ fontSize: 11, overflowWrap: 'anywhere' }} aria-label="Slicer URI preview">
                  {uriPreview}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Button size="sm" variant="default" disabled={slicerBusy} onClick={onSend}>
                    <Icon name="print" small /> {slicerBusy ? 'Preparing…' : 'Send to Slicer'}
                  </Button>
                </div>
                {lastHandoff && (
                  <div className="muted" role="status" aria-label="Last slicer handoff" style={{ fontSize: 12 }}>
                    Prepared {lastHandoff.fileName} for {lastHandoff.slicerLabel}
                    {lastHandoff.orientedToBed ? ' · Z=0 oriented' : ''}
                  </div>
                )}
              </div>
            );
          })()}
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
          <ManufactureCamAdvancedPanel bodies={bodies} />
        </div>
      )}

      {tab === 'cost' && (
        <ManufactureCostDfmPanel
          doc={doc}
          bodies={bodies}
          quote={costQuote}
          onQuoteChange={patch => setCostQuote(prev => ({ ...prev, ...patch }))}
        />
      )}

      {tab === 'sheet' && (
        <div className="mfg-section" role="tabpanel" aria-label="Sheet Metal">
          <div className="mfg-actions-row">
            <Button size="sm" variant="default" disabled={!sheet.hasSheetBody} onClick={sheet.openFlatPattern}>
              <Icon name="square_foot" small /> Flat Pattern
            </Button>
          </div>
          <QuickCommandButtons
            ids={['sheet-plate', 'sheet-profile', 'sheet-convert', 'sheet-flange', 'sheet-bend', 'sheet-hem', 'sheet-jog', 'sheet-path-flange', 'sheet-lofted-flange', 'sheet-gusset', 'sheet-bead', 'sheet-louver', 'sheet-bridge-lance', 'sheet-extruded-hole', 'sheet-knockout', 'sheet-card-guide', 'sheet-half-shear', 'sheet-lance-tab', 'sheet-flat-cut', 'sheet-dimple', 'sheet-perforate', 'sheet-corner-relief', 'tab-and-slot', 'finger-joint', 'dogbone']}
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
