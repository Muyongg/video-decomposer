import React from 'react'
import { Box, Button, Chip, Typography } from '@mui/material'
import MovieIcon from '@mui/icons-material/Movie'
import { ResultTable, StepTitle } from './Common.jsx'
import { RESULT_TABS } from '../core/constants.js'

export default function ResultSection({ result, text, tab, setTab, onCopyJson, onCopyText, onDownload, meta }) {
  if (!result) {
    return (
      <Box>
        <StepTitle num="2">拆解结果</StepTitle>
        <Box className="empty-state">
          <MovieIcon className="floaty" sx={{ fontSize: 44, color: '#cbd5e1', mb: 1 }} />
          <Typography sx={{ fontSize: 14, color: '#64748b' }}>还没有拆解结果</Typography>
          <Typography className="hint-text" sx={{ mt: 0.5 }}>回到「接入并拆解」步骤，上传视频并生成</Typography>
        </Box>
      </Box>
    )
  }

  const renderBody = () => {
    if (tab === 'text') return <pre className="script-pre">{text || '（无文字剧本）'}</pre>
    if (tab === 'dialogue') {
      const d = result?.dialogue_full || result?.plot_full || ''
      return d
        ? <pre className="script-pre">{d}</pre>
        : <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>（无台词数据，请查看“完整文字剧本”或“原始 JSON”）</Typography>
    }
    if (tab === 'raw') return <pre className="json-pre">{JSON.stringify(result || {}, null, 2)}</pre>
    return <ResultTable rows={result?.[tab]} />
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <StepTitle num="2">拆解结果</StepTitle>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
        <Box sx={{ display: 'flex', gap: 0.6, flexWrap: 'wrap', flex: 1 }}>
          {RESULT_TABS.map((t) => (
            <Box key={t.key} onClick={() => setTab(t.key)} className={`tab-pill ${tab === t.key ? 'active' : ''}`}>
              {t.label}
            </Box>
          ))}
        </Box>
        {meta && <Chip size="small" variant="outlined" label={meta} sx={{ fontSize: 11 }} />}
      </Box>

      <Box key={tab} className="result-surface fade-in" sx={{ flex: 1, minHeight: 180, p: 2, overflow: 'auto' }}>
        {renderBody()}
      </Box>

      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1.5 }}>
        <Button size="small" variant="outlined" onClick={onCopyText}>复制文字剧本</Button>
        <Button size="small" variant="outlined" onClick={onDownload}>下载 .txt</Button>
        <Button size="small" variant="outlined" onClick={onCopyJson}>复制 JSON</Button>
      </Box>
    </Box>
  )
}
