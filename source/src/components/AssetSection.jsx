import React, { useRef, useState } from 'react'
import {
  Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, IconButton, MenuItem, Select, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import ImageIcon from '@mui/icons-material/Image'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import DownloadIcon from '@mui/icons-material/FileDownload'
import CloseIcon from '@mui/icons-material/Close'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import ZoomInIcon from '@mui/icons-material/ZoomIn'
import FileUploadIcon from '@mui/icons-material/FileUpload'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline'
import { Msg, StepTitle } from './Common.jsx'
import { VIEW_NAMES, SIZE_OPTIONS, aspectOf } from '../core/constants.js'
import { assetImageUrl } from '../core/api.js'
import { saveImage, saveImages } from '../core/download.js'

const pad = (i) => String(i + 1).padStart(2, '0')
const showName = (key) => VIEW_NAMES[key] || key

// 可接收图库缩略图拖放的容器
function DropBox({ onDrop, sx, className = '', children, onClick, style }) {
  const [over, setOver] = useState(false)
  return (
    <Box
      className={`${className} ${over ? 'drop-on' : ''}`.trim()}
      onClick={onClick}
      style={style}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('text/local-ref')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!over) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const p = e.dataTransfer.getData('text/local-ref')
        setOver(false)
        if (!p) return
        e.preventDefault()
        onDrop(p)
      }}
      sx={sx}
    >
      {children}
    </Box>
  )
}

function ImageCells({ images, prefix = '参考图', aspect = '9/16', onReplace }) {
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
              position: 'relative', borderRadius: 2, overflow: 'hidden', background: 'var(--surface-alt)',
              border: '1px solid', borderColor: on ? 'var(--accent)' : 'var(--line)',
              boxShadow: on ? '0 0 0 2px rgba(37,99,235,.18)' : 'none',
              '&:hover .img-acts': { opacity: 1 },
            }}>
              <Box component="img" src={url} alt={showName(label)} loading="lazy"
                onClick={() => setView(i)}
                sx={{ width: '100%', aspectRatio: aspect, objectFit: landscape ? 'contain' : 'cover',
                  bgcolor: landscape ? 'var(--surface)' : 'transparent', display: 'block', cursor: 'zoom-in' }} />

              {/* 勾选框：左上角 */}
              <Checkbox size="small" checked={on} onChange={() => toggle(label)}
                onClick={(e) => e.stopPropagation()}
                sx={{
                  position: 'absolute', top: 4, left: 4, p: 0.25,
                  bgcolor: 'rgba(255,255,255,.9)', borderRadius: 1,
                  '&:hover': { bgcolor: 'var(--surface)' },
                }} />

              {/* 右上角：下载 / 看大图 */}
              <Box className="img-acts" sx={{
                position: 'absolute', top: 4, right: 4, display: 'flex', gap: 0.5,
                opacity: { xs: 1, md: 0 }, transition: 'opacity .15s',
              }}>
                <Tooltip title="看大图">
                  <IconButton size="small" onClick={() => setView(i)}
                    sx={{ bgcolor: 'rgba(255,255,255,.92)', '&:hover': { bgcolor: 'var(--surface)' }, boxShadow: '0 1px 4px rgba(15,23,42,.18)' }}>
                    <ZoomInIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title="保存这张">
                  <IconButton size="small" onClick={() => downloadOne(label, url)}
                    sx={{ bgcolor: 'rgba(255,255,255,.92)', '&:hover': { bgcolor: 'var(--surface)' }, boxShadow: '0 1px 4px rgba(15,23,42,.18)' }}>
                    <DownloadIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
                {onReplace && (
                  <Tooltip title="替换为本地图片">
                    <IconButton size="small" onClick={() => onReplace(label)}
                      sx={{ bgcolor: 'rgba(255,255,255,.92)', '&:hover': { bgcolor: 'var(--surface)' }, boxShadow: '0 1px 4px rgba(15,23,42,.18)' }}>
                      <FileUploadIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                )}
              </Box>

              <Box sx={{ px: 0.6, py: 0.5, fontSize: 11, textAlign: 'center',
                color: on ? 'var(--accent)' : 'text.secondary', fontWeight: on ? 600 : 400,
                borderTop: '1px solid #eef2f6', background: 'var(--surface)' }}>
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
              <Typography sx={{ fontSize: 11, color: 'var(--muted)' }}>{view + 1} / {entries.length}</Typography>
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

