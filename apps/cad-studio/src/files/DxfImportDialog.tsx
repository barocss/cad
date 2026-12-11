import { useEffect, useMemo, useState } from 'react';
import { fmt } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Icon } from '../ui/atoms';
import {
  DXF_DEFAULT_EXTRUDE_HEIGHT_MM,
  DXF_IMPORT_OUTPUT_MODES,
  DXF_IMPORT_PLANE_OPTIONS,
  DXF_IMPORT_TARGET_MODES,
  DXF_IMPORT_UNIT_OPTIONS,
  DXF_MAX_EXTRUDE_HEIGHT_MM,
  DXF_MIN_EXTRUDE_HEIGHT_MM,
  DXF_PREVIEW_VIEWBOX,
  evaluateDxfImportPreview,
  type DxfImportCommitOptions,
  type DxfImportOutputMode,
  type DxfImportPlaneId,
  type DxfImportPreview,
  type DxfImportTargetMode,
  type DxfImportUnitChoice,
  type DxfParsedSource,
} from './dxfImportModel';

export interface DxfImportQuestion {
  readonly name: string;
  readonly source: DxfParsedSource;
  readonly hasExistingNodes: boolean;
}

export interface DxfImportDialogProps {
  readonly ask: DxfImportQuestion;
  readonly onConfirm: (preview: DxfImportPreview, options: DxfImportCommitOptions) => void;
  readonly onCancel: () => void;
}

const SELECT_TRIGGER_CLS = 'h-7 text-[11px] bg-background/70 border-border/80 px-2';

