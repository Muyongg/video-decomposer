import React, { useEffect, useState, useRef } from 'react'
import {
  Box, Typography, Button, Chip, Tooltip, Select, MenuItem, Switch, FormControlLabel, LinearProgress, Alert,
  ListSubheader, Checkbox, ListItemText, TextField, ListItemIcon, Avatar, Popover,
} from '@mui/material'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import MovieIcon from '@mui/icons-material/Movie'
import DownloadIcon from '@mui/icons-material/Download'
import ReplayIcon from '@mui/icons-material/Replay'
import { Msg, StepTitle } from './Common.jsx'
import { assetImageUrl } from '../core/api.js'
import { VIDEO_RATIOS, VIDEO_RESOLUTIONS, videoModelOf } from '../core/constants.js'

// 参考图分组：角色 / 场景 / 道具 / 本地图，每张都会带着自己的名称传给视频模型
// 已指派的本地图归入对应角色/场景/道具分组；未指派的本地图单独成组供手动选择
const REF_GROUPS = [
  { kind: '人物', title: '角色设定图' },
  { kind: '场景', title: '场景图' },
  { kind: '道具', title: '道具图' },
  { kind: '本地图', title: '本地上传图' },
]

const DEGRADED_TEXT = {
  nolabel: '图都带上了，但接口不接受逐图标注',
  single: '接口只收 1 张，已按第 1 张参考生成',
  text: '参考图未被接口接受，已停止提交；请检查图片格式、大小和接口返回错误',
}

const STATUS = {
  queued: { text: '排队中', color: 'default' },
  running: { text: '生成中', color: 'warning' },
  succeeded: { text: '已完成', color: 'success' },
  failed: { text: '失败', color: 'error' },
  expired: { text: '已超时', color: 'error' },
  cancelled: { text: '已取消', color: 'default' },
}

