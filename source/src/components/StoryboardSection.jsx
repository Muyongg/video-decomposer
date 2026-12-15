import React from 'react'
import {
  Box, Typography, Button, TextField, Chip, IconButton, Tooltip, MenuItem, Select, Alert,
  ToggleButtonGroup, ToggleButton,
} from '@mui/material'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import RefreshIcon from '@mui/icons-material/Refresh'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import SaveIcon from '@mui/icons-material/Save'
import MovieFilterIcon from '@mui/icons-material/MovieFilter'
import { Msg, StepTitle } from './Common.jsx'

const STYLES = [
  '写实电影感，浅景深，自然光',
  '写实悬疑感，低调布光，冷色调',
  '写实生活流，柔和自然光，暖色调',
  '国风奇幻感，丁达尔光，电影级调色',
  '黑白胶片质感，高对比，颗粒感',
]

function SegCard({ item, index, busy, busyId, onChange, onGenOne, onCopy, rule }) {
  const seg = Number(item.seg_no) || index + 1
  const mine = busy && Number(busyId) === seg
  const empty = !String(item.prompt || '').trim()
  const len = String(item.prompt || '').trim().length
  const lines = String(item.prompt || '').split('\n').filter((l) => l.trim()).length
  const badLine = rule === 'seedance25' && len > 0 && lines < 5
  const short = rule === 'seedance25' && len > 0 && len < 280
  const tip = lines === 0 ? '' : badLine ? `（只写了 ${lines}/5 段）` : short ? '（偏短）' : ''
  return (
    <Box
      className="fade-up"
      sx={{
        border: '1px solid', borderColor: empty ? 'var(--warning-line)' : 'var(--line)',
        bgcolor: empty ? 'var(--warning-soft)' : 'var(--surface)',
        borderRadius: 2.5, p: 1.75, display: 'flex', flexDirection: 'column', gap: 1.25,
        animationDelay: `${Math.min(index, 8) * 40}ms`,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Box className="seg-badge">第 {seg} 镜</Box>
        {item.time_range && <Chip size="small" variant="outlined" label={item.time_range} sx={{ height: 22, fontSize: 11.5 }} />}
        {len > 0 && (
          <Typography sx={{ fontSize: 11.5, flex: 'none', color: badLine || short ? 'var(--warning-text)' : 'text.secondary' }}>
            {len} 字{tip}
          </Typography>
        )}
        {item.shot && (
          <Typography sx={{ fontSize: 12, color: 'text.secondary', flex: 1, minWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.shot}
          </Typography>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: 'none' }}>
          <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>时长</Typography>
          <TextField size="small" type="number" value={item.duration}
            onChange={(e) => onChange(seg, { duration: Number(e.target.value) || 4 })}
            inputProps={{ min: 4, max: 30, style: { width: 46, padding: '4px 6px', fontSize: 12.5, textAlign: 'center' } }} />
          <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>秒</Typography>
        </Box>
        <Tooltip title={mine ? '正在生成…' : '只重新生成这一镜'}>
          <span>
            <IconButton size="small" onClick={() => onGenOne(seg)} disabled={busy} sx={{ color: 'var(--accent)' }}>
              <RefreshIcon fontSize="small" className={mine ? 'spin' : ''} />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title="复制这一条提示词">
          <IconButton size="small" onClick={() => onCopy(item.prompt)} disabled={!item.prompt}>
            <ContentCopyIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Tooltip>
      </Box>

      {(item.plot || item.dialogue) && (
        <Box sx={{ fontSize: 12, color: 'var(--muted)', bgcolor: 'var(--surface-soft)', borderRadius: 1.5, px: 1.25, py: 0.75, lineHeight: 1.7 }}>
          {item.plot && <Box><Box component="span" sx={{ color: 'var(--muted)' }}>剧情：</Box>{item.plot}</Box>}
          {item.dialogue && <Box><Box component="span" sx={{ color: 'var(--muted)' }}>台词：</Box>{item.dialogue}</Box>}
        </Box>
      )}

      <TextField
        multiline minRows={3} maxRows={16} fullWidth size="small"
        value={item.prompt}
        onChange={(e) => onChange(seg, { prompt: e.target.value })}
        placeholder={empty ? '这一镜还没有提示词，点右上角刷新单独生成，或点上方的「生成全部提示词」' : ''}
        sx={{ '& textarea': { fontSize: 13, lineHeight: 1.85, whiteSpace: 'pre-wrap' } }}
      />
    </Box>
  )
}

export default function StoryboardSection({
  items, style, setStyle, rule, setRule, busy, busyId,
  onChangeItem, onGenAll, onGenOne, onSave, onCopy, msg, kind, meta,
}) {
  const list = Array.isArray(items) ? items : []
  const done = list.filter((x) => String(x.prompt || '').trim()).length
  const isDemo = !!meta?.demo

  const fmtTime = (ts) => {
    const d = new Date(Number(ts))
    if (Number.isNaN(d.getTime())) return ''
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }
  const SOURCE_TEXT = {
    ai: 'AI 逐镜生成',
    'ai-single': 'AI 单镜重生成',
    manual: '手动编辑后保存',
    legacy: '旧版本保存（无时间戳）',
  }
  const savedLabel = meta?.savedAt ? fmtTime(meta.savedAt) : ''
  const sourceLabel = SOURCE_TEXT[meta?.source] || ''

  return (
    <Box>
      <StepTitle num="4">分镜提示词</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        把第 1 步拆出的分镜表，逐镜改写成能直接执行的文字分镜脚本。
        {rule === 'seedance25'
          ? '当前「导演脚本」档按 Seedance 2.5 终极导演规范逐镜写：五段固定字段（景别/机位/镜头、主体/动作、场景/光影、风格/画质、配音/音效），合计 280～450 字；先触发再反应、情绪物理化、主体只写短名、台词逐字照搬、只出音效不出配乐。'
          : '当前「标准」档每镜 60～120 字的一段连续描述，速度快、省 token，适合先看整体节奏。'}
        生成后可以逐条改，改完记得保存。
      </Typography>

      {isDemo ? (
        <Alert severity="warning" sx={{ mb: 1.5, py: 0.25, fontSize: 12.5 }}>
          当前是<b>演示数据预览</b>：内容来自程序内置示例，不是你生成的结果，也不会写入任何记录。要真正生成请点「全部重新生成」。
        </Alert>
      ) : savedLabel ? (
        <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', mb: 1.25 }}>
          读取自 {savedLabel} 保存的记录{sourceLabel ? ` · ${sourceLabel}` : ''}
        </Typography>
      ) : meta?.source === 'legacy' ? (
        <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', mb: 1.25 }}>
          这份是旧版本保存的记录，没有记录保存时间
        </Typography>
      ) : null}

      {!list.length ? (
        <Box className="empty-state" sx={{ py: 5 }}>
          <MovieFilterIcon className="floaty" sx={{ fontSize: 40, color: 'var(--muted)', mb: 1 }} />
          <Typography className="hint-text">还没有分镜数据，先在第 1 步完成拆解</Typography>
        </Box>
      ) : (
        <>
          <Box className="sb-toolbar">
            <Box className="sb-row">
              <Box className="sb-group" sx={{ flex: 'none' }}>
                <Typography className="sb-label">提示词档位</Typography>
                <ToggleButtonGroup size="small" exclusive value={rule}
                  onChange={(e, v) => { if (v) setRule(v) }}
                  sx={{
                    '& .MuiToggleButton-root': {
                      py: 0.15, px: 1.25, fontSize: 12, lineHeight: 1.9,
                      textTransform: 'none', fontWeight: 400, color: 'text.secondary',
                      '&.Mui-selected': { fontWeight: 500 },
                    },
                  }}>
                  <ToggleButton value="basic">标准</ToggleButton>
                  <ToggleButton value="seedance25">导演脚本</ToggleButton>
                </ToggleButtonGroup>
              </Box>
              <Box className="sb-group" sx={{ flex: 1, minWidth: 200 }}>
                <Typography className="sb-label">画面风格</Typography>
                <Select size="small" value={style} onChange={(e) => setStyle(e.target.value)}
                  sx={{ fontSize: 12.5, flex: 1, minWidth: 0, maxWidth: 340, bgcolor: 'var(--surface)' }}>
                  {STYLES.map((s) => <MenuItem key={s} value={s} sx={{ fontSize: 12.5 }}>{s}</MenuItem>)}
                </Select>
              </Box>
            </Box>

            <Box className="sb-row sb-row-actions">
              <Chip size="small" variant="outlined"
                label={isDemo ? `演示 ${list.length} 条 · 未保存` : `已生成 ${done} / ${list.length}`}
                color={isDemo ? 'warning' : (done === list.length ? 'success' : 'default')}
                sx={{ height: 24, fontSize: 11.5, flex: 'none' }} />
              <Box sx={{ flex: 1 }} />
              <Button size="small" variant="outlined" startIcon={<SaveIcon sx={{ fontSize: 16 }} />}
                onClick={onSave} disabled={busy || !done || isDemo} sx={{ flex: 'none' }}>
                保存修改
              </Button>
              <Button size="small" variant="contained" startIcon={<AutoAwesomeIcon />} className="btn-lift"
                onClick={onGenAll} disabled={busy} sx={{ flex: 'none' }}>
                {busy && !busyId ? '正在生成全部…' : done ? '全部重新生成' : '生成全部提示词'}
              </Button>
            </Box>
          </Box>

          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1.75 }}>
            {list.map((it, i) => (
              <SegCard key={it.seg_no || i} item={it} index={i} busy={busy} busyId={busyId} rule={rule}
                onChange={onChangeItem} onGenOne={onGenOne} onCopy={onCopy} />
            ))}
          </Box>
        </>
      )}

      <Msg text={msg} kind={kind} />
      {list.length > 0 && done === list.length && !busy && (
        <Alert severity="info" sx={{ mt: 1.5, py: 0.25, fontSize: 12.5 }}>
          提示词齐了，去第 5 步「视频生成」按镜头出片。一次全生成会按镜头数计费，建议先用 480p 试一条看效果。
        </Alert>
      )}
    </Box>
  )
}
