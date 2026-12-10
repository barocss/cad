import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ViewerErrorBoundary } from './ViewerErrorBoundary';

const container = document.getElementById('root');
if (!container) throw new Error('Missing Viewer app root.');

createRoot(container).render(
  <ViewerErrorBoundary>
    <App />
  </ViewerErrorBoundary>,
);