function JobCard({ item, index, job, onStart, onRedo, busy, videoUrl, ready, refs, picked, manual, onPickRefs, onAutoPick, override, onPromptChange, onPickRefPath }) {
  const seg = Number(item.seg_no) || index + 1
  const st = job?.status || ''
  const meta = STATUS[st]
  const running = st === 'queued' || st === 'running'
  const ok = st === 'succeeded' && job?.file
  const failed = st === 'failed' || st === 'expired' || st === 'cancelled'
  const promptValue = override != null ? override : (item.prompt || '')
  const noPrompt = !String(promptValue || '').trim()
  const mine = busy && Number(busy) === seg
  const chosen = Array.isArray(picked) ? picked : []
  const byPath = new Map(refs.map((r) => [r.path, r]))

  // @ 图片选择器：输入 @ 时自动触发
  const [refMenuOpen, setRefMenuOpen] = useState(false)
  const [refMenuAnchor, setRefMenuAnchor] = useState(null)
  const promptFieldRef = useRef(null)
  const mirrorRef = useRef(null)
  const promptValueRef = useRef(promptValue)
  promptValueRef.current = promptValue
  const atPosRef = useRef(-1) // 记录 @ 符号的位置

  // 找出提示词里所有 @引用 的位置，删除时可以整段删掉（只影响提示词文字，不动参考图列表）
  const refSpans = (s) => {
    const src = String(s || '')
    const spans = []
    for (let i = 0; i < src.length; i++) {
      if (src[i] !== '@') continue
      const rest = src.slice(i + 1)
      const urlM = /^(https?:\/\/[^\s@\[\]\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]+)/.exec(rest)
      if (urlM) { spans.push({ start: i, end: i + 1 + urlM[1].length, label: urlM[1] }); i += urlM[1].length; continue }
      const nm = refNamesForHighlight.find((n) => rest.startsWith(n))
      if (nm) { spans.push({ start: i, end: i + 1 + nm.length, label: nm }); i += nm.length }
    }
    return spans
  }

  // 退格/删除到引用边界时，整段删掉 @名称，并同步移除这张参考图
  const handlePromptKeyDown = (e) => {
    if (e.key !== 'Backspace' && e.key !== 'Delete') return
    const field = e.currentTarget
    const s = String(field.value || '')
    if (field.selectionStart !== field.selectionEnd) return
    const caret = field.selectionStart
    const hit = e.key === 'Backspace'
      ? refSpans(s).find((sp) => sp.end === caret)
      : refSpans(s).find((sp) => sp.start === caret)
    if (!hit) return
    e.preventDefault()
    const next = s.slice(0, hit.start) + s.slice(hit.end)
    promptValueRef.current = next
    onPromptChange(seg, next)
    requestAnimationFrame(() => {
      const f = promptFieldRef.current?.querySelector('textarea')
      if (f) { f.selectionStart = f.selectionEnd = hit.start; f.focus() }
    })
  }

  const closeRefMenu = () => {
    setRefMenuOpen(false)
    setRefMenuAnchor(null)
    atPosRef.current = -1
  }

  const handlePromptChange = (e) => {
    const val = e.target.value
    const pos = e.target.selectionStart
    const prev = promptValueRef.current
    promptValueRef.current = val
    // 只要这次是「新键入了一个 @」就弹出选择器，不再要求 @ 前面是空格——
    // 中文提示词里 @ 常紧贴汉字（如「旁侧@角色」），旧逻辑会导致面板永远不弹
    const typedAt = val.length > prev.length && pos > 0 && val[pos - 1] === '@'
    if (typedAt) {
      atPosRef.current = pos - 1
      setRefMenuAnchor(e.currentTarget)
      setRefMenuOpen(true)
    } else if (atPosRef.current >= 0 && !val.includes('@', atPosRef.current)) {
      closeRefMenu()
    }
    onPromptChange(seg, val)
  }

  // 素材在提示词里的显示名：优先用素材名，没有名字才退回路径
  const refLabel = (r) => {
    const nm = String(r?.name || r?.id || '').trim()
    return nm || String(r?.path || r?.url || '').trim()
  }

  // 把一段文本插入到当前光标位置（@ 触发时吞掉那个 @；前面紧贴文字时自动补一个空格）
  const insertAtCursor = (text) => {
    const field = promptFieldRef.current?.querySelector('textarea') || promptFieldRef.current?.querySelector('input')
    const current = String(field?.value ?? promptValueRef.current ?? '')
    // 光标位置：优先用输入框的真实光标（中文输入法/鼠标点选后更准），没有就退回记录的 @ 位置
    const caret = field && typeof field.selectionStart === 'number' ? field.selectionStart : current.length
    const at = atPosRef.current
    let pos = at >= 0 && (current[at] === '@' || current[at - 1] === '@') ? at : caret
    if (pos < 0 || pos > current.length) pos = current.length
    // 定位要吞掉的触发 @：光标处或光标前一个字符
    let trigger = -1
    if (current[pos] === '@') trigger = pos
    else if (current[pos - 1] === '@') trigger = pos - 1
    let prefix = current.slice(0, trigger >= 0 ? trigger : pos)
    const suffix = current.slice(trigger >= 0 ? trigger + 1 : pos)
    // 插入点前面还残留触发用的 @（含 @ 后跟空格的情况），一并并掉，避免出现 @@名 / @ @名
    prefix = prefix.replace(/@\s*$/, '')
    const body = String(text).replace(/^@+/, '@')
    const lead = prefix && !/\s$/.test(prefix) ? ' ' : ''
    const sep = suffix && !/^\s/.test(suffix) ? ' ' : ''
    const next = prefix + lead + body + sep + suffix
    promptValueRef.current = next
    onPromptChange(seg, next)
    closeRefMenu()
    requestAnimationFrame(() => {
      const f = promptFieldRef.current?.querySelector('textarea') || promptFieldRef.current?.querySelector('input')
      if (f) {
        const caretTo = (prefix + lead + body).length
        f.selectionStart = f.selectionEnd = caretTo
        f.focus()
      }
    })
  }

  // 选素材：@ 出去的是这张图的名字，图片本身挂进本镜参考图提交
  const insertRefTag = (r) => {
    onPickRefPath?.(seg, r.path)
    onPickRefs(seg, Array.from(new Set([...chosen, r.path])))
    insertAtCursor('@' + refLabel(r))
  }

  // 从提示词中解析 @素材名 引用
  const parsedRefs = (() => {
    if (!promptValue) return []
    const pool = Array.isArray(refs) ? refs : []
    const names = pool
      .map((r) => String(r.name || r.id || '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
    const s = String(promptValue)
    const out = []
    const seen = new Set()
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== '@') continue
      const rest = s.slice(i + 1)
      const urlM = /^(https?:\/\/[^\s@\[\]\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]+)/.exec(rest)
      if (urlM) {
        if (!seen.has(urlM[1])) {
          seen.add(urlM[1])
          out.push({ path: urlM[1], url: urlM[1], name: urlM[1], role: '参考' })
        }
        i += urlM[1].length
        continue
      }
      // 用素材库真实名称匹配，避免名称里带空格或中文标点被截断
      const nm = names.find((candidate) => rest.startsWith(candidate))
      if (nm) {
        if (!seen.has('n:' + nm)) {
          seen.add('n:' + nm)
          const hit = pool.find((x) => String(x.name || x.id || '').trim() === nm)
          if (hit) out.push(hit)
        }
        i += nm.length
      }
    }
    return out
  })()

  // 把提示词切成「普通文字 / @引用」片段，供高亮层渲染（@ 出来的图片显示蓝色）
  const refNamesForHighlight = (Array.isArray(refs) ? refs : [])
    .map((r) => String(r.name || r.id || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)

  const highlightParts = (() => {
    const s = String(promptValue || '')
    if (!s) return []
    const out = []
    let i = 0
    while (i < s.length) {
      if (s[i] === '@') {
        const rest = s.slice(i + 1)
        const urlM = /^(https?:\/\/[^\s@\[\]\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]+)/.exec(rest)
        if (urlM) { out.push({ t: '@' + urlM[1], ref: true }); i += 1 + urlM[1].length; continue }
        const nm = refNamesForHighlight.find((n) => rest.startsWith(n))
        if (nm) { out.push({ t: '@' + nm, ref: true }); i += 1 + nm.length; continue }
      }
      let j = i + 1
      while (j < s.length && s[j] !== '@') j++
      out.push({ t: s.slice(i, j), ref: false })
      i = j
    }
    return out
  })()

  return (
    <Box className="fade-up" sx={{
      border: '1px solid', borderColor: ok ? 'var(--success-line)' : failed ? 'var(--error-line)' : 'var(--line)',
      borderRadius: 2.5, overflow: 'hidden', bgcolor: 'var(--surface)',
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
          <Box sx={{ textAlign: 'center', color: 'var(--muted)', py: 3 }}>
            <MovieIcon sx={{ fontSize: 34, opacity: 0.55 }} className={running ? 'pulse-soft' : ''} />
            <Typography sx={{ fontSize: 11.5, mt: 0.75, color: 'var(--muted)' }}>
              {running ? '正在生成…' : failed ? '这一条没成' : '还没有视频'}
            </Typography>
          </Box>
        )}
      </Box>

      <Box sx={{ flex: 1, minWidth: 0, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Box className="seg-badge">第 {seg} 镜</Box>
          {meta && <Chip size="small" color={meta.color} label={meta.text} sx={{ height: 22, fontSize: 11.5 }} />}
          <Chip size="small" variant="outlined" label={`${job?.duration || item.duration || 5} 秒`} sx={{ height: 22, fontSize: 11.5 }} />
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

        {Array.isArray(job?.notes) && job.notes.length > 0 && (
          <Box sx={{ bgcolor: 'var(--surface-soft)', border: '1px solid var(--line)', borderRadius: 1, px: 1, py: 0.6 }}>
            {job.notes.map((n, i) => (
              <Typography key={i} sx={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.6 }}>· {n}</Typography>
            ))}
          </Box>
        )}

        {refs.length > 0 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Typography sx={{ fontSize: 12, color: 'text.secondary', flex: 'none' }}>参考图</Typography>
              <Select multiple size="small" value={chosen} disabled={running || mine}
                onChange={(e) => onPickRefs(seg, e.target.value)}
                renderValue={(sel) => (sel.length ? `已选 ${sel.length} 张 · ${manual ? '手动' : '自动'}` : '不用（纯文字生成）')}
                sx={{ fontSize: 12, minWidth: 152, maxWidth: 214, bgcolor: 'var(--surface)' }}>
                {REF_GROUPS.map(({ kind, title }) => {
                  const group = refs.filter((r) => (r.kind || '场景') === kind)
                  if (!group.length) return null
                  return [
                    <ListSubheader key={`h-${kind}`} sx={{ fontSize: 11, lineHeight: '26px', color: 'var(--muted)' }}>{title}</ListSubheader>,
                    ...group.map((r) => (
                      <MenuItem key={r.path} value={r.path} sx={{ fontSize: 12, gap: 0.5, position: 'relative' }}>
                        <Checkbox size="small" checked={chosen.includes(r.path)} sx={{ p: 0.25, mr: 0.5 }} />
                        <ListItemText primary={r.name || r.id} secondary={r.role}
                          primaryTypographyProps={{ fontSize: 12 }} secondaryTypographyProps={{ fontSize: 10.5 }} />
                        <Tooltip
                          title={<Box component="img" src={assetImageUrl(r.path)} alt={r.name || '参考'} sx={{ width: 160, height: 120, objectFit: 'cover', borderRadius: 1, display: 'block' }} />}
                          placement="right"
                          arrow
                          componentsProps={{ tooltip: { sx: { p: 0.5, bgcolor: 'var(--surface)', border: '1px solid var(--line)' } } }}
                        >
                          <Box sx={{ ml: 'auto', width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'help', opacity: 0.5, '&:hover': { opacity: 1 } }}>
                            <span style={{ fontSize: 14 }}>👁</span>
                          </Box>
                        </Tooltip>
                      </MenuItem>
                    )),
                  ]
                })}
              </Select>
              <Button size="small" onClick={() => onAutoPick(seg)} disabled={running || mine || !refs.length}
                sx={{ minWidth: 0, fontSize: 11.5, py: 0.25 }}>
                按提示词匹配
              </Button>
            </Box>
            {chosen.length > 0 && (
              <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                {chosen.map((p) => {
                  const r = byPath.get(p)
                  // 外链 URL 项不在素材库里，单独显示
                  if (/^https?:\/\//i.test(String(p || ''))) {
                    return (
                      <Chip key={p} size="small" variant="outlined"
                        label={`参考 · ${p}`}
                        onDelete={running || mine ? undefined : () => onPickRefs(seg, chosen.filter((x) => x !== p))}
                        sx={{ height: 21, fontSize: 11, maxWidth: 260 }} />
                    )
                  }
                  if (!r) return null
                  return (
                    <Chip key={p} size="small" variant="outlined"
                      label={`${r.role || '参考'} · ${r.name || r.id}`}
                      onDelete={running || mine ? undefined : () => onPickRefs(seg, chosen.filter((x) => x !== p))}
                      sx={{ height: 21, fontSize: 11 }} />
                  )
                })}
              </Box>
            )}
            {job?.degraded && (
              <Chip size="small" color="warning" variant="outlined"
                label={DEGRADED_TEXT[job.degraded] || '参考图未被接口接受，已降低参考强度'}
                sx={{ height: 20, fontSize: 11, alignSelf: 'flex-start' }} />
            )}
          </Box>
        )}

        {Array.isArray(job?.refs) && job.refs.length > 0 && (
          <Box sx={{ border: '1px solid #eef2f7', borderRadius: 1.5, bgcolor: 'var(--surface-soft)', px: 1, py: 0.75 }}>
            <Typography sx={{ fontSize: 11, color: 'var(--muted)', mb: 0.5 }}>
              本次生成实际参考（{job.refs.length} 张，点图看大图）
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              {job.refs.map((r, i) => {
                const src = /^https?:\/\//i.test(String(r.url || r.path || '')) ? (r.url || r.path) : assetImageUrl(r.path)
                return (
                  <Tooltip key={`${r.path}-${i}`} title={`${r.role || '参考'} · ${r.name || ''}`}>
                    <Box component="a" href={src} target="_blank" rel="noreferrer"
                      sx={{ width: 66, textDecoration: 'none', display: 'block' }}>
                      <Box component="img" src={src} alt={r.name || '参考图'}
                        sx={{
                          width: 66, height: 56, objectFit: 'cover', borderRadius: 1, display: 'block',
                          border: '1px solid var(--line)', bgcolor: 'var(--surface)',
                        }} />
                      <Typography sx={{
                        fontSize: 10.5, color: 'var(--muted)', mt: 0.25, lineHeight: 1.35,
                        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                      }}>
                        {r.role ? `${r.role} · ${r.name}` : (r.name || '参考图')}
                      </Typography>
                    </Box>
                  </Tooltip>
                )
              })}
            </Box>
          </Box>
        )}

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: 11.5, color: 'text.secondary', flex: 'none' }}>提示词</Typography>
          {override != null && override !== item.prompt && (
            <Chip size="small" color="primary" variant="outlined" label="已修改" sx={{ height: 20, fontSize: 10.5 }} />
          )}
          <Typography sx={{ fontSize: 10.5, color: 'var(--muted)', flex: 1 }}>
            可直接改提示词，输入 @ 插入素材名（该图片会自动作为本镜参考图提交）
          </Typography>
        </Box>
        <Box ref={promptFieldRef} sx={{
          position: 'relative',
          border: '1px solid var(--line)', borderRadius: 1, bgcolor: 'var(--surface)',
          transition: 'border-color .15s, box-shadow .15s',
          '&:focus-within': { borderColor: 'var(--accent-light)', boxShadow: '0 0 0 3px rgba(59,130,246,.10)' },
        }}>
          {/* 高亮层：与 textarea 使用完全相同的字体、字号、行高和内边距，保证像素级对齐 */}
          {promptValue ? (
            <Box aria-hidden="true" ref={mirrorRef}
              sx={{
                position: 'absolute', top: '1px', right: '1px', bottom: '1px', left: '1px',
                padding: '9px 12px', boxSizing: 'border-box',
                fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.7, letterSpacing: 'normal',
                whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'break-word',
                overflowY: 'auto', overflowX: 'hidden', pointerEvents: 'none',
                color: 'var(--ink)', scrollbarWidth: 'none',
                '&::-webkit-scrollbar': { display: 'none' },
              }}>
              {highlightParts.map((p, i) => (p.ref ? (
                <Box component="a" key={i} aria-disabled="true"
                  sx={{
                    color: 'var(--accent)', fontWeight: 600, textDecoration: 'none',
                    pointerEvents: 'none', cursor: 'text', userSelect: 'none',
                  }}>{p.t}</Box>
              ) : (
                <React.Fragment key={i}>{p.t}</React.Fragment>
              )))}
            </Box>
          ) : null}
          <Box
            component="textarea"
            value={promptValue}
            onChange={handlePromptChange}
            onKeyDown={handlePromptKeyDown}
            onScroll={(e) => { if (mirrorRef.current) mirrorRef.current.scrollTop = e.target.scrollTop }}
            placeholder={noPrompt ? '这一镜还没有提示词，先到上方「分镜提示词」补上' : ''}
            rows={3}
            sx={{
              display: 'block', width: '100%', boxSizing: 'border-box',
              m: 0, border: 0, outline: 'none', resize: 'vertical',
              bgcolor: 'transparent', padding: '9px 12px', minHeight: 62,
              fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.7, letterSpacing: 'normal',
              whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
              // 有内容时文字由下层高亮层显示，textarea 只保留光标与选区
              color: promptValue ? 'transparent' : 'var(--ink)',
              WebkitTextFillColor: promptValue ? 'transparent' : 'inherit',
              caretColor: '#0f172a',
              '&::placeholder': { color: 'var(--muted)' },
              '&::selection': { background: 'rgba(37,99,235,.18)' },
            }}
          />
        </Box>
        {/* @ 图片选择器 */}
        <Popover
          open={refMenuOpen}
          anchorEl={refMenuAnchor}
          onClose={closeRefMenu}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          transformOrigin={{ vertical: 'top', horizontal: 'left' }}
          PaperProps={{ sx: { maxHeight: 360, width: 280, maxWidth: 'calc(100vw - 32px)', mt: 0.5 } }}
        >
          <Box sx={{ p: 1, maxHeight: 340, overflow: 'auto' }}>
            {REF_GROUPS.map(({ kind, title }) => {
              const group = refs.filter((r) => (r.kind || '场景') === kind)
              if (!group.length) return null
              return (
                <Box key={kind} sx={{ mb: 1 }}>
                  <Typography sx={{ fontSize: 10.5, color: 'var(--muted)', px: 0.5, mb: 0.3 }}>{title}</Typography>
                  {group.map((r) => (
                    <MenuItem key={r.path} onClick={() => insertRefTag(r)} sx={{ fontSize: 12, py: 0.5, gap: 0.75 }}>
                      <Box sx={{ width: 24, height: 24, borderRadius: 0.5, bgcolor: 'var(--surface-alt)', overflow: 'hidden', flex: 'none' }}>
                        <Box component="img" src={assetImageUrl(r.path)} sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      </Box>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography sx={{ fontSize: 12, lineHeight: 1.3 }}>{r.name || r.id}</Typography>
                        <Typography sx={{ fontSize: 10, color: 'var(--muted)' }}>{r.role || '参考'}</Typography>
                      </Box>
                    </MenuItem>
                  ))}
                </Box>
              )
            })}
            {!refs.length && (
              <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', px: 0.5, py: 1 }}>
                还没有可引用的素材
              </Typography>
            )}
          </Box>
        </Popover>

        {failed && job?.error && (
          <Typography sx={{ fontSize: 11.5, color: 'error.main', bgcolor: 'var(--error-soft)', borderRadius: 1, px: 1, py: 0.5 }}>
            {job.error}
          </Typography>
        )}
        {/* 提示词中引用的图片缩略图 */}
        {parsedRefs.length > 0 && (
          <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'center' }}>
            <Typography sx={{ fontSize: 10.5, color: 'var(--muted)', flex: 'none' }}>引用：</Typography>
            {parsedRefs.map((r) => (
              <Tooltip key={r.path} title={`${r.role || '参考'} · ${r.name || r.id}`}>
                <Box component="img" src={/^https?:\/\//i.test(String(r.path || '')) ? r.path : assetImageUrl(r.path)}
                  sx={{ width: 28, height: 28, borderRadius: 0.5, objectFit: 'cover', border: '1px solid var(--line)', cursor: 'help' }} />
              </Tooltip>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  )
}

export default function VideoSection({
  items, jobs, opt, setOpt, onStart, onStartAll, onRedo, busy, pending, msg, kind, videoUrlOf, ready,
  refImages, shotRefs, refsManual, onPickRefs, onAutoPick, onAutoPickAll, videoModel,
  videoPrompts, onPromptChange, onPickRefPath,
}) {
  const list = Array.isArray(items) ? items : []
  const refList = Array.isArray(refImages) ? refImages : []
  const withPrompt = list.filter((x) => String(x.prompt || '').trim())
  const doneCount = list.filter((x) => jobs?.[String(x.seg_no)]?.status === 'succeeded').length
  const caps = videoModelOf(videoModel)
  // 只列出当前模型支持的清晰度，避免选了 1080p 再被接口拒绝
  const resOpts = VIDEO_RESOLUTIONS.filter((r) => !caps || caps.resolutions.includes(r.key))
  const overShots = caps ? withPrompt.filter((x) => Number(x.duration || 5) > caps.maxDuration) : []

  // 换了模型后，如果当前清晰度不被支持，自动落到 720p（不支持的档位直接不显示）
  useEffect(() => {
    if (!caps) return
    if (!caps.resolutions.includes(opt.resolution)) {
      setOpt((o) => ({ ...o, resolution: caps.resolutions.includes('720p') ? '720p' : caps.resolutions[0] }))
    }
  }, [caps, opt.resolution, setOpt])

  // 带了参考图的镜头不支持 1080p / 4K，这时提前说一声，别等提交后才发现被降级
  const hasRefs = Object.values(shotRefs || {}).some((v) => Array.isArray(v) && v.length)
  const resWillDrop = hasRefs && ['1080p', '4k'].includes(opt.resolution)

  const todo = withPrompt.filter((x) => {
    const st = jobs?.[String(x.seg_no)]?.status
    return st !== 'succeeded' && st !== 'queued' && st !== 'running'
  })

  return (
    <Box>
      <StepTitle num="07">视频成片</StepTitle>
      <Typography className="hint-text" sx={{ mb: 1.5 }}>
        按镜头逐条生成 mp4。排队和生成需要时间（一条通常 1～3 分钟），可以离开这个页面，回来会接着查进度。
        每镜会把角色设定图、场景图、道具图按提示词自动挂上（下方「资产库」本地图库里上传的图也会出现在可选列表里），
        每张图都会带着自己的名称传给模型，让它知道哪张图对应哪个人、哪个场景、哪件道具。
      </Typography>

      {!withPrompt.length ? (
        <Box className="empty-state" sx={{ py: 5 }}>
          <MovieIcon className="floaty" sx={{ fontSize: 40, color: 'var(--muted)', mb: 1 }} />
          <Typography className="hint-text">还没有可用的提示词，先在上方「分镜提示词」生成</Typography>
        </Box>
      ) : (
        <>
          {!ready && (
            <Alert severity="warning" sx={{ mb: 1.5, py: 0.25, fontSize: 12.5 }}>
              还没填 API Key，点右上角「剧本模型」填好就能生成视频。
            </Alert>
          )}
          <Box className="vid-toolbar" sx={{ flexDirection: 'column', alignItems: 'stretch', gap: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', rowGap: 0.75 }}>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>画幅</Typography>
              <Select size="small" value={opt.ratio} onChange={(e) => setOpt((o) => ({ ...o, ratio: e.target.value }))}
                sx={{ fontSize: 12.5, minWidth: 118, bgcolor: 'var(--surface)' }}>
                {VIDEO_RATIOS.map((r) => <MenuItem key={r.key} value={r.key} sx={{ fontSize: 12.5 }}>{r.label}</MenuItem>)}
              </Select>
              <Typography sx={{ fontSize: 12.5, color: 'text.secondary', ml: 0.5 }}>清晰度</Typography>
              <Select size="small" value={opt.resolution} onChange={(e) => setOpt((o) => ({ ...o, resolution: e.target.value }))}
                sx={{ fontSize: 12.5, minWidth: 120, bgcolor: 'var(--surface)' }}>
                {resOpts.map((r) => <MenuItem key={r.key} value={r.key} sx={{ fontSize: 12.5 }}>{r.label}</MenuItem>)}
              </Select>
              <Tooltip title={caps ? caps.note : '自定义模型，能力未知'}>
                <Chip size="small" variant="outlined"
                  label={caps ? caps.label : (videoModel || '未设模型')}
                  sx={{ height: 22, fontSize: 11, borderColor: 'var(--line)', color: 'var(--muted)' }} />
              </Tooltip>
              <FormControlLabel sx={{ ml: 0, mr: 0 }}
                control={<Switch size="small" checked={opt.watermark} onChange={(e) => setOpt((o) => ({ ...o, watermark: e.target.checked }))} />}
                label={<Typography sx={{ fontSize: 12.5 }}>加水印</Typography>} />
              <Tooltip title={caps && !caps.audio
                ? '这个模型不支持生成声音，换成 Seedance 2.5 才能让人物开口'
                : '按提示词里的「角色：台词」让人物开口说话；关掉则只有环境音效'}>
                <FormControlLabel sx={{ ml: 0, mr: 0 }} disabled={!!(caps && !caps.audio)}
                  control={<Switch size="small" checked={!!opt.audio && !(caps && !caps.audio)}
                    onChange={(e) => setOpt((o) => ({ ...o, audio: e.target.checked }))} />}
                  label={<Typography sx={{ fontSize: 12.5, color: caps && !caps.audio ? 'text.disabled' : 'inherit' }}>生成声音</Typography>} />
              </Tooltip>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', rowGap: 0.75,
              borderTop: '1px dashed #e2e8f0', pt: 1 }}>
              <Button size="small" variant="outlined" onClick={onAutoPickAll} disabled={!!busy || !refList.length}
                sx={{ minWidth: 0, fontSize: 11.5 }}>
                全部按提示词匹配
              </Button>
              <Box sx={{ flex: 1 }} />
              <Chip size="small" variant="outlined" label={`已完成 ${doneCount} / ${list.length}`}
                color={doneCount && doneCount === list.length ? 'success' : 'default'} sx={{ height: 24, fontSize: 11.5, flex: 'none' }} />
              <Button size="small" variant="contained" startIcon={<AutoAwesomeIcon />} className="btn-lift"
                onClick={onStartAll} disabled={!!busy || !ready || !todo.length} sx={{ flex: 'none' }}>
                {pending ? `生成中（${pending} 条）` : `生成剩余 ${todo.length} 镜`}
              </Button>
            </Box>
          </Box>

          {resWillDrop && (
            <Typography sx={{ fontSize: 11.5, color: 'var(--warning-text)', mt: 0.75 }}>
              已选 {opt.resolution}，但带参考图的镜头不支持这个清晰度，提交时会自动按 720p 出片。
            </Typography>
          )}

          {overShots.length > 0 && (
            <Alert severity="info" sx={{ mb: 1.5, py: 0.25, fontSize: 12 }}>
              {caps.label} 单条最长 {caps.maxDuration} 秒，第 {overShots.map((x) => x.seg_no).join('、')} 镜超长，
              提交时会自动压到 {caps.maxDuration} 秒。
            </Alert>
          )}

          {pending > 0 && (
            <Box className="busy-strip-wrap">
              <LinearProgress className="busy-strip" />
              <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', mt: 0.5 }}>
                已有 {pending} 条在排队或生成中，页面会自动刷新状态；关掉网页任务也不会丢
              </Typography>
            </Box>
          )}

          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1.75 }}>
            {list.map((it, i) => (
              <JobCard key={it.seg_no || i} item={it} index={i}
                job={jobs?.[String(it.seg_no)]} busy={busy} ready={ready}
                onStart={onStart} onRedo={onRedo}
                refs={refList}
                picked={(shotRefs || {})[String(it.seg_no)] || []}
                manual={!!(refsManual || {})[String(it.seg_no)]}
                onPickRefs={onPickRefs}
                onAutoPick={onAutoPick}
                override={videoPrompts?.[String(it.seg_no)]}
                onPromptChange={onPromptChange}
                onPickRefPath={onPickRefPath}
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
