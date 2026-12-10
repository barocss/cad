import { Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { onBlockRender } from './devRenders';
import { StudioErrorBoundary } from './StudioErrorBoundary';
import './styles.css';
import './tailwind.css';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing CAD Studio root container.');

// Gate React <Profiler> strictly to DEV builds so production avoids profiling overhead (#2877).
const appTree = import.meta.env.DEV
  ? <Profiler id="app" onRender={onBlockRender}><App /></Profiler>
  : <App />;

createRoot(rootEl).render(
  <StudioErrorBoundary>
    {appTree}
  </StudioErrorBoundary>,
);
