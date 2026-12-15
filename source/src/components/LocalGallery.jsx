import React, { useRef } from 'react'
import { Box, Button, Tooltip, Typography } from '@mui/material'
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate'
import { assetImageUrl } from '../core/api.js'

// 本地图库：上传自己电脑里的图，缩略图可以拖到角色/场景/道具卡片上
export default function LocalGallery({ images, busy, onUpload, onDelete, hint }) {
  const fileRef = useRef(null)
  const list = Array.isArray(images) ? images : []

  return (
    <Box className="local-gallery">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: list.length ? 1 : 0 }}>
        <Typography sx={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>本地图库</Typography>
        <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', flex: 1, minWidth: 120 }}>
          {hint || '上传后把缩略图拖到下面对应的卡片上即可替换；不拖就只是存着'}
        </Typography>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden
          onChange={(e) => { onUpload(e.target.files); e.target.value = '' }} />
        <Button size="small" variant="outlined" disabled={busy} sx={{ flex: 'none' }}
          startIcon={<AddPhotoAlternateIcon sx={{ fontSize: 16 }} />}
          onClick={() => fileRef.current?.click()}>
          {busy ? '上传中…' : '上传本地图片'}
        </Button>
      </Box>

      {list.length > 0 && (
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {list.map((it) => (
            <Tooltip key={it.path} title={`拖到角色/场景/道具卡片上 · ${it.name}`}>
              <Box className="gallery-thumb" draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/local-ref', it.path)
                  e.dataTransfer.setData('text/plain', it.path)
                  e.dataTransfer.effectAllowed = 'copy'
                }}>
                <Box component="img" src={assetImageUrl(it.path)} alt={it.name} draggable={false} />
                <Box className="thumb-x" onClick={() => onDelete(it.path)}>×</Box>
              </Box>
            </Tooltip>
          ))}
        </Box>
      )}
    </Box>
  )
}
