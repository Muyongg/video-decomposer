// 前端 → 后端接口封装。所有请求带本机持久化的会话 ID，与后端隔离机制配套。

// 会话 ID 存 localStorage：关掉标签页再打开，回到同一个项目，进度不丢。
// 换浏览器/清缓存才会开新会话；要主动开新项目用「新建项目」按钮（newSessionId）。
const SID = (() => {
  let s
  try { s = localStorage.getItem('vd_sid') } catch { /* ignore */ }
  // 兼容旧版：以前存在 sessionStorage，读过来迁移，别让老用户丢了进度
  if (!s) { try { s = sessionStorage.getItem('vd_sid') } catch { /* ignore */ } }
  if (!s || !/^[a-f0-9]{32}$/.test(s)) {
    s = genSid()
  }
  try { localStorage.setItem('vd_sid', s) } catch { /* ignore */ }
  return s
})()

function genSid() {
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 新建项目：生成新会话 ID 并持久化，调用后刷新页面即进入全新空会话
export const newSessionId = () => {
  const s = genSid()
  try { localStorage.setItem('vd_sid', s) } catch { /* ignore */ }
  return s
}

// 历史项目：每个用过的会话 ID 都记一份，支持在项目之间来回切换
const PROJECTS_KEY = 'vd_projects'

export function listProjects() {
  try { return JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]') } catch { return [] }
}

export function recordProject(name = '') {
  const list = listProjects()
  const i = list.findIndex((p) => p.sid === SID)
  if (i >= 0) {
    list[i].at = Date.now()
    if (name) list[i].name = name
  } else {
    list.unshift({ sid: SID, name: name || `项目 ${list.length + 1}`, at: Date.now() })
  }
  list.sort((a, b) => (b.at || 0) - (a.at || 0))
  try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  return list
}

export function renameProject(sid, name) {
  const list = listProjects()
  const i = list.findIndex((p) => p.sid === sid)
  if (i >= 0) list[i].name = name || `项目 ${i + 1}`
  try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  return list
}

export function deleteProject(sid) {
  const list = listProjects().filter((p) => p.sid !== sid)
  try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  return list
}

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '')

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}), 'X-Session-Id': SID }
  const resp = await fetch(`${API_BASE}${path}`, { ...options, headers })
  let data
  try {
    data = await resp.json()
  } catch {
    // 502/504 是线上入口网关的超时页（HTML），不是我们的接口坏了，提示要能看懂
    if (resp.status === 504 || resp.status === 502) {
      throw new Error(`服务端处理超时（HTTP ${resp.status}），请稍后重试；如果反复出现，把这次操作告诉我`)
    }
    throw new Error(`响应不是合法 JSON（HTTP ${resp.status}）`)
  }
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${resp.status}`)
  }
  return data
}

const post = (path, body) => api(path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

// 阶段一：分片上传
export const uploadChunk = (payload) => post('/api/upload_chunk', payload)
export const listVideos = () => api('/api/video')
export const deleteVideo = (name) => api(`/api/video?name=${encodeURIComponent(name)}`, { method: 'DELETE' })

// 本会话费用统计
export const getUsage = () => api('/api/usage')

// 可当视频首帧的参考图（场景图 / 人物定妆图 / 本地上传的图）
export const getRefImages = () => api('/api/ref_images')

// 本地上传的参考图（从自己电脑选图，存到会话目录后当首帧用）
export const uploadLocalRef = (payload) => post('/api/local_ref', payload)
export const deleteLocalRef = (relPath) => api('/api/local_ref', {
  method: 'DELETE',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ path: relPath }),
})

// 本地图库（第 3 步「参考图」共用，可拖到角色/场景/道具卡片上）
export const listLocalRefs = () => api('/api/local_refs')

// 把图库里的图指派给某个角色/场景/道具；指派后优先于 AI 生成的图
export const assignRef = (payload) => post('/api/assign_ref', payload)
export const clearAssignedRef = (kind, id) => api(
  `/api/assign_ref?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`,
  { method: 'DELETE' },
)
export const getAssets = (kind) => api(`/api/assets?kind=${encodeURIComponent(kind)}`)

// 资产库：本项目所有图片资产汇总（人物/场景/道具/本地图）
export const getAssetLibrary = () => api('/api/asset_library')
export const deleteAsset = (payload) => post('/api/delete_asset', payload)

// 阶段二：拆解。发起后立刻返回任务状态，用 jobStatus 轮询结果
// （线上入口有反向代理，同步等几十秒会被掐成 504，后端已改成后台任务）
export const decompose = (payload) => post('/api/decompose', payload)
export const getLatest = () => api('/api/latest')
export const listCharacters = () => api('/api/characters')
export const getResultText = (name) => api(`/api/result?name=${encodeURIComponent(name)}&sid=${SID}`)
export const getStoryboard = () => api('/api/storyboard')

// 剧本规范（skill）：列表与全文
export const listSkills = () => api('/api/skills')
export const getSkill = (id) => api(`/api/skill?id=${encodeURIComponent(id)}&sid=${SID}`)

// 阶段三A：人物四视图
export const genPrompts = (payload) => post('/api/gen_prompts', payload)
export const genViews = (payload) => post('/api/gen_views', payload)
export const replaceCharacterImage = (payload) => post('/api/character_replace', payload)
export const updateCharacter = (payload) => post('/api/update_character', payload)
// 人物设定图的「补充要求」：生图跑偏（比如出成外国人）时追加一句，按角色存
export const getCharExtras = () => api('/api/char_extras')
export const saveCharExtra = (payload) => post('/api/char_extras', payload)
export const deleteProp = (payload) => post('/api/delete_prop', payload)
// 通用后台任务进度（拆解 / 设定图 / 场景 / 道具）：单次请求都是毫秒级，不会被网关掐断
export const jobStatus = (key) => api(`/api/job_status?key=${encodeURIComponent(key)}`)

// 阶段三B/C：场景、道具
export const genScenesPrompts = (payload) => post('/api/gen_scenes_prompts', payload)
export const genScenes = (payload) => post('/api/gen_scenes', payload)
export const genPropsPrompts = (payload) => post('/api/gen_props_prompts', payload)
export const genProps = (payload) => post('/api/gen_props', payload)
// 上传视频抽出的关键帧（场景参考图用原片画面还原）
export const getFrames = () => api('/api/frames')

// 图片地址（img/video 标签走不了 header，用 query 带 SID）
export const getStoryboardPrompts = () => api('/api/storyboard_prompts')
export const genStoryboardPrompts = (payload) => post('/api/storyboard_prompts', payload)
export const saveStoryboardPrompts = (payload) => post('/api/storyboard_prompt_save', payload)

export const clipStart = (payload) => post('/api/clip/start', payload)
export const clipPoll = (payload) => post('/api/clip/poll', payload)
export const clipReset = (payload) => post('/api/clip/reset', payload)

export const imageUrl = (name) => `${API_BASE}/api/character_image?name=${encodeURIComponent(name)}&sid=${SID}`
export const assetImageUrl = (name) => `${API_BASE}/api/asset_image?name=${encodeURIComponent(name)}&sid=${SID}`
export const clipVideoUrl = (name) => `${API_BASE}/api/clip_video?name=${encodeURIComponent(name)}&sid=${SID}`

export function fileSliceToBase64(slice) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(slice)
  })
}

// API Key 的本地保存（纯浏览器 localStorage，不上传服务器）
const makeStore = (name) => ({
  get() {
    try { return localStorage.getItem(name) || '' } catch { return '' }
  },
  set(v) {
    try { localStorage.setItem(name, v) } catch { /* 存储不可用则忽略 */ }
  },
  clear() {
    try { localStorage.removeItem(name) } catch { /* ignore */ }
  },
})

// 剧本/拆解用的 Key，出图、视频各自也可以有独立 Key：三家可能不在同一个平台
export const storedKey = makeStore('vd_api_key')
export const storedImgKey = makeStore('vd_image_api_key')
export const storedVidKey = makeStore('vd_video_api_key')
// 非密钥类配置（地址、模型名）单独存一份，刷新后不会出现「有 Key 没地址」的错配
export const storedCfg = makeStore('vd_cfg')

export { SID }