// 常见跑偏的一句话补充：点一下就填进去，不用自己想措辞
const QUICK_EXTRAS = [
  '中国人，东亚面孔，黑发黑眼',
  '不要欧美面孔',
  '素颜，无妆，自然肤质',
  '年龄再大一些',
  '年龄再小一些',
]

export function CharacterViews({
  characters, charId, setCharId, onGenOne, onGenAll, busy, busyId, state, generated = {}, onReplace,
  extras = {}, onExtraChange, onExtraCommit, onExtraAll,
}) {
  const [promptOpen, setPromptOpen] = useState(false)
  const fileRef = useRef(null)
  const handleReplace = () => { fileRef.current?.click() }
  const onFile = (e) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (f) onReplace?.(charId, f)
  }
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

  // 补充要求的两个动作：本地改 + 落盘（点一下/失焦都存，不用记得手动保存）
  const curExtra = String(extras[charId] || '')
  const applyExtra = (text) => {
    onExtraChange?.(charId, text)
    onExtraCommit?.(charId, text)
  }
  const addQuick = (s) => {
    const t = curExtra.trim()
    if (t.includes(s)) return
    applyExtra(t ? `${t}；${s}` : s)
  }

  return (
    <Box>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={onFile} />
      <StepTitle num="03">人物设定图 · 一张图锁死长相穿搭</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        每个角色出一张 16:9 横向四宫格：左上全身正面、右上全身正侧面、左下全身背面、右下紧致面部特写；
        纯色中性中灰影棚背景（#808080），四个画面严格等比对齐。
      </Typography>

      {!characters.length ? (
        <Box className="empty-state" sx={{ py: 4 }}>
          <Typography className="hint-text">先在上方「原片与拆解」完成拆解，这里会出现剧本里的人物</Typography>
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
                <Box key={x.id}
                  onClick={() => !busy && setCharId(x.id)}
                  className="role-card fade-in"
                  style={{ animationDelay: `${list.findIndex((y) => y.id === x.id) * 50}ms` }}
                  sx={{
                    cursor: busy ? 'default' : 'pointer', px: 1.4, py: 0.9, borderRadius: 2,
                    border: '1px solid', borderColor: on ? 'var(--accent)' : 'var(--line)',
                    bgcolor: on ? 'var(--accent-soft)' : 'var(--surface)', minWidth: 104,
                    boxShadow: on ? '0 0 0 2px rgba(37,99,235,.12)' : 'none',
                  }}>
                  <Typography sx={{ fontSize: 13, fontWeight: on ? 700 : 500, color: on ? 'var(--accent)' : 'var(--ink)' }}>
                    {x.name}
                  </Typography>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.4, mt: 0.2 }}>
                    <Box className={working ? 'dot-working' : ''} sx={{ width: 5, height: 5, borderRadius: '50%',
                      bgcolor: working ? '#f59e0b' : done ? '#10b981' : '#cbd5e1' }} />
                    <Typography sx={{ fontSize: 10.5, color: working ? 'var(--warning-text)' : done ? 'success.main' : 'var(--muted)' }}>
                      {working ? '生成中…' : done ? `已出图 ${Object.keys(generated[x.id].images).length} 张` : '未出图'}
                    </Typography>
                  </Box>
                </Box>
              )
            })}
          </Box>

          {/* 生成补充要求：出图跑偏（出成外国人、妆太浓、年龄不对）时改这一句就行 */}
          <Box sx={{ mb: 1.5, p: 1.3, border: '1px solid var(--line)', borderRadius: 2, bgcolor: 'var(--surface-soft)' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.8, flexWrap: 'wrap' }}>
              <Typography sx={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>
                设定图补充要求（可选）
              </Typography>
              <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
                追加到提示词最后 · 只作用于{curName ? `「${curName}」` : '当前人物'}
              </Typography>
              <Box sx={{ flex: 1 }} />
              <Button size="small" disabled={busy || !charId || !curExtra.trim()}
                onClick={() => { applyExtra('') }} sx={{ fontSize: 11.5, minWidth: 0, py: 0 }}>清空</Button>
              <Button size="small" disabled={busy || !charId || !curExtra.trim() || list.length < 2}
                onClick={() => onExtraAll?.(curExtra)} sx={{ fontSize: 11.5, minWidth: 0, py: 0 }}>
                应用到全部角色
              </Button>
            </Box>
            <TextField
              value={curExtra}
              onChange={(e) => onExtraChange?.(charId, e.target.value)}
              onBlur={(e) => onExtraCommit?.(charId, e.target.value)}
              placeholder="例：中国人，东亚面孔，黑发黑眼；不要欧美面孔"
              multiline minRows={2} maxRows={5} fullWidth size="small"
              disabled={busy || !charId}
              inputProps={{ maxLength: 200 }}
              helperText="想要什么样就直接写什么样（「东亚面孔」比「不要外国人」更管用）；改了这句再点重新生成，旧图不会再被拿来当参考，错的脸才改得掉。"
              FormHelperTextProps={{ sx: { fontSize: 10.5, mx: 0, mt: 0.6, lineHeight: 1.5 } }}
              sx={{ '& .MuiOutlinedInput-root': { bgcolor: 'var(--surface)' } }}
            />
            <Box sx={{ display: 'flex', gap: 0.6, flexWrap: 'wrap', mt: 0.8 }}>
              {QUICK_EXTRAS.map((s) => {
                const on = curExtra.includes(s)
                return (
                  <Chip key={s} size="small" label={s} disabled={busy || !charId}
                    onClick={() => addQuick(s)}
                    variant={on ? 'filled' : 'outlined'}
                    color={on ? 'primary' : 'default'}
                    sx={{ fontSize: 11, height: 24 }} />
                )
              })}
            </Box>
          </Box>

          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button variant="contained" startIcon={<AutoAwesomeIcon />} className="btn-lift"
              disabled={busy || !charId} onClick={() => onGenOne(charId)} sx={{ flex: 1, minWidth: 180 }}>
              {busy && busyId === charId ? `正在生成 ${curName}…` : `${cur ? '重新生成' : '生成'} ${curName || '当前人物'}的设定图`}
            </Button>
            <Button variant="outlined" disabled={busy || !remain.length} className="btn-lift"
              onClick={() => onGenAll(remain.map((x) => x.id))} sx={{ minWidth: 180 }}>
              {!remain.length ? '全部人物已出图' : `生成剩下 ${remain.length} 个角色`}
            </Button>
            <Button variant="outlined" startIcon={<FileUploadIcon />} disabled={busy || !charId}
              onClick={handleReplace} sx={{ minWidth: 140 }}>
              上传本地图
            </Button>
          </Box>

          <Msg text={state.msg} kind={state.kind} />

          {cur?.fixedDesc && (
            <Box sx={{ mt: 1.5, p: 1.5, bgcolor: 'var(--accent-soft)', border: '1px solid var(--accent-line)', borderRadius: 2, fontSize: 12 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box component="b" sx={{ color: 'var(--accent)', flex: 1 }}>✓ {curName} 已锁定长相穿搭</Box>
                {cur.prompt && (
                  <Button size="small" onClick={() => setPromptOpen(true)} sx={{ minWidth: 0, py: 0, fontSize: 12 }}>
                    看提示词
                  </Button>
                )}
              </Box>
              <Box sx={{ mt: 0.5, whiteSpace: 'pre-wrap', color: 'var(--ink)' }}>{cur.fixedDesc}</Box>
            </Box>
          )}

          {cur?.images
            ? <ImageCells images={cur.images} aspect="16/9" prefix={`人物设定图-${charId}-${curName}`} onReplace={handleReplace} />
            : (
              <Box className="empty-state" sx={{ py: 4 }}>
                <ImageIcon className="floaty" sx={{ fontSize: 36, color: 'var(--muted)', mb: 1 }} />
                <Typography className="hint-text">
                  {curName}还没出图，点上面按钮生成
                </Typography>
                <Button variant="outlined" size="small" startIcon={<FileUploadIcon />}
                  disabled={busy || !charId} onClick={handleReplace} sx={{ mt: 1.5 }}>
                  或从本地上传一张图
                </Button>
              </Box>
            )}
        </>
      )}

      {/* 设定图提示词全文 */}
      <Dialog open={promptOpen} onClose={() => setPromptOpen(false)} maxWidth="sm" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 1 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>{curName} · 设定图提示词</Typography>
          <Typography sx={{ fontSize: 11, color: 'text.secondary', mt: 0.3 }}>
            这段文字就是送给生图模型的原话，改生成效果先看这里
          </Typography>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ fontSize: 12.5, lineHeight: 1.9, whiteSpace: 'pre-wrap', color: 'var(--ink)' }}>{cur?.prompt}</Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => { navigator.clipboard?.writeText(cur?.prompt || '') }}>复制</Button>
          <Button variant="contained" onClick={() => setPromptOpen(false)}>知道了</Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

