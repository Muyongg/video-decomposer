import React, { useState, useRef } from 'react'
import {
  Box, Typography, LinearProgress, Chip, Alert, IconButton, Tooltip, Button,
  Dialog, DialogTitle, DialogContent, DialogContentText, DialogActions,
} from '@mui/material'
import CloudUploadIcon from '@mui/icons-material/CloudUpload'
import MovieOutlinedIcon from '@mui/icons-material/MovieOutlined'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import { uploadChunk, listVideos, deleteVideo, fileSliceToBase64 } from '../core/api.js'

const CHUNK = 3 * 1024 * 1024
// 小文件别显示成 "0.0 MB"
const fmtSize = (bytes) => (bytes >= 1048576
  ? `${(bytes / 1048576).toFixed(1)} MB`
  : `${Math.max(1, Math.round(bytes / 1024))} KB`)

export default function UploadSection({ videos, setVideos, selected, setSelected, onUploaded, busy: externalBusy }) {
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [kind, setKind] = useState('')
  const [progress, setProgress] = useState(0)
  const [pending, setPending] = useState(null)   // 待确认删除的视频
  const [delBusy, setDelBusy] = useState(false)
  const fileRef = useRef(null)

  const uploadFile = async (file) => {
    const total = Math.max(1, Math.ceil(file.size / CHUNK))
    setBusy(true)
    setProgress(0)
    setMsg(`准备上传 ${file.name}（${total} 片）…`)
    setKind('')
    try {
      for (let i = 0; i < total; i++) {
        const slice = file.slice(i * CHUNK, Math.min((i + 1) * CHUNK, file.size))
        const b64 = await fileSliceToBase64(slice)
        const data = await uploadChunk({ name: file.name, index: i, total, b64, mime: file.type })
        setProgress(Math.round(((i + 1) / total) * 100))
        setMsg(`上传中 ${i + 1}/${total} 片…`)
        if (data.complete) {
          const list = await listVideos()
          setVideos(list.videos || [])
          setSelected(data.name)
          setMsg(`上传完成：${file.name}（${fmtSize(data.size_bytes)}）`)
          setKind('ok')
          if (onUploaded) setTimeout(() => onUploaded(data.name), 400)
        }
      }
    } catch (e) {
      setMsg(`上传失败：${e.message}`)
      setKind('err')
    } finally {
      setBusy(false)
    }
  }

  // 删除一个已上传视频：删完刷新列表，若删的正是当前选中的，自动切到剩下的第一个
  const doDelete = async () => {
    if (!pending) return
    setDelBusy(true)
    try {
      await deleteVideo(pending.name)
      const list = await listVideos()
      const vs = list.videos || []
      setVideos(vs)
      if (selected === pending.name) setSelected(vs[0]?.name || '')
      setMsg(`已删除视频：${pending.name}`)
      setKind('ok')
      setPending(null)
    } catch (e) {
      setMsg(`删除失败：${e.message}`)
      setKind('err')
    } finally {
      setDelBusy(false)
    }
  }

  return (
    <Box>
      <Box className="panel-title"><span className="panel-num">1.1</span>选择复刻视频</Box>
      <Box
        className="dropzone"
        onClick={() => !busy && fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setOver(false)
          if (!busy && e.dataTransfer.files.length) uploadFile(e.dataTransfer.files[0])
        }}
        sx={{
          border: '2px dashed', borderColor: over ? 'var(--accent)' : 'var(--accent-line)',
          borderRadius: 2.5, p: 4, textAlign: 'center', color: 'text.secondary',
          cursor: busy ? 'not-allowed' : 'pointer', bgcolor: over ? 'var(--accent-soft)' : 'var(--surface-soft)',
          transition: 'all .2s', opacity: busy ? 0.7 : 1,
        }}
      >
        <CloudUploadIcon className={busy ? '' : 'floaty'} sx={{ fontSize: 40, color: over ? 'var(--accent)' : 'var(--muted)', mb: 1.25 }} />
        <Typography sx={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>点击选择或拖入视频文件</Typography>
        <Typography sx={{ fontSize: 12, color: 'var(--muted)', mt: 0.6 }}>mp4 / mov / webm · 最大 500MB · 仅上传到你的独立会话空间</Typography>
      </Box>
      <input ref={fileRef} type="file" accept="video/*" hidden
        onChange={(e) => { if (e.target.files.length) uploadFile(e.target.files[0]) }} />

      {busy && <LinearProgress variant="determinate" value={progress} sx={{ mt: 1.5, height: 8, borderRadius: 4 }} />}
      {msg && <Alert severity={kind === 'err' ? 'error' : kind === 'ok' ? 'success' : 'info'} sx={{ mt: 1.5, py: 0.25, fontSize: 13 }}>{msg}</Alert>}

      <Typography sx={{ fontSize: 13, color: 'text.secondary', mt: 2, mb: 1 }}>
        已上传视频（本会话）{videos.length ? ` · ${videos.length} 个` : ''}
      </Typography>
      {videos.length === 0 ? (
        <Chip size="small" label="暂无，先上传一个再继续" sx={{ fontSize: 12 }} />
      ) : (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {videos.map((v) => {
            const on = selected === v.name
            return (
              <Box key={v.name} className={`video-row${on ? ' is-active' : ''}`} onClick={() => setSelected(v.name)}>
                <MovieOutlinedIcon sx={{ fontSize: 20, color: on ? '#2563eb' : '#94a3b8', flex: 'none' }} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontSize: 13, fontWeight: on ? 700 : 500, color: on ? 'var(--accent)' : 'var(--ink)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={v.name}>
                    {v.name}
                  </Typography>
                  <Typography sx={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {fmtSize(v.size)}{on ? ' · 当前使用' : ''}
                  </Typography>
                </Box>
                {on && <CheckCircleIcon sx={{ fontSize: 16, color: 'var(--accent)', flex: 'none' }} />}
                <Tooltip title="删除这个视频">
                  <IconButton size="small" sx={{ flex: 'none', color: 'var(--muted)', '&:hover': { color: 'error.main', bgcolor: 'var(--error-soft)' } }}
                    onClick={(e) => { e.stopPropagation(); setPending(v) }} disabled={busy || externalBusy}>
                    <DeleteOutlineIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Tooltip>
              </Box>
            )
          })}
        </Box>
      )}

      <Dialog open={!!pending} onClose={() => !delBusy && setPending(null)} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ fontSize: 16, fontWeight: 700, pb: 0.5 }}>删除这个视频？</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ fontSize: 13.5, color: 'var(--muted)' }}>
            <Box component="span" sx={{ fontWeight: 700, color: 'var(--ink)' }}>{pending?.name}</Box>
            {' '}将从本会话删除，需要重新上传才能再拆解。
          </DialogContentText>
          <Typography sx={{ fontSize: 12, color: 'var(--muted)', mt: 1 }}>
            已生成的拆解结果和参考图不受影响，仍可继续查看和下载。
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setPending(null)} disabled={delBusy}>取消</Button>
          <Button variant="contained" color="error" onClick={doDelete} disabled={delBusy}>
            {delBusy ? '删除中…' : '确认删除'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
