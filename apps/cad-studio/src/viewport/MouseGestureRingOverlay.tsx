import { Icon } from '../ui/atoms';
import {
  GESTURE_DEADZONE_RADIUS_PX,
  GESTURE_RING_INNER_RADIUS_PX,
  GESTURE_RING_LABEL_RADIUS_PX,
  GESTURE_RING_OUTER_RADIUS_PX,
  activeGestureSlots,
  describeAnnularWedgePath,
  gestureCommandDescriptorOf,
  sectorAngleBounds,
  sectorCenterPoint,
  type GestureActionId,
  type GestureContextMode,
  type MouseGesturePreferences,
} from './mouseGestureRing';

export interface GestureRingOverlayState {
  readonly cx: number;
  readonly cy: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly activeSector: number | null;
  readonly context: GestureContextMode;
}

export interface MouseGestureRingOverlayProps {
  readonly state: GestureRingOverlayState;
  readonly preferences: MouseGesturePreferences;
  readonly availability?: (actionId: GestureActionId) => { ok: boolean; reason?: string };
  readonly lastCommandLabel?: string | null;
}

const RING_STAGE_PAD_PX = 140;

/** Radial CAD Mouse Gesture Ring overlay centered at pointer-down over the live viewport. */
export function MouseGestureRingOverlay({
  state,
  preferences,
  availability,
  lastCommandLabel,
}: MouseGestureRingOverlayProps) {
  const { cx, cy, pointerX, pointerY, activeSector, context } = state;
  const slots = activeGestureSlots(preferences, context);
  const sectorCount = preferences.sectorCount;
  const size = RING_STAGE_PAD_PX * 2;
  const center = RING_STAGE_PAD_PX;

  const dx = pointerX - cx;
  const dy = pointerY - cy;
  const dist = Math.hypot(dx, dy);
  const clampedDist = Math.min(dist, GESTURE_RING_OUTER_RADIUS_PX - 6);
  const ux = dist > 1e-3 ? dx / dist : 0;
  const uy = dist > 1e-3 ? dy / dist : 0;
  const tipX = center + ux * clampedDist;
  const tipY = center + uy * clampedDist;

  const activeId = activeSector !== null ? slots[activeSector] ?? null : null;
  const activeDesc = activeId ? gestureCommandDescriptorOf(activeId) : null;
  const activeAvail = activeId && availability ? availability(activeId) : { ok: true };
  const activeTitle = activeId === 'repeat-last-command' && lastCommandLabel
    ? `Repeat: ${lastCommandLabel}`
    : activeDesc?.label ?? null;

  return (
    <div
      className="gesture-ring-overlay"
      role="status"
      aria-live="polite"
      aria-label={activeTitle ? `Mouse gesture: ${activeTitle}` : 'Mouse gesture ring (deadzone cancel)'}
      data-gesture-ring="open"
      data-gesture-context={context}
      data-sector-count={sectorCount}
      data-active-sector={activeSector === null ? 'deadzone' : String(activeSector)}
      data-active-command={activeId ?? ''}
      style={{
        left: `${cx - RING_STAGE_PAD_PX}px`,
        top: `${cy - RING_STAGE_PAD_PX}px`,
        width: `${size}px`,
        height: `${size}px`,
      }}
    >
      <svg className="gesture-ring-svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={center}
          cy={center}
          r={GESTURE_RING_OUTER_RADIUS_PX + 2}
          className="gesture-ring-backdrop"
        />
        {slots.map((actionId, index) => {
          const { startDeg, endDeg } = sectorAngleBounds(index, sectorCount);
          const d = describeAnnularWedgePath(
            center,
            center,
            GESTURE_RING_INNER_RADIUS_PX,
            GESTURE_RING_OUTER_RADIUS_PX,
            startDeg,
            endDeg,
          );
          const isHot = activeSector === index;
          const avail = availability ? availability(actionId) : { ok: true };
          return (
            <path
              key={`${context}-${index}-${actionId}`}
              d={d}
              className={
                'gesture-ring-wedge'
                + (isHot ? ' active' : '')
                + (!avail.ok ? ' off' : '')
              }
              data-sector-index={index}
              data-sector-command={actionId}
              data-sector-active={isHot ? 'true' : 'false'}
            />
          );
        })}
        <circle
          cx={center}
          cy={center}
          r={GESTURE_DEADZONE_RADIUS_PX}
          className={'gesture-ring-deadzone' + (activeSector === null ? ' active' : '')}
        />
        {dist > 2 && (
          <line
            x1={center}
            y1={center}
            x2={tipX}
            y2={tipY}
            className={'gesture-ring-ray' + (activeSector !== null ? ' active' : '')}
          />
        )}
        <circle
          cx={tipX}
          cy={tipY}
          r={activeSector !== null ? 4 : 3}
          className={'gesture-ring-cursor' + (activeSector !== null ? ' active' : '')}
        />
      </svg>

      {slots.map((actionId, index) => {
        const desc = gestureCommandDescriptorOf(actionId);
        if (!desc) return null;
        const pt = sectorCenterPoint(index, sectorCount, GESTURE_RING_LABEL_RADIUS_PX);
        const isHot = activeSector === index;
        const avail = availability ? availability(actionId) : { ok: true };
        const shortLabel = actionId === 'repeat-last-command' && lastCommandLabel
          ? lastCommandLabel
          : desc.shortLabel;
        return (
          <div
            key={`slot-${context}-${index}`}
            className={
              'gesture-ring-slot'
              + (isHot ? ' active' : '')
              + (!avail.ok ? ' off' : '')
            }
            data-gesture-slot={index}
            data-gesture-command={actionId}
            style={{
              left: `${center + pt.x}px`,
              top: `${center + pt.y}px`,
            }}
          >
            <Icon name={desc.icon} small />
            <span className="gesture-ring-slot-label">{shortLabel}</span>
          </div>
        );
      })}

      <div
        className={'gesture-ring-hub' + (activeSector === null ? ' deadzone' : '')}
        style={{ left: `${center}px`, top: `${center}px` }}
      >
        {activeDesc ? <Icon name={activeDesc.icon} small /> : <Icon name="close" small />}
      </div>

      <div className="gesture-ring-readout" data-gesture-readout>
        <span className="gesture-ring-mode">{context === 'sketch' ? 'Sketch' : 'Model'}</span>
        <span className="gesture-ring-name">
          {activeTitle ?? 'Cancel (deadzone)'}
        </span>
        {activeTitle && !activeAvail.ok && activeAvail.reason && (
          <span className="gesture-ring-hint">{activeAvail.reason}</span>
        )}
      </div>
    </div>
  );
}
