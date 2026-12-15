import React, { useEffect, useState } from 'react'
import { Box, Button, Chip, TextField, Typography } from '@mui/material'
import MovieIcon from '@mui/icons-material/Movie'
import SaveIcon from '@mui/icons-material/Save'
import { ResultTable, StepTitle } from './Common.jsx'
import { RESULT_TABS } from '../core/constants.js'
import { assetImageUrl } from '../core/api.js'

const shotChip = {
  height: 20, fontSize: 11, bgcolor: 'var(--accent-soft)', color: 'var(--accent)',
  border: '1px solid var(--accent-line)', '& .MuiChip-label': { px: 0.8 },
}

function ShotLine({ label, value, mono }) {
  if (!value) return null
  return (
    <Box sx={{ display: 'flex', gap: 0.75, fontSize: 12.5, lineHeight: 1.65 }}>
      <Box sx={{ color: 'var(--muted)', flexShrink: 0, width: 34 }}>{label}</Box>
      <Box sx={{ color: 'var(--ink)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: mono ? 'ui-monospace, Menlo, monospace' : 'inherit' }}>{value}</Box>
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
          display: 'flex', gap: 1.5, p: 1.25, border: '1px solid var(--line)',
          borderRadius: 2, bgcolor: 'var(--surface)', alignItems: 'flex-start',
        }}>
          {s.frame_src && (
            <Box component="img" src={assetImageUrl(s.frame_src)} alt={`镜头 ${s.seg_no}`}
              sx={{ width: 140, height: 79, objectFit: 'cover', borderRadius: 1, flexShrink: 0, bgcolor: 'var(--surface-soft)' }} />
          )}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ display: 'flex', gap: 0.6, alignItems: 'center', flexWrap: 'wrap', mb: 0.6 }}>
              <Chip size="small" label={`镜 ${s.seg_no}`} sx={{ ...shotChip, bgcolor: 'var(--accent)', color: 'var(--surface)', borderColor: 'var(--accent)' }} />
              <Typography sx={{ fontSize: 12, color: 'var(--muted)', fontFamily: 'ui-monospace, Menlo, monospace' }}>{s.time_range}</Typography>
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


const CHAR_FIELDS = [
  { key: 'name', label: '名字 / 称呼', multiline: false },
  { key: 'appearance', label: '外貌（脸型、肤色、发型、五官等）', multiline: true },
  { key: 'clothing', label: '服装穿搭', multiline: false },
  { key: 'personality', label: '气质', multiline: false },
]

// 人物可编辑：识别错（人种/外貌/名字）就地改，不必回第一步重新拆解
function CharacterEdit({ characters, onSave }) {
  const init = () => {
    const m = {}
    ;(characters || []).forEach((c) => {
      m[c.char_id] = {
        name: c.name || '', appearance: c.appearance || '',
        clothing: c.clothing || '', personality: c.personality || '',
      }
    })
    return m
  }
  const [draft, setDraft] = useState(init)
  const [saving, setSaving] = useState('')
  const [saved, setSaved] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => { setDraft(init()); setSaved(''); setErr('') }, [characters])

  if (!(characters || []).length) {
    return <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>（没有人物数据）</Typography>
  }

  const set = (id, k, v) => setDraft((d) => ({ ...d, [id]: { ...d[id], [k]: v } }))
  const save = async (id) => {
    setSaving(id); setErr('')
    try {
      await onSave?.(id, draft[id])
      setSaved(id)
    } catch (e) {
      setErr(`保存失败：${e.message}`)
    } finally {
      setSaving('')
    }
  }

  return (
    <Box>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        识别错了就地改，保存后生成设定图、分镜、视频都会用新描述；改过的角色需重新生成设定图。
      </Typography>
      {err && <Typography sx={{ fontSize: 12, color: 'error.main', mb: 1 }}>{err}</Typography>}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {(characters || []).map((c) => (
          <Box key={c.char_id} sx={{ border: '1px solid var(--line)', borderRadius: 2, bgcolor: 'var(--surface)', p: 1.5 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.25, flexWrap: 'wrap' }}>
              <Chip size="small" label={c.char_id} sx={{ height: 22, fontSize: 11, fontWeight: 600 }} />
              <Box sx={{ flex: 1 }} />
              <Button size="small" variant="contained" startIcon={<SaveIcon sx={{ fontSize: 16 }} />}
                disabled={saving === c.char_id} onClick={() => save(c.char_id)}>
                {saving === c.char_id ? '保存中…' : saved === c.char_id ? '已保存' : '保存修改'}
              </Button>
            </Box>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.25 }}>
              {CHAR_FIELDS.map((f) => (
                <TextField key={f.key} label={f.label} fullWidth size="small"
                  multiline={f.multiline} minRows={f.multiline ? 2 : 1}
                  value={draft[c.char_id]?.[f.key] || ''}
                  onChange={(e) => set(c.char_id, f.key, e.target.value)}
                  sx={f.multiline ? { gridColumn: '1 / -1' } : {}}
                  InputLabelProps={{ sx: { fontSize: 12 } }}
                  inputProps={{ style: { fontSize: 13 } }} />
              ))}
            </Box>
          </Box>
        ))}
      </Box>
    </Box>
  )
}

export default function ResultSection({ result, text, tab, setTab, onCopyJson, onCopyText, onDownload, meta, onSaveCharacter }) {
  if (!result) {
    return (
      <Box>
        <StepTitle num="02">拆解结果</StepTitle>
        <Box className="empty-state">
          <MovieIcon className="floaty" sx={{ fontSize: 44, color: 'var(--muted)', mb: 1 }} />
          <Typography sx={{ fontSize: 14, color: 'var(--muted)' }}>还没有拆解结果</Typography>
          <Typography className="hint-text" sx={{ mt: 0.5 }}>在上方「原片与拆解」上传视频并生成</Typography>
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
    if (tab === 'characters') return <CharacterEdit characters={result?.characters} onSave={onSaveCharacter} />
    return <ResultTable rows={result?.[tab]} />
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <StepTitle num="02">拆解结果</StepTitle>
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
