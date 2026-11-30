import React, { useState } from 'react'
import {
  Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, IconButton, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import ImageIcon from '@mui/icons-material/Image'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import DownloadIcon from '@mui/icons-material/FileDownload'
import CloseIcon from '@mui/icons-material/Close'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import ZoomInIcon from '@mui/icons-material/ZoomIn'
import { Msg, StepTitle } from './Common.jsx'
import { VIEW_NAMES, SIZE_OPTIONS, aspectOf } from '../core/constants.js'
import { saveImage, saveImages } from '../core/download.js'

const pad = (i) => String(i + 1).padStart(2, '0')
const showName = (key) => VIEW_NAMES[key] || key

function ImageCells({ images, prefix = '参考图', aspect = '9/16' }) {
  const [sel, setSel] = useState([])
  const [view, setView] = useState(-1)
  const [busyKey, setBusyKey] = useState('')

  if (!images || !Object.keys(images).length) return null
  const entries = Object.entries(images)
  const landscape = aspect === '16/9' || aspect === '4/3'
  const selected = sel.filter((k) => images[k])
  const allOn = entries.length > 0 && selected.length === entries.length

  const toggle = (key) => setSel((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]))
  const toggleAll = () => setSel(allOn ? [] : entries.map(([k]) => k))

  const fileName = (key) => {
    const i = entries.findIndex(([k]) => k === key)
    return `${prefix}-${pad(i)}-${showName(key)}`
  }

  const downloadOne = async (key, url) => {
    setBusyKey(key)
    await saveImage(url, fileName(key))
    setBusyKey('')
  }

  const downloadSelected = async () => {
    setBusyKey('__sel__')
    await saveImages(selected.map((k) => ({ url: images[k], name: fileName(k) })))
    setBusyKey('')
  }

  const downloadAll = async () => {
    setBusyKey('__all__')
    await saveImages(entries.map(([k, u]) => ({ url: u, name: fileName(k) })))
    setBusyKey('')
  }

  const current = view >= 0 ? entries[view] : null
  const step = (delta) => setView((v) => (v + delta + entries.length) % entries.length)

  return (
    <Box sx={{ mt: 2 }}>
      {/* 工具栏：全选 + 下载 */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.2, flexWrap: 'wrap' }}>
        <FormControlLabel
          control={<Checkbox size="small" checked={allOn}
            indeterminate={selected.length > 0 && !allOn} onChange={toggleAll} />}
          label={<Typography sx={{ fontSize: 13 }}>全选</Typography>}
          sx={{ ml: 0, mr: 0.5 }}
        />
        <Typography sx={{ fontSize: 12, color: 'text.secondary', flex: 1, minWidth: 120 }}>
          共 {entries.length} 张，已选 {selected.length} 张 · 点图看大图
        </Typography>
        <Button size="small" variant="contained" startIcon={<DownloadIcon />}
          disabled={!selected.length || !!busyKey} onClick={downloadSelected}>
          {busyKey === '__sel__' ? '正在保存…' : `下载所选${selected.length ? `（${selected.length}）` : ''}`}
        </Button>
        <Button size="small" variant="outlined" disabled={!!busyKey} onClick={downloadAll}>
          {busyKey === '__all__' ? '正在保存…' : '下载全部'}
        </Button>
      </Box>

      <Box sx={{ display: 'grid', gap: 1.5, maxWidth: landscape ? 760 : 'none',
        gridTemplateColumns: landscape ? '1fr' : 'repeat(auto-fill, minmax(140px,1fr))' }}>
        {entries.map(([label, url], i) => {
          const on = selected.includes(label)
          return (
            <Box key={label} className="img-card" style={{ animationDelay: `${Math.min(i, 12) * 45}ms` }} sx={{
              position: 'relative', borderRadius: 2, overflow: 'hidden', background: '#fafbfc',
              border: '1px solid', borderColor: on ? '#2563eb' : '#e6ebf2',
              boxShadow: on ? '0 0 0 2px rgba(37,99,235,.18)' : 'none',
              '&:hover .img-acts': { opacity: 1 },
            }}>
              <Box component="img" src={url} alt={showName(label)} loading="lazy"
                onClick={() => setView(i)}
                sx={{ width: '100%', aspectRatio: aspect, objectFit: landscape ? 'contain' : 'cover',
                  bgcolor: landscape ? '#fff' : 'transparent', display: 'block', cursor: 'zoom-in' }} />

              {/* 勾选框：左上角 */}
              <Checkbox size="small" checked={on} onChange={() => toggle(label)}
                onClick={(e) => e.stopPropagation()}
                sx={{
                  position: 'absolute', top: 4, left: 4, p: 0.25,
                  bgcolor: 'rgba(255,255,255,.9)', borderRadius: 1,
                  '&:hover': { bgcolor: '#fff' },
                }} />

              {/* 右上角：下载 / 看大图 */}
              <Box className="img-acts" sx={{
                position: 'absolute', top: 4, right: 4, display: 'flex', gap: 0.5,
                opacity: { xs: 1, md: 0 }, transition: 'opacity .15s',
              }}>
                <Tooltip title="看大图">
                  <IconButton size="small" onClick={() => setView(i)}
                    sx={{ bgcolor: 'rgba(255,255,255,.92)', '&:hover': { bgcolor: '#fff' }, boxShadow: '0 1px 4px rgba(15,23,42,.18)' }}>
                    <ZoomInIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title="保存这张">
                  <IconButton size="small" onClick={() => downloadOne(label, url)}
                    sx={{ bgcolor: 'rgba(255,255,255,.92)', '&:hover': { bgcolor: '#fff' }, boxShadow: '0 1px 4px rgba(15,23,42,.18)' }}>
                    <DownloadIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
              </Box>

              <Box sx={{ px: 0.6, py: 0.5, fontSize: 11, textAlign: 'center',
                color: on ? '#1d4ed8' : 'text.secondary', fontWeight: on ? 600 : 400,
                borderTop: '1px solid #eef2f6', background: '#fff' }}>
                {busyKey === label ? '保存中…' : showName(label)}
              </Box>
            </Box>
          )
        })}
      </Box>

      {/* 大图预览 */}
      <Dialog open={view >= 0} onClose={() => setView(-1)} maxWidth="lg"
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') step(-1)
          if (e.key === 'ArrowRight') step(1)
        }}
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3, bgcolor: '#0f172a', overflow: 'hidden' } }}>
        {current && (
          <Box sx={{ position: 'relative', display: 'flex', flexDirection: 'column' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1.2, color: '#e2e8f0' }}>
              <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{showName(current[0])}</Typography>
              <Typography sx={{ fontSize: 11, color: '#94a3b8' }}>{view + 1} / {entries.length}</Typography>
              <Box sx={{ flex: 1 }} />
              <Button size="small" variant="contained" startIcon={<DownloadIcon />}
                onClick={() => downloadOne(current[0], current[1])} sx={{ whiteSpace: 'nowrap' }}>
                保存这张
              </Button>
              <IconButton size="small" onClick={() => setView(-1)} sx={{ color: '#e2e8f0' }}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </Box>

            <Box sx={{ position: 'relative', display: 'grid', placeItems: 'center', p: 1, minWidth: { xs: 'auto', sm: 520 } }}>
              <Box component="img" key={current[0]} src={current[1]} alt={showName(current[0])} className="fade-in"
                sx={{ maxWidth: '100%', maxHeight: '72vh', objectFit: 'contain', display: 'block', borderRadius: 1 }} />
              {entries.length > 1 && (
                <>
                  <IconButton onClick={() => step(-1)}
                    sx={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: '#fff', bgcolor: 'rgba(15,23,42,.55)', '&:hover': { bgcolor: 'rgba(15,23,42,.8)' } }}>
                    <ChevronLeftIcon />
                  </IconButton>
                  <IconButton onClick={() => step(1)}
                    sx={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', color: '#fff', bgcolor: 'rgba(15,23,42,.55)', '&:hover': { bgcolor: 'rgba(15,23,42,.8)' } }}>
                    <ChevronRightIcon />
                  </IconButton>
                </>
              )}
            </Box>
          </Box>
        )}
      </Dialog>
    </Box>
  )
}

