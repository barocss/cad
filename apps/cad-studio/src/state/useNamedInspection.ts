import { useRef, useState } from 'react';
import type { RenderCamera } from '@barocss/cad-model/engine/render';
import {
  allocateInspectionId,
  captureInspectionSignature,
  captureNamedInspection,
  copyInspectionCamera,
  currentInspectionSignature,
  maxInspectionSerial,
  resolveInspectionView,
  sameInspectionCamera,
  sameVisibleKeys,
  type NamedInspection,
} from '../app/namedInspection';

type Bodies = Parameters<typeof captureInspectionSignature>[2];
type Signature = NonNullable<ReturnType<typeof captureInspectionSignature>>;
interface SavedView extends NamedInspection { signature: Signature }
interface AppliedSnapshot { id: string; camera: RenderCamera; visibleKeys: readonly string[] }
export interface InspectionTransaction { token: object; camera: RenderCamera; visibleKeys: readonly string[] | null }
export interface NamedInspectionPersistence {
  readonly views: readonly NamedInspection[];
  commit(next: readonly NamedInspection[]): boolean;
}
interface State {
  signature: Signature | null;
  owner: object;
  renameScope: object;
  rows: SavedView[];
  serial: number;
  transaction: InspectionTransaction | null;
  restoreCamera: RenderCamera | null;
  applied: string | null;
  appliedSnapshot: AppliedSnapshot | null;
  active: string | null;
}

const MAX_VIEWS = 2;
const empty = (owner: object, signature: Signature | null = null, serial = 0): State => ({
  signature,
  owner,
  renameScope: {},
  rows: [],
  serial,
  transaction: null,
  restoreCamera: null,
  applied: null,
  appliedSnapshot: null,
  active: null,
});

const plainView = (view: NamedInspection): NamedInspection => ({
  id: view.id,
  name: view.name,
  camera: copyInspectionCamera(view.camera) ?? view.camera,
  visibleKeys: [...view.visibleKeys],
});

