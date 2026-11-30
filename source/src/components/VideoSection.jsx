import React, { useRef } from 'react'
import {
  Box, Typography, Button, Chip, Tooltip, Select, MenuItem, Switch, FormControlLabel, LinearProgress, Alert,
  ListSubheader,
} from '@mui/material'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import MovieIcon from '@mui/icons-material/Movie'
import DownloadIcon from '@mui/icons-material/Download'
import ReplayIcon from '@mui/icons-material/Replay'
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate'
import { Msg, StepTitle } from './Common.jsx'
import { VIDEO_RATIOS, VIDEO_RESOLUTIONS } from '../core/constants.js'

// 首帧参考的分组顺序：先本会话生成的，再本地上传的
const REF_KINDS = ['场景', '人物', '本地']

const STATUS = {
  queued: { text: '排队中', color: 'default' },
  running: { text: '生成中', color: 'warning' },
  succeeded: { text: '已完成', color: 'success' },
  failed: { text: '失败', color: 'error' },
  expired: { text: '已超时', color: 'error' },
  cancelled: { text: '已取消', color: 'default' },
}

function JobCard({ item, index, job, onStart, onRedo, busy, videoUrl, ready, refs, frame, onPickFrame }) {
  const seg = Number(item.seg_no) || index + 1
  const st = job?.status || ''
  const meta = STATUS[st]
  const running = st === 'queued' || st === 'running'
  const ok = st === 'succeeded' && job?.file
  const failed = st === 'failed' || st === 'expired' || st === 'cancelled'
  const noPrompt = !String(item.prompt || '').trim()
  const mine = busy && Number(busy) === seg

  return (
    <Box className="fade-up" sx={{
      border: '1px solid', borderColor: ok ? '#bbf7d0' : failed ? '#fecaca' : '#e6ebf2',
      borderRadius: 2.5, overflow: 'hidden', bgcolor: '#fff',
      animationDelay: `${Math.min(index, 8) * 40}ms`,
      display: 'flex', flexDirection: { xs: 'column', sm: 'row' },
    }}>
      <Box sx={{
        width: { xs: '100%', sm: 260 }, flex: 'none', bgcolor: '#0f172a',
        display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 146,
        position: 'relative',
      }}>
        {ok ? (
          <Box component="video" src={videoUrl} controls playsInline preload="metadata"
            sx={{ width: '100%', height: '100%', display: 'block', maxHeight: 220, objectFit: 'contain', bgcolor: '#000' }} />
        ) : (
          <Box sx={{ textAlign: 'center', color: '#475569', py: 3 }}>
            <MovieIcon sx={{ fontSize: 34, opacity: 0.55 }} className={running ? 'pulse-soft' : ''} />
            <Typography sx={{ fontSize: 11.5, mt: 0.75, color: '#64748b' }}>
              {running ? '正在生成…' : failed ? '这一条没成' : '还没有视频'}
            </Typography>
          </Box>
        )}
      </Box>

      <Box sx={{ flex: 1, minWidth: 0, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Box className="seg-badge">第 {seg} 镜</Box>
          {meta && <Chip size="small" color={meta.color} label={meta.text} sx={{ height: 22, fontSize: 11.5 }} />}
          <Chip size="small" variant="outlined" label={`${item.duration || 5} 秒`} sx={{ height: 22, fontSize: 11.5 }} />
          {job?.resolution && <Chip size="small" variant="outlined" label={job.resolution} sx={{ height: 22, fontSize: 11.5 }} />}
          <Box sx={{ flex: 1 }} />
          {ok && (
            <Tooltip title="下载这条视频">
              <Button size="small" component="a" href={videoUrl} download={`第${seg}镜.mp4`}
                startIcon={<DownloadIcon sx={{ fontSize: 16 }} />} sx={{ minWidth: 0 }}>下载</Button>
            </Tooltip>
          )}
          <Button size="small" variant={ok || failed ? 'outlined' : 'contained'}
            onClick={() => (ok ? onRedo(seg) : onStart(seg))}
            disabled={mine || running || !ready || (noPrompt && !ok)}
            startIcon={ok || failed ? <ReplayIcon sx={{ fontSize: 16 }} /> : <AutoAwesomeIcon sx={{ fontSize: 16 }} />}
            sx={{ flex: 'none' }}>
            {mine ? '提交中…' : running ? '生成中…' : ok ? '重新生成' : failed ? '重试' : '生成这镜'}
          </Button>
        </Box>

        {running && <LinearProgress className="busy-strip" sx={{ borderRadius: 2, height: 3 }} />}

        {refs.length > 0 && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography sx={{ fontSize: 12, color: 'text.secondary', flex: 'none' }}>首帧参考</Typography>
            <Select size="small" displayEmpty value={frame} disabled={running || mine}
              onChange={(e) => onPickFrame(seg, e.target.value)}
              sx={{ fontSize: 12, minWidth: 178, maxWidth: 300, bgcolor: '#fff' }}>
              <MenuItem value="" sx={{ fontSize: 12 }}>不用（纯文字生成）</MenuItem>
              {REF_KINDS.map((k) => {
                const group = refs.filter((r) => (r.kind || '场景') === k)
                if (!group.length) return null
                return [
                  <ListSubheader key={`h-${k}`} sx={{ fontSize: 11, lineHeight: '26px', color: '#94a3b8' }}>{k}图</ListSubheader>,
                  ...group.map((r) => (
                    <MenuItem key={r.path} value={r.path} sx={{ fontSize: 12 }}>{r.label}</MenuItem>
                  )),
                ]
              })}
            </Select>
            {job?.degraded && (
              <Chip size="small" color="warning" variant="outlined" label="参考图未被接口接受，已按纯文字出片"
                sx={{ height: 20, fontSize: 11 }} />
            )}
          </Box>
        )}

        <Typography sx={{
          fontSize: 12, color: noPrompt ? '#b45309' : '#64748b', lineHeight: 1.7,
          display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
        }}>
          {noPrompt ? '这一镜还没有提示词，去第 6 步补上' : item.prompt}
        </Typography>

        {failed && job?.error && (
          <Typography sx={{ fontSize: 11.5, color: '#b91c1c', bgcolor: '#fef2f2', borderRadius: 1, px: 1, py: 0.5 }}>
            {job.error}
          </Typography>
        )}
      </Box>
    </Box>
  )
}

export default function VideoSection({
  items, jobs, opt, setOpt, onStart, onStartAll, onRedo, busy, pending, msg, kind, videoUrlOf, ready,
  refImages, firstFrames, onPickFrame, onUploadRef, onDeleteRef, refBusy,
}) {
  const list = Array.isArray(items) ? items : []
  const fileRef = useRef(null)
  const refList = Array.isArray(refImages) ? refImages : []
  const localRefs = refList.filter((r) => r.kind === '本地')
  const withPrompt = list.filter((x) => String(x.prompt || '').trim())
  const doneCount = list.filter((x) => jobs?.[String(x.seg_no)]?.status === 'succeeded').length
  const todo = withPrompt.filter((x) => {
    const st = jobs?.[String(x.seg_no)]?.status
    return st !== 'succeeded' && st !== 'queued' && st !== 'running'
  })

  return (
    <Box>
      <StepTitle num="7">视频生成</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        按镜头逐条生成 mp4。排队和生成需要时间（一条通常 1～3 分钟），可以离开这个页面，回来会接着查进度。
        每镜可以挂一张场景图、人物定妆图，或你自己电脑里的图片当首帧；不挂就是纯文字生成。
      </Typography>

      {!withPrompt.length ? (
        <Box className="empty-state" sx={{ py: 5 }}>
          <MovieIcon className="floaty" sx={{ fontSize: 40, color: '#cbd5e1', mb: 1 }} />
          <Typography className="hint-text">还没有可用的提示词，先在第 6 步生成分镜提示词</Typography>
        </Box>
      ) : (
        <>
          {!ready && (
            <Alert severity="warning" sx={{ mb: 1.5, py: 0.25, fontSize: 12.5 }}>
              还没填 API Key，点右上角「剧本模型」填好就能生成视频。
            </Alert>
          )}
          <Box className="vid-toolbar">
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', flex: 1 }}>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>画幅</Typography>
              <Select size="small" value={opt.ratio} onChange={(e) => setOpt((o) => ({ ...o, ratio: e.target.value }))}
                sx={{ fontSize: 12.5, minWidth: 118, bgcolor: '#fff' }}>
                {VIDEO_RATIOS.map((r) => <MenuItem key={r.key} value={r.key} sx={{ fontSize: 12.5 }}>{r.label}</MenuItem>)}
              </Select>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary', ml: 0.5 }}>清晰度</Typography>
              <Select size="small" value={opt.resolution} onChange={(e) => setOpt((o) => ({ ...o, resolution: e.target.value }))}
                sx={{ fontSize: 12.5, minWidth: 120, bgcolor: '#fff' }}>
                {VIDEO_RESOLUTIONS.map((r) => <MenuItem key={r.key} value={r.key} sx={{ fontSize: 12.5 }}>{r.label}</MenuItem>)}
              </Select>
              <FormControlLabel sx={{ ml: 0.5, mr: 0 }}
                control={<Switch size="small" checked={opt.audio} onChange={(e) => setOpt((o) => ({ ...o, audio: e.target.checked }))} />}
                label={<Typography sx={{ fontSize: 12.5 }}>带声音</Typography>} />
              <FormControlLabel sx={{ ml: 0, mr: 0 }}
                control={<Switch size="small" checked={opt.watermark} onChange={(e) => setOpt((o) => ({ ...o, watermark: e.target.checked }))} />}
                label={<Typography sx={{ fontSize: 12.5 }}>加水印</Typography>} />
            </Box>
            <Chip size="small" variant="outlined" label={`已完成 ${doneCount} / ${list.length}`}
              color={doneCount && doneCount === list.length ? 'success' : 'default'} sx={{ height: 24, fontSize: 11.5, flex: 'none' }} />
            <Button size="small" variant="contained" startIcon={<AutoAwesomeIcon />} className="btn-lift"
              onClick={onStartAll} disabled={!!busy || !ready || !todo.length} sx={{ flex: 'none' }}>
              {pending ? `生成中（${pending} 条）` : `生成剩余 ${todo.length} 镜`}
            </Button>
          </Box>

          <Box className="local-ref-bar">
            <Typography sx={{ fontSize: 12.5, color: 'text.secondary', flex: 'none' }}>本地参考图</Typography>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden
              onChange={(e) => { onUploadRef(e.target.files); e.target.value = '' }} />
            <Button size="small" variant="outlined" startIcon={<AddPhotoAlternateIcon sx={{ fontSize: 16 }} />}
              disabled={refBusy} onClick={() => fileRef.current?.click()} sx={{ flex: 'none' }}>
              {refBusy ? '上传中…' : '上传本地图片'}
            </Button>
            {localRefs.map((r) => (
              <Chip key={r.path} size="small" variant="outlined" sx={{ height: 24, fontSize: 11.5 }}
                label={String(r.label || '').replace(/^本地\s*·\s*/, '')}
                onDelete={() => onDeleteRef(r.path)} />
            ))}
            {!localRefs.length && (
              <Typography sx={{ fontSize: 11.5, color: '#94a3b8' }}>
                从电脑选人物图或场景图，上传后可在每镜「首帧参考」里选；支持 png / jpg / webp，单张 ≤ 12MB
              </Typography>
            )}
          </Box>

          {pending > 0 && (
            <Box className="busy-strip-wrap">
              <LinearProgress className="busy-strip" />
              <Typography sx={{ fontSize: 11.5, color: '#64748b', mt: 0.5 }}>
                已有 {pending} 条在排队或生成中，页面会自动刷新状态；关掉网页任务也不会丢
              </Typography>
            </Box>
          )}

          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1.75 }}>
            {list.map((it, i) => (
              <JobCard key={it.seg_no || i} item={it} index={i}
                job={jobs?.[String(it.seg_no)]} busy={busy} ready={ready}
                onStart={onStart} onRedo={onRedo}
                refs={Array.isArray(refImages) ? refImages : []}
                frame={(firstFrames || {})[String(it.seg_no)] || ''}
                onPickFrame={onPickFrame}
                videoUrl={it.seg_no && jobs?.[String(it.seg_no)]?.file
                  ? videoUrlOf(jobs[String(it.seg_no)].file) : ''} />
            ))}
          </Box>
        </>
      )}

      <Msg text={msg} kind={kind} />
    </Box>
  )
}
