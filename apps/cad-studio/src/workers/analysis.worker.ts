/// <reference lib="webworker" />
// Shared ES module worker entry for auxiliary CAD analysis lanes (`faces`, `clearance`, `cam`, `print`).
// Delegates routing/queuing to `@barocss/cad-worker/analysis` while keeping each lane chunked once.
import { createAnalysisWorkerRouter } from '@barocss/cad-worker/analysis';

createAnalysisWorkerRouter({
  faces: () => import('../assembly/faces.worker'),
  clearance: () => import('../viewport/clearance.worker'),
  cam: () => import('../viewport/cam.worker'),
  print: () => import('../viewport/print.worker'),
});
