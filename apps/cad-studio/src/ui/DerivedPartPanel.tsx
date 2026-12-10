import { useMemo, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorAccordion,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import type { StudioNotice } from '../app/studioNotice';
import {
  DERIVED_MIRROR_OPTIONS,
  DERIVED_SCALE_PRESETS,
  readDerivedLinkStatuses,
  runBreakDerivedLink,
  runDeriveFromMaster,
  runSyncDerivedLink,
  summarizeDerivedLinkTransform,
  type DerivedMirrorOptionValue,
} from './derivedPartPanelModel';

export interface DerivedPartPanelProps {
  readonly doc: StudioDoc;
  readonly busy?: boolean;
  readonly onApplyDoc: (next: StudioDoc) => void;
  readonly onNotice?: (notice: StudioNotice) => void;
}

export function DerivedPartPanel({
  doc,
  busy = false,
  onApplyDoc,
  onNotice,
}: DerivedPartPanelProps) {
  const [mirror, setMirror] = useState<DerivedMirrorOptionValue>('yz');
  const [scaleText, setScaleText] = useState('1');
  const [offsetXText, setOffsetXText] = useState('0');
  const [includeParams, setIncludeParams] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const masterSnapshotsRef = useRef<Record<string, StudioDoc>>({});
  const seqRef = useRef(1);

  const links = doc.derivedLinks ?? [];
  const statuses = useMemo(
    () => readDerivedLinkStatuses(doc, masterSnapshotsRef.current),
    [doc],
  );
  const statusById = useMemo(
    () => new Map(statuses.map((s) => [s.linkId, s])),
    [statuses],
  );

  const handleDerive = (insertIntoCurrent: boolean) => {
    setErrorText(null);
    try {
      const masterId = `master_${seqRef.current++}`;
      masterSnapshotsRef.current = {
        ...masterSnapshotsRef.current,
        [masterId]: doc,
      };
      const res = runDeriveFromMaster(doc, {
        masterId,
        masterLabel: 'Active Master',
        mirror,
        scale: Number(scaleText),
        translateX: Number(offsetXText) || 0,
        includeParameters: includeParams,
        insertIntoCurrent,
      });
      onApplyDoc(res.doc);
      onNotice?.({
        title: insertIntoCurrent ? 'Derived body inserted' : 'Derived child part created',
        hint: summarizeDerivedLinkTransform(res.link),
        detail: '',
      });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSync = (linkId: string, masterId: string) => {
    setErrorText(null);
    const masterDoc = masterSnapshotsRef.current[masterId];
    if (!masterDoc) {
      setErrorText('Master snapshot is not loaded in this session.');
      return;
    }
    try {
      const res = runSyncDerivedLink(doc, masterDoc, linkId);
      onApplyDoc(res.doc);
      onNotice?.({
        title: res.changed ? 'Derived link synchronized' : 'Derived link already up to date',
        hint: linkId,
        detail: '',
      });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBreak = (linkId: string) => {
    setErrorText(null);
    const next = runBreakDerivedLink(doc, linkId);
    onApplyDoc(next);
    onNotice?.({
      title: 'Derived link broken',
      hint: 'Geometry preserved as an independent base-feature B-rep.',
      detail: '',
    });
  };

  return (
    <div
      data-cad-panel="derived-part"
      className="border-t border-border/60 px-2.5 py-2"
    >
      <InspectorAccordion
        summary={
          <span className="flex w-full items-center gap-1.5">
            <span>Derived Part</span>
            <Badge variant={links.length > 0 ? 'secondary' : 'outline'} className="ml-auto font-mono text-[10px]">
              {links.length > 0 ? `${links.length} linked` : 'Master'}
            </Badge>
          </span>
        }
      >
        <div className="flex flex-col gap-2.5 p-2.5">
          <InspectorSection title="Derive from Active Part">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Mirror Plane</span>
              <NativeSelect
                value={mirror}
                onChange={(e) => setMirror(e.target.value as DerivedMirrorOptionValue)}
                className="h-7 text-[11px]"
                data-cad-field="derived-mirror"
              >
                {DERIVED_MIRROR_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Scale Factor</span>
                <Input
                  type="number"
                  step="0.02"
                  min="0.05"
                  value={scaleText}
                  onChange={(e) => setScaleText(e.target.value)}
                  className="h-6 px-2 font-mono text-[11px]"
                  data-cad-field="derived-scale"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Offset X (mm)</span>
                <Input
                  type="number"
                  step="5"
                  value={offsetXText}
                  onChange={(e) => setOffsetXText(e.target.value)}
                  className="h-6 px-2 font-mono text-[11px]"
                  data-cad-field="derived-offset-x"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {DERIVED_SCALE_PRESETS.map((s) => (
                <Button
                  key={s}
                  type="button"
                  size="xs"
                  variant={Number(scaleText) === s ? 'secondary' : 'ghost'}
                  onClick={() => setScaleText(String(s))}
                >
                  {s}×
                </Button>
              ))}
            </div>

            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-foreground/85">
              <input
                type="checkbox"
                checked={includeParams}
                onChange={(e) => setIncludeParams(e.target.checked)}
                className="size-3.5 cursor-pointer accent-[var(--studio-accent)]"
              />
              <span>Link master parameters</span>
            </label>

            <div className="flex flex-wrap gap-1">
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy}
                onClick={() => handleDerive(false)}
                data-cad-action="derived-create-child"
              >
                Derive Child Part
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => handleDerive(true)}
                data-cad-action="derived-insert-copy"
              >
                Insert Linked Copy
              </Button>
            </div>
          </InspectorSection>

          {errorText && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
            >
              {errorText}
            </div>
          )}

          {links.length > 0 && (
            <InspectorSection title="Active Derived Links">
              <div className="flex flex-col gap-1.5">
                {links.map((link) => {
                  const st = statusById.get(link.id);
                  const hasMaster = Boolean(masterSnapshotsRef.current[link.masterId]);
                  return (
                    <div
                      key={link.id}
                      data-cad-derived-link={link.id}
                      className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/60 p-2"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[11.5px] font-medium text-foreground">
                          {link.masterLabel ?? link.masterId}
                        </span>
                        <Badge
                          variant={st?.status === 'up-to-date' ? 'secondary' : 'outline'}
                          className="font-mono text-[9.5px]"
                        >
                          {st?.status ?? 'linked'}
                        </Badge>
                      </div>
                      <MetricGrid>
                        <MetricCard
                          label="Transform"
                          value={summarizeDerivedLinkTransform(link)}
                          wide
                        />
                        <MetricCard label="Bodies" value={link.bodies.length} />
                        <MetricCard label="Params" value={link.parameters.length} />
                      </MetricGrid>
                      <div className="flex items-center gap-1">
                        {hasMaster && (
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => handleSync(link.id, link.masterId)}
                            data-cad-sync-link={link.id}
                          >
                            Sync
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => handleBreak(link.id)}
                          data-cad-break-link={link.id}
                        >
                          Break Link
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </InspectorSection>
          )}
        </div>
      </InspectorAccordion>
    </div>
  );
}
