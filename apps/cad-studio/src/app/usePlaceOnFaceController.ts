// React controller hook for Place on Face / Drag-on-Surface (#1185):
// manages live hover tracking, click-to-lock / re-pick, keyboard shortcuts (R/Shift+R/F/C),
// HUD quick actions (+90°/-90°/Flip/Drag toggle), surface indicator, and 60fps instance preview.
import { useCallback, useMemo, type RefObject } from 'react';
import {
  PLACE_ON_FACE,
  placeOnFaceSourceFrame,
  placeOnFaceSpinStep,
  placeOnFaceValuesFromHit,
} from '@barocss/cad-model/app/placeOnFaceCommand';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { SurfaceRayHit } from '@barocss/cad-model/engine/placeOnFace';
import type { ValueStore } from '../state/valueStore';
import { useStoreValue } from '../state/valueStore';
import { heldPreviewOf, placementHoverUpdate, presentedActive } from '../state/heldPreview';
import {
  placeOnFaceIndicatorOf,
  placeOnFaceInstanceTransform,
  type PlaceOnFaceIndicator,
  type PlaceOnFaceViewportInput,
} from '../viewport/placeOnFaceSurface';
import type { Active } from './commandState';

interface Options {
  activeStore: ValueStore<Active | null>;
  bodies: readonly BodyResult[];
  hiddenBodies: ReadonlySet<number>;
  docGhostBodies?: ReadonlySet<number>;
  isolatedBodies?: ReadonlySet<number>;
  isolatedInstances?: readonly string[];
  shownBodies: readonly BodyResult[];
  viewportReadyRef?: RefObject<boolean>;
}

export interface PlaceOnFaceHudActions {
  spinBy(deltaDeg: number): void;
  toggleFlip(): void;
  toggleTracking(): void;
}

