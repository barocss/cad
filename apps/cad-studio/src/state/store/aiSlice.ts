import type { NameSelection } from '@barocss/cad-model/chat/names';
import type { PersonRowFiles } from '@barocss/cad-model/engine/rowFiles';
import type { TaskRunLaunch, TaskRunStatus } from '../../chat/taskRunOffer';
import type { ChatOutboxMessage } from '../../ui/ChatPanel';
import { createSliceStore, type SliceStore } from './createSlice';

export interface AiSliceState {
  chatRunning: boolean;
  chatOutbox: ChatOutboxMessage | null;
  reopenedTaskRun: TaskRunLaunch | undefined;
  decidedTaskRun: TaskRunStatus | undefined;
}

export interface AiSliceRefs {
  chatRowFiles: { current: PersonRowFiles | undefined };
  chatSelection: { current: NameSelection | null };
}

export interface AiSlice {
  readonly store: SliceStore<AiSliceState>;
  readonly refs: AiSliceRefs;
}

export function createAiSlice(): AiSlice {
  const store = createSliceStore<AiSliceState>({
    chatRunning: false,
    chatOutbox: null,
    reopenedTaskRun: undefined,
    decidedTaskRun: undefined,
  });

  const refs: AiSliceRefs = {
    chatRowFiles: { current: undefined },
    chatSelection: { current: null },
  };

  return { store, refs };
}
