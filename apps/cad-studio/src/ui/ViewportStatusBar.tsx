import { useMemo, type MutableRefObject } from 'react';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { computeQuickMeasurement } from '../app/quickMeasurement';
import { Icon } from './atoms';
import { CursorReadout } from './CursorReadout';
import {
  resolveStatusBarReadout,
  type EvaluatedInstanceTiming,
  type RenderedInstanceBodies,
} from './studioBodyReadout';

export interface ViewportStatusBarProps {
  readonly ortho: boolean;
  readonly busy: boolean;
  readonly slow: boolean;
  readonly modelUnavailable: boolean;
  readonly fresh: boolean;
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly shownBodies: readonly BodyResult[];
  readonly selection: Selection;
  readonly lastMs: number;
  readonly hasInstances: boolean;
  readonly viewportInstances: readonly RenderedInstanceBodies[];
  readonly instanceEntries: ReadonlyMap<string, EvaluatedInstanceTiming>;
  readonly placedBusy: boolean;
  readonly quickMeasurementEnabled: boolean;
  readonly hideQuickMeasurement?: boolean;
  readonly cursorSink: MutableRefObject<((p: Vec3 | null) => void) | null>;
}

/** Bottom-left viewport status bar showing live Quick Measurement above projection/body/timing readout. */
export function ViewportStatusBar({
  ortho,
  busy,
  slow,
  modelUnavailable,
  fresh,
  doc,
  bodies,
  shownBodies,
  selection,
  lastMs,
  hasInstances,
  viewportInstances,
  instanceEntries,
  placedBusy,
  quickMeasurementEnabled,
  hideQuickMeasurement = false,
  cursorSink,
}: ViewportStatusBarProps) {
  const quickReadout = useMemo(() => {
    if (!quickMeasurementEnabled || hideQuickMeasurement || modelUnavailable || !fresh || busy) {
      return null;
    }
    return computeQuickMeasurement({ doc, bodies, selection });
  }, [quickMeasurementEnabled, hideQuickMeasurement, modelUnavailable, fresh, busy, doc, bodies, selection]);

  const statusText = resolveStatusBarReadout({
    ortho,
    busy,
    slow,
    modelUnavailable,
    rootBodiesCount: bodies.length,
    shownBodies,
    lastMs,
    hasInstances,
    viewportInstances,
    instanceEntries,
    placedBusy,
  });

  return (
    <div className="corner-left">
      {quickReadout && (
        <div
          className="quick-measure-bar"
          role="status"
          aria-label="Quick measurement"
          title={quickReadout.title}
          data-cad-scope="quick-measurement"
          data-cad-status="ready"
          data-quick-measure-kind={quickReadout.kind}
          data-quick-measure-unit={quickReadout.unit}
        >
          <Icon name="straighten" small />
          <span className="quick-measure-text">{quickReadout.text}</span>
        </div>
      )}
      <span className="mono muted" title={statusText}>
        {statusText}
        {!modelUnavailable && <CursorReadout sink={cursorSink} />}
      </span>
    </div>
  );
}
