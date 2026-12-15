import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { IconoirProvider } from 'iconoir-react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <IconoirProvider iconProps={{ width: '1em', height: '1em', strokeWidth: 1.75 }}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </IconoirProvider>
  </StrictMode>,
);
