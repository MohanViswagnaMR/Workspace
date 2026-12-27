/* =========================================================================
   main.jsx — application entry point
   ========================================================================= */
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { applyUserCss } from './services/theme.js';

applyUserCss();   // the user's own stylesheet, if they uploaded one

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

/* Register the service worker (PWA — installable + offline app shell).
   Production only, so it never interferes with Vite's dev HMR. */
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(err => {
      console.warn('[pwa] service worker registration failed:', err);
    });
  });
}
