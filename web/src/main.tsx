import { MotionGlobalConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { FeedbackProvider } from './components/Feedback';
import './index.css';
import { AuthProvider } from './lib/auth';

MotionGlobalConfig.skipAnimations = matchMedia('(prefers-reduced-motion: reduce)').matches;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename="/v2/">
      <AuthProvider><FeedbackProvider><App /></FeedbackProvider></AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
