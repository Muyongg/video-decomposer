import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { AppThemeProvider } from './core/theme.jsx'
import './index.css'

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppThemeProvider>
      <App />
    </AppThemeProvider>
  </React.StrictMode>,
)
