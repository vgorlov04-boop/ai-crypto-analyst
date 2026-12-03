import React from 'react'
import { createRoot } from 'react-dom/client'
import { ThemeProvider } from 'next-themes'
import '../../../app/globals.css'
import './mobile.css'
import { MobileDashboard } from './mobile-dashboard'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
      <MobileDashboard />
    </ThemeProvider>
  </React.StrictMode>,
)
