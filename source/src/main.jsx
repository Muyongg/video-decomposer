import React from 'react'
import { createRoot } from 'react-dom/client'
import CssBaseline from '@mui/material/CssBaseline'
import { ThemeProvider, createTheme } from '@mui/material/styles'
import App from './App.jsx'
import './index.css'

const theme = createTheme({
  palette: {
    mode: 'light',
    primary: { main: '#2563eb' },
    success: { main: '#059669' },
    error: { main: '#dc2626' },
    background: { default: '#f5f7fa', paper: '#ffffff' },
    text: { primary: '#1f2937', secondary: '#6b7280' },
    divider: '#e5e7eb',
  },
  shape: { borderRadius: 10 },
  typography: {
    fontFamily: '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    button: { textTransform: 'none', fontWeight: 600, fontSize: 14 },
  },
  components: {
    MuiButton: {
      styleOverrides: {
        root: { textTransform: 'none', borderRadius: 9, paddingLeft: 18, paddingRight: 18, boxShadow: 'none' },
        containedPrimary: { '&:hover': { boxShadow: '0 3px 10px rgba(37,99,235,.28)' } },
      },
    },
    MuiTextField: { defaultProps: { size: 'small' } },
    // 关闭下拉框的滚动锁定，避免打开时页面宽度变化导致固定底栏偏移
    MuiSelect: { defaultProps: { MenuProps: { disableScrollLock: true } } },
    MuiTooltip: { defaultProps: { arrow: true } },
    MuiAlert: { styleOverrides: { root: { borderRadius: 9, fontSize: 13 } } },
    MuiChip: { styleOverrides: { root: { fontWeight: 500 } } },
    MuiStepLabel: { styleOverrides: { label: { fontSize: 12 } } },
    MuiOutlinedInput: {
      styleOverrides: {
        root: { background: '#fff', '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: 1.5 } },
      },
    },
  },
})

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <App />
    </ThemeProvider>
  </React.StrictMode>,
)