export function CharacterViews({ characters, charId, setCharId, onGenOne, onGenAll, busy, busyId, state, generated = {} }) {
  const [promptOpen, setPromptOpen] = useState(false)
  const idOf = (c, i) => c.char_id || String(i)
  const nameOf = (c, i) => c?.name || `角色 ${i + 1}`
  const list = characters.map((c, i) => ({ id: idOf(c, i), name: nameOf(c, i) }))
  const doneIds = list.filter((x) => {
    const g = generated[x.id]
    return g?.images && Object.keys(g.images).length
  }).map((x) => x.id)
  const remain = list.filter((x) => !doneIds.includes(x.id))
  const cur = generated[charId]
  const curName = list.find((x) => x.id === charId)?.name || ''

  return (
    <Box>
      <StepTitle num="3">人物三视图 · 一张图锁死长相穿搭</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        每个角色出一张 16:9 设定图：左边 1/3 是面部特写，右边 2/3 依次是正面、侧面、背面全身站姿，纯白背景、三个视角严格等比对齐。
      </Typography>

      {!characters.length ? (
        <Box className="empty-state" sx={{ py: 4 }}>
          <Typography className="hint-text">先完成上一步拆解，这里会出现剧本里的人物</Typography>
        </Box>
      ) : (
        <>
          {/* 角色切换 */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
            <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
              剧本人物 {list.length} 个 · 已出图 {doneIds.length} 个
            </Typography>
            <Box sx={{ flex: 1 }} />
            {remain.length > 0 && (
              <Chip size="small" color="warning" variant="outlined"
                label={`还有 ${remain.length} 个没出图`} sx={{ fontSize: 11 }} />
            )}
          </Box>

          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 2 }}>
            {list.map((x) => {
              const on = x.id === charId
              const done = doneIds.includes(x.id)
              const working = busy && busyId === x.id
              return (
                <Box key={x.id} onClick={() => !busy && setCharId(x.id)}
                  className="role-card fade-in"
                  style={{ animationDelay: `${list.findIndex((y) => y.id === x.id) * 50}ms` }}
                  sx={{
                    cursor: busy ? 'default' : 'pointer', px: 1.4, py: 0.9, borderRadius: 2,
                    border: '1px solid', borderColor: on ? '#2563eb' : '#e6ebf2',
                    bgcolor: on ? '#eff6ff' : '#fff', minWidth: 104,
                    boxShadow: on ? '0 0 0 2px rgba(37,99,235,.12)' : 'none',
                  }}>
                  <Typography sx={{ fontSize: 13, fontWeight: on ? 700 : 500, color: on ? '#1d4ed8' : '#334155' }}>
                    {x.name}
                  </Typography>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.4, mt: 0.2 }}>
                    <Box className={working ? 'dot-working' : ''} sx={{ width: 5, height: 5, borderRadius: '50%',
                      bgcolor: working ? '#f59e0b' : done ? '#10b981' : '#cbd5e1' }} />
                    <Typography sx={{ fontSize: 10.5, color: working ? '#b45309' : done ? '#047857' : '#94a3b8' }}>
                      {working ? '生成中…' : done ? `已出图 ${Object.keys(generated[x.id].images).length} 张` : '未出图'}
                    </Typography>
                  </Box>
                </Box>
              )
            })}
          </Box>

          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button variant="contained" startIcon={<AutoAwesomeIcon />} className="btn-lift"
              disabled={busy || !charId} onClick={() => onGenOne(charId)} sx={{ flex: 1, minWidth: 180 }}>
              {busy && busyId === charId ? `正在生成 ${curName}…` : `${cur ? '重新生成' : '生成'} ${curName || '当前人物'}的三视图`}
            </Button>
            <Button variant="outlined" disabled={busy || !remain.length} className="btn-lift"
              onClick={() => onGenAll(remain.map((x) => x.id))} sx={{ minWidth: 180 }}>
              {!remain.length ? '全部人物已出图' : `生成剩下 ${remain.length} 个角色`}
            </Button>
          </Box>

          <Msg text={state.msg} kind={state.kind} />

          {cur?.fixedDesc && (
            <Box sx={{ mt: 1.5, p: 1.5, bgcolor: '#eff6ff', border: '1px solid #dbeafe', borderRadius: 2, fontSize: 12 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box component="b" sx={{ color: '#1e40af', flex: 1 }}>✓ {curName} 已锁定长相穿搭</Box>
                {cur.prompt && (
                  <Button size="small" onClick={() => setPromptOpen(true)} sx={{ minWidth: 0, py: 0, fontSize: 12 }}>
                    看提示词
                  </Button>
                )}
              </Box>
              <Box sx={{ mt: 0.5, whiteSpace: 'pre-wrap', color: '#334155' }}>{cur.fixedDesc}</Box>
            </Box>
          )}

          {cur?.images
            ? <ImageCells images={cur.images} aspect="16/9" prefix={`人物三视图-${charId}-${curName}`} />
            : (
              <Box className="empty-state" sx={{ py: 4 }}>
                <ImageIcon className="floaty" sx={{ fontSize: 36, color: '#cbd5e1', mb: 1 }} />
                <Typography className="hint-text">
                  {curName}还没出图，点上面按钮生成
                </Typography>
              </Box>
            )}
        </>
      )}

      {/* 三视图提示词全文 */}
      <Dialog open={promptOpen} onClose={() => setPromptOpen(false)} maxWidth="sm" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 1 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>{curName} · 三视图提示词</Typography>
          <Typography sx={{ fontSize: 11, color: 'text.secondary', mt: 0.3 }}>
            这段文字就是送给生图模型的原话，改生成效果先看这里
          </Typography>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ fontSize: 12.5, lineHeight: 1.9, whiteSpace: 'pre-wrap', color: '#334155' }}>{cur?.prompt}</Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => { navigator.clipboard?.writeText(cur?.prompt || '') }}>复制</Button>
          <Button variant="contained" onClick={() => setPromptOpen(false)}>知道了</Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

