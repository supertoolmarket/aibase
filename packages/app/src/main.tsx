import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

export function mountRoot(container: HTMLElement | null = typeof document !== 'undefined' ? document.getElementById('root') : null) {
  if (!container) return null;
  const root = ReactDOM.createRoot(container);
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
  return root;
}

export function autoMount() {
  if (typeof document !== 'undefined' && document.getElementById('root')) {
    return mountRoot();
  }
  return null;
}

autoMount();
