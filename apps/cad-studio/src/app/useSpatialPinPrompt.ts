import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import type { ViewportMenu } from '../viewport/useViewportPicking';
import type { ChatOutboxMessage } from '../ui/ChatPanel';
import type { SpatialPinSubmitPayload } from '../ui/SpatialPinPrompt';
import {
  addOrReuseSpatialPin,
  extractSpatialPinEntities,
  hasGeometrySelection,
  removeSpatialPin,
  spatialPinKey,
  type SpatialPin,
  type SpatialPinAnchor,
} from './spatialPins';

export interface UseSpatialPinPromptOptions {
  bodies: readonly BodyResult[];
  fresh: boolean;
  selection: Selection;
  pick: Vec3 | null;
  docGeneration: number;
  disabled: boolean;
  projectPoint?(point: Vec3): SpatialPinAnchor | null;
  onOpenChat(): void;
  onSendOutbox(message: ChatOutboxMessage): void;
}

function fallbackPointForSelection(selection: Selection, bodies: readonly BodyResult[]): Vec3 | null {
  const faceSel = selection.faces[0];
  if (faceSel) {
    const body = bodies[faceSel.body];
    const face = body?.mesh.faces[faceSel.face];
    if (face?.centroid) return face.centroid;
    if (body) {
      const { min, max } = body.mesh.bounds;
      return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]];
    }
  }
  const edgeSel = selection.edges[0];
  if (edgeSel) {
    const edge = bodies[edgeSel.body]?.mesh.edges[edgeSel.edge];
    if (edge) return [(edge.a[0] + edge.b[0]) / 2, (edge.a[1] + edge.b[1]) / 2, (edge.a[2] + edge.b[2]) / 2];
  }
  const bodyIdx = selection.bodies[0];
  if (bodyIdx !== undefined && bodies[bodyIdx]) {
    const { min, max } = bodies[bodyIdx].mesh.bounds;
    return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  }
  return null;
}

function stageRelativeAnchor(at: { x: number; y: number }): SpatialPinAnchor {
  if (typeof document === 'undefined') return at;
  const stage = document.querySelector<HTMLElement>('.stage');
  if (!stage) return at;
  const rect = stage.getBoundingClientRect();
  return { x: at.x - rect.left, y: at.y - rect.top };
}

export function useSpatialPinPrompt({
  bodies,
  fresh,
  selection,
  pick,
  docGeneration,
  disabled,
  projectPoint,
  onOpenChat,
  onSendOutbox,
}: UseSpatialPinPromptOptions) {
  const [open, setOpen] = useState(false);
  const [pins, setPins] = useState<SpatialPin[]>([]);
  const [activePinIndex, setActivePinIndex] = useState<number | null>(null);

  useEffect(() => {
    setOpen(false);
    setPins([]);
    setActivePinIndex(null);
  }, [docGeneration]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const activePin = useMemo(
    () => pins.find(pin => pin.index === activePinIndex) ?? pins.at(-1) ?? null,
    [pins, activePinIndex],
  );

  const currentSelectionEntities = useMemo(
    () => (fresh ? extractSpatialPinEntities(selection, bodies) : []),
    [fresh, selection, bodies],
  );

  const canPinSelection = useMemo(() => {
    if (!fresh || !hasGeometrySelection(selection) || !currentSelectionEntities.length) return false;
    const key = spatialPinKey(currentSelectionEntities);
    return !pins.some(pin => pin.key === key);
  }, [fresh, selection, currentSelectionEntities, pins]);

  const dropPin = useCallback((
    sourceSelection: Selection,
    options: { point?: Vec3 | null; anchor?: SpatialPinAnchor | null } = {},
  ) => {
    if (disabled) return;
    const entities = fresh ? extractSpatialPinEntities(sourceSelection, bodies) : [];
    if (entities.length) {
      setPins(previous => {
        const result = addOrReuseSpatialPin(previous, entities, options);
        if (result.activePin) setActivePinIndex(result.activePin.index);
        return result.pins;
      });
    }
    setOpen(true);
  }, [disabled, fresh, bodies]);

  const openFromKeyboard = useCallback(() => {
    const point = pick ?? fallbackPointForSelection(selection, bodies);
    const anchor = point ? (projectPoint?.(point) ?? null) : null;
    dropPin(selection, { point, anchor });
  }, [dropPin, selection, pick, bodies, projectPoint]);

  const openFromContextMenu = useCallback((menu: ViewportMenu) => {
    const anchor = stageRelativeAnchor(menu.at);
    dropPin(menu.selection, { point: pick, anchor });
  }, [dropPin, pick]);

  const pinCurrentSelection = useCallback(() => {
    const point = pick ?? fallbackPointForSelection(selection, bodies);
    const anchor = point ? (projectPoint?.(point) ?? null) : null;
    dropPin(selection, { point, anchor });
  }, [dropPin, selection, pick, bodies, projectPoint]);

  const selectPin = useCallback((pin: SpatialPin) => {
    setActivePinIndex(pin.index);
    setOpen(true);
  }, []);

  const removePin = useCallback((index: number) => {
    setPins(previous => {
      const next = removeSpatialPin(previous, index);
      setActivePinIndex(current => (current === index ? (next.at(-1)?.index ?? null) : current));
      return next;
    });
  }, []);

  const clearPins = useCallback(() => {
    setPins([]);
    setActivePinIndex(null);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  const submit = useCallback((payload: SpatialPinSubmitPayload) => {
    onOpenChat();
    onSendOutbox({
      id: Date.now(),
      text: payload.prompt,
      includeViewport: payload.includeViewport,
      chips: payload.chips,
    });
    setOpen(false);
    setPins([]);
    setActivePinIndex(null);
  }, [onOpenChat, onSendOutbox]);

  return {
    open,
    pins,
    activePin,
    canPinSelection,
    openFromKeyboard,
    openFromContextMenu,
    pinCurrentSelection,
    selectPin,
    removePin,
    clearPins,
    close,
    submit,
  };
}
