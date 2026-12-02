import React from 'react'
import { Box, Button, Chip, Typography } from '@mui/material'
import MovieIcon from '@mui/icons-material/Movie'
import { ResultTable, StepTitle } from './Common.jsx'
import { RESULT_TABS } from '../core/constants.js'
import { assetImageUrl } from '../core/api.js'

const shotChip = {
  height: 20, fontSize: 11, bgcolor: '#eff6ff', color: '#1d4ed8',
  border: '1px solid #dbeafe', '& .MuiChip-label': { px: 0.8 },
}

function ShotLine({ label, value, mono }) {
  if (!value) return null
  return (
    <Box sx={{ display: 'flex', gap: 0.75, fontSize: 12.5, lineHeight: 1.65 }}>
      <Box sx={{ color: '#94a3b8', flexShrink: 0, width: 34 }}>{label}</Box>
      <Box sx={{ color: '#1e293b', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: mono ? 'ui-monospace, Menlo, monospace' : 'inherit' }}>{value}</Box>
    </Box>
  )
}

// 逐镜还原：每条镜头一张卡，左边是该镜代表画面，右边是拍摄方案
function ShotList({ shots }) {
  if (!Array.isArray(shots) || !shots.length) {
    return <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>（没有镜头数据）</Typography>
  }
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      {shots.map((s) => (
        <Box key={s.seg_no} sx={{
          display: 'flex', gap: 1.5, p: 1.25, border: '1px solid #e5e7eb',
          borderRadius: 2, bgcolor: '#fff', alignItems: 'flex-start',
        }}>
          {s.frame_src && (
            <Box component="img" src={assetImageUrl(s.frame_src)} alt={`镜头 ${s.seg_no}`}
              sx={{ width: 140, height: 79, objectFit: 'cover', borderRadius: 1, flexShrink: 0, bgcolor: '#f1f5f9' }} />
          )}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ display: 'flex', gap: 0.6, alignItems: 'center', flexWrap: 'wrap', mb: 0.6 }}>
              <Chip size="small" label={`镜 ${s.seg_no}`} sx={{ ...shotChip, bgcolor: '#1d4ed8', color: '#fff', borderColor: '#1d4ed8' }} />
              <Typography sx={{ fontSize: 12, color: '#64748b', fontFamily: 'ui-monospace, Menlo, monospace' }}>{s.time_range}</Typography>
              {s.shot_size && <Chip size="small" label={s.shot_size} sx={shotChip} />}
              {s.movement && <Chip size="small" label={s.movement} sx={shotChip} />}
              {s.scene && <Chip size="small" label={s.scene} variant="outlined" sx={{ height: 20, fontSize: 11, '& .MuiChip-label': { px: 0.8 } }} />}
            </Box>
            <ShotLine label="机位" value={s.camera} />
            <ShotLine label="站位" value={s.blocking} />
            <ShotLine label="动作" value={s.action} />
            <ShotLine label="台词" value={s.dialogue} mono />
            <ShotLine label="光影" value={s.lighting} />
            <ShotLine label="剧情" value={s.plot} />
          </Box>
        </Box>
      ))}
    </Box>
  )
}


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
    if (tab === 'storyboard') return <ShotList shots={result?.storyboard} />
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