export function AssetBlock({ kind, onGenViews, busy, state, ratio = '16:9', onRatio }) {
  const isScene = kind === 'scenes'
  const label = isScene ? '场景' : '道具'
  const opt = SIZE_OPTIONS.find((x) => x.key === ratio) || SIZE_OPTIONS[0]
  return (
    <Box>
      <StepTitle num={isScene ? '4' : '5'}>{isScene ? '场景参考图' : '重要道具参考图'}</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        {isScene
          ? '自动先生成提示词，再生成空场景概念图（无人物）。默认 16:9 横屏，也能切成竖屏给竖屏短剧用。'
          : '自动先生成提示词，再生成单件道具特写。默认 1:1 方形，白底便于抠图。'}
      </Typography>

      {/* 尺寸选择 */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
        <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>出图尺寸</Typography>
        <ToggleButtonGroup size="small" exclusive value={ratio}
          onChange={(e, v) => { if (v) onRatio?.(v) }}
          sx={{ '& .MuiToggleButton-root': { px: 1.2, py: 0.3, fontSize: 12, textTransform: 'none', lineHeight: 1.5 } }}>
          {SIZE_OPTIONS.map((o) => (
            <ToggleButton key={o.key} value={o.key}>{o.label}</ToggleButton>
          ))}
        </ToggleButtonGroup>
        <Typography sx={{ fontSize: 11, color: '#94a3b8' }}>{opt.hint}</Typography>
      </Box>

      <Button variant="contained" onClick={() => onGenViews(ratio)} disabled={busy} className="btn-lift"
        startIcon={<AutoAwesomeIcon />} fullWidth>
        {busy ? `正在生成${label}参考图…` : `生成${label}参考图（${opt.label}）`}
      </Button>
      <Msg text={state.msg} kind={state.kind} />
      {!state.images && (
        <Box className="empty-state" sx={{ py: 4 }}>
          <ImageIcon className="floaty" sx={{ fontSize: 36, color: '#cbd5e1', mb: 1 }} />
          <Typography className="hint-text">点上方按钮一键生成，无需手动写提示词</Typography>
        </Box>
      )}
      <ImageCells images={state.images} prefix={`${label}参考图`} aspect={aspectOf(state.ratio || ratio)} />
    </Box>
  )
}
