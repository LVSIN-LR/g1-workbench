import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './phase-one.css';
import { ConnectionProvider } from './features/ConnectionStatus';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConnectionProvider><App /></ConnectionProvider>
  </React.StrictMode>,
);
