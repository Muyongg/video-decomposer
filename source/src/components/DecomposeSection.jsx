import React, { useEffect, useState } from 'react'
import {
  Box, Button, TextField, Alert, MenuItem, Typography, Select, Dialog, DialogTitle,
  DialogContent, DialogActions, Chip,
} from '@mui/material'
import SettingsIcon from '@mui/icons-material/Settings'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import MenuBookIcon from '@mui/icons-material/MenuBook'
import { Field, Msg, StepTitle } from './Common.jsx'
import { listSkills, getSkill } from '../core/api.js'

export default function DecomposeSection({
  videos, selected, setSelected, cfg, setCfg, onDecompose, busy, msg, kind,
  apiConfigured, onOpenConfig,
}) {
  const [skills, setSkills] = useState([])
  const [preview, setPreview] = useState(null)
  const [previewErr, setPreviewErr] = useState('')

  useEffect(() => {
    listSkills()
      .then((d) => setSkills(d.skills || []))
      .catch(() => setSkills([]))
  }, [])

  const skillId = cfg.skill || 'none'
  const activeSkill = skills.find((s) => s.id === skillId)

  const curVideo = (videos || []).find((v) => v.name === selected)
  const dur = Number(curVideo?.duration) || 0
  const mmss = (v) => {
    const s = Math.max(0, Math.round(Number(v) || 0))
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

  const openPreview = async () => {
    if (skillId === 'none') return
    setPreviewErr('')
    setPreview({ loading: true })
    try {
      const d = await getSkill(skillId)
      setPreview({ name: d.name, content: d.content, version: d.version })
    } catch (e) {
      setPreview(null)
      setPreviewErr(e.message)
    }
  }

  return (
    <Box>
      <StepTitle num="1.2">接入 AI 并解析视频</StepTitle>
      <Alert severity={apiConfigured ? 'success' : 'warning'} sx={{ mb: 2, fontSize: 13,
        bgcolor: apiConfigured ? 'var(--success-soft)' : 'var(--warning-soft)', border: '1px solid', borderColor: apiConfigured ? 'var(--success-line)' : 'var(--warning-line)' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          {apiConfigured
            ? <><CheckCircleIcon sx={{ fontSize: 18 }} />API 配置已就绪（剧本模型、出图模型都配好了）</>
            : <>还没填 API Key，点右上角「剧本模型」填好就能拆解。</>}
          {!apiConfigured && <Button size="small" startIcon={<SettingsIcon />} onClick={onOpenConfig} sx={{ ml: 'auto' }}>去配置</Button>}
        </Box>
      </Alert>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
        <Field label="本次要拆解的视频">
          <Box sx={{
            px: 1.25, py: '9.5px', border: '1px solid var(--line)', borderRadius: 1,
            bgcolor: selected ? 'var(--accent-soft)' : 'var(--surface-soft)',
            borderColor: selected ? 'var(--accent-line)' : 'var(--line)',
            fontSize: 13, fontWeight: selected ? 600 : 400, color: selected ? 'var(--accent)' : 'var(--muted)',
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }} title={selected || ''}>
            {selected || '（还没上传，先在上面传一个）'}
          </Box>
        </Field>
        <Field label="解析方式">
          <Box sx={{
            px: 1.25, py: '9.5px', border: '1px solid var(--line)', borderRadius: 1,
            bgcolor: 'var(--surface-soft)', fontSize: 13, color: 'var(--muted)',
          }}>
            整段视频直传，由模型自己切镜头
          </Box>
        </Field>
      </Box>

      <Typography className="hint-text" sx={{ fontSize: 11.5, mt: 1 }}>
        不再抽帧{dur ? `（本片 ${mmss(dur)}）` : ''}：原片上传给视觉模型，由它逐镜还原
        <b>动作、台词、景别、机位、运镜、角色站位、光影</b>，并给出每镜的起止时间。
        解析完成后会按这些时间点回原片取每镜的代表画面，供场景参考图和分镜首帧使用。
      </Typography>

      {/* 剧本规范 */}
      <Box sx={{ mt: 2, display: 'flex', gap: 1.5, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Box sx={{ flex: 1, minWidth: 220 }}>
          <Field label="剧本规范（决定剧本长什么样）">
            <Select fullWidth size="small" value={skillId}
              onChange={(e) => setCfg((c) => ({ ...c, skill: e.target.value }))}>
              <MenuItem value="none">不套规范（自由发挥）</MenuItem>
              {skills.map((s) => (
                <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>
              ))}
            </Select>
          </Field>
        </Box>
        <Button size="small" variant="outlined" startIcon={<MenuBookIcon />}
          onClick={openPreview} disabled={skillId === 'none'} sx={{ mb: 0.2 }}>
          看规范
        </Button>
      </Box>
      {activeSkill ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.75, flexWrap: 'wrap' }}>
          <Chip size="small" variant="outlined" label={`v${activeSkill.version}`} sx={{ fontSize: 10, height: 20 }} />
          <Typography className="hint-text" sx={{ fontSize: 11.5 }}>
            {activeSkill.desc}（约 {activeSkill.chars} 字，拆解时一并送给模型）
          </Typography>
        </Box>
      ) : (
        <Typography className="hint-text" sx={{ fontSize: 11.5, mt: 0.75 }}>
          不套规范时，剧本格式由模型自己决定，每篇可能不一样
        </Typography>
      )}
      {previewErr && <Msg text={previewErr} kind="err" />}

      <Box sx={{ mt: 2 }}>
        <Field label="拆解提示词（留空用内置镜头解析提示词，要求模型返回 JSON）">
          <TextField fullWidth size="small" multiline minRows={2} maxRows={5} value={cfg.sysPrompt}
            onChange={(e) => setCfg((c) => ({ ...c, sysPrompt: e.target.value }))}
            placeholder="留空使用内置提示词" />
        </Field>
      </Box>

      <Button variant="contained" onClick={onDecompose} disabled={busy || !selected || !apiConfigured} className="btn-lift"
        startIcon={busy ? <span className="form-spinner" style={{ borderTopColor: '#fff' }} /> : undefined}
        sx={{ mt: 2.5, py: 1.2, fontSize: 15 }} fullWidth>
        {busy ? '正在解析视频，请稍候…' : '一键解析视频（动作·台词·机位·站位·运镜）'}
      </Button>
      {!selected && <Typography className="hint-text" sx={{ textAlign: 'center', mt: 0.8 }}>请先在上面上传并选中一个视频</Typography>}
      <Msg text={msg} kind={kind} />

      {/* 规范全文预览 */}
      <Dialog open={!!preview} onClose={() => setPreview(null)} maxWidth="md" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, pb: 1 }}>
          <MenuBookIcon sx={{ color: 'var(--accent)' }} />
          <Box sx={{ flex: 1 }}>
            <Typography sx={{ fontSize: 15, fontWeight: 700 }}>{preview?.name || '剧本规范'}</Typography>
            <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
              这段文字会在拆解时一起送给模型，它只决定剧本怎么写，不影响返回的字段
            </Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          {preview?.loading
            ? <Typography className="hint-text">加载中…</Typography>
            : <Box component="pre" sx={{
              m: 0, fontSize: 12.5, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: 'var(--ink)',
            }}>{preview?.content || ''}</Box>}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Typography sx={{ flex: 1, fontSize: 11, color: 'var(--muted)' }}>
            想改规范？直接改 skills 目录下的 md 文件，刷新页面就生效
          </Typography>
          <Button onClick={() => setPreview(null)} variant="contained">知道了</Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
