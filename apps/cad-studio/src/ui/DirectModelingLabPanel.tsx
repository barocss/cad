import { useEffect, useMemo, useState } from 'react';
import {
  DIRECT_MODELING_STAGES,
  buildDirectModelingStudioDoc,
  getDirectModelingStageSummary,
  runDirectModelingStressSuite,
  type DirectModelingStageId,
  type DirectModelingStressReport,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  PUSH_PULL_STEP_PRESETS,
  findPromotableDirectNodes,
  listDocumentOutputKeys,
  listOutputFaceOptions,
  runDirectPushPull,
  runFreezeHistory,
  runPromoteDirectNode,
} from './directHistoryBridgePanelModel';
import { FacetCsgClearanceSection } from './FacetCsgClearanceSection';
import { RectangularReliefSection } from './RectangularReliefSection';

export interface DirectModelingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type DirectLabTab = 'hybrid-bridge' | 'relief' | 'auto-reblend' | 'facet-csg';

export function DirectModelingLabPanel({ doc, onCommit }: DirectModelingLabPanelProps) {
  const [tab, setTab] = useState<DirectLabTab>('hybrid-bridge');

  // Hybrid Direct-to-History Bridge state
  const outputKeys = useMemo(() => listDocumentOutputKeys(doc), [doc]);
  const [outputKey, setOutputKey] = useState<string>(() => outputKeys[0] ?? '');
  const faceOptions = useMemo(() => listOutputFaceOptions(doc, outputKey), [doc, outputKey]);
  const [faceName, setFaceName] = useState<string>(() => faceOptions[0]?.nativeName ?? '');
  const [distanceText, setDistanceText] = useState('2');
  const [paramNameText, setParamNameText] = useState('');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const promotableNodes = useMemo(() => findPromotableDirectNodes(doc), [doc]);

  useEffect(() => {
    if (outputKeys.length === 0) {
      setOutputKey('');
    } else if (!outputKeys.includes(outputKey)) {
      setOutputKey(outputKeys[0]);
    }
  }, [outputKeys, outputKey]);

  useEffect(() => {
    if (faceOptions.length === 0) {
      setFaceName('');
    } else if (!faceOptions.some((f) => f.nativeName === faceName)) {
      setFaceName(faceOptions[0].nativeName);
    }
  }, [faceOptions, faceName]);

  // Existing G1/G2 Auto-Reblend suite state
  const [stageId, setStageId] = useState<DirectModelingStageId>('top-g1-g2-reblend');
  const [report, setReport] = useState<DirectModelingStressReport | null>(null);
  const stage = useMemo(() => getDirectModelingStageSummary(stageId), [stageId]);

  const handlePushPull = (overrideDistance?: number) => {
    setErrorText(null);
    setStatusNote(null);
    try {
      const dist = overrideDistance ?? Number(distanceText);
      const res = runDirectPushPull(doc, {
        outputKey,
        faceName,
        distance: dist,
        parameterName: paramNameText,
      });
      onCommit(res.doc);
      setStatusNote(
        res.outcome === 'coalesced'
          ? `Coalesced into existing direct edit (${res.parameterName ?? 'numeric'})`
          : res.outcome === 'cancelled-noop'
            ? 'Edit cancelled back to zero (removed no-op node)'
            : `Appended direct push-pull${res.parameterName ? ` bound to ${res.parameterName}` : ''}`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePromote = (nodeIndex: number, defaultParam: string) => {
    setErrorText(null);
    setStatusNote(null);
    try {
      const next = runPromoteDirectNode(doc, nodeIndex, defaultParam);
      onCommit(next);
      setStatusNote(`Promoted feature to live parameter ${defaultParam}`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFreezeHistory = () => {
    setErrorText(null);
    setStatusNote(null);
    try {
      const res = runFreezeHistory(doc, outputKey);
      onCommit(res.doc);
      setStatusNote(`Frozen ${res.collapsedNodeCount} history features into 1 lossless base-feature B-rep`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const loadStage = (nextId: DirectModelingStageId) => {
    setStageId(nextId);
    onCommit(buildDirectModelingStudioDoc(nextId), true);
  };

  const runSuite = () => {
    onCommit(buildDirectModelingStudioDoc(stageId), true);
    setReport(runDirectModelingStressSuite());
  };

  return (
    <div className="flex flex-col gap-2.5" data-direct-modeling-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'hybrid-bridge'}
          onClick={() => setTab('hybrid-bridge')}
          cadTabId="direct-hybrid-bridge"
        >
          Hybrid
        </DockTab>
        <DockTab
          active={tab === 'relief'}
          onClick={() => setTab('relief')}
          cadTabId="direct-relief"
        >
          Relief
        </DockTab>
        <DockTab
          active={tab === 'auto-reblend'}
          onClick={() => setTab('auto-reblend')}
          cadTabId="direct-auto-reblend"
        >
          Reblend
        </DockTab>
        <DockTab
          active={tab === 'facet-csg'}
          onClick={() => setTab('facet-csg')}
          cadTabId="direct-facet-csg"
        >
          Mesh CSG
        </DockTab>
      </DockTabs>

      {tab === 'facet-csg' ? (
        <FacetCsgClearanceSection onCommit={onCommit} />
      ) : tab === 'hybrid-bridge' ? (
        <div className="flex flex-col gap-2.5">
          <InspectorSection
            title="Live Model History"
            meta={
              <Badge variant="outline" className="font-mono text-[10px]">
                {doc.nodes.length} node{doc.nodes.length === 1 ? '' : 's'}
              </Badge>
            }
          >
            <MetricGrid>
              <MetricCard label="Outputs" value={outputKeys.length} />
              <MetricCard label="Parameters" value={Object.keys(doc.parameters).length} />
            </MetricGrid>
          </InspectorSection>

          <InspectorSection title="Coalescing Push-Pull Face">
            {outputKeys.length > 1 && (
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Output Body</span>
                <NativeSelect
                  value={outputKey}
                  onChange={(e) => setOutputKey(e.target.value)}
                  className="h-7 text-[11px]"
                >
                  {outputKeys.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            )}

            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Target Planar Face</span>
              <NativeSelect
                value={faceName}
                onChange={(e) => setFaceName(e.target.value)}
                className="h-7 text-[11px]"
                data-cad-field="direct-bridge-face"
              >
                {faceOptions.map((f) => (
                  <option key={f.nativeName} value={f.nativeName}>
                    {f.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Offset (mm)</span>
                <Input
                  type="number"
                  step="0.5"
                  value={distanceText}
                  onChange={(e) => setDistanceText(e.target.value)}
                  className="h-6 px-2 font-mono text-[11px]"
                  data-cad-field="direct-bridge-distance"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Bind Param (opt.)</span>
                <Input
                  type="text"
                  placeholder="e.g. PULL_1"
                  value={paramNameText}
                  onChange={(e) => setParamNameText(e.target.value)}
                  className="h-6 px-2 font-mono text-[11px]"
                  data-cad-field="direct-bridge-param"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={!faceName}
                onClick={() => handlePushPull()}
                data-cad-action="direct-bridge-push-pull"
              >
                Apply Push-Pull
              </Button>
              {PUSH_PULL_STEP_PRESETS.map((step) => (
                <Button
                  key={step}
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!faceName}
                  onClick={() => handlePushPull(step)}
                >
                  {step > 0 ? `+${step}` : step} mm
                </Button>
              ))}
            </div>
          </InspectorSection>

          {promotableNodes.length > 0 && (
            <InspectorSection title="Promote Direct Edits to Parameters">
              <div className="flex flex-col gap-1">
                {promotableNodes.map((item) => (
                  <div
                    key={item.index}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1"
                  >
                    <span className="truncate text-[11px] text-foreground">{item.label}</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => handlePromote(item.index, item.defaultParamName)}
                      data-cad-promote-node={item.index}
                    >
                      Promote → {item.defaultParamName}
                    </Button>
                  </div>
                ))}
              </div>
            </InspectorSection>
          )}

          <InspectorSection title="History Checkpoint">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!outputKey || doc.nodes.length <= 1}
              onClick={handleFreezeHistory}
              data-cad-action="direct-bridge-freeze"
            >
              Freeze History to Base-Feature B-rep
            </Button>
          </InspectorSection>

          {statusNote && (
            <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[11px] text-foreground">
              {statusNote}
            </div>
          )}

          {errorText && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
            >
              {errorText}
            </div>
          )}
        </div>
      ) : tab === 'relief' ? (
        <RectangularReliefSection doc={doc} outputKey={outputKey} onCommit={onCommit} />
      ) : (
        <div className="flex flex-col gap-2">
          <InspectorSection title="Direct Modeling &amp; Auto-Reblend">
            <MetricGrid>
              <MetricCard label="Active Stage" value={`${stage.label} (${stage.valid ? 'VALID' : 'INVALID'})`} wide />
              <MetricCard label="Faces" value={stage.faceCount} />
              <MetricCard label="Volume" value={`${stage.volumeMM3.toLocaleString()} mm³`} />
              <MetricCard
                label="AAG Features"
                value={`${stage.g1FilletCount} G1 + ${stage.g2FilletCount} G2 · ${stage.recognition.counts.throughHoles} bores`}
                wide
              />
            </MetricGrid>

            {stage.restoredContinuities.length > 0 && (
              <MetricCard
                label="Auto-Reblend"
                value={`${stage.restoredContinuities.join(' + ')} restored`}
                wide
              />
            )}

            <div className="flex flex-wrap gap-1">
              {DIRECT_MODELING_STAGES.map((s) => (
                <Button
                  key={s.id}
                  type="button"
                  size="xs"
                  variant={stageId === s.id ? 'secondary' : 'outline'}
                  onClick={() => loadStage(s.id)}
                >
                  {s.label}
                </Button>
              ))}
              <Button type="button" size="xs" variant="default" onClick={runSuite}>
                Run Suite
              </Button>
            </div>

            {report && (
              <div data-direct-modeling-lab-report="true">
                <MetricCard
                  label="Healing Audit"
                  value={`${report.qualified ? 'QUALIFIED' : 'FAILED'} · ${report.summary}`}
                  wide
                />
              </div>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
