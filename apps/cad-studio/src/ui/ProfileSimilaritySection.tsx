import { useMemo, useState } from 'react';
import type { ProfileSimilarityMode } from '@barocss/cad';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  PROFILE_QUERY_PRESETS,
  SIMILARITY_MODE_OPTIONS,
  evaluateProfileSimilarityPanel,
  type ProfileQueryPresetId,
} from './profileSimilarityPanelModel';

export function ProfileSimilaritySection() {
  const [queryPresetId, setQueryPresetId] = useState<ProfileQueryPresetId>('mounting-plate');
  const [mode, setMode] = useState<ProfileSimilarityMode>('shape-only');
  const [scaleFactor, setScaleFactor] = useState<number>(1.0);
  const [rotationDeg, setRotationDeg] = useState<number>(25);
  const [threshold, setThreshold] = useState<number>(0.85);

  const evalRes = useMemo(
    () =>
      evaluateProfileSimilarityPanel({
        queryPresetId,
        mode,
        scaleFactor,
        rotationDeg,
        threshold,
      }),
    [queryPresetId, mode, scaleFactor, rotationDeg, threshold],
  );

  return (
    <div className="flex flex-col gap-2.5" data-profile-similarity-panel="true">
      <InspectorSection
        title="2D Profile Geometric Similarity Search"
        meta={
          <Badge
            variant={evalRes.queryResult.matches.length > 0 ? 'secondary' : 'warn'}
            className="font-mono text-[10px]"
          >
            {evalRes.queryResult.matches.length} / {evalRes.indexedCount} MATCH
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Query 2D Profile</span>
          <NativeSelect
            value={queryPresetId}
            onChange={(e) => setQueryPresetId(e.target.value as ProfileQueryPresetId)}
            className="h-7 text-[11px]"
            data-cad-field="sim-query-preset"
          >
            {PROFILE_QUERY_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Matching Mode</span>
          <NativeSelect
            value={mode}
            onChange={(e) => setMode(e.target.value as ProfileSimilarityMode)}
            className="h-7 text-[11px]"
            data-cad-field="sim-mode"
          >
            {SIMILARITY_MODE_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Scale (×)</span>
            <Input
              type="number"
              min="0.5"
              max="2.5"
              step="0.25"
              value={scaleFactor}
              onChange={(e) => setScaleFactor(Math.max(0.5, Number(e.target.value) || 1))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Rot (°)</span>
            <Input
              type="number"
              min="-180"
              max="180"
              step="15"
              value={rotationDeg}
              onChange={(e) => setRotationDeg(Number(e.target.value) || 0)}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Min Score</span>
            <Input
              type="number"
              min="0.5"
              max="0.99"
              step="0.05"
              value={threshold}
              onChange={(e) => setThreshold(Math.max(0.5, Math.min(0.99, Number(e.target.value) || 0.85)))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
            <span>Query Contour ({scaleFactor.toFixed(2)}× · {rotationDeg}°)</span>
            <span className="font-mono text-[var(--ink)]">
              {evalRes.queryResult.metrics.totalMs.toFixed(1)} ms
            </span>
          </div>
          <svg
            viewBox="0 0 220 96"
            className="h-[92px] w-full"
            role="img"
            aria-label="2D query profile geometry preview"
          >
            <path
              d={evalRes.querySvgOuter}
              fill="var(--accent)"
              fillOpacity={0.28}
              stroke="var(--accent)"
              strokeWidth={1.4}
            />
            {evalRes.querySvgHoles.map((h, i) => (
              <path
                key={i}
                d={h}
                fill="var(--panel-2)"
                stroke="var(--accent)"
                strokeWidth={1.2}
              />
            ))}
          </svg>
        </div>

        <MetricGrid>
          <MetricCard
            label="Indexed Parts"
            value={`${evalRes.indexedCount} profiles`}
          />
          <MetricCard
            label="Verified Hits"
            value={`${evalRes.queryResult.matches.length} hits`}
          />
        </MetricGrid>

        <div className="flex flex-col gap-1">
          {evalRes.topCandidates.map((cand) => (
            <div
              key={cand.key}
              className="flex items-center justify-between rounded border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10.5px]"
            >
              <span className="truncate font-medium text-[var(--ink)]">{cand.name}</span>
              <span className="ml-2 whitespace-nowrap font-mono text-[var(--muted)]">
                {(cand.score * 100).toFixed(0)}% · {cand.diff.scaleFactor.toFixed(2)}×
              </span>
            </div>
          ))}
        </div>
      </InspectorSection>
    </div>
  );
}
