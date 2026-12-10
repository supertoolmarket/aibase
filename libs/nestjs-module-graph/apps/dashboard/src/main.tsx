import React from 'react';
import ReactDOM from 'react-dom/client';
import { ModuleGraphPanel } from '@supertoolmarket/module-graph-react';
import '@supertoolmarket/module-graph-react/style.css';

function App() {
  const loadGraph = async () => {
    // Determine the base path from current URL pathname
    const pathname = window.location.pathname.replace(/\/+$/, '');
    const dataUrl = `${pathname}/data`;
    const res = await fetch(dataUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }
    return res.json();
  };

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto' }}>
      <ModuleGraphPanel loadGraph={loadGraph} locale="zh" />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