// 场景 / 道具：每个条目一个槽位，可以生成、也可以把本地图拖进来
export function AssetBlock({
  kind, items, meta = {}, state, busy, onGenViews, ratio = '16:9', onRatio,
  onDropRef, onClearRef, onUploadTo, onDelete,
  frames = [], frameOf = {}, onPickFrame,
}) {
  const isScene = kind === 'scenes'
  const label = isScene ? '场景' : '道具'
  const opt = SIZE_OPTIONS.find((x) => x.key === ratio) || SIZE_OPTIONS[0]
  const aspect = aspectOf(state.ratio || ratio)
  const images = state.images || {}
  // 槽位 id 必须和后端生成资产时的 key 完全一致（场景看 scene_id，道具看名字）
  const fromItems = (Array.isArray(items) ? items : []).map((it, i) => ({
    id: String(it.scene_id || it.prop_id || it.name || `${isScene ? 'S' : 'P'}${String(i + 1).padStart(2, '0')}`),
    desc: String(it.description || it.name || ''),
  }))
  // 刷新页面后拆解结果可能没了，但磁盘上的图还在，用图上的编号兜底，别让槽位整片消失
  const slots = fromItems.length
    ? fromItems
    : Object.keys(images).map((id) => ({ id, desc: meta[id]?.name || '' }))
  const doneCount = slots.filter((x) => images[x.id]).length
  const localCount = slots.filter((x) => meta[x.id]?.source === 'local').length
  const [zoom, setZoom] = useState('')
  const [delId, setDelId] = useState('')
  const fileRef = useRef(null)
  const pendingId = useRef('')

  const pickFor = (id) => { pendingId.current = id; fileRef.current?.click() }

  return (
    <Box>
      <StepTitle num={isScene ? '04' : '05'}>{isScene ? '场景参考图' : '重要道具参考图'}</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        {isScene
          ? '出图以「原片画面」为基准还原场景：拆解时已自动给每个场景匹配关键帧，可在槽位底部换一帧；点图片右上角「换图」用本地图替换。'
          : '每个道具槽位右上角可「换图」（上传本地图替换）或删除；空白槽位点一下就能选图，也可以从资产库的本地图库拖进来。'}
      </Typography>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
        <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>出图尺寸</Typography>
        <ToggleButtonGroup size="small" exclusive value={ratio}
          onChange={(e, v) => { if (v) onRatio?.(v) }}
          sx={{ '& .MuiToggleButton-root': { px: 1.2, py: 0.3, fontSize: 12, textTransform: 'none', lineHeight: 1.5 } }}>
          {SIZE_OPTIONS.map((o) => (
            <ToggleButton key={o.key} value={o.key}>{o.label}</ToggleButton>
          ))}
        </ToggleButtonGroup>
        <Typography sx={{ fontSize: 11, color: 'var(--muted)' }}>{opt.hint}</Typography>
        <Box sx={{ flex: 1 }} />
        <Chip size="small" variant="outlined"
          label={`已就绪 ${doneCount} / ${slots.length || 0}`}
          color={slots.length && doneCount === slots.length ? 'success' : 'default'}
          sx={{ height: 24, fontSize: 11.5 }} />
        {localCount > 0 && (
          <Chip size="small" color="info" variant="outlined" label={`其中本地图 ${localCount}`}
            sx={{ height: 24, fontSize: 11.5 }} />
        )}
        <Button variant="contained" onClick={() => onGenViews(ratio)} disabled={busy} className="btn-lift"
          startIcon={<AutoAwesomeIcon />} sx={{ flex: 'none' }}>
          {busy ? `正在生成${label}参考图…` : `生成全部${label}图（${opt.label}）`}
        </Button>
      </Box>

      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f && pendingId.current) onUploadTo?.(pendingId.current, f)
          pendingId.current = ''
        }} />

      <Msg text={state.msg} kind={state.kind} />

      {!slots.length ? (
        <Box className="empty-state" sx={{ py: 4 }}>
          <ImageIcon className="floaty" sx={{ fontSize: 36, color: 'var(--muted)', mb: 1 }} />
          <Typography className="hint-text">还没有{label}数据，先在上方「原片与拆解」完成拆解</Typography>
        </Box>
      ) : (
        <Box sx={{ display: 'grid', gap: 1.5, mt: 1.5,
          gridTemplateColumns: isScene ? 'repeat(auto-fill, minmax(240px,1fr))' : 'repeat(auto-fill, minmax(160px,1fr))' }}>
          {slots.map((s, i) => {
            const url = images[s.id]
            const isLocal = meta[s.id]?.source === 'local'
            return (
              <DropBox key={s.id} onDrop={(path) => onDropRef?.(s.id, path)}
                className="fade-up drop-slot"
                style={{ animationDelay: `${Math.min(i, 12) * 40}ms` }}
                sx={{
                  border: '1px solid', borderColor: isLocal ? 'var(--accent-light)' : 'var(--line)',
                  borderRadius: 2, overflow: 'hidden', bgcolor: 'var(--surface)', position: 'relative',
                }}>
                {url ? (
                  <Box component="img" src={url} alt={s.id} onClick={() => setZoom(url)}
                    sx={{ width: '100%', aspectRatio: aspect, objectFit: isScene ? 'cover' : 'contain',
                      bgcolor: isScene ? 'transparent' : 'var(--surface)', display: 'block', cursor: 'zoom-in' }} />
                ) : (
                  <Box onClick={() => pickFor(s.id)}
                    sx={{ aspectRatio: aspect, display: 'grid', placeItems: 'center', cursor: 'pointer',
                      bgcolor: 'var(--surface-soft)', color: 'var(--muted)', fontSize: 12, textAlign: 'center', lineHeight: 1.8 }}>
                    <Box>
                      <ImageIcon sx={{ fontSize: 26, color: 'var(--muted)' }} />
                      <Box>拖图到这里</Box>
                      <Box sx={{ fontSize: 11 }}>或点一下选本地图片</Box>
                    </Box>
                  </Box>
                )}

                {url && (
                  <Tooltip title="上传本地图替换（原图会被新图替代，可点「改回」撤销本地图覆盖）">
                    <IconButton size="small" onClick={() => pickFor(s.id)}
                      sx={{
                        position: 'absolute', top: 6, right: isScene ? 6 : 36,
                        bgcolor: 'rgba(255,255,255,.94)', '&:hover': { bgcolor: 'var(--surface)' },
                        boxShadow: '0 1px 4px rgba(15,23,42,.18)',
                      }}>
                      <FileUploadIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                )}

                {!isScene && onDelete && (
                  <Tooltip title="删除这个道具">
                    <IconButton size="small" onClick={() => setDelId(s.id)}
                      sx={{
                        position: 'absolute', top: 6, right: 6,
                        bgcolor: 'rgba(255,255,255,.94)', '&:hover': { bgcolor: '#fee2e2' },
                        boxShadow: '0 1px 4px rgba(15,23,42,.18)',
                      }}>
                      <DeleteOutlineIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                )}

                {isLocal && (
                  <Chip size="small" color="info" label="本地图"
                    sx={{ position: 'absolute', top: 6, left: 6, height: 20, fontSize: 10.5 }} />
                )}

                {isScene && frames.length > 0 && (
                  <Box sx={{ px: 0.9, py: 0.5, borderTop: '1px solid #eef2f6', display: 'flex',
                    alignItems: 'center', gap: 0.5, bgcolor: 'var(--surface-soft)' }}>
                    <Typography sx={{ fontSize: 10.5, color: 'var(--muted)', flex: 'none' }}>原片参考</Typography>
                    <Select size="small" displayEmpty value={frameOf[s.id] || ''}
                      onChange={(e) => onPickFrame?.(s.id, e.target.value)}
                      sx={{ fontSize: 10.5, height: 24, flex: 1, minWidth: 0, bgcolor: 'var(--surface)',
                        '& .MuiSelect-select': { py: 0.2, px: 0.7 } }}>
                      <MenuItem value="" sx={{ fontSize: 11 }}>不用（纯文字）</MenuItem>
                      {frames.map((f) => (
                        <MenuItem key={f.path} value={f.path} sx={{ fontSize: 11 }}>
                          原片 #{f.index}{frames[0]?.video ? ` · ${String(f.video).slice(0, 10)}` : ''}
                        </MenuItem>
                      ))}
                    </Select>
                    {frameOf[s.id] && (
                      <Box component="img" src={assetImageUrl(frameOf[s.id])} alt="原片画面"
                        sx={{ width: 32, height: 18, objectFit: 'cover', borderRadius: 0.5, flex: 'none' }} />
                    )}
                  </Box>
                )}

                <Box sx={{ px: 0.9, py: 0.6, borderTop: '1px solid #eef2f6', display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Typography sx={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, flex: 'none' }}>{s.id}</Typography>
                  <Typography sx={{ fontSize: 10.5, color: 'var(--muted)', flex: 1, minWidth: 0, overflow: 'hidden',
                    textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.desc}</Typography>
                  {isLocal && (
                    <Button size="small" onClick={() => onClearRef?.(s.id)}
                      sx={{ minWidth: 0, px: 0.5, py: 0, fontSize: 10.5, flex: 'none' }}>改回</Button>
                  )}
                  {url && (
                    <Tooltip title="保存这张">
                      <IconButton size="small" sx={{ p: 0.25, flex: 'none' }}
                        onClick={() => saveImage(url, `${label}参考图-${s.id}`)}>
                        <DownloadIcon sx={{ fontSize: 14 }} />
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
              </DropBox>
            )
          })}
        </Box>
      )}

      <Dialog open={!!zoom} onClose={() => setZoom('')} maxWidth="lg"
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3, bgcolor: '#0f172a' } }}>
        {zoom && (
          <Box sx={{ p: 1, display: 'grid', placeItems: 'center' }}>
            <Box component="img" src={zoom} sx={{ maxWidth: '100%', maxHeight: '76vh', objectFit: 'contain', borderRadius: 1 }} />
          </Box>
        )}
      </Dialog>

      <Dialog open={!!delId} onClose={() => setDelId('')} maxWidth="xs" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>删除这个道具？</Typography>
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.9 }}>
            道具「<b>{delId}</b>」会从清单里移除，已经生成的参考图也会一并删除，之后生成视频不会再带上它。
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setDelId('')} color="inherit">取消</Button>
          <Button variant="contained" color="error" onClick={() => { onDelete?.(delId); setDelId('') }} sx={{ minWidth: 88 }}>
            删除
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}