export function usePlaceOnFaceController({ activeStore, bodies, hiddenBodies, docGhostBodies, isolatedBodies, isolatedInstances, shownBodies }: Options): {
  viewport: PlaceOnFaceViewportInput | null;
  indicator: PlaceOnFaceIndicator | null;
  instanceTransforms: Map<string, Float64Array> | null;
  hudActions: PlaceOnFaceHudActions;
  handleKey: (event: KeyboardEvent) => boolean;
} {
  const active = useStoreValue(activeStore);
  const isPlaceOnFace = active?.cmd.id === PLACE_ON_FACE;

  const hiddenBodyKeys = useMemo(() => {
    const out = new Set<string>();
    for (const index of hiddenBodies) {
      const key = shownBodies[index]?.key;
      if (key) out.add(key);
    }
    if (docGhostBodies) {
      for (const index of docGhostBodies) {
        const key = shownBodies[index]?.key;
        if (key) out.add(key);
      }
    }
    return out;
  }, [hiddenBodies, docGhostBodies, shownBodies]);

  const source = useMemo(() => (isPlaceOnFace && active ? placeOnFaceSourceFrame(active.ctx) : null), [isPlaceOnFace, active]);

  const onHover = useCallback((hit: SurfaceRayHit | null) => {
    if (!hit) return;
    activeStore.set(current => {
      if (!current || current.cmd.id !== PLACE_ON_FACE || !current.placing) return current;
      const next = placeOnFaceValuesFromHit(current.values, hit);
      if (
        next.tx === current.values.tx && next.ty === current.values.ty && next.tz === current.values.tz
        && next.tnx === current.values.tnx && next.tny === current.values.tny && next.tnz === current.values.tnz
        && next.targetFace === current.values.targetFace && next.targetBodyKey === current.values.targetBodyKey
      ) return current;
      return placementHoverUpdate({ ...current, values: next, preview: 'busy', error: undefined });
    });
  }, [activeStore]);

  const onClick = useCallback((hit: SurfaceRayHit | null) => {
    if (!hit) return;
    activeStore.set(current => {
      if (!current || current.cmd.id !== PLACE_ON_FACE) return current;
      const next = placeOnFaceValuesFromHit(current.values, hit);
      return { ...current, values: next, placing: false, preview: 'busy', error: undefined };
    });
  }, [activeStore]);

  const spinBy = useCallback((deltaDeg: number) => {
    activeStore.set(current => {
      if (!current || current.cmd.id !== PLACE_ON_FACE) return current;
      return { ...current, values: placeOnFaceSpinStep(current.values, deltaDeg), preview: 'busy', error: undefined };
    });
  }, [activeStore]);

  const toggleFlip = useCallback(() => {
    activeStore.set(current => {
      if (!current || current.cmd.id !== PLACE_ON_FACE) return current;
      const flip = current.values.flip === 'yes' ? 'no' : 'yes';
      return { ...current, values: { ...current.values, flip }, preview: 'busy', error: undefined };
    });
  }, [activeStore]);

  const toggleTracking = useCallback(() => {
    activeStore.set(current => {
      if (!current || current.cmd.id !== PLACE_ON_FACE) return current;
      return { ...current, placing: !current.placing };
    });
  }, [activeStore]);

  const toggleClamp = useCallback(() => {
    activeStore.set(current => {
      if (!current || current.cmd.id !== PLACE_ON_FACE) return current;
      const clampToFace = current.values.clampToFace === 'yes' ? 'no' : 'yes';
      return { ...current, values: { ...current.values, clampToFace }, preview: 'busy', error: undefined };
    });
  }, [activeStore]);

  const viewport = useMemo<PlaceOnFaceViewportInput | null>(() => {
    if (!isPlaceOnFace || !active || !source) return null;
    const skipBodyKeys = new Set<string>();
    if (source.bodyKey) skipBodyKeys.add(source.bodyKey);
    const skipInstanceIds = new Set<string>();
    if (source.instanceId) skipInstanceIds.add(source.instanceId);
    return {
      active: true,
      tracking: !!active.placing,
      sourceBodies: active.ctx.bodies.length ? active.ctx.bodies : bodies,
      hiddenBodyKeys,
      skipBodyKeys,
      skipInstanceIds,
      isolatedBodies,
      isolatedInstances,
      onHover,
      onClick,
      onSpinWheel: spinBy,
    };
  }, [isPlaceOnFace, active, source, bodies, hiddenBodyKeys, isolatedBodies, isolatedInstances, onHover, onClick, spinBy]);

  // (The indicator hides on a refused target: it reads the shared presented state, so a hover move's brief busy keeps
  // the last answer instead of showing and hiding it on every move.)
  const hold = useStoreValue(heldPreviewOf(activeStore), isPlaceOnFace);
  const indicator = useMemo(() => placeOnFaceIndicatorOf(isPlaceOnFace && active ? presentedActive(active, hold) : null), [isPlaceOnFace, active, hold]);
  const instanceTransforms = useMemo(() => placeOnFaceInstanceTransform(isPlaceOnFace ? active : null), [isPlaceOnFace, active]);

  const hudActions = useMemo<PlaceOnFaceHudActions>(() => ({
    spinBy,
    toggleFlip,
    toggleTracking,
  }), [spinBy, toggleFlip, toggleTracking]);

  const handleKey = useCallback((event: KeyboardEvent): boolean => {
    const current = activeStore.get();
    if (!current || current.cmd.id !== PLACE_ON_FACE) return false;
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    const lower = event.key.toLowerCase();
    if (lower === 'r') {
      event.preventDefault();
      spinBy(event.shiftKey ? -90 : 90);
      return true;
    }
    if (lower === 'f' && !event.shiftKey) {
      event.preventDefault();
      toggleFlip();
      return true;
    }
    if (lower === 'c' && !event.shiftKey) {
      event.preventDefault();
      toggleClamp();
      return true;
    }
    return false;
  }, [activeStore, spinBy, toggleFlip, toggleClamp]);

  return { viewport, indicator, instanceTransforms, hudActions, handleKey };
}
