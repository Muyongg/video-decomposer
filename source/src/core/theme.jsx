import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'
import CssBaseline from '@mui/material/CssBaseline'
import { ThemeProvider as MuiThemeProvider, createTheme } from '@mui/material/styles'

const STORAGE_KEY = 'video-decomposer-theme'
const ThemeModeContext = createContext({ mode: 'light', setMode: () => {}, toggleMode: () => {} })

export const useAppTheme = () => useContext(ThemeModeContext)

const buildTheme = (mode) => {
  const dark = mode === 'dark'
  return createTheme({
    palette: {
      mode,
      primary: dark
        ? { main: '#9db9d1', dark: '#7d9bb5', light: '#bcd2e3' }
        : { main: '#35516e', dark: '#243b54', light: '#64809b' },
      success: { main: dark ? '#5fbf9c' : '#2f7a63' },
      error: { main: dark ? '#e58b8b' : '#b45454' },
      background: {
        default: dark ? '#141920' : '#f7f7f4',
        paper: dark ? '#1d252e' : '#ffffff',
      },
      text: {
        primary: dark ? '#e6edf3' : '#1e2733',
        secondary: dark ? '#9aa8b5' : '#6b7684',
      },
      divider: dark ? '#303b46' : '#e7e9ec',
    },
    shape: { borderRadius: 12 },
    typography: {
      fontFamily: '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
      button: { textTransform: 'none', fontWeight: 600, fontSize: 14, letterSpacing: 0 },
    },
    components: {
      MuiButton: {
        styleOverrides: {
          root: { textTransform: 'none', borderRadius: 10, paddingLeft: 18, paddingRight: 18, boxShadow: 'none' },
          containedPrimary: {
            '&:hover': { boxShadow: dark ? '0 4px 12px rgba(0,0,0,.32)' : '0 4px 12px rgba(36,59,84,.18)' },
          },
        },
      },
      MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
      MuiTextField: { defaultProps: { size: 'small' } },
      // 关闭下拉框的滚动锁定，避免打开时页面宽度变化导致固定底栏偏移
      MuiSelect: { defaultProps: { MenuProps: { disableScrollLock: true } } },
      MuiTooltip: { defaultProps: { arrow: true } },
      MuiAlert: { styleOverrides: { root: { borderRadius: 10, fontSize: 13 } } },
      MuiChip: { styleOverrides: { root: { fontWeight: 500 } } },
      MuiStepLabel: { styleOverrides: { label: { fontSize: 12 } } },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            background: 'var(--surface)',
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--line)' },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: 1.5 },
          },
        },
      },
    },
  })
}

export function AppThemeProvider({ children }) {
  const [mode, setMode] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', mode)
    try {
      localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      // 隐私模式下写入失败时忽略，切换仍然生效
    }
  }, [mode])

  const theme = useMemo(() => buildTheme(mode), [mode])
  const value = useMemo(
    () => ({
      mode,
      setMode,
      toggleMode: () => setMode((m) => (m === 'light' ? 'dark' : 'light')),
    }),
    [mode],
  )

  return (
    <MuiThemeProvider theme={theme}>
      <CssBaseline />
      <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>
    </MuiThemeProvider>
  )
}
