import { useState, type ComponentProps } from 'react';
import { commands, type Command, type Ctx } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type { ThreeMfObjectsMode } from '@barocss/cad-model/mfg';
import { Button } from '@/components/ui/button';
import { CheckboxField, FieldRow } from '@/components/ui/fields';
import { NativeSelect } from '@/components/ui/native-select';
import { PanelCard, PanelHeader, StatusBanner } from '@/components/ui/panel';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
            <PanelCard aria-label="3MF options">
              {exports.onThreeMfObjectsMode && (
                <FieldRow label="3MF objects">
                  <NativeSelect
                    className="w-full max-w-[168px] min-w-0"
                    aria-label="3MF object structure"
                    value={exports.threeMfObjectsMode ?? 'body'}
                    onChange={e => exports.onThreeMfObjectsMode!(e.target.value as ThreeMfObjectsMode)}
                  >
                    <option value="body">Per body</option>
                    <option value="component">Component (multi-material)</option>
                  </NativeSelect>
                </FieldRow>
              )}
              {exports.onThreeMfEmbedThumbnail && (
                <CheckboxField
                  label="3MF thumbnail"
                  aria-label="Embed PNG thumbnail in 3MF"
                  checked={exports.threeMfEmbedThumbnail ?? true}
                  onChange={e => exports.onThreeMfEmbedThumbnail!(e.target.checked)}
                />
              )}
            </PanelCard>
          )}
          {exports.slicer && (() => {
            const { config, busy: slicerBusy, lastHandoff, fileName, onConfig, onSend } = exports.slicer!;
            const uriPreview = buildSlicerHandoffUri(config, `${fileName}.${config.format}`);
            return (
              <PanelCard aria-label="Send to Slicer">
                <PanelHeader title="Send to Slicer" />
                <FieldRow label="Slicer app">
                  <Select
                    value={config.slicer}
                    disabled={slicerBusy}
                    onValueChange={value => onConfig({ slicer: value as SlicerId })}
                  >
                    <SelectTrigger className="w-full max-w-[168px]" aria-label="Slicer target">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SLICER_PRESETS.map(preset => (
                        <SelectItem key={preset.id} value={preset.id}>{preset.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldRow>
                <FieldRow label="Package">
                  <Select
                    value={config.format}
                    disabled={slicerBusy}
                    onValueChange={value => onConfig({ format: value as SlicerHandoffFormat })}
                  >
                    <SelectTrigger
                      className="w-full max-w-[168px]"
                      aria-label="Slicer package format"
                      title="Multi-material component 3MF (.3mf) or oriented STL (.stl)"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="3mf">Component 3MF (.3mf)</SelectItem>
                      <SelectItem value="stl">Oriented STL (.stl)</SelectItem>
                    </SelectContent>
                  </Select>
                </FieldRow>
                <CheckboxField
                  label="Auto-launch URI"
                  title="Attempt custom protocol URI launch in addition to downloading the oriented file"
                  aria-label="Auto-launch external slicer URI"
                  checked={config.autoLaunchUri}
                  disabled={slicerBusy}
                  onChange={e => onConfig({ autoLaunchUri: e.target.checked })}
                />
                <div className="muted text-[11px] break-all" aria-label="Slicer URI preview">
                  {uriPreview}
                </div>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="default" disabled={slicerBusy} onClick={onSend}>
                    <Icon name="print" small /> {slicerBusy ? 'Preparing…' : 'Send to Slicer'}
                  </Button>
                </div>
                {lastHandoff && (
                  <StatusBanner tone="ok" aria-label="Last slicer handoff">
                    Prepared {lastHandoff.fileName} for {lastHandoff.slicerLabel}
                    {lastHandoff.orientedToBed ? ' · Z=0 oriented' : ''}
                  </StatusBanner>
                )}
              </PanelCard>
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