export function DxfImportDialog({ ask, onConfirm, onCancel }: DxfImportDialogProps) {
  const { name, source, hasExistingNodes } = ask;
  const allLayerNames = useMemo(() => source.layers.map(l => l.name), [source.layers]);
  const [selectedLayers, setSelectedLayers] = useState<string[]>(allLayerNames);
  const [unit, setUnit] = useState<DxfImportUnitChoice>('auto');
  const [plane, setPlane] = useState<DxfImportPlaneId>('xy');
  const [outputMode, setOutputMode] = useState<DxfImportOutputMode>('extrude');
  const [targetMode, setTargetMode] = useState<DxfImportTargetMode>('new-part');
  const [extrudeHeightText, setExtrudeHeightText] = useState<string>(String(DXF_DEFAULT_EXTRUDE_HEIGHT_MM));
  const [centerOnOrigin, setCenterOnOrigin] = useState<boolean>(true);
  const [includeHatchBoundaries, setIncludeHatchBoundaries] = useState<boolean>(false);

  useEffect(() => {
    setSelectedLayers(source.layers.map(l => l.name));
  }, [source]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const preview = useMemo(
    () => evaluateDxfImportPreview(source, { unit, selectedLayers, includeHatchBoundaries }),
    [source, unit, selectedLayers, includeHatchBoundaries],
  );

  const parsedHeight = Number(extrudeHeightText);
  const validHeight = Number.isFinite(parsedHeight)
    && parsedHeight >= DXF_MIN_EXTRUDE_HEIGHT_MM
    && parsedHeight <= DXF_MAX_EXTRUDE_HEIGHT_MM;
  const canImport = preview.profileCount > 0 && (outputMode === 'sketch' || validHeight);

  const toggleLayer = (layerName: string) => {
    setSelectedLayers(prev =>
      prev.includes(layerName)
        ? prev.filter(item => item !== layerName)
        : [...prev, layerName],
    );
  };

  const handleConfirm = () => {
    if (!canImport) return;
    onConfirm(preview, {
      plane,
      outputMode,
      targetMode,
      extrudeHeightMM: validHeight ? parsedHeight : DXF_DEFAULT_EXTRUDE_HEIGHT_MM,
      centerOnOrigin,
    });
  };

  const { width: vw, height: vh } = DXF_PREVIEW_VIEWBOX;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[1px] p-4"
      role="presentation"
      data-dxf-import-backdrop="true"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        className="w-full max-w-[440px] rounded-xl border border-border bg-card text-foreground shadow-2xl overflow-hidden flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label="Import DXF"
        data-dxf-import-dialog="true"
        onKeyDown={event => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border/80 bg-muted/25">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="cad-sketch" small className="text-primary shrink-0" />
            <div className="min-w-0">
              <div className="text-[12px] font-semibold truncate">Import DXF · {name}.dxf</div>
              <div className="text-[10px] text-muted-foreground font-mono">
                DXF {source.versionLabel} · {source.totalEntities} entities · detected {source.detectedUnitLabel}
              </div>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 w-6 p-0 shrink-0"
            aria-label="Close DXF import"
            onClick={onCancel}
          >
            <Icon name="close" small />
          </Button>
        </div>

        <div className="p-3.5 flex flex-col gap-3 max-h-[80vh] overflow-y-auto">
          <div className="rounded-lg border border-border/80 bg-background/80 overflow-hidden">
            <div className="flex items-center justify-between px-2.5 py-1 border-b border-border/60 text-[10px] text-muted-foreground font-mono">
              <span data-dxf-profile-summary="true">
                {preview.profileCount} outer · {preview.holeCount} hole{preview.holeCount === 1 ? '' : 's'}
                {preview.openPathCount > 0 ? ` · ${preview.openPathCount} open` : ''}
              </span>
              <span data-dxf-bounds-summary="true">
                {preview.boundsMM ? `${fmt(preview.widthMM)} × ${fmt(preview.heightMM)} mm` : 'Empty selection'}
              </span>
            </div>
            <div className="relative flex items-center justify-center p-1.5 bg-slate-950/65">
              <svg
                className="w-full h-[146px] block"
                viewBox={`0 0 ${vw} ${vh}`}
                role="img"
                aria-label="DXF 2D profile preview"
                data-dxf-preview-svg="true"
              >
                <line x1={0} y1={vh / 2} x2={vw} y2={vh / 2} stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
                <line x1={vw / 2} y1={0} x2={vw / 2} y2={vh} stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
                {preview.outerSvgPaths.map((d, idx) => (
                  <path
                    key={`outer-${idx}`}
                    d={d}
                    fill="#3b82f6"
                    fillOpacity="0.14"
                    stroke="#60a5fa"
                    strokeWidth="1.6"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {preview.holeSvgPaths.map((d, idx) => (
                  <path
                    key={`hole-${idx}`}
                    d={d}
                    fill="#0f172a"
                    fillOpacity="0.82"
                    stroke="#22d3ee"
                    strokeWidth="1.4"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {preview.openSvgPaths.map((d, idx) => (
                  <path
                    key={`open-${idx}`}
                    d={d}
                    fill="none"
                    stroke="#94a3b8"
                    strokeWidth="1.15"
                    strokeDasharray="3 3"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
            </div>
          </div>

          {source.layers.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                <span>Layers ({selectedLayers.length}/{source.layers.length})</span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-5 px-1.5 text-[10px] font-medium text-primary"
                    onClick={() => setSelectedLayers(allLayerNames)}
                  >
                    All
                  </Button>
                  <span className="opacity-40">·</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-5 px-1.5 text-[10px] font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => setSelectedLayers([])}
                  >
                    None
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1 max-h-[68px] overflow-y-auto">
                {source.layers.map(layer => {
                  const active = selectedLayers.includes(layer.name);
                  return (
                    <Button
                      key={layer.name}
                      type="button"
                      variant={active ? 'secondary' : 'outline'}
                      size="sm"
                      data-dxf-layer-chip={layer.name}
                      aria-pressed={active}
                      className={
                        'h-6 px-2 py-0 text-[10.5px] gap-1 '
                        + (active ? 'border-primary/50 bg-primary/15 text-foreground' : 'text-muted-foreground')
                      }
                      onClick={() => toggleLayer(layer.name)}
                    >
                      <span className="truncate max-w-[140px]">{layer.name}</span>
                      <span className="font-mono text-[9.5px] opacity-70">{layer.entityCount}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Sketch Plane</span>
              <Select value={plane} onValueChange={value => setPlane(value as DxfImportPlaneId)}>
                <SelectTrigger className={SELECT_TRIGGER_CLS} aria-label="DXF sketch plane" data-dxf-plane-select="true">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DXF_IMPORT_PLANE_OPTIONS.map(option => (
                    <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">File Units</span>
              <Select value={unit} onValueChange={value => setUnit(value as DxfImportUnitChoice)}>
                <SelectTrigger className={SELECT_TRIGGER_CLS} aria-label="DXF file units" data-dxf-unit-select="true">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DXF_IMPORT_UNIT_OPTIONS.map(option => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.id === 'auto' ? `Auto (${source.detectedUnitLabel})` : option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 items-end">
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Import As</span>
              <div className="grid grid-cols-2 gap-1 rounded-md bg-muted/40 p-0.5 border border-border/70">
                {DXF_IMPORT_OUTPUT_MODES.map(mode => (
                  <Button
                    key={mode.id}
                    type="button"
                    size="sm"
                    variant={outputMode === mode.id ? 'default' : 'ghost'}
                    data-dxf-output-mode={mode.id}
                    aria-pressed={outputMode === mode.id}
                    className="h-6 px-1.5 py-0 text-[10.5px]"
                    onClick={() => setOutputMode(mode.id)}
                  >
                    {mode.id === 'extrude' ? 'Extrude' : '2D Sketch'}
                  </Button>
                ))}
              </div>
            </div>
            {outputMode === 'extrude' ? (
              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Extrude Height (mm)</span>
                <Input
                  type="number"
                  min={DXF_MIN_EXTRUDE_HEIGHT_MM}
                  max={DXF_MAX_EXTRUDE_HEIGHT_MM}
                  step="0.5"
                  aria-label="Extrude height in mm"
                  data-dxf-extrude-height="true"
                  className="h-7 text-[11px] font-mono bg-background/70"
                  value={extrudeHeightText}
                  onChange={event => setExtrudeHeightText(event.currentTarget.value)}
                />
              </label>
            ) : (
              <div className="text-[10.5px] text-muted-foreground pb-1.5">
                Creates an editable loop sketch ready for Extrude, Revolve, or Cut.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={centerOnOrigin}
                onChange={event => setCenterOnOrigin(event.currentTarget.checked)}
                data-dxf-center-origin="true"
                className="accent-primary"
              />
              <span>Center on origin</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground">
              <input
                type="checkbox"
                checked={includeHatchBoundaries}
                onChange={event => setIncludeHatchBoundaries(event.currentTarget.checked)}
                className="accent-primary"
              />
              <span>Include hatch loops</span>
            </label>
          </div>

          {hasExistingNodes && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-1.5">
              <span className="text-[10.5px] text-muted-foreground">Destination</span>
              <div className="flex items-center gap-1">
                {DXF_IMPORT_TARGET_MODES.map(mode => (
                  <Button
                    key={mode.id}
                    type="button"
                    size="sm"
                    variant={targetMode === mode.id ? 'secondary' : 'ghost'}
                    data-dxf-target-mode={mode.id}
                    aria-pressed={targetMode === mode.id}
                    className={
                      'h-6 px-2 py-0 text-[10.5px] '
                      + (targetMode === mode.id ? 'bg-primary/20 text-foreground border border-primary/40' : '')
                    }
                    onClick={() => setTargetMode(mode.id)}
                  >
                    {mode.label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {preview.profileCount === 0 && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive" role="alert">
              {preview.openPathCount > 0
                ? `Only ${preview.openPathCount} open path${preview.openPathCount === 1 ? '' : 's'} found on the selected layers. Select a layer with closed loops to import.`
                : 'No closed sketch profiles found on the selected layers.'}
            </div>
          )}
          {preview.warningCount > 0 && preview.warningSample && (
            <div className="text-[10px] text-muted-foreground truncate" title={preview.warningSample}>
              Note ({preview.warningCount} warning{preview.warningCount === 1 ? '' : 's'}): {preview.warningSample}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-3.5 py-2.5 border-t border-border/80 bg-muted/20">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canImport}
            data-dxf-import-confirm="true"
            onClick={handleConfirm}
          >
            {outputMode === 'extrude' ? 'Import & Extrude' : 'Import Sketch'}
          </Button>
        </div>
      </div>
    </div>
  );
}
