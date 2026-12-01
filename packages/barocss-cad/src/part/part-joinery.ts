import { type JoineryOps } from '../frame-sheet/joinery.js';
import { executeTabAndSlot } from '../frame-sheet/joinery-tab-slot.js';
import { executeFingerJoint } from '../frame-sheet/joinery-finger.js';
import { executeDogbone, type DogboneStyle } from '../frame-sheet/joinery-dogbone.js';
import type { CadPartDim, CadPartFeature, Part, Result, Tools } from './part-model.js';
import { affine, boolean, brepOf, empty, exactVolume } from './part-runtime.js';

const JOINERY_OPS: JoineryOps = { boolean, brepOf, empty, exactVolume, affine };

function singleBody(solids: Tools['solids'], ref: unknown, label: string, fail: Tools['fail']): Part {
  const parts = solids(ref, label);
  if (parts.length !== 1) fail('SELECTION', `${label} must resolve to a single solid body`);
  return parts[0];
}

function asPartResult(parts: readonly { readonly solid: Part['solid']; readonly sheet?: Part['sheet'] }[]): Result {
  return {
    kind: 'solid',
    parts: parts.map(p => ({ solid: p.solid, ...(p.sheet ? { sheet: p.sheet } : {}) }) as Part),
  };
}

/** Evaluates `tab-and-slot`, `finger-joint`, and `dogbone` CAD part features. */
export function joineryOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { dim, integer, solids, fail, at } = t;

  switch (f.kind) {
    case 'tab-and-slot': {
      const partA = singleBody(solids, f.plateA, 'plateA', fail);
      const partB = singleBody(solids, f.plateB, 'plateB', fail);
      if (f.bypass === true) return () => asPartResult([partA, partB]);

      if (typeof f.edge !== 'string' || !f.edge) fail('INPUT', 'edge must name a straight edge on plateA');
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar face on plateB');

      const length = dim(f.length as CadPartDim, 'length', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const count = f.count === undefined ? undefined : integer(f.count, 'count', 1, 64);
      const pitch = f.pitch === undefined ? undefined : dim(f.pitch as CadPartDim, 'pitch', true);
      const edgeOffset = f.edgeOffset === undefined ? 0 : dim(f.edgeOffset as CadPartDim, 'edgeOffset', false);
      if (edgeOffset < 0) fail('PARAMETER', 'edgeOffset must not be negative');
      const clearance = f.clearance === undefined ? 0 : dim(f.clearance as CadPartDim, 'clearance', false);
      if (clearance < 0) fail('PARAMETER', 'clearance must not be negative');

      const through = f.through === undefined ? true : f.through;
      if (typeof through !== 'boolean') fail('INPUT', 'through must be true or false');
      let slotDepth: number | undefined;
      if (!through) {
        if (f.slotDepth === undefined) fail('PARAMETER', 'slotDepth is required when through is false');
        slotDepth = dim(f.slotDepth as CadPartDim, 'slotDepth', true);
      } else if (f.slotDepth !== undefined) {
        slotDepth = dim(f.slotDepth as CadPartDim, 'slotDepth', true);
      }

      return () => {
        const [outA, outB] = executeTabAndSlot(
          {
            plateA: partA,
            edge: f.edge as string,
            plateB: partB,
            face: f.face as string,
            length,
            height,
            ...(count !== undefined ? { count } : {}),
            ...(pitch !== undefined ? { pitch } : {}),
            edgeOffset,
            clearance,
            through,
            ...(slotDepth !== undefined ? { slotDepth } : {}),
            at,
          },
          JOINERY_OPS,
          fail,
        );
        return asPartResult([outA, outB]);
      };
    }

    case 'finger-joint': {
      const partA = singleBody(solids, f.plateA, 'plateA', fail);
      const partB = singleBody(solids, f.plateB, 'plateB', fail);
      if (f.bypass === true) return () => asPartResult([partA, partB]);

      const fingerCount = f.fingerCount === undefined ? undefined : integer(f.fingerCount, 'fingerCount', 2, 128);
      const fingerWidth = f.fingerWidth === undefined ? undefined : dim(f.fingerWidth as CadPartDim, 'fingerWidth', true);
      if (fingerCount === undefined && fingerWidth === undefined) {
        fail('PARAMETER', 'give either fingerCount or fingerWidth for finger-joint');
      }
      const clearance = f.clearance === undefined ? 0 : dim(f.clearance as CadPartDim, 'clearance', false);
      if (clearance < 0) fail('PARAMETER', 'clearance must not be negative');
      const startWithTab = f.startWithTab === undefined ? true : f.startWithTab;
      if (typeof startWithTab !== 'boolean') fail('INPUT', 'startWithTab must be true or false');

      return () => {
        const [outA, outB] = executeFingerJoint(
          {
            plateA: partA,
            plateB: partB,
            ...(fingerCount !== undefined ? { fingerCount } : {}),
            ...(fingerWidth !== undefined ? { fingerWidth } : {}),
            clearance,
            startWithTab,
            at,
          },
          JOINERY_OPS,
          fail,
        );
        return asPartResult([outA, outB]);
      };
    }

    case 'dogbone': {
      const target = singleBody(solids, f.target, 'target', fail);
      const edges = f.edges as unknown;
      const faces = f.faces as unknown;
      if (edges !== undefined && (!Array.isArray(edges) || !edges.every(e => typeof e === 'string' && e.length > 0))) {
        fail('INPUT', 'edges must list edge names');
      }
      if (faces !== undefined && (!Array.isArray(faces) || !faces.every(x => typeof x === 'string' && x.length > 0))) {
        fail('INPUT', 'faces must list face names');
      }
      if (!(edges && (edges as string[]).length > 0) && !(faces && (faces as string[]).length > 0)) {
        fail('SELECTION', 'dogbone requires at least one concave edge or pocket face');
      }
      const bitDiameter = dim(f.bitDiameter as CadPartDim, 'bitDiameter', true);
      const style = (f.style ?? 'classic-dogbone') as DogboneStyle;
      if (style !== 'classic-dogbone' && style !== 't-bone' && style !== 'minimal') {
        fail('INPUT', 'style must be classic-dogbone, t-bone or minimal');
      }
      if (f.flip !== undefined && typeof f.flip !== 'boolean') fail('INPUT', 'flip must be true or false');

      return () => {
        const out = executeDogbone(
          {
            target,
            ...(edges ? { edges: edges as string[] } : {}),
            ...(faces ? { faces: faces as string[] } : {}),
            bitDiameter,
            style,
            flip: f.flip as boolean | undefined,
            at,
          },
          JOINERY_OPS,
          fail,
        );
        return asPartResult([out]);
      };
    }
  }

  throw new Error(`joineryOperation: ${f.kind} is not one of its features`);
}
