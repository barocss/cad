/// <reference lib="webworker" />
// Shared ES module worker entry for auxiliary CAD analysis lanes (`faces`, `clearance`, `cam`).
// Each caller still spawns its own isolated Worker thread via `{ type: 'module', name: lane }`;
// sharing one entry lets Vite/Rolldown emit the common CAD kernel chunk once instead of 3x.
type WorkerHandler = (event: MessageEvent) => void;

const queued: MessageEvent[] = [];
let activeHandler: WorkerHandler | null = null;

self.onmessage = (event: MessageEvent) => {
  if (activeHandler) activeHandler(event);
  else queued.push(event);
};

async function boot(): Promise<void> {
  let lane: { handleMessage: WorkerHandler };
  switch (self.name) {
    case 'faces': lane = await import('../assembly/faces.worker'); break;
    case 'clearance': lane = await import('../viewport/clearance.worker'); break;
    case 'cam': lane = await import('../viewport/cam.worker'); break;
    default: throw new Error(`Unknown analysis worker lane: ${self.name}`);
  }
  activeHandler = lane.handleMessage;
  self.onmessage = activeHandler;
  for (const event of queued.splice(0)) activeHandler(event);
}

void boot().catch(error => {
  console.error('[analysis.worker] failed to load lane:', self.name, error);
  throw error;
});