// 资产库：把本项目所有图片资产（人物/场景/道具/本地图）汇总到一个看板
export function AssetLibrary({ groups = [], busy, onDelete }) {
  const [zoom, setZoom] = useState('')
  const [del, setDel] = useState(null)
  const total = groups.reduce((s, g) => s + (g.items?.length || 0), 0)

  return (
    <Box>
      <StepTitle>资产库 · 本项目所有图片</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        人物设定图、场景图、道具图、本地上传的图都汇总在这里，一眼看全；点图看大图，右上角垃圾桶可删除。
        {total > 0 && ` 共 ${total} 张。`}
      </Typography>

      {!groups.length ? (
        <Box className="empty-state" sx={{ py: 5 }}>
          <ImageIcon className="floaty" sx={{ fontSize: 40, color: 'var(--muted)', mb: 1 }} />
          <Typography className="hint-text">还没有任何图片资产，先去生成或上传</Typography>
        </Box>
      ) : (
        groups.map((g) => (
          <Box key={g.kind} sx={{ mb: 2.5 }}>
            <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', mb: 1 }}>
              {g.label}（{g.items?.length || 0}）
            </Typography>
            <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
              {(g.items || []).map((it) => (
                <Box key={g.kind + ':' + it.id} className="lib-card fade-in" sx={{ position: 'relative', width: 132 }}>
                  <Box component="img" src={/^(data:|https?:\/\/)/i.test(String(it.path || '')) ? it.path : assetImageUrl(it.path)} alt={it.name}
                    onClick={() => setZoom(/^(data:|https?:\/\/)/i.test(String(it.path || '')) ? it.path : assetImageUrl(it.path))}
                    sx={{
                      width: '100%', aspectRatio: '1/1', objectFit: 'cover', borderRadius: 2,
                      cursor: 'zoom-in', bgcolor: 'var(--surface-soft)', border: '1px solid var(--line)',
                    }} />
                  <Tooltip title="删除这张图">
                    <IconButton size="small" disabled={busy}
                      onClick={() => setDel({ kind: g.kind, id: it.id, name: it.name })}
                      sx={{ position: 'absolute', top: 4, right: 4, bgcolor: 'rgba(255,255,255,.9)', '&:hover': { bgcolor: 'var(--surface)' }, boxShadow: '0 1px 4px rgba(15,23,42,.18)' }}>
                      <DeleteOutlineIcon sx={{ fontSize: 15, color: 'error.main' }} />
                    </IconButton>
                  </Tooltip>
                  <Box sx={{ mt: 0.5 }}>
                    <Typography sx={{ fontSize: 11, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.name}
                    </Typography>
                    <Chip size="small" variant="outlined"
                      label={it.source === 'local' ? '本地' : 'AI'}
                      sx={{ fontSize: 10, height: 16, mt: 0.3, color: it.source === 'local' ? 'success.main' : 'var(--accent)', borderColor: it.source === 'local' ? 'var(--success-line)' : 'var(--accent-line)' }} />
                  </Box>
                </Box>
              ))}
            </Box>
          </Box>
        ))
      )}

      {/* 大图预览 */}
      <Dialog open={!!zoom} onClose={() => setZoom('')} maxWidth="lg"
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3, bgcolor: '#0f172a' } }}>
        {zoom && (
          <Box sx={{ p: 1, display: 'grid', placeItems: 'center' }}>
            <Box component="img" src={zoom} sx={{ maxWidth: '100%', maxHeight: '76vh', objectFit: 'contain', borderRadius: 1 }} />
          </Box>
        )}
      </Dialog>

      {/* 删除确认 */}
      <Dialog open={!!del} onClose={() => setDel(null)} maxWidth="xs" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>删除这张图？</Typography>
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.9 }}>
            「<b>{del?.name}</b>」会被删除，删除后不可恢复。
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setDel(null)} color="inherit">取消</Button>
          <Button variant="contained" color="error" disabled={busy}
            onClick={() => { onDelete?.(del.kind, del.id); setDel(null) }} sx={{ minWidth: 88 }}>
            删除
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
