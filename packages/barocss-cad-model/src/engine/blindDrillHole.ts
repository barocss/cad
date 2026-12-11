import { isObj } from '../util/guards';
import { NODE_EXTRA_FIELDS } from '../doc/types';

const fields = new Set(['kind', 'parent', 'center', 'radius', 'depth', 'face', 'pointAngle']);
const parameter = (value: unknown): boolean =>
  isObj(value) && Object.keys(value).length === 1 && typeof value.parameter === 'string' && value.parameter.length > 0;
const dimension = (value: unknown) => typeof value === 'number' && Number.isFinite(value) || parameter(value);
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 || parameter(value);

const VALID_SIDES = new Set(['solid', 'negative', 'positive', 'instance1', 'instance2', 'instance3']);
const validSide = (value: unknown): boolean => typeof value === 'string' && (VALID_SIDES.has(value) || /^part\d+$/.test(value));

export function blindDrillHoleFieldsProblem(node: Record<string, unknown>): string | null {
  const extra = Object.keys(node).find(key => !fields.has(key) && !NODE_EXTRA_FIELDS.some(extra => extra === key));
  if (extra) return `Blind drill hole: unsupported field "${extra}".`;
  const parent = node.parent;
  if (!isObj(parent) || !Number.isInteger(parent.node) || Number(parent.node) < 0 || !validSide(parent.side)
    || Object.keys(parent).some(key => key !== 'node' && key !== 'side')) return 'Blind drill hole: select one solid.';
  if (!Array.isArray(node.center) || node.center.length !== 2 || !node.center.every(dimension)) return 'Blind drill hole: enter a finite XY centre.';
  if (!positive(node.radius) || !positive(node.depth)) return 'Blind drill hole: diameter and cylindrical depth must be positive.';
  if (typeof node.face !== 'string' || !node.face || node.face.includes('+')) return 'Blind drill hole: select a +Z planar face.';
  if (node.pointAngle !== undefined && (typeof node.pointAngle !== 'number' || !Number.isFinite(node.pointAngle) || node.pointAngle < 60 || node.pointAngle > 170)) {
    return 'Blind drill hole: point angle must be between 60° and 170°.';
  }
  return null;
}