/** Named inspection views (persisted via `persist` or session-only when omitted). Camera and visibility publish as one transaction. */
export function useNamedInspection(input: {
  owner: object;
  bodies: Bodies;
  reason: string | undefined;
  isCurrent?(): boolean;
  getCamera(): RenderCamera | null;
  persist?: NamedInspectionPersistence;
  onClaimCamera?(): void;
}) {
  const [stored, setStored] = useState<State>(() => empty(
    input.owner,
    input.persist ? captureInspectionSignature(input.owner, input.owner, input.bodies) : null,
    input.persist ? maxInspectionSerial(input.persist.views) : 0,
  ));
  let state = stored;

  if (input.persist) {
    const persistedViews = input.persist.views;
    const minSerial = Math.max(state.serial, maxInspectionSerial(persistedViews));
    const currentSignature = captureInspectionSignature(input.owner, input.owner, input.bodies);
    if (state.owner !== input.owner) {
      state = empty(input.owner, currentSignature, maxInspectionSerial(persistedViews));
      setStored(state);
    } else if (state.signature && !currentInspectionSignature(state.signature, input.owner, input.owner, input.bodies)) {
      // Geometry, body-set, or authored visibility changed: clear display overlay/draft, preserve persisted views.
      state = empty(input.owner, currentSignature, minSerial);
      setStored(state);
    } else if (!state.signature && currentSignature) {
      state = { ...state, signature: currentSignature, serial: minSerial };
      setStored(state);
    } else if (input.reason && (state.transaction || state.restoreCamera || state.applied || state.active || state.appliedSnapshot)) {
      state = { ...state, transaction: null, restoreCamera: null, applied: null, appliedSnapshot: null, active: null, serial: minSerial };
      setStored(state);
    } else {
      let nextState = state;
      if (minSerial !== nextState.serial) nextState = { ...nextState, serial: minSerial };
      if (nextState.applied) {
        const appliedRow = persistedViews.find(row => row.id === nextState.applied);
        const appliedInvalid = !appliedRow
          || resolveInspectionView(appliedRow, input.bodies).stale
          || (nextState.appliedSnapshot !== null && (
            !sameInspectionCamera(appliedRow.camera, nextState.appliedSnapshot.camera)
            || !sameVisibleKeys(appliedRow.visibleKeys, nextState.appliedSnapshot.visibleKeys)
          ));
        if (appliedInvalid) nextState = { ...nextState, applied: null, appliedSnapshot: null, active: null };
      }
      if (nextState !== state) {
        state = nextState;
        setStored(state);
      }
    }
  } else {
    if (state.owner !== input.owner || (state.signature && !currentInspectionSignature(state.signature, input.owner, input.owner, input.bodies))) {
      state = empty(input.owner);
      setStored(state);
    } else if (input.reason && (state.transaction || state.restoreCamera || state.applied || state.active || state.appliedSnapshot)) {
      state = { ...state, transaction: null, restoreCamera: null, applied: null, appliedSnapshot: null, active: null };
      setStored(state);
    }
  }

  const live = useRef({ input, state });
  live.current = { input, state };
  const current = () => (!live.current.input.isCurrent || live.current.input.isCurrent())
    && live.current.input.owner === input.owner
    && live.current.input.bodies === input.bodies
    && live.current.input.persist?.views === input.persist?.views
    && live.current.input.reason === input.reason
    && live.current.state === state;
  const publish = (next: State) => { live.current = { input: live.current.input, state: next }; setStored(next); };
  const sourceRows: readonly NamedInspection[] = input.persist ? input.persist.views : state.rows;

  return {
    rows: sourceRows.map(row => {
      const resolution = input.persist ? resolveInspectionView(row, input.bodies) : null;
      return {
        id: row.id,
        name: row.name,
        active: state.active === row.id,
        stale: resolution ? resolution.stale : false,
        staleReason: resolution?.reason,
        missingKeys: resolution ? resolution.missingKeys : [],
        hiddenKeys: resolution ? resolution.hiddenKeys : [],
      };
    }),
    renameScope: state.renameScope,
    reason: input.reason,
    transaction: state.transaction,
    visibleKeys: state.transaction?.visibleKeys ?? null,
    canCapture: !input.reason && sourceRows.length < MAX_VIEWS,
    canRestore: !input.reason && !!state.restoreCamera,

    capture(name: string, keys?: readonly string[]): boolean {
      if (!current() || input.reason || sourceRows.length >= MAX_VIEWS) return false;
      const camera = copyInspectionCamera(input.getCamera());
      const signature = captureInspectionSignature(input.owner, input.owner, input.bodies);
      const shown = new Set(
        input.bodies
          .filter(body => !body.hidden && (!state.transaction?.visibleKeys || state.transaction.visibleKeys.includes(body.key)))
          .map(body => body.key),
      );
      const visibleKeys = keys ? [...keys] : [...shown];
      if (visibleKeys.some(key => !shown.has(key))) return false;
      const { id, nextSerial } = allocateInspectionId(sourceRows, state.serial);
      const trimmed = name.trim();
      const captured = signature ? captureNamedInspection({ id, name: trimmed, camera, visibleKeys }, signature, input.owner, input.owner, input.bodies) : null;
      if (!camera || !signature || !trimmed || !captured) return false;
      if (input.persist) {
        if (!input.persist.commit([...sourceRows.map(plainView), captured])) return false;
        publish({ ...state, signature, serial: nextSerial });
        return true;
      }
      publish({ ...state, signature, serial: nextSerial, rows: [...state.rows, { ...captured, signature }] });
      return true;
    },

    rename(id: string, name: string): boolean {
      if (!current() || input.reason || typeof name !== 'string') return false;
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 80) return false;
      if (input.persist) {
        const row = sourceRows.find(saved => saved.id === id);
        if (!row) return false;
        if (trimmed === row.name) return true;
        const nextViews = sourceRows.map(saved => saved.id === id ? { ...plainView(saved), name: trimmed } : plainView(saved));
        if (!input.persist.commit(nextViews)) return false;
        return true;
      }
      const row = state.rows.find(saved => saved.id === id);
      if (!row || !currentInspectionSignature(row.signature, input.owner, input.owner, input.bodies)) return false;
      if (trimmed === row.name) return true;
      // Only the label changes: snapshot and display/Restore identities stay intact.
      publish({ ...state, rows: state.rows.map(saved => saved === row ? { ...saved, name: trimmed } : saved) });
      return true;
    },

    update(id: string): boolean {
      if (!current() || input.reason) return false;
      const camera = copyInspectionCamera(input.getCamera());
      const visibleKeys = input.bodies
        .filter(body => !body.hidden && (!state.transaction?.visibleKeys || state.transaction.visibleKeys.includes(body.key)))
        .map(body => body.key);
      if (input.persist) {
        const row = sourceRows.find(saved => saved.id === id);
        const signature = captureInspectionSignature(input.owner, input.owner, input.bodies);
        const captured = row && signature ? captureNamedInspection({ id: row.id, name: row.name, camera, visibleKeys }, signature, input.owner, input.owner, input.bodies) : null;
        if (!row || !camera || !signature || !captured) return false;
        const nextViews = sourceRows.map(saved => saved.id === id ? captured : plainView(saved));
        if (!input.persist.commit(nextViews)) return false;
        // Updating a bookmark never publishes a display transaction or replaces the first Restore camera.
        publish({
          ...state,
          signature,
          applied: state.applied === id ? null : state.applied,
          appliedSnapshot: state.applied === id ? null : state.appliedSnapshot,
          active: state.applied === id ? null : state.active,
        });
        return true;
      }
      const row = state.rows.find(saved => saved.id === id);
      if (!row || !currentInspectionSignature(row.signature, input.owner, input.owner, input.bodies)) return false;
      if (!camera || !captureNamedInspection({ id: row.id, name: row.name, camera, visibleKeys }, row.signature, input.owner, input.owner, input.bodies)) return false;
      publish({
        ...state,
        rows: state.rows.map(saved => saved.id === id ? { ...saved, camera, visibleKeys } : saved),
        applied: state.applied === id ? null : state.applied,
        appliedSnapshot: state.applied === id ? null : state.appliedSnapshot,
        active: state.applied === id ? null : state.active,
      });
      return true;
    },

    apply(id: string): boolean {
      if (!current() || input.reason) return false;
      const before = copyInspectionCamera(input.getCamera());
      if (!before) return false;
      if (input.persist) {
        const row = sourceRows.find(saved => saved.id === id);
        if (!row) return false;
        const resolved = resolveInspectionView(row, input.bodies);
        if (resolved.stale) return false;
        const camera = copyInspectionCamera(row.camera);
        if (!camera) return false;
        input.onClaimCamera?.();
        publish({
          ...state,
          restoreCamera: state.restoreCamera ?? before,
          applied: id,
          appliedSnapshot: { id, camera, visibleKeys: [...resolved.visibleKeys] },
          active: null,
          transaction: { token: {}, camera, visibleKeys: [...resolved.visibleKeys] },
        });
        return true;
      }
      const row = state.rows.find(saved => saved.id === id);
      if (!row || !currentInspectionSignature(row.signature, input.owner, input.owner, input.bodies)) return false;
      const camera = copyInspectionCamera(row.camera);
      if (!camera) return false;
      input.onClaimCamera?.();
      publish({
        ...state,
        restoreCamera: state.restoreCamera ?? before,
        applied: id,
        appliedSnapshot: { id, camera, visibleKeys: [...row.visibleKeys] },
        active: null,
        transaction: { token: {}, camera, visibleKeys: [...row.visibleKeys] },
      });
      return true;
    },

    restore(): boolean {
      if (!current() || input.reason || !state.restoreCamera) return false;
      const camera = copyInspectionCamera(state.restoreCamera);
      if (!camera) return false;
      input.onClaimCamera?.();
      publish({
        ...state,
        restoreCamera: null,
        applied: null,
        appliedSnapshot: null,
        active: null,
        transaction: { token: {}, camera, visibleKeys: null },
      });
      return true;
    },

    remove(id: string): void {
      if (!current() || (input.persist && input.reason) || !sourceRows.some(row => row.id === id)) return;
      if (input.persist) {
        const nextViews = sourceRows.filter(row => row.id !== id).map(plainView);
        if (!input.persist.commit(nextViews)) return;
        // Removing a bookmark never moves the user's camera or silently restores visibility.
        publish({
          ...state,
          applied: state.applied === id ? null : state.applied,
          appliedSnapshot: state.applied === id ? null : state.appliedSnapshot,
          active: state.applied === id ? null : state.active,
        });
        return;
      }
      publish({
        ...state,
        rows: state.rows.filter(row => row.id !== id),
        applied: state.applied === id ? null : state.applied,
        appliedSnapshot: state.applied === id ? null : state.appliedSnapshot,
        active: state.applied === id ? null : state.active,
      });
    },

    observeCamera(camera: RenderCamera): void {
      if (!current() || input.reason) return;
      const row = sourceRows.find(saved => saved.id === state.applied);
      const valid = row && (!input.persist || !resolveInspectionView(row, input.bodies).stale);
      const active = valid && sameInspectionCamera(row.camera, camera) ? row.id : null;
      if (active !== state.active) publish({ ...state, active });
    },
  };
}
