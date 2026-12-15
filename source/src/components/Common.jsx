import React from 'react'
import { Box, Typography, Alert } from '@mui/material'

export function Card({ step, title, children, extra, sx }) {
  return (
    <Box className="card" sx={sx}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mb: 1.75 }}>
        {step && (
          <Box sx={{
            width: 26, height: 26, borderRadius: '50%', bgcolor: 'primary.main', color: 'var(--surface)',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, flex: 'none',
          }}>{step}</Box>
        )}
        <Typography sx={{ fontSize: 17, fontWeight: 600, m: 0 }}>{title}</Typography>
        {extra}
      </Box>
      {children}
    </Box>
  )
}

export function Field({ label, children, hint }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography component="label" className="field-label">{label}</Typography>
      {children}
      {hint && <Typography className="hint-text" sx={{ mt: 0.75 }}>{hint}</Typography>}
    </Box>
  )
}

export function Msg({ text, kind }) {
  if (!text) return null
  const severity = kind === 'err' ? 'error' : kind === 'ok' ? 'success' : 'info'
  return (
    <Alert severity={severity} sx={{ mt: 1.5, py: 0.25, fontSize: 13, '& .MuiAlert-message': { py: 0.5 } }}>
      {text}
    </Alert>
  )
}

export function StepTitle({ num, children }) {
  return <Box className="panel-title">{num ? <span className="panel-num">{num}</span> : null}{children}</Box>
}

export function ResultTable({ rows }) {
  if (!Array.isArray(rows) || !rows.length) {
    return <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>（该项无数据）</Typography>
  }
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))]
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>{keys.map((k) => <th key={k} style={{ border: '1px solid var(--line)', padding: '8px 10px', textAlign: 'left', background: 'var(--surface-alt)', whiteSpace: 'nowrap' }}>{k}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{keys.map((k) => (
              <td key={k} style={{ border: '1px solid var(--line)', padding: '8px 10px', verticalAlign: 'top' }}>
                {r[k] == null ? '' : String(r[k])}
              </td>
            ))}</tr>
          ))}
        </tbody>
      </table>
    </Box>
  )
}

export function ViewGrid({ views, names, urlFor }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)' }, gap: 1.5, mt: 2 }}>
      {Object.entries(views || {}).map(([key, path]) => (
        <Box key={key} sx={{ border: '1px solid var(--line)', borderRadius: 1, overflow: 'hidden', background: 'var(--surface-alt)' }}>
          <Box component="img" src={urlFor(path)} alt={names[key] || key}
            sx={{ width: '100%', aspectRatio: '9/16', objectFit: 'cover', display: 'block', background: 'var(--surface-alt)' }} />
          <Box sx={{ p: 0.75, fontSize: 12, color: 'text.secondary', textAlign: 'center' }}>{names[key] || key}</Box>
        </Box>
      ))}
    </Box>
  )
}
