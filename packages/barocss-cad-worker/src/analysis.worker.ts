/// <reference lib="webworker" />
// Shared ES module worker router contract for auxiliary CAD analysis lanes (`faces`, `clearance`, `cam`, `print`, etc.).
// Callers register lazy lane loaders keyed by `self.name`; early messages arriving before the dynamic lane chunk finishes
// loading are queued in arrival order and flushed immediately once the lane handler boots.

export type AnalysisLaneHandler = (event: MessageEvent) => void;
export type AnalysisLaneModule = { handleMessage: AnalysisLaneHandler };
export type AnalysisLaneLoader = () => Promise<AnalysisLaneModule>;
export type AnalysisLaneRegistry = Readonly<Record<string, AnalysisLaneLoader>>;

export interface AnalysisWorkerRouter {
  readonly lane: string;
  readonly ready: Promise<void>;
  handleMessage(event: MessageEvent): void;
}

export function createAnalysisWorkerRouter(
  lanes: AnalysisLaneRegistry,
  scope: { name: string; onmessage: AnalysisLaneHandler | null } = self as unknown as { name: string; onmessage: AnalysisLaneHandler | null },
): AnalysisWorkerRouter {
  const queued: MessageEvent[] = [];
  let activeHandler: AnalysisLaneHandler | null = null;

  const dispatch: AnalysisLaneHandler = (event: MessageEvent) => {
    if (activeHandler) activeHandler(event);
    else queued.push(event);
  };

  scope.onmessage = dispatch;

  const ready = (async () => {
    const loader = Object.prototype.hasOwnProperty.call(lanes, scope.name) ? lanes[scope.name] : undefined;
    if (!loader) throw new Error(`Unknown analysis worker lane: ${scope.name}`);
    const laneModule = await loader();
    activeHandler = laneModule.handleMessage;
    scope.onmessage = activeHandler;
    for (const event of queued.splice(0)) activeHandler(event);
  })();

  ready.catch(error => {
    // eslint-disable-next-line no-console
    console.error('[analysis.worker] failed to load lane:', scope.name, error);
  });

  return {
    lane: scope.name,
    ready,
    handleMessage: dispatch,
  };
}
