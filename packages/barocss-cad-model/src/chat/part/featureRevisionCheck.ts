// Revision concurrency guard shared by chat feature tools.
import { type ChatState, fail } from '../toolKit';
import { revisionOf } from '../../util/revision';

const featureRevisionAction = { EDIT: 'editing', COMMAND: 'running the command', DELETE: 'deleting the feature' } as const;

export function checkFeatureRevision(state: ChatState, expectedRevision: unknown, action: keyof typeof featureRevisionAction) {
  if (expectedRevision === undefined) return;
  if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(expectedRevision))
    return fail(state, 'Set expectedRevision to the 16-digit revision from query.render or query.rebuild for the same part.', { code: action + '_INPUT' });
  const revision = revisionOf(state.doc);
  if (revision !== expectedRevision)
    return fail(state, `The part changed since the requested revision. Review the current part again before ${featureRevisionAction[action]}.`, {
      code: action + '_STALE', expectedRevision, revision, kept: 'the part is unchanged',
    });
}
