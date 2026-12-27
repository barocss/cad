// Pure face-table content cache key helper shared by engine/evaluate, assembly/faces, and robot/cam.
import type { StudioDoc } from '../doc/types';
import { contentKey } from './evalMemo';

export const faceKey = (doc: StudioDoc): string =>
  doc.direct?.objects?.length ? `${contentKey(doc)}\u0002${JSON.stringify(doc.direct)}` : contentKey(doc);
