import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  Box, Container, Typography, Button, Snackbar, Alert,
  Paper, Tooltip, Chip, TextField, Collapse, IconButton, Dialog, DialogTitle, DialogContent, DialogActions,
  FormControlLabel, Checkbox, Select, MenuItem, Popover,
} from '@mui/material'
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward'
import TaskAltIcon from '@mui/icons-material/TaskAlt'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import HistoryIcon from '@mui/icons-material/History'
import EditIcon from '@mui/icons-material/Edit'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline'
import SettingsIcon from '@mui/icons-material/Settings'
import DarkModeIcon from '@mui/icons-material/DarkMode'
import LightModeIcon from '@mui/icons-material/LightMode'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import ScienceIcon from '@mui/icons-material/Science'
import AddIcon from '@mui/icons-material/Add'
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong'
import UploadSection from './components/UploadSection.jsx'
import DecomposeSection from './components/DecomposeSection.jsx'
import ResultSection from './components/ResultSection.jsx'
import { CharacterViews, AssetBlock, AssetLibrary } from './components/AssetSection.jsx'
import LocalGallery from './components/LocalGallery.jsx'
import StoryboardSection from './components/StoryboardSection.jsx'
import VideoSection from './components/VideoSection.jsx'
import {
  listVideos, listCharacters, decompose, jobStatus, getResultText, getUsage,
  genPrompts, genViews, genScenesPrompts, genScenes, genPropsPrompts, genProps,
  getStoryboard, getStoryboardPrompts, genStoryboardPrompts, saveStoryboardPrompts,
  clipStart, clipPoll, clipReset, clipVideoUrl, getRefImages, uploadLocalRef, deleteLocalRef,
  listLocalRefs, assignRef, clearAssignedRef, getAssets, getLatest, getFrames,
  replaceCharacterImage, updateCharacter, deleteProp, getAssetLibrary, deleteAsset,
  getCharExtras, saveCharExtra,
  imageUrl, assetImageUrl, storedKey, storedImgKey, storedVidKey, storedCfg, newSessionId, listProjects, recordProject, renameProject, deleteProject,
} from './core/api.js'
import {
  DOUBAO_BASE_URL, DOUBAO_MODEL, IMAGE_MODEL, VIDEO_MODEL,
  VIDEO_RATIOS, VIDEO_RESOLUTIONS, VIDEO_MODELS, videoModelOf, aspectOf,
} from './core/constants.js'
import { useAppTheme } from './core/theme.jsx'

// 单页工作台：左侧目录 / 中栏流水线 / 右检查器共用这一份环节表
const NAV_ITEMS = [
  { id: 'source', num: '01', label: '原片与拆解', desc: '上传要复刻的视频，接入 AI 逐镜拆解成剧本、人物、场景与道具清单', needsResult: false },
  { id: 'result', num: '02', label: '拆解结果', desc: '逐镜解析（机位 / 站位 / 动作 / 台词 / 光影）与完整文字剧本；人物描述可就地改', needsResult: true },
  { id: 'char', num: '03', label: '人物设定图', desc: '每个角色一张 16:9 四宫格设定图，锁住长相与穿搭；跑偏可在补充要求里纠正', needsResult: true },
  { id: 'scene', num: '04', label: '场景参考图', desc: '按原片关键帧还原场景；点槽位上的「换图」或拖本地图即可替换', needsResult: true },
  { id: 'prop', num: '05', label: '道具参考图', desc: '重要道具参考图；同样可上传本地图替换或删除多余道具', needsResult: true },
  { id: 'storyboard', num: '06', label: '分镜提示词', desc: '把分镜表逐镜改写成可执行的视频提示词；可逐条改、单镜重生成后保存', needsResult: true },
  { id: 'video', num: '07', label: '视频成片', desc: '按镜头自动匹配参考图并生成视频；排队、失败重试都在这里和右侧作业里看', needsResult: true },
  { id: 'library', num: '库', label: '资产库', desc: '本项目所有图片资产（人物设定图 / 场景 / 道具 / 本地图）汇总与本地图库', needsResult: true, util: true },
]
const PIPE_ITEMS = NAV_ITEMS.filter((x) => !x.util)
const NEXT_OF = Object.fromEntries(PIPE_ITEMS.map((x, i, a) => [x.id, a[i + 1] || null]))
const CLIP_STATE_TEXT = { queued: '排队中', running: '生成中', succeeded: '已完成', failed: '失败', expired: '已超时', cancelled: '已取消' }

// 中栏里的每个环节都是一张独立卡片，底部带「下一节」快捷入口
function SectionCard({ id, children, nextLabel, onNext }) {
  return (
    <Box component="section" id={`sec-${id}`} className="ws-section panel" sx={{ p: { xs: 2, sm: 2.75 }, mb: 2.25 }}>
      {children}
      {nextLabel && (
        <Box className="ws-section-next">
          <Button size="small" variant="text" endIcon={<ArrowDownwardIcon sx={{ fontSize: 16 }} />} onClick={onNext}>
            下一节：{nextLabel}
          </Button>
        </Box>
      )}
    </Box>
  )
}

const StatusDot = ({ on }) => on ? (
  <Box sx={{ position: 'absolute', top: -3, right: -3, width: 6, height: 6, borderRadius: '50%',
    bgcolor: 'var(--accent)', border: '1px solid var(--surface)' }} />
) : null

const fmtTime = (ts) => {
  const d = new Date(Number(ts))
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 全局只维护一套配置，所有步骤共用
const INITIAL_CFG = {
  baseUrl: DOUBAO_BASE_URL,
  model: DOUBAO_MODEL,
  apiKey: '',
  imageModel: IMAGE_MODEL,
  videoModel: VIDEO_MODEL,
  imageBaseUrl: '', // 留空 = 跟剧本用同一个地址
  imageApiKey: '', // 留空 = 跟剧本用同一个 Key
  sysPrompt: '',
  frameCount: '8',
  skill: 'none',
}

// 读取本机记住的地址与模型（Key 单独存）
const readSavedCfg = () => {
  try { return JSON.parse(storedCfg.get() || '{}') || {} } catch { return {} }
}

const resolveImg = (p) => {
  if (!p) return ''
  if (/^https?:\/\//.test(p) || p.startsWith('data:')) return p
  if (p.startsWith('characters/')) return imageUrl(p)
  return assetImageUrl(p)
}

// 服务端存的 characters.json（含 views）还原成页面用的结构
const viewsFromStored = (list) => {
  const out = {}
  ;(list || []).forEach((c, i) => {
    if (!c?.views || !Object.keys(c.views).length) return
    const images = {}
    Object.entries(c.views).forEach(([v, p]) => { images[v] = resolveImg(p) })
    out[c.char_id || String(i)] = { name: c.name, fixedDesc: c.fixed_desc || '', prompt: c.prompt || '', images }
  })
  return out
}

// 演示用假数据：本地生成占位图，不依赖网络
const demoImg = (label, color, w = 640, h = 360) => {
  const fs1 = Math.max(18, Math.round(w / 26))
  const fs2 = Math.max(12, Math.round(w / 52))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${color}"/><text x="${w / 2}" y="${h / 2 - 6}" font-size="${fs1}" fill="#fff" text-anchor="middle" font-family="sans-serif" font-weight="bold">${label}</text><text x="${w / 2}" y="${h / 2 + 24}" font-size="${fs2}" fill="rgba(255,255,255,.7)" text-anchor="middle" font-family="sans-serif">参考图 · 演示</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

// 演示用设定图：16:9 横向四宫格（正面 / 正侧面 / 背面 全身 + 面部特写），中灰影棚背景 #808080
const demoSheet = (name, color) => {
  const CW = 456
  const CH = 246
  const at = (col, row) => ({ x: 16 + col * (CW + 16), y: 16 + row * (CH + 16) })
  const full = (x, y, label, mode) => {
    const cx = x + CW / 2
    const side = mode === 'side'
    const back = mode === 'back'
    return `
      <ellipse cx="${cx}" cy="${y + 62}" rx="${side ? 25 : 31}" ry="31" fill="${color}" opacity="${back ? '.45' : '.9'}"/>
      <path d="M${cx - 33} ${y + 96} L${cx - 23} ${y + 176} L${cx + 23} ${y + 176} L${cx + 33} ${y + 96} Z" fill="${color}" opacity="${back ? '.32' : '.6'}"/>
      <rect x="${cx - 23}" y="${y + 176}" width="17" height="34" fill="${color}" opacity=".45"/>
      <rect x="${cx + 6}" y="${y + 176}" width="17" height="34" fill="${color}" opacity=".45"/>
      <text x="${cx}" y="${y + 232}" font-size="13" fill="#e5e7eb" text-anchor="middle" font-family="sans-serif">${label}</text>`
  }
  const face = (x, y) => {
    const cx = x + CW / 2
    return `
      <circle cx="${cx}" cy="${y + 104}" r="70" fill="${color}" opacity=".85"/>
      <ellipse cx="${cx}" cy="${y + 196}" rx="58" ry="26" fill="${color}" opacity=".55"/>
      <circle cx="${cx - 24}" cy="${y + 96}" r="6" fill="#0f172a" opacity=".45"/>
      <circle cx="${cx + 24}" cy="${y + 96}" r="6" fill="#0f172a" opacity=".45"/>
      <text x="${cx}" y="${y + 232}" font-size="13" fill="#e5e7eb" text-anchor="middle" font-family="sans-serif">面部特写</text>`
  }
  const p1 = at(0, 0)
  const p2 = at(1, 0)
  const p3 = at(0, 1)
  const p4 = at(1, 1)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540">
    <rect width="960" height="540" fill="#808080"/>
    ${full(p1.x, p1.y, '正面 Front', 'front')}
    ${full(p2.x, p2.y, '正侧面 Profile', 'side')}
    ${full(p3.x, p3.y, '背面 Back', 'back')}
    ${face(p4.x, p4.y)}
    <text x="16" y="536" font-size="11" fill="#d1d5db" font-family="sans-serif">${name} · 四宫格设定图（演示占位）</text>
  </svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const DEMO = {
  // 演示剧本：按「编剧大师 · 进阶规范」写，可直接对照 skills/screenwriter-pro.md
  skill: { id: 'screenwriter-pro', name: '编剧大师 · 进阶规范', version: '1.0' },
  text_report: `【场景1：码头仓库外 / 夜 / 暴雨，探照灯扫过集装箱 / 约6秒】

雨水顺着集装箱的铁皮往下淌。一辆黑色轿车停在货车旁，车灯没关。

林锋下车。老周从阴影里走出来，手里攥着一台对讲机。

林锋：货在哪？

老周：三号仓。

林锋：几个人。

老周没有回答。他把对讲机塞进林锋手里，转身走回阴影里。

【场景2：三号仓库 / 夜 / 货箱迷宫，应急灯不停闪 / 约8秒】

林锋撬开卷帘门，侧身进去。货箱之间有几个人，背对着他，手里都有枪。

他贴着箱子往前挪。脚边有个铁桶，他抬脚踢倒。

铁桶滚出去，声音在仓库里拖得很长。

几个人同时回头。林锋已经扑到最近那个人身上，夺枪，肘击，人倒下去。

刘总（画外）：既然来了，就别想走。

【场景3：仓库天台 / 夜 / 地面积水，护栏外全是雨 / 约8秒】

林锋把刘总逼到护栏边。雨水打在两个人脸上。

林锋：我女儿在哪？

刘总笑了一下，掏出手机拨号。

林锋一肘砸在他手腕上。手机飞出去，翻过护栏，掉进雨里。

远处有警笛。探照灯的光柱扫上天台。林锋退后一步，手垂了下来。

【场景4：码头 / 黎明 / 雨停了，天边发白 / 约6秒】

警车停在货车旁边。女儿从后座下来，跑向林锋。

林锋脸上带着伤。他蹲下去，把女儿抱住。

镜头缓缓拉远。朝阳从集装箱上方升起来。`,
  result: {
    text_report: '（见完整文字剧本）',
    plot_full: '退役特工林锋的女儿被军火商刘总绑架。他孤身闯入雨夜码头仓库，在限时内救出女儿，并与刘总在天台展开最终对决。',
    dialogue_full: '林锋：货在哪？\n老周：三号仓。\n林锋：几个人。\n刘总（画外）：既然来了，就别想走。\n林锋：我女儿在哪？',
    storyboard: [
      { seg_no: 1, time_range: '00:00-00:06', plot: '雨夜码头，林锋抵达，与老周接洽', shot: '远景转中景', dialogue: '货在哪？' },
      { seg_no: 2, time_range: '00:06-00:14', plot: '潜入仓库，近身格斗夺枪', shot: '跟拍+近景', dialogue: '（无）' },
      { seg_no: 3, time_range: '00:14-00:22', plot: '天台对决，逼问女儿下落', shot: '特写转俯拍', dialogue: '我女儿在哪？' },
      { seg_no: 4, time_range: '00:22-00:28', plot: '黎明重逢，父女相拥', shot: '航拍拉远', dialogue: '（无）' },
    ],
    characters: [
      { char_id: 'C01', name: '林锋', appearance: '四十岁上下，短发，左眉有疤，眼神锐利', clothing: '黑色夹克、深色牛仔裤、战术靴', personality: '沉默寡言，身手卓绝，为家人而战' },
      { char_id: 'C02', name: '刘总', appearance: '五十岁，西装革履，戴金丝眼镜', clothing: '深灰三件套西装', personality: '冷酷理性，控制欲强' },
      { char_id: 'C03', name: '女儿', appearance: '二十出头，长发，清秀', clothing: '米色风衣', personality: '坚强，勇敢' },
    ],
    scenes: [
      { scene_id: 'S01', description: '雨夜码头仓库区，集装箱堆叠', environment: '外景，夜晚，暴雨，探照灯' },
      { scene_id: 'S02', description: '三号仓库内部，货箱迷宫', environment: '内景，昏暗，应急灯闪烁' },
      { scene_id: 'S03', description: '仓库天台，护栏与积水', environment: '外景，夜晚，强风' },
    ],
    props: [
      { prop_id: 'P01', name: '对讲机', description: '老周手中的黑色对讲机，关键线索' },
      { prop_id: 'P02', name: '手机', description: '刘总用来威胁的手机，被击落天台' },
      { prop_id: 'P03', name: '铁桶', description: '林锋用来引开注意力的道具' },
    ],
  },
  images: {
    scenes: {
      S01: demoImg('雨夜码头', '#2d4a63'),
      S02: demoImg('仓库内部', '#3a3f4a'),
      S03: demoImg('天台', '#4a5568'),
    },
    props: {
      P01: demoImg('对讲机', '#7c5c3a', 400, 400),
      P02: demoImg('手机', '#4b5563', 400, 400),
      P03: demoImg('铁桶', '#6b7280', 400, 400),
    },
  },
}

const BUSY_LABEL = {
  idle: '',
  decompose: '正在上传原片并解析镜头，视频越长越慢，请稍候…',
  char: '正在生成人物设定图（16:9 横向四宫格：正面 / 正侧面 / 背面 全身 + 面部特写）…',
  scenes: '正在生成场景参考图…',
  props: '正在生成道具参考图…',
  all: '一键全流程运行中，正在按顺序处理…',
}

// 拆解后台任务的阶段文案（轮询时显示到进度条上）
const STAGE_LABEL = {
  start: '任务已提交，正在准备',
  uploading: '正在把原片上传到模型平台',
  preprocess: '平台正在预处理视频（摘帧、建立时间轴）',
  analyzing: 'AI 正在逐镜解析：动作 / 台词 / 机位 / 站位',
  asr: '正在听音轨，逐句转写人物台词',
  frames: '正在按镜头回原片取代表画面',
  saving: '正在整理解析结果',
}

// 后台任务阶段 → 人话
function jobStageText(stage, label) {
  const s = String(stage || '')
  if (STAGE_LABEL[s]) return STAGE_LABEL[s]
  const m = s.match(/^gen:(scenes|props):(\d+)\/(\d+)$/)
  if (m) return `正在生成${m[1] === 'scenes' ? '场景' : '道具'}参考图 ${m[2]}/${m[3]}`
  const f = s.match(/^frames:(\d+)\/(\d+)$/)
  if (f) return `正在取镜头代表画面 ${f[1]}/${f[2]}`
  const sb = s.match(/^sb:(\d+)\/(\d+)$/)
  if (sb) return `正在生成分镜提示词，已完成 ${sb[1]}/${sb[2]} 批`
  return label
}

const emptyAsset = () => ({ msg: '', kind: '', prompts: null, images: null })

// 金额滚动：从旧值平滑过渡到新值，避免数字硬跳
function useCountUp(target, dur = 620) {
  const to = Number(target) || 0
  const [val, setVal] = useState(to)
  const from = useRef(to)
  useEffect(() => {
    const start = performance.now()
    const a = from.current
    let raf
    const tick = (t) => {
      const p = Math.min(1, (t - start) / dur)
      const e = 1 - Math.pow(1 - p, 3)
      setVal(a + (to - a) * e)
      if (p < 1) raf = requestAnimationFrame(tick)
      else from.current = to
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [to, dur])
  return val
}

export default function App() {
  const { mode, toggleMode } = useAppTheme()
  const [focusSec, setFocusSec] = useState('source') // 左导航 / 右检查器当前聚焦的环节 id
  const [done, setDone] = useState({})
  const [assetLib, setAssetLib] = useState({ groups: [], total: 0 })
  const [videos, setVideos] = useState([])
  const [selected, setSelected] = useState('')
  const [cfg, setCfg] = useState(() => {
    const saved = readSavedCfg()
    return {
      ...INITIAL_CFG,
      baseUrl: saved.baseUrl || INITIAL_CFG.baseUrl,
      model: saved.model || INITIAL_CFG.model,
      imageModel: saved.imageModel || INITIAL_CFG.imageModel,
      videoModel: saved.videoModel || INITIAL_CFG.videoModel,
      imageBaseUrl: saved.imageBaseUrl || '',
      videoBaseUrl: saved.videoBaseUrl || '',
      apiKey: storedKey.get(),
      imageApiKey: storedImgKey.get(),
      videoApiKey: storedVidKey.get(),
    }
  })
  const [rememberKey, setRememberKey] = useState(() => !!storedKey.get() || !!storedCfg.get())
  const [imgSeparate, setImgSeparate] = useState(() => !!storedImgKey.get() || !!readSavedCfg().imageBaseUrl)
  const [vidSeparate, setVidSeparate] = useState(() =>
    !!storedVidKey.get() || !!readSavedCfg().videoBaseUrl)
  // 视频模型是预置档位还是自定义：存过的模型名不在预置表里就进自定义态
  const [vidCustom, setVidCustom] = useState(() => {
    const v = readSavedCfg().videoModel || VIDEO_MODEL
    return !videoModelOf(v)
  })
  const [showConfig, setShowConfig] = useState('') // '' 关闭 / 'text' 剧本模型 / 'image' 出图模型
  const [keyError, setKeyError] = useState('')
  const [imgError, setImgError] = useState('')

  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState('idle')
  const [busyNote, setBusyNote] = useState('')
  const [msg, setMsg] = useState('')
  const [kind, setKind] = useState('')
  const [result, setResult] = useState(null)
  const [resultText, setResultText] = useState('')
  const [resultFile, setResultFile] = useState('')
  const [resultMeta, setResultMeta] = useState('')
  const [tab, setTab] = useState('text')
  const [characters, setCharacters] = useState([])
  const [charId, setCharId] = useState('')

  const [charState, setCharState] = useState({ msg: '', kind: '' })
  const [charViews, setCharViews] = useState({})   // { [charId]: { name, fixedDesc, images } }
  const [charExtras, setCharExtras] = useState({})  // { [charId]: '补充要求' } 生图跑偏时追加的一句
  const [charBusyId, setCharBusyId] = useState('')
  const [sceneState, setSceneState] = useState(emptyAsset())
  const [propState, setPropState] = useState(emptyAsset())
  const [assetRatio, setAssetRatio] = useState({ scenes: '16:9', props: '1:1' })
  // 本地图库：第 3 步「参考图」共用，缩略图可拖到角色/场景/道具卡片上
  const [localRefs, setLocalRefs] = useState([])
  const [galBusy, setGalBusy] = useState(false)
  const [assetMeta, setAssetMeta] = useState({ scenes: {}, props: {} })
  // 场景参考：上传视频抽出的关键帧，以及每个场景当前选中的那一帧（相对路径）
  const [frames, setFrames] = useState([])
  const [sceneFrames, setSceneFrames] = useState({})

  // 第 4 步：分镜提示词
  const [sbItems, setSbItems] = useState([])
  const [sbStyle, setSbStyle] = useState('写实电影感，浅景深，自然光')
  const [sbRule, setSbRule] = useState('seedance25')
  const [sbBusy, setSbBusy] = useState(false)
  const [sbBusyId, setSbBusyId] = useState(0)
  const [sbState, setSbState] = useState({ msg: '', kind: '' })
  // 这批提示词的来源：读盘记录的时间与方式，或演示数据
  const [sbMeta, setSbMeta] = useState({ savedAt: 0, source: '', demo: false })

  // 第 5 步：视频生成
  const [clipJobs, setClipJobs] = useState({})
  const [clipBusy, setClipBusy] = useState('')
  const [clipPending, setClipPending] = useState(0)
  const [refImages, setRefImages] = useState([])
  const [shotRefs, setShotRefs] = useState({})
  const [videoPrompts, setVideoPrompts] = useState({}) // 第 5 步逐镜覆盖的提示词（改了就按改的生成，不改沿用第 4 步）
  const [refsManual, setRefsManual] = useState({}) // { [seg]: true } 手动选过参考图的镜头，自动匹配不再覆盖它
  const [showJobs, setShowJobs] = useState(false) // 底部「作业」弹层
  const jobBtnRef = useRef(null)
  const demoRef = useRef(false) // 演示数据态：别让接口返回的空资产把演示图盖掉
  const [videoOpt, setVideoOpt] = useState({ ratio: '16:9', resolution: '720p', watermark: false, audio: true })
  const [videoState, setVideoState] = useState({ msg: '', kind: '' })
  const [confirmRunAll, setConfirmRunAll] = useState(false)
  const [confirmNewProject, setConfirmNewProject] = useState(false)
  const [showProjects, setShowProjects] = useState(false)
  const [projects, setProjects] = useState([])
  const [editingSid, setEditingSid] = useState('')
  const [editName, setEditName] = useState('')
  const [delProject, setDelProject] = useState(null) // 待删除的历史项目 { sid, name }
  const [toast, setToast] = useState({ text: '', severity: 'success' })
  const [flowLog, setFlowLog] = useState([])
  const [usage, setUsage] = useState({ total: 0, inputTokens: 0, outputTokens: 0, images: 0, items: [] })
  const [showUsage, setShowUsage] = useState(false)
  const costShown = useCountUp(usage.total)

  const refreshUsage = useCallback(() => {
    getUsage().then(setUsage).catch(() => {})
  }, [])
  const notify = useCallback((text, severity = 'success') => setToast({ text, severity }), [])
  // 新建项目：生成新会话 ID 并刷新，进入全新空白工作台
  const doNewProject = () => {
    newSessionId()
    window.location.reload()
  }

  // 打开历史项目：切回它的会话 ID 并刷新
  const switchToProject = (sid) => {
    if (!sid) return
    try { localStorage.setItem('vd_sid', sid) } catch { /* ignore */ }
    window.location.reload()
  }

  // 重命名历史项目
  const saveRename = () => {
    if (editingSid) {
      setProjects(renameProject(editingSid, editName.trim()))
      setEditingSid('')
    }
  }

  // 删除历史项目：从本机列表移除；删的是当前项目则清掉会话并回到空白工作台
  const handleDeleteProject = (sid) => {
    const isCur = sid === localStorage.getItem('vd_sid')
    setProjects(deleteProject(sid))
    setDelProject(null)
    if (isCur) {
      try { localStorage.removeItem('vd_sid') } catch { /* ignore */ }
      window.location.reload()
    } else {
      notify('已删除该项目')
    }
  }

  // 挂载时把当前项目记进历史（保留最近使用时间），并加载历史列表
  useEffect(() => { setProjects(recordProject()) }, [])
  const openConfig = (hint = '', panel = 'text') => {
    if (panel === 'image') setImgError('')
    else setKeyError(hint)
    setShowConfig(panel)
  }
  const closeConfig = () => { setShowConfig(''); setKeyError(''); setImgError('') }

  // 剧本模型弹框：完成
  const saveTextConfig = () => {
    const k = cfg.apiKey.trim()
    if (!k) {
      setKeyError('这里还没填，粘贴你的 API Key 才能用')
      notify('还没填 API Key，填好才能用', 'error')
      return
    }
    if (k.length < 16) {
      setKeyError('看起来不完整，Key 一般比较长，请检查有没有复制少')
      notify('API Key 看起来不完整，请检查', 'error')
      return
    }
    setKeyError('')
    if (rememberKey) {
      storedKey.set(k)
      storedCfg.set(JSON.stringify({
        baseUrl: cfg.baseUrl.trim(),
        model: cfg.model.trim(),
        imageModel: cfg.imageModel.trim(),
        videoModel: cfg.videoModel.trim(),
        imageBaseUrl: imgSeparate ? cfg.imageBaseUrl.trim() : '',
        videoBaseUrl: vidSeparate ? cfg.videoBaseUrl.trim() : '',
      }))
    } else {
      storedKey.clear()
    }
    closeConfig()
    notify(rememberKey ? '剧本模型已保存，下次打开自动填好' : '剧本模型这次可用，关掉网页就不保留')
  }

  // 出图模型弹框：完成
  const saveImageConfig = () => {
    if (!cfg.imageModel.trim()) {
      setImgError('还没填图片模型名')
      notify('请填图片模型名', 'error')
      return
    }
    const ib = cfg.imageBaseUrl.trim()
    const ik = cfg.imageApiKey.trim()
    if (imgSeparate && ib && !ik) {
      setImgError('换了地址却留空 Key，会拿剧本那个 Key 去试，多半认证不过')
      notify('出图换了平台，但没填 Key', 'error')
      return
    }
    const vb = cfg.videoBaseUrl.trim()
    const vk = cfg.videoApiKey.trim()
    if (vidSeparate && vb && !vk) {
      setImgError('视频换了地址却留空 Key，会拿图片那套 Key 去试，多半认证不过')
      notify('视频换了平台，但没填 Key', 'error')
      return
    }
    setImgError('')
    if (rememberKey) {
      if (imgSeparate && ik) storedImgKey.set(ik)
      else storedImgKey.clear()
      if (vidSeparate && vk) storedVidKey.set(vk)
      else storedVidKey.clear()
      storedCfg.set(JSON.stringify({
        baseUrl: cfg.baseUrl.trim(),
        model: cfg.model.trim(),
        imageModel: cfg.imageModel.trim(),
        videoModel: cfg.videoModel.trim(),
        imageBaseUrl: imgSeparate ? ib : '',
        videoBaseUrl: vidSeparate ? vb : '',
      }))
    } else {
      storedImgKey.clear()
      storedVidKey.clear()
    }
    closeConfig()
    const imgNote = imgSeparate ? '出图用独立平台' : '出图共用剧本的地址和 Key'
    const vidNote = vidSeparate ? '视频用独立平台' : '视频共用出图的地址和 Key'
    notify(`已保存：${imgNote}，${vidNote}`)
  }

  // 两个弹框共用的「记住本机」区块
  const renderRememberBox = () => (
    <Box sx={{ bgcolor: rememberKey ? 'var(--warning-soft)' : 'var(--surface-soft)', border: '1px solid',
      borderColor: rememberKey ? 'var(--warning-line)' : 'var(--line)', borderRadius: 2, p: 1.5 }}>
      <FormControlLabel
        control={<Checkbox size="small" checked={rememberKey}
          onChange={(e) => setRememberKey(e.target.checked)} />}
        label={<Typography sx={{ fontSize: 13, fontWeight: 600 }}>记住本机（下次打开自动填入）</Typography>}
        sx={{ ml: 0 }}
      />
      <Typography sx={{ fontSize: 12, color: rememberKey ? 'var(--warning-text)' : 'var(--muted)', mt: 0.5, lineHeight: 1.7 }}>
        {rememberKey
          ? '已经勾选了：地址、模型和 Key 都会被这台电脑记住，下次打开网页自动填好，不用再输一遍。⚠️ 用这台电脑的其他人打开这个网页，也能看到你的 Key —— 所以只建议在自己的电脑上勾。'
          : '没勾选：这些只在这一页有效，网页一关就没了，下次打开要重新填。'}
      </Typography>
      {rememberKey && (storedKey.get() || storedImgKey.get() || storedVidKey.get() || storedCfg.get()) && (
        <Button size="small" color="error" sx={{ mt: 1 }} onClick={() => {
          storedKey.clear(); storedImgKey.clear(); storedVidKey.clear(); storedCfg.clear()
          setRememberKey(false); setImgSeparate(false); setVidSeparate(false)
          setCfg((c) => ({
            ...INITIAL_CFG, frameCount: c.frameCount, skill: c.skill, sysPrompt: c.sysPrompt,
          }))
          notify('已清除本机记住的配置')
        }}>清掉记住的配置</Button>
      )}
    </Box>
  )
  const markDone = (step) => setDone((s) => ({ ...s, [step]: true }))
  // 跳到某个环节：等一帧让区块挂载好再滚（有 result 才出现的区块也能立刻跳到位）
  const goSection = (id) => {
    setFocusSec(id)
    setTimeout(() => {
      const el = document.getElementById(`sec-${id}`)
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 40)
  }
  const setStage = (kind) => { setBusy(true); setBusyKind(kind); setBusyNote('') }
  const clearStage = () => { setBusy(false); setBusyKind('idle'); setBusyNote('') }
  const pushLog = (text) => setFlowLog((l) => [...l, { text, at: new Date().toLocaleTimeString('zh-CN') }])

  const apiPayload = () => ({
    base_url: cfg.baseUrl.trim(),
    api_key: cfg.apiKey.trim(),
    image_model: cfg.imageModel.trim(),
    video_model: cfg.videoModel.trim(),
    image_base_url: cfg.imageBaseUrl.trim(),
    image_api_key: cfg.imageApiKey.trim(),
    video_base_url: cfg.videoBaseUrl.trim(),
    video_api_key: cfg.videoApiKey.trim(),
  })

  useEffect(() => {
    listVideos().then((d) => {
      const vs = d.videos || []
      setVideos(vs)
      if (vs.length) setSelected(vs[0].name)
    }).catch(() => {})
    listCharacters().then((d) => {
      const cs = d.characters || []
      setCharacters(cs)
      if (cs.length) { setCharId(cs[0].char_id); markDone(0); markDone(1) }
      const restored = viewsFromStored(cs)
      if (Object.keys(restored).length) {
        setCharViews(restored)
        setCharState({ msg: `上次已生成 ${Object.keys(restored).length} 个角色的设定图，可直接查看或重新生成`, kind: 'ok' })
        markDone(2)
      }
    }).catch(() => {})
    getCharExtras().then((d) => setCharExtras(d.extras || {})).catch(() => {})
    refreshUsage()
  }, [refreshUsage])

  const handleUploaded = (name) => {
    setSelected(name)
    notify('上传完成，接着点下面的「一键完整复刻」就能拆解')
  }

  // 载入演示数据，查看各步骤样式
  const loadDemo = () => {
    demoRef.current = true
    setCfg((c) => ({ ...c, skill: DEMO.skill.id }))
    setResult(DEMO.result)
    setResultText(DEMO.text_report)
    setResultFile('演示剧本.txt')
    setResultMeta(`演示数据 · 演示剧本.txt · ${DEMO.skill.name} v${DEMO.skill.version}`)
    setTab('text')
    setCharacters(DEMO.result.characters)
    setCharId('C01')
    const palette = { C01: '#3b6fd4', C02: '#7c5c3a', C03: '#9c5a7a' }
    const demoViews = {}
    DEMO.result.characters.forEach((c) => {
      demoViews[c.char_id] = {
        name: c.name,
        fixedDesc: `人物：${c.name}；外貌与穿搭：${c.appearance}；${c.clothing}。全程保持同一张脸、同一套服装、同一发型。`,
        prompt: `16:9横版角色设定图（character sheet），严格按横向2×2四宫格排版：画面1（左上）全身正面直立、画面2（右上）全身正侧面、画面3（左下）全身背面、画面4（右下）面部紧致特写；纯色中性中灰影棚背景（#808080）……（演示数据，实际提示词会带上「${c.name}」的外貌与穿搭描述）`,
        images: { sheet: demoSheet(c.name, palette[c.char_id] || palette.C01) },
      }
    })
    setCharViews(demoViews)
    setCharState({ msg: '演示数据：3 个角色的设定图已生成', kind: 'ok' })
    // 演示资产库：让「展开资产库」里也有内容可看
    const demoLibItems = (obj, nameOf) => Object.entries(obj).map(([id, path]) => ({ id, name: nameOf ? nameOf(id) : id, path }))
    setAssetLib({
      total: 9,
      groups: [
        { kind: 'char', label: '人物设定图', items: demoLibItems(Object.fromEntries(Object.entries(demoViews).map(([id, v]) => [id, v.images.sheet])), (id) => demoViews[id]?.name || id) },
        { kind: 'scene', label: '场景参考图', items: demoLibItems(DEMO.images.scenes) },
        { kind: 'prop', label: '道具参考图', items: demoLibItems(DEMO.images.props) },
      ],
    })
    setSceneState({ msg: '演示数据：场景参考图完成（3 张，16:9）', kind: 'ok', prompts: null, images: DEMO.images.scenes, ratio: '16:9' })
    setPropState({ msg: '演示数据：道具参考图完成（3 张，1:1）', kind: 'ok', prompts: null, images: DEMO.images.props, ratio: '1:1' })
    // 演示分镜提示词：按分镜表逐镜拼出一份可直接看的成品
    const sbEg = [
      '雨夜码头，蓝色集装箱堆叠，地面有积水反光。四十岁上下的短发男人林锋穿黑色夹克与战术靴，从雨幕中走近，抬头打量四周，表情警惕。镜头从远景缓缓推至中景，冷蓝路灯与暖黄集装箱灯箱形成对比，写实电影感，浅景深。',
      '仓库内部，高货架间狭窄过道，昏暗的顶灯。林锋压低身子快速穿行，突然与两名持枪男子近身缠斗，扭腕夺枪，动作干脆利落。镜头贴身后跟再切到近景，手持轻微晃动，冷绿光源，写实动作片质感。',
      '雨后的天台，边缘积水，远处城市灯火。林锋单手揪着刘总的衣领把人抵在水泥矮墙上，逼近逼问，表情紧绷。镜头从面部特写快速拉远转为俯拍，湿冷环境光，高对比，写实电影感。',
      '黎明时分的天台，天空泛出灰蓝与橙红。林锋蹲下抱住扑过来的女儿，两人肩背轻微起伏。镜头缓慢升空拉远，把整座城市与两个身影一同收进画面，暖光渐起，写实电影感，浅景深。',
    ]
    const demoSb = (DEMO.result.storyboard || []).map((s, i) => ({
      ...s, duration: [6, 8, 8, 6][i] || 6, prompt: sbEg[i] || '',
    }))
    setSbItems(demoSb)
    setSbMeta({ savedAt: 0, source: 'demo', demo: true })
    setSbState({ msg: '演示数据：4 条分镜提示词（仅预览，不会写入记录）', kind: 'ok' })
    setClipJobs({})
    // 演示数据只标「已拿到拆解结果」，不假装后面每一步都真实跑过
    setDone({ 0: true, 1: true })
    goSection('result')
    notify('已载入演示数据：仅用于预览界面，不会写入任何记录')
  }

  // 所有重活都在后台跑，这里只做短轮询：每次请求都是秒回，不会再被网关掐成 504
  const waitJob = async (key, label) => {
    const t0 = Date.now()
    for (;;) {
      const waited = Date.now() - t0
      await new Promise((r) => setTimeout(r, waited > 180000 ? 3000 : 1200))
      const st = await jobStatus(key)
      const sec = Math.round((Date.now() - t0) / 1000)
      if (st.status === 'done' && st.payload) return st.payload
      if (st.status === 'failed') throw new Error(st.error || `${label}失败`)
      if (st.status === 'none') throw new Error('任务已丢失，请重新发起')
      setBusyNote(`${jobStageText(st.stage, label)}…已等待 ${sec} 秒（别急着刷新，页面会自己接上）`)
      if (sec > 15 * 60) throw new Error(`${label}超时，请稍后重试`)
    }
  }
  const waitDecompose = () => waitJob('decompose', '拆解')

  // 拆解（全流程会复用它）
  const doDecompose = async () => {
    if (!selected) throw new Error('请先上传并选择视频')
    if (!cfg.apiKey.trim()) throw new Error('请先在顶部配置里填入 API Key')
    const payload = {
      video: selected,
      base_url: cfg.baseUrl.trim(),
      model: cfg.model.trim(),
      api_key: cfg.apiKey.trim(),
      skill: cfg.skill || 'none',
    }
    if (cfg.sysPrompt.trim()) payload.system_prompt = cfg.sysPrompt.trim()
    const started = await decompose(payload)
    // 老后端是同步返回结果的（带 result），新后端返回 async 标记后走轮询
    const data = started.async ? await waitDecompose() : started
    const cs = await listCharacters().catch(() => ({ characters: [] }))
    setResult(data.result)
    setResultText(data.text_report || '')
    setResultFile(data.text_file || '')
    setResultMeta(`${data.shots || data.frames || 0} 个镜头 · ${data.text_file}${data.skill ? ` · ${data.skill.name} v${data.skill.version}` : ''}`)
    setTab('text')
    const chars = cs.characters || []
    setCharacters(chars)
    if (chars.length) setCharId(chars[0].char_id)
    // 新的拆解结果对应新的剧本，旧的设定图不再沿用
    setCharViews({})
    setCharState({ msg: '', kind: '' })
    markDone(0); markDone(1)
    return { data, chars }
  }

  const handleDecompose = async () => {
    setMsg(''); setStage('decompose')
    try {
      const { data } = await doDecompose()
      setMsg(`解析完成：识别出 ${data.shots || 0} 个镜头，已取 ${data.frames || 0} 张代表画面。`)
      setKind('ok')
      goSection('result')
      notify('拆解完成，结果已生成')
    } catch (e) {
      setMsg(`拆解失败：${e.message}`); setKind('err')
      notify(`拆解失败：${e.message}`, 'error')
    } finally { clearStage(); refreshUsage() }
  }

  // 参考图生成：提示词自动生成，不用单独点
  const doCharViews = async (id = charId) => {
    if (!id) throw new Error('请先完成拆解并选择人物')
    setCharBusyId(id)
    const extra = (charExtras[id] || '').trim()
    const p = await genPrompts({ ...apiPayload(), char_id: id, extra }) // 自动先生成提示词
    const started = await genViews({ ...apiPayload(), char_id: id, extra })
    // 出图也是后台任务：拿任务号去轮询，避免请求挂太久被网关掐断
    const data = started.async
      ? await waitJob(`views:${String(id).replace(/[^\w\-]/g, '_')}`, '生成设定图')
      : started
    const imgs = {}
    Object.entries(data.views || {}).forEach(([v, url]) => { imgs[v] = resolveImg(url) })
    setCharViews((m) => ({ ...m, [id]: { name: data.name, fixedDesc: data.fixed_desc, prompt: p.prompts?.sheet || data.prompt || '', extra, images: imgs } }))
    await refreshRefImages()
    markDone(2)
    setCharBusyId('')
    return data
  }

  const charNameOf = (id) => {
    const i = characters.findIndex((c, k) => (c.char_id || String(k)) === id)
    return characters[i]?.name || id
  }

  // 用本地图片替换某个角色的设定图（覆盖磁盘上的 sheet，重新生成时恢复为 AI 图）
  const replaceCharImage = async (id, file) => {
    if (!id || !file) return
    setCharBusyId(id)
    setCharState({ msg: `正在替换 ${charNameOf(id)} 的设定图…`, kind: '' })
    try {
      const data = await new Promise((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(r.result)
        r.onerror = () => reject(new Error('读取本地图片失败'))
        r.readAsDataURL(file)
      })
      const d = await replaceCharacterImage({ ...apiPayload(), char_id: id, data })
      setCharViews((m) => {
        const cur = m[id] || {}
        const imgs = { ...(cur.images || {}) }
        const base = resolveImg(d.view)
        imgs.sheet = base + (base.includes('?') ? '&' : '?') + 't=' + Date.now()
        return { ...m, [id]: { ...cur, images: imgs } }
      })
      setCharState({ msg: `${charNameOf(id)} 的设定图已替换为本地图片`, kind: 'ok' })
      notify('设定图已替换')
    } catch (e) {
      setCharState({ msg: `替换失败：${e.message}`, kind: 'err' })
    } finally {
      setCharBusyId('')
    }
  }

  // 编辑拆解出的人物描述：识别错（人种/外貌/名字）就地改，不用重跑第一步
  const handleSaveCharacter = async (charId, patch) => {
    const d = await updateCharacter({ ...apiPayload(), char_id: charId, patch })
    setResult((r) => r ? {
      ...r,
      characters: (r.characters || []).map((c) => c.char_id === charId ? { ...c, ...d.character } : c),
    } : r)
    setCharacters((cs) => cs.map((c) => c.char_id === charId ? { ...c, ...d.character } : c))
    // 描述变了，旧设定图作废，需重新生成
    setCharViews((m) => { const n = { ...m }; delete n[charId]; return n })
    notify('角色描述已更新')
    return d.character
  }

  const handleCharViews = async (id = charId) => {
    if (!cfg.apiKey.trim()) { openConfig('这里还没填，粘贴你的 API Key 才能用'); notify('请先填入 API Key', 'error'); return }
    if (!id) { notify('请先完成拆解，选出人物', 'error'); return }
    setStage('char'); setCharState({ msg: `正在生成 ${charNameOf(id)} 的设定图…`, kind: '' })
    try {
      await doCharViews(id)
      setCharState({ msg: `${charNameOf(id)} 设定图完成（1 张 16:9 设定图）`, kind: 'ok' })
      notify(`${charNameOf(id)} 的设定图已生成`)
    } catch (e) {
      setCharState({ msg: `生成失败：${e.message}`, kind: 'err' })
    } finally { setCharBusyId(''); clearStage(); refreshUsage() }
  }

  // 一次把剩下的人物全部出图
  const handleGenAllChars = async (ids = []) => {
    const todo = ids.length ? ids : characters.map((c, i) => c.char_id || String(i))
    if (!cfg.apiKey.trim()) { openConfig('这里还没填，粘贴你的 API Key 才能用'); notify('请先填入 API Key', 'error'); return }
    if (!todo.length) { notify('剧本里没有识别到人物', 'warning'); return }
    setStage('char')
    const failed = []
    try {
      for (let i = 0; i < todo.length; i++) {
        const id = todo[i]
        setCharId(id)
        setCharState({ msg: `正在生成 ${i + 1}/${todo.length}：${charNameOf(id)}…`, kind: '' })
        try { await doCharViews(id) } catch (e) { failed.push(`${charNameOf(id)}（${e.message}）`) }
      }
      const okCount = todo.length - failed.length
      setCharState({
        msg: failed.length ? `${okCount} 个完成，${failed.length} 个失败：${failed.join('、')}` : `${okCount} 个角色的设定图全部生成完成`,
        kind: failed.length ? 'err' : 'ok',
      })
      notify(failed.length ? `${okCount} 个完成，${failed.length} 个失败` : '全部角色的设定图已生成', failed.length ? 'warning' : 'success')
    } finally { setCharBusyId(''); clearStage(); refreshUsage() }
  }

  // 人物图补充要求：打字只改本地，失焦/点生成时再落盘
  const setCharExtraLocal = (id, text) => {
    if (!id) return
    setCharExtras((m) => {
      const n = { ...m }
      const t = String(text ?? '')
      if (t.trim()) n[id] = t; else delete n[id]
      return n
    })
  }

  const commitCharExtra = async (id, text) => {
    if (!id) return
    const t = String(text ?? '').trim()
    try { await saveCharExtra({ ...apiPayload(), char_id: id, extra: t }) } catch { /* 保存失败不影响出图，生成时会再带一次 */ }
  }

  // 一句话应用到全部角色（大多数人是因为「出成外国人」才需要这句）
  const applyExtraToAll = async (text) => {
    const t = String(text ?? '').trim()
    const ids = characters.map((c, i) => c.char_id || String(i))
    setCharExtras(t ? Object.fromEntries(ids.map((id) => [id, t])) : {})
    try {
      const d = await saveCharExtra({ ...apiPayload(), extras: t ? Object.fromEntries(ids.map((id) => [id, t])) : {} })
      setCharExtras(d.extras || {})
      notify(t ? `已应用到 ${ids.length} 个角色` : '已清空全部角色的补充要求')
    } catch (e) {
      notify(`保存失败：${e.message}`, 'error')
    }
  }

  const doAsset = async (kind, ratio = kind === 'scenes' ? '16:9' : '1:1', srcResult = null) => {
    const label = kind === 'scenes' ? '场景' : '道具'
    // 一键全流程里拆解刚返回时页面 state 还没刷新，直接用传进来的最新结果，避免误判「没有场景/道具」
    const src = srcResult || result
    const list = kind === 'scenes' ? (Array.isArray(src?.scenes) ? src.scenes : []) : (Array.isArray(src?.props) ? src.props : [])
    if (!list.length) {
      (kind === 'scenes' ? setSceneState : setPropState)({ msg: `拆解结果里没有${label}，无需生成`, kind: 'ok' })
      return 0
    }
    const promptsApi = kind === 'scenes' ? genScenesPrompts : genPropsPrompts
    const genApi = kind === 'scenes' ? genScenes : genProps
    const setState = kind === 'scenes' ? setSceneState : setPropState
    const payload = { ...apiPayload(), size: ratio }
    if (kind === 'scenes') payload.frames = sceneFrames
    await promptsApi(payload) // 自动先生成提示词
    const started = await genApi(payload)
    // 多张图串行出，耗时很容易过分钟，同样改成后台任务 + 轮询
    const data = started.async ? await waitJob(`gen:${kind}`, `生成${label}参考图`) : started
    const imgs = {}
    Object.entries(data[kind] || {}).forEach(([id, p]) => { imgs[id] = resolveImg(p) })
    setState({ msg: `${label}参考图完成：${Object.keys(imgs).length} 张（${ratio}，提示词已自动生成）`, kind: 'ok', prompts: null, images: imgs, ratio })
    await refreshRefImages()
    markDone(2)
    return Object.keys(imgs).length
  }

  const makeAssetHandler = (kind) => async (ratio) => {
    if (!cfg.apiKey.trim()) {
      (kind === 'scenes' ? setSceneState : setPropState)((s) => ({ ...s, msg: '请先在顶部配置里填入 API Key', kind: 'err' }))
      return
    }
    setStage(kind)
    try {
      const n = await doAsset(kind, ratio)
      notify(`${kind === 'scenes' ? '场景' : '道具'}参考图已生成 ${n} 张`)
    } catch (e) {
      (kind === 'scenes' ? setSceneState : setPropState)((s) => ({ ...s, msg: `失败：${e.message}`, kind: 'err' }))
    } finally { clearStage(); refreshUsage() }
  }
  const handleScenes = makeAssetHandler('scenes')
  const handleProps = makeAssetHandler('props')

  // ---------- 第 4 步：分镜提示词 ----------
  const loadSb = useCallback(async () => {
    try {
      const d = await getStoryboardPrompts()
      if (Array.isArray(d.items) && d.items.length) {
        setSbItems(d.items)
        setSbMeta({ savedAt: Number(d.savedAt) || 0, source: String(d.source || ''), demo: false })
        if (d.items.some((x) => String(x.prompt || '').trim())) markDone(3)
        return
      }
      setSbMeta({ savedAt: 0, source: '', demo: false })
      // 还没生成过：先用分镜表铺一份空壳，方便看清有几镜
      const sb = await getStoryboard()
      const segs = sb.segments || []
      if (segs.length) setSbItems(segs.map((x) => ({ ...x, duration: 5, prompt: '' })))
    } catch (e) {
      // 不能再静默：上次「getStoryboard 没 import 被静默吞掉」用户只看到空态查不到原因
      setSbState({ msg: `读取分镜失败：${e.message}`, kind: 'err' })
    }
  }, [])

  // 有拆解结果就先把分镜表 / 已存提示词读回来，步骤轨道上的「缺 N 镜」才准
  useEffect(() => {
    if (result && !sbItems.length) loadSb()
  }, [result, sbItems.length, loadSb])

  const handleGenSb = async (segNo = 0) => {
    if (!cfg.apiKey.trim()) { setSbState({ msg: '请先在顶部「剧本模型」里填好 API Key', kind: 'err' }); return }
    if (!sbItems.length) { setSbState({ msg: '还没有分镜数据，先在上方「原片与拆解」完成拆解', kind: 'err' }); return }
    setSbBusy(true)
    setSbBusyId(segNo || 0)
    setSbState({ msg: segNo ? `正在重新生成第 ${segNo} 镜…` : `正在逐镜生成 ${sbItems.length} 条提示词，请稍候…`, kind: '' })
    try {
      const started = await genStoryboardPrompts({ ...apiPayload(), model: cfg.model.trim(), style: sbStyle, rule: sbRule, seg_no: segNo || undefined })
      const d = started.async
        ? await waitJob(`sb:${segNo || 'all'}`, '生成分镜提示词')
        : started
      setSbItems(d.items || [])
      setSbMeta({ savedAt: Number(d.savedAt) || Date.now(), source: String(d.source || 'ai'), demo: false })
      markDone(3)
      setSbState({ msg: segNo ? `第 ${segNo} 镜已重新生成` : `已生成 ${d.items.length} 条提示词，可逐条修改后保存`, kind: 'ok' })
      refreshUsage()
    } catch (e) {
      setSbState({ msg: `生成失败：${e.message}`, kind: 'err' })
    } finally {
      setSbBusy(false)
      setSbBusyId(0)
    }
  }

  const handleSbSave = async () => {
    if (sbMeta.demo) {
      setSbState({ msg: '当前是演示数据，不会写入记录；请先点「全部重新生成」生成真实提示词', kind: 'err' })
      return
    }
    try {
      const d = await saveStoryboardPrompts({ items: sbItems, demo: false })
      setSbMeta({ savedAt: Number(d.savedAt) || Date.now(), source: String(d.source || 'manual'), demo: false })
      notify('提示词已保存')
    } catch (e) {
      setSbState({ msg: `保存失败：${e.message}`, kind: 'err' })
    }
  }

  const changeSbItem = (segNo, patch) => setSbItems((list) =>
    list.map((it) => (Number(it.seg_no) === Number(segNo) ? { ...it, ...patch } : it)))

  // ---------- 第 5 步：视频生成 ----------
  const pollOnce = useCallback(async () => {
    // 视频可能用独立平台的 Key，只要三套里有任意一个 Key 就继续轮询
    if (!cfg.apiKey.trim() && !cfg.imageApiKey.trim() && !cfg.videoApiKey.trim()) return
    try {
      const d = await clipPoll(apiPayload())
      setClipJobs(d.jobs || {})
      setClipPending(d.pending || 0)
      const list = Object.values(d.jobs || {})
      if (list.some((j) => j.status === 'succeeded')) markDone(4)
      // 全部跑完时，把「正在后台生成」这类过程提示换成结果，避免一直挂在那里
      if (!d.pending && list.length) {
        const okN = list.filter((j) => j.status === 'succeeded').length
        const failN = list.filter((j) => ['failed', 'expired', 'cancelled'].includes(j.status)).length
        setVideoState((cur) => {
          if (!/正在后台生成|等待出片|已提交/.test(cur.msg || '')) return cur
          if (!okN && !failN) return cur
          return {
            msg: failN ? `${okN} 条完成，${failN} 条失败，失败的可点「重试」` : `全部完成（${okN} 条）`,
            kind: failN ? 'err' : 'ok',
          }
        })
      }
    } catch { /* 单次轮询失败不影响后续 */ }
  }, [cfg])

  // 从提示词中按素材库真实名称提取 @引用，避免中文长名称把后续句子一并吞掉
  // 也识别 @https://... 这种外链图片引用，返回时统一带上 url 字段
  const refsMentionedIn = (text, list) => {
    const pool = Array.isArray(list) ? list : []
    const names = pool
      .map((r) => String(r.name || r.id || '').trim())
      .filter((name) => name.length >= 1)
      .sort((a, b) => b.length - a.length)
    const found = new Set()
    const atRe = /@+/g
    let at
    while ((at = atRe.exec(String(text || ''))) !== null) {
      const start = atRe.lastIndex
      const rest = String(text || '').slice(start)
      const name = names.find((candidate) => rest.startsWith(candidate))
      if (name) found.add(name)
    }
    // 兼容旧版本结构化文本引用
    const tagRe = /\[ref:[^:\]]+:([^\]]+)\]/g
    let tag
    while ((tag = tagRe.exec(String(text || ''))) !== null) found.add(tag[1].trim())
    const matched = pool.filter((r) => found.has(String(r.name || r.id || '').trim()))
    // @ 外链图片：直接在提示词里 @https://... 就把这个 URL 当作参考图
    // 只吃到 ASCII URL 字符，遇到中文/全角标点立刻停下，避免吞掉后面的提示词
    const urlRe = /@(https?:\/\/[^\s@\[\]\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]+)/g
    let um
    while ((um = urlRe.exec(String(text || ''))) !== null) {
      matched.push({ url: um[1], name: um[1], role: '参考', kind: '外链', path: um[1] })
    }
    return matched
  }

  // 按提示词里出现的名称自动挑参考图：命中角色名/场景名/道具名就带上那张图
  const REF_MAX = 6
  const matchRefs = (it, list) => {
    const text = [it?.prompt, it?.plot, it?.dialogue, it?.shot].filter(Boolean).join(' ')
    if (!text) return []
    // 只匹配非本地图的名称，未指派本地图仍可通过 @引用或下拉手动选
    const pool = (Array.isArray(list) ? list : []).filter((r) => r.kind !== '本地图')
    const byPath = new Map(pool.map((r) => [r.path, r]))
    const hit = new Set(refsMentionedIn(text, pool).map((r) => r.path))
    // 补充按名称子串匹配（兼容旧提示词）
    for (const r of pool) {
      if (hit.has(r.path)) continue
      const nm = String(r.name || '').trim()
      if (nm.length >= 2 && text.includes(nm)) hit.add(r.path)
    }
    // 角色优先，其次场景，最后道具；总数不超过接口能收的上限
    const order = { 角色: 0, 场景: 1, 道具: 2 }
    return Array.from(hit)
      .map((p) => byPath.get(p))
      .filter(Boolean)
      .sort((a, b) => (order[a.role] ?? 3) - (order[b.role] ?? 3))
      .slice(0, REF_MAX)
      .map((r) => r.path)
  }

  const clipPayload = (it) => {
    const seg = String(it.seg_no)
    // 第 5 步单独改过的提示词优先；没改过就沿用第 4 步生成的那条
    const prompt = (videoPrompts[seg] || '').trim() || String(it.prompt || '')
    // 用素材真实名称解析 @引用，不根据空格猜测名称边界；包含本地图和外链 URL
    const referenced = refsMentionedIn(prompt, refImages)
    const refObj = (p) => {
      const r = refImages.find((x) => x.path === p) || {}
      // 外链 URL 参考图：p 本身就是 http(s) 链接
      if (/^https?:\/\//i.test(String(p || ''))) {
        return { path: p, url: p, kind: '外链', role: '参考', name: p }
      }
      return { path: p, kind: r.kind || '', role: r.role || '参考', name: r.name || r.id || '' }
    }
    const refPaths = new Set((shotRefs[seg] || []).filter((p) => typeof p === 'string' && p))
    // 没手动选过、也还没被自动填上的镜头：提交前现按提示词匹配一次，不靠界面状态碰运气
    if (!Object.prototype.hasOwnProperty.call(shotRefs, seg)) {
      for (const m of matchRefs({ ...it, prompt }, refImages)) refPaths.add(m.path)
    }
    // @引用图片（含本地图和外链 URL）合入视频请求并按路径去重
    for (const matched of referenced) refPaths.add(matched.path || matched.url)
    return {
      ...apiPayload(),
      seg_no: it.seg_no,
      prompt,
      duration: it.duration || 5,
      ratio: videoOpt.ratio,
      resolution: videoOpt.resolution,
      watermark: videoOpt.watermark,
      audio: videoOpt.audio,
      refs: Array.from(refPaths).map((p) => refObj(p)),
    }
  }

  const changeVideoPrompt = (seg, v) => setVideoPrompts((m) => ({ ...m, [String(seg)]: v }))

  const handlePickRefs = (seg, arr) => {
    // 手动改过就记下来，之后提示词再变也不覆盖这一镜的选择
    setRefsManual((m) => ({ ...m, [String(seg)]: true }))
    setShotRefs((m) => ({ ...m, [String(seg)]: Array.isArray(arr) ? arr : [] }))
  }

  const handleAutoPick = (seg) => {
    const it = sbItems.find((x) => Number(x.seg_no) === Number(seg))
    const m = it ? matchRefs(it, refImages) : []
    const paths = m.map((r) => r.path)
    setRefsManual((manual) => { const n = { ...manual }; delete n[String(seg)]; return n })
    setShotRefs((p) => ({ ...p, [String(seg)]: paths }))
    setVideoState(paths.length
      ? { msg: `第 ${seg} 镜已按提示词匹配 ${paths.length} 张参考图（带名称一并提交）`, kind: 'ok' }
      : { msg: `第 ${seg} 镜的提示词里没出现素材名称，可以手动勾选`, kind: 'err' })
  }

  const handleAutoPickAll = () => {
    const next = {}
    let n = 0
    for (const it of sbItems) {
      const m = matchRefs(it, refImages).map((r) => r.path)
      if (m.length) n++
      next[String(it.seg_no)] = m
    }
    setRefsManual({})
    setShotRefs(next)
    setVideoState({ msg: `已按提示词给 ${n} 个镜头挂上参考图，每镜还能手动调整`, kind: n ? 'ok' : 'err' })
  }

  const handleClipStart = async (segNo) => {
    if (!cfg.apiKey.trim()) { setVideoState({ msg: '请先在顶部「剧本模型」里填好 API Key', kind: 'err' }); return }
    const it = sbItems.find((x) => Number(x.seg_no) === Number(segNo))
    const prompt = (videoPrompts[String(segNo)] || '').trim() || String(it?.prompt || '').trim()
    if (!it || !prompt) { setVideoState({ msg: `第 ${segNo} 镜还没有提示词`, kind: 'err' }); return }
    setClipBusy(String(segNo))
    try {
      const d = await clipStart(clipPayload(it))
      const deg = { nolabel: '，接口不接受逐图标注，已按顺序带图', single: '，接口只收 1 张，已按第一张参考生成', text: '，参考图未被接口接受，已改用纯文字生成' }[d.degraded] || ''
      const skip = d.skipped ? `，${d.skipped} 张因体积过大未带` : ''
      const fit = (Array.isArray(d.notes) && d.notes.length) ? `；${d.notes.join('；')}` : ''
      setVideoState({
        msg: `第 ${segNo} 镜已提交（带 ${d.refUsed ?? 0} 张参考图${skip}）${deg}${fit}，等待出片…`,
        kind: 'ok',
      })
      markDone(4)
      await pollOnce()
    } catch (e) {
      setVideoState({ msg: `第 ${segNo} 镜提交失败：${e.message}`, kind: 'err' })
    } finally {
      setClipBusy('')
    }
  }

  const handleClipAll = async () => {
    if (!cfg.apiKey.trim()) { setVideoState({ msg: '请先在顶部「剧本模型」里填好 API Key', kind: 'err' }); return }
    const todo = sbItems.filter((it) => {
      if (!String(it.prompt || '').trim()) return false
      const st = clipJobs[String(it.seg_no)]?.status
      return !['succeeded', 'queued', 'running'].includes(st)
    })
    if (!todo.length) { notify('没有待生成的镜头'); return }
    setVideoState({ msg: `正在逐条提交 ${todo.length} 个镜头…`, kind: '' })
    let ok = 0
    let fail = 0
    let lastErr = ''
    for (const it of todo) {
      setClipBusy(String(it.seg_no))
      try {
        await clipStart(clipPayload(it))
        ok += 1
      } catch (e) {
        fail += 1
        lastErr = `第 ${it.seg_no} 镜：${e.message}`
      }
      await new Promise((r) => setTimeout(r, 400))
    }
    setClipBusy('')
    markDone(4)
    await pollOnce()
    setVideoState({
      msg: fail ? `已提交 ${ok} 条，${fail} 条失败（${lastErr}）` : `已提交 ${ok} 条，正在后台生成，完成后自动出现在下面`,
      kind: fail ? 'err' : 'ok',
    })
  }

  const handleClipReset = async (segNo) => {
    try {
      const d = await clipReset({ seg_no: segNo })
      setClipJobs(d.jobs || {})
      setVideoState({ msg: '', kind: '' })
    } catch (e) {
      setVideoState({ msg: `重置失败：${e.message}`, kind: 'err' })
    }
  }

  // 已完成的镜头点「重新生成」：清掉旧任务记录，再重新提交一条
  const handleClipRedo = async (segNo) => {
    await handleClipReset(segNo)
    await handleClipStart(segNo)
  }

  // ---------- 本地图库 & 参考图指派（参考图环节） ----------
  const refreshLocalRefs = async () => {
    try { const d = await listLocalRefs(); setLocalRefs(d.images || []) } catch { /* 静默 */ }
  }

  useEffect(() => { refreshLocalRefs() }, [])

  // 刷新后把上一次的拆解结果读回来，第 3/4 步才有槽位可以拖图
  useEffect(() => {
    if (result) return
    getLatest().then((d) => {
      const r = d?.result
      if (r && (r.characters?.length || r.scenes?.length || r.props?.length)) {
        setResult(r)
        setResultText(r.text_report || '')
        setResultFile(r.text_file || '')
        setResultMeta(`${r.shots || r.frames || 0} 个镜头 · ${r.text_file || '无文字剧本'}${r.skill ? ` · ${r.skill.name} v${r.skill.version}` : ''}`)
      }
    }).catch(() => { /* 静默 */ })
  }, [])

  const handleGalleryUpload = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => /^image\/(png|jpe?g|webp)$/i.test(f.type))
    if (!files.length) { notify('只支持 png / jpg / webp 图片', 'error'); return }
    setGalBusy(true)
    let okN = 0
    let errMsg = ''
    for (const f of files) {
      try {
        if (f.size > 12 * 1024 * 1024) throw new Error(`${f.name} 超过 12MB`)
        const data = await new Promise((resolve, reject) => {
          const r = new FileReader()
          r.onload = () => resolve(String(r.result || ''))
          r.onerror = () => reject(new Error(`${f.name} 读取失败`))
          r.readAsDataURL(f)
        })
        await uploadLocalRef({ name: f.name.replace(/\.[^.]+$/, '').slice(0, 40), data })
        okN += 1
      } catch (e) { errMsg = e.message }
    }
    await refreshLocalRefs()
    setGalBusy(false)
    notify(okN ? `已添加 ${okN} 张图到本地图库${errMsg ? `；${errMsg}` : ''}` : `上传失败：${errMsg}`, okN ? 'success' : 'error')
  }

  const handleGalleryDelete = async (relPath) => {
    try { await deleteLocalRef(relPath); await refreshLocalRefs() } catch (e) { notify(`删除失败：${e.message}`, 'error') }
  }

  // 直接点空白槽位选图：上传 + 指派一步完成
  const handleUploadToSlot = async (kind, id, file) => {
    try {
      if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) throw new Error('只支持 png / jpg / webp')
      if (file.size > 12 * 1024 * 1024) throw new Error('图片超过 12MB')
      setGalBusy(true)
      const data = await new Promise((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result || ''))
        r.onerror = () => reject(new Error('读取失败'))
        r.readAsDataURL(file)
      })
      const d = await uploadLocalRef({ name: file.name.replace(/\.[^.]+$/, '').slice(0, 40), data })
      await refreshLocalRefs()
      await assignRef({ kind, id, path: d.image.path })
      await reloadAssets(kind)
      markDone(2)
      setRefImages([])
      notify(`已把 ${file.name} 放到 ${id}`)
    } catch (e) {
      notify(`上传失败：${e.message}`, 'error')
    } finally {
      setGalBusy(false)
    }
  }

  const reloadAssets = async (kind) => {
    if (demoRef.current) return // 演示数据态下不拿真实会话的空资产覆盖
    const d = await getAssets(kind).catch(() => ({ items: {} }))
    const imgs = {}
    const meta = {}
    for (const [id, v] of Object.entries(d.items || {})) {
      imgs[id] = resolveImg(v.path)
      meta[id] = { source: v.source, name: v.name || '' }
    }
    if (kind === 'scenes') {
      setSceneState((s) => ({ ...s, images: imgs }))
      setAssetMeta((m) => ({ ...m, scenes: meta }))
    } else {
      setPropState((s) => ({ ...s, images: imgs }))
      setAssetMeta((m) => ({ ...m, props: meta }))
    }
  }

  const handleAssign = async (kind, id, path) => {
    try {
      await assignRef({ kind, id, path })
      await reloadAssets(kind)
      markDone(2)
      setRefImages([]) // 让第 5 步重新拉一次，新指派的图立刻可选
      notify(`已把这张本地图指派给 ${id}`)
    } catch (e) { notify(`指派失败：${e.message}`, 'error') }
  }

  const handleClearAssign = async (kind, id) => {
    try {
      await clearAssignedRef(kind, id)
      await reloadAssets(kind)
      setRefImages([])
      notify('已改回 AI 生成的图')
    } catch (e) { notify(`撤销失败：${e.message}`, 'error') }
  }

  // 删除某个道具：识别多了用不到，直接从清单里去掉
  const handleDeleteProp = async (id) => {
    try {
      await deleteProp({ ...apiPayload(), prop_id: id })
      // 同步前端：结果里的道具、已生成的图、元信息都去掉这一条
      setResult((r) => r ? { ...r, props: (r.props || []).filter((p) => String(p.prop_id || p.name) !== id) } : r)
      setPropState((s) => {
        const images = { ...(s.images || {}) }
        delete images[id]
        return { ...s, images }
      })
      setAssetMeta((m) => { const n = { ...m, props: { ...(m.props || {}) } }; delete n.props[id]; return n })
      notify('已删除该道具')
    } catch (e) { notify(`删除失败：${e.message}`, 'error') }
  }

  // 资产库：拉取本项目所有图片资产汇总
  const refreshAssetLib = async () => {
    if (demoRef.current) return
    try { const d = await getAssetLibrary(); setAssetLib({ groups: d.groups || [], total: d.total || 0 }) } catch { /* 静默 */ }
  }
  const handleDeleteAsset = async (kind, id) => {
    try {
      await deleteAsset({ kind, id })
      await refreshAssetLib()
      // 同步前端对应状态，避免删除后残留
      if (kind === 'char') {
        setCharViews((m) => { const n = { ...m }; delete n[id]; return n })
        setCharState({ msg: '已删除该人物的设定图，可重新生成或上传', kind: 'ok' })
      } else if (kind === 'scene') {
        await reloadAssets('scenes')
      } else if (kind === 'prop') {
        await reloadAssets('props')
        setResult((r) => r ? { ...r, props: (r.props || []).filter((p) => String(p.prop_id || p.name) !== id) } : r)
      } else if (kind === 'local') {
        await refreshLocalRefs()
      }
      notify('已删除')
    } catch (e) { notify(`删除失败：${e.message}`, 'error') }
  }

  // 进页面就把资产状态读回来：步骤轨道上的「缺 N 张」和资产库计数不用等切到第 3 步
  useEffect(() => {
    reloadAssets('scenes')
    reloadAssets('props')
    refreshAssetLib()
  }, [])

  // 拆解结果变化时：把资产状态和原片关键帧读回来（人物 / 场景 / 道具 / 分镜同页常驻）
  useEffect(() => {
    if (!result) return
    reloadAssets('scenes')
    reloadAssets('props')
    refreshAssetLib()
    getFrames().then((d) => setFrames(d.frames || [])).catch(() => {})
  }, [result])

  // 拆解结果里每个场景都带了「最能代表它的关键帧序号」，据此预选原片画面
  useEffect(() => {
    const rows = Array.isArray(result?.scenes) ? result.scenes : []
    if (!rows.length || !frames.length) return
    setSceneFrames((prev) => {
      const next = { ...prev }
      let changed = false
      rows.forEach((r, i) => {
        const id = String(r.scene_id || r.name || '')
        if (!id || Object.prototype.hasOwnProperty.call(next, id)) return
        const n = Number(r.frame || 0)
        const byIdx = n > 0 ? (frames.find((x) => x.index === n) || frames[n - 1]) : null
        // 与后端保持一致：固化帧 > 关键帧序号 > 按场景顺序兜底
        next[id] = frames.some((f) => f.path === r.frame_src)
          ? r.frame_src
          : (byIdx ? byIdx.path : (frames[Math.min(i, frames.length - 1)] || {}).path || '')
        changed = true
      })
      return changed ? next : prev
    })
  }, [frames, result])

  // 拉一次可用参考图（含已指派的本地图覆盖），视频成片环节用来自动挂参考图
  useEffect(() => {
    if (refImages.length) return
    getRefImages().then((d) => {
      const ai = (d.images || []).map((r) => ({ ...r, role: r.role || '参考' }))
      setRefImages(ai)
    }).catch(() => {})
  }, [refImages.length])

  const refreshRefImages = async () => {
    try {
      const d = await getRefImages()
      const ai = (d.images || []).map((r) => ({ ...r, role: r.role || '参考' }))
      setRefImages(ai)
    } catch { /* 静默 */ }
  }

  // 按提示词自动匹配参考图：手动选过的镜头不动，其余跟着提示词 / 素材变化自动重算
  useEffect(() => {
    if (!refImages.length || !sbItems.length) return
    setShotRefs((prev) => {
      const next = { ...prev }
      let changed = false
      for (const it of sbItems) {
        const k = String(it.seg_no)
        if (refsManual[k]) continue
        const prompt = (videoPrompts[k] || '').trim() || String(it.prompt || '')
        const m = matchRefs({ ...it, prompt }, refImages).map((r) => r.path)
        const cur = Array.isArray(prev[k]) ? prev[k] : []
        const same = cur.length === m.length && cur.every((p, i) => p === m[i])
        if (!same) {
          if (m.length) next[k] = m
          else delete next[k]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [refImages, sbItems, videoPrompts, refsManual])

  const clipJobValues = Object.values(clipJobs || {})
  const clipRunningN = clipJobValues.filter((j) => j.status === 'queued' || j.status === 'running').length
  const clipOkN = clipJobValues.filter((j) => j.status === 'succeeded').length
  const clipFailN = clipJobValues.filter((j) => ['failed', 'expired', 'cancelled'].includes(j.status)).length
  const hasAnyKey = !!(cfg.apiKey.trim() || cfg.imageApiKey.trim() || cfg.videoApiKey.trim())

  // 视频任务轮询上提到全局：不管停在哪一步，排队 / 生成中的任务都会续上
  useEffect(() => {
    if (!hasAnyKey) return undefined
    pollOnce()
    if (!clipPending && !clipRunningN) return undefined
    const id = setInterval(pollOnce, 6000)
    return () => clearInterval(id)
  }, [hasAnyKey, clipPending, clipRunningN, pollOnce])

  // 一键全流程按钮：先说明为什么不能点，能点时说清会发生什么
  const runAllBlocked = busy
    ? '正在执行，等这一轮跑完'
    : !selected
      ? '先在上方「原片与拆解」上传视频'
      : !cfg.apiKey.trim()
        ? '先在「剧本模型」里填好 API Key'
        : ''
  const runAllTip = runAllBlocked || '自动完成：拆解视频 → 人物设定图 → 场景参考图 → 道具参考图（按生成数量消耗生图额度）'

  // 一键全流程：拆解 → 人物 → 场景 → 道具
  const handleRunAll = async () => {
    if (!selected) { notify('请先上传视频', 'error'); return }
    if (!cfg.apiKey.trim()) { openConfig('这里还没填，粘贴你的 API Key 才能用'); notify('请先填入 API Key', 'error'); return }
    setStage('all'); setFlowLog([])
    try {
      pushLog('① 开始拆解视频…')
      const { chars, data } = await doDecompose()
      const scenes = Array.isArray(data?.result?.scenes) ? data.result.scenes : []
      const props = Array.isArray(data?.result?.props) ? data.result.props : []
      pushLog(`✓ 拆解完成，识别 ${chars.length} 个人物`)
      goSection('result')
      await new Promise((r) => setTimeout(r, 300))

      if (chars.length) {
        pushLog(`② 生成人物设定图（共 ${chars.length} 个角色）…`)
        goSection('char')
        for (let i = 0; i < chars.length; i++) {
          const c = chars[i]
          setCharId(c.char_id)
          setCharState({ msg: `正在生成 ${i + 1}/${chars.length}：${c.name}…`, kind: '' })
          pushLog(`   · ${i + 1}/${chars.length} ${c.name} 出图中…`)
          await doCharViews(c.char_id)
          pushLog(`  ✓ ${c.name} 设定图完成`)
        }
        setCharState({ msg: `${chars.length} 个角色的设定图全部完成`, kind: 'ok' })
        pushLog(`✓ 人物设定图完成（${chars.length} 个角色）`)
        await new Promise((r) => setTimeout(r, 300))
      } else {
        pushLog('② 没有人物，跳过人物设定图')
      }

      if (scenes.length) {
        pushLog('③ 生成场景参考图…')
        goSection('scene')
        const sn = await doAsset('scenes', assetRatio.scenes, data?.result)
        pushLog(`✓ 场景参考图完成（${sn} 张）`)
      } else {
        pushLog('③ 没有场景，跳过场景图')
      }
      await new Promise((r) => setTimeout(r, 300))

      if (props.length) {
        pushLog('④ 生成道具参考图…')
        goSection('prop')
        const pn = await doAsset('props', assetRatio.props, data?.result)
        pushLog(`✓ 道具参考图完成（${pn} 张）`)
      } else {
        pushLog('④ 没有道具，跳过道具图')
      }
      await new Promise((r) => setTimeout(r, 300))

      pushLog('⑤ 生成分镜提示词…')
      goSection('storyboard')
      const sbStarted = await genStoryboardPrompts({ ...apiPayload(), model: cfg.model.trim(), style: sbStyle, rule: sbRule })
      const sb = sbStarted.async ? await waitJob('sb:all', '生成分镜提示词') : sbStarted
      setSbItems(sb.items || [])
      markDone(3)
      pushLog(`✓ 分镜提示词完成（${(sb.items || []).length} 条）`)

      pushLog('全部完成，到下方「视频成片」可以按镜头出视频')
      notify('全流程完成：拆解 + 参考图 + 分镜提示词')
    } catch (e) {
      pushLog(`✗ 失败：${e.message}`)
      notify(`全流程失败：${e.message}`, 'error')
    } finally { clearStage(); refreshUsage() }
  }

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text || ''); notify('已复制到剪贴板') }
    catch { notify('复制失败，请手动选中复制', 'error') }
  }

  const downloadText = async () => {
    if (!resultFile) { notify('没有可下载的文件', 'warning'); return }
    const save = (txt) => {
      const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' })
      const a = document.createElement('a')
      const href = URL.createObjectURL(blob)
      a.href = href; a.download = resultFile
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 4000)
    }
    try {
      const data = await getResultText(resultFile)
      save(data.content)
      notify('文件已下载')
    } catch (e) {
      // 演示数据没有真实文件，直接下载页面上的文字
      if (resultText) { save(resultText); notify('文件已下载（演示数据）'); return }
      notify(`下载失败：${e.message}`, 'error')
    }
  }

  // ---- 各环节就绪状态：左导航、检查器、区块内共用 ----
  const charTotal = characters.length
  const charDoneN = characters.filter((c) => {
    const g = charViews[c.char_id]
    return !!(g?.images && Object.keys(g.images).length)
  }).length
  const sceneIds = (result?.scenes || []).map((it, i) => String(it.scene_id || it.name || `S${String(i + 1).padStart(2, '0')}`))
  const propIds = (result?.props || []).map((it, i) => String(it.prop_id || it.name || `P${String(i + 1).padStart(2, '0')}`))
  const statOf = (ids, imgs) => {
    const list = ids.length ? ids : Object.keys(imgs || {})
    const done = list.filter((id) => (imgs || {})[id]).length
    return { total: list.length, done, missing: list.length - done }
  }
  const sceneStat = statOf(sceneIds, sceneState.images)
  const propStat = statOf(propIds, propState.images)
  const sbTotal = sbItems.length
  const sbMissing = sbItems.filter((it) => !String(it.prompt || '').trim()).length
  const shotTotal = sbTotal - sbMissing
  const clipDoneN = sbItems.filter((it) => clipJobs?.[String(it.seg_no)]?.status === 'succeeded').length
  const runAllBusy = busy && busyKind === 'all'

  const secInfo = {
    source: {
      done: !!result,
      badge: result ? '已拆解' : (selected ? '待拆解' : '待上传'),
    },
    result: {
      done: !!result,
      badge: result ? '已完成' : '待解锁',
    },
    char: {
      done: charTotal > 0 && charDoneN === charTotal,
      badge: charTotal - charDoneN > 0 ? `缺 ${charTotal - charDoneN} 个` : (charTotal ? '已就绪' : '无人物'),
    },
    scene: {
      done: sceneStat.total > 0 && sceneStat.missing === 0,
      badge: sceneStat.missing ? `缺 ${sceneStat.missing} 张` : (sceneStat.total ? '已就绪' : '无场景'),
    },
    prop: {
      done: propStat.total > 0 && propStat.missing === 0,
      badge: propStat.missing ? `缺 ${propStat.missing} 张` : (propStat.total ? '已就绪' : '无道具'),
    },
    storyboard: {
      done: sbTotal > 0 && sbMissing === 0,
      badge: !sbTotal ? '待生成' : sbMissing ? `缺 ${sbMissing} 镜` : '已就绪',
    },
    video: {
      done: shotTotal > 0 && clipDoneN >= shotTotal,
      badge: !shotTotal ? '待提示词' : clipDoneN >= shotTotal ? '全部出片' : `${clipDoneN}/${shotTotal}`,
    },
    library: {
      done: assetLib.total > 0,
      badge: assetLib.total ? `${assetLib.total} 张` : '空',
    },
  }

  // 人物 / 场景 / 道具 / 分镜 / 成片 的逐项明细（给右侧检查器用）
  const charItems = characters.map((c) => {
    const g = charViews[c.char_id]
    const has = !!(g?.images && Object.keys(g.images).length)
    const working = busy && charBusyId === c.char_id
    return { id: c.char_id, label: c.name || c.char_id, state: has ? 'ok' : working ? 'warn' : 'todo', text: has ? '已出图' : working ? '生成中…' : '待生成' }
  })
  const sceneItems = sceneIds.map((id) => {
    const has = !!(sceneState.images || {})[id]
    const working = !has && busy && busyKind === 'scenes'
    return { id, label: id, state: has ? 'ok' : working ? 'warn' : 'todo', text: has ? '已就绪' : working ? '生成中…' : '待生成' }
  })
  const propItems = propIds.map((id) => {
    const has = !!(propState.images || {})[id]
    const working = !has && busy && busyKind === 'props'
    return { id, label: id, state: has ? 'ok' : working ? 'warn' : 'todo', text: has ? '已就绪' : working ? '生成中…' : '待生成' }
  })
  const sbDetail = sbItems.map((it) => {
    const has = !!String(it.prompt || '').trim()
    return { id: it.seg_no, label: `第 ${it.seg_no} 镜`, state: has ? 'ok' : 'todo', text: has ? '已有提示词' : '缺提示词' }
  })
  const clipDetail = sbItems.map((it) => {
    const k = String(it.seg_no)
    const st = clipJobs?.[k]?.status || ''
    const hasPrompt = !!((videoPrompts[k] || '').trim() || String(it.prompt || '').trim())
    if (!hasPrompt) return { id: it.seg_no, label: `第 ${it.seg_no} 镜`, state: 'todo', text: '待提示词' }
    if (st === 'succeeded') return { id: it.seg_no, label: `第 ${it.seg_no} 镜`, state: 'ok', text: '已完成' }
    if (st === 'queued' || st === 'running') return { id: it.seg_no, label: `第 ${it.seg_no} 镜`, state: 'warn', text: CLIP_STATE_TEXT[st] }
    if (st === 'failed' || st === 'expired' || st === 'cancelled') return { id: it.seg_no, label: `第 ${it.seg_no} 镜`, state: 'err', text: CLIP_STATE_TEXT[st] }
    return { id: it.seg_no, label: `第 ${it.seg_no} 镜`, state: 'muted', text: '未开始' }
  })

  const focusedItem = NAV_ITEMS.find((x) => x.id === focusSec) || NAV_ITEMS[0]
  const focusedNext = NEXT_OF[focusSec] || null
  const focusedInfo = secInfo[focusSec] || { done: false, badge: '' }
  const clipHasJobs = clipJobValues.length > 0

  // 视频轮询持续期间，左侧目录跟着滚动高亮当前所在区块
  useEffect(() => {
    const onScroll = () => {
      const ids = NAV_ITEMS.map((x) => x.id).filter((id) => id === 'source' || !!result)
      if (!ids.length) return
      let cur = ids[0]
      for (const id of ids) {
        const el = document.getElementById(`sec-${id}`)
        if (el && el.getBoundingClientRect().top <= 150) cur = id
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1]
      setFocusSec((prev) => (prev === cur ? prev : cur))
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => window.removeEventListener('scroll', onScroll)
  }, [result])

  const inspRow = (key, label, text, tone = 'muted') => (
    <Box key={key} sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.25, py: 0.35 }}>
      <Typography component="span" sx={{ fontSize: 12, color: 'var(--ink)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</Typography>
      <Typography component="span" sx={{ fontSize: 11.5, flex: 'none', fontWeight: 500,
        color: tone === 'ok' ? 'success.main' : tone === 'warn' ? 'warning.main' : tone === 'err' ? 'error.main' : 'var(--muted)' }}>{text}</Typography>
    </Box>
  )
  const inspRows = (items) => items.map((x) => inspRow(`${x.id}-${x.label}`, x.label, x.text, x.state))

  const renderFocusDetail = () => {
    const empty = (t) => <Typography className="hint-text" sx={{ py: 0.75 }}>{t}</Typography>
    if (focusSec === 'source') {
      return (
        <>
          {inspRow('v', '已选视频', selected || '还没上传', selected ? 'ok' : 'warn')}
          {inspRow('k', 'API Key', cfg.apiKey.trim() ? '已配置' : '未配置', cfg.apiKey.trim() ? 'ok' : 'err')}
          {inspRow('sk', '剧本规范', cfg.skill === 'none' ? '不套规范' : cfg.skill, cfg.skill === 'none' ? 'muted' : 'ok')}
          {inspRow('n', '已上传视频', `${videos.length} 个`, 'muted')}
        </>
      )
    }
    if (!result) return empty('完成拆解后，这里显示各环节明细。')
    if (focusSec === 'result') {
      return (
        <>
          {inspRow('shots', '分镜镜头', `${(result.storyboard || []).length} 镜`, 'muted')}
          {inspRow('chars', '人物', `${characters.length} 个`, 'muted')}
          {inspRow('scenes', '场景', `${(result.scenes || []).length} 个`, 'muted')}
          {inspRow('props', '道具', `${(result.props || []).length} 个`, 'muted')}
          {inspRow('file', '文字剧本', resultFile || '（无）', resultFile ? 'ok' : 'muted')}
        </>
      )
    }
    if (focusSec === 'char') return charItems.length ? inspRows(charItems) : empty('拆解结果里没有人物。')
    if (focusSec === 'scene') return sceneItems.length ? inspRows(sceneItems) : empty('拆解结果里没有场景。')
    if (focusSec === 'prop') return propItems.length ? inspRows(propItems) : empty('拆解结果里没有道具。')
    if (focusSec === 'storyboard') return sbDetail.length ? inspRows(sbDetail) : empty('还没有分镜数据，先生成提示词。')
    if (focusSec === 'video') return clipDetail.length ? inspRows(clipDetail) : empty('还没有镜头，先生成提示词。')
    if (focusSec === 'library') {
      const gs = assetLib.groups || []
      if (!gs.length) return empty('还没有图片资产。')
      return gs.map((g) => inspRow(g.kind, g.label, `${(g.items || []).length} 张`, (g.items || []).length ? 'ok' : 'muted'))
    }
    return null
  }

  const renderJobRows = () => (
    !clipHasJobs ? <Typography className="hint-text" sx={{ py: 0.75 }}>暂无视频任务；提交后的镜头排队 / 完成 / 失败都会显示在这里。</Typography> : (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, maxHeight: 300, overflow: 'auto' }}>
        {sbItems.map((it) => {
          const j = clipJobs?.[String(it.seg_no)]
          if (!j) return null
          const st = j.status || ''
          const running = st === 'queued' || st === 'running'
          const ok = st === 'succeeded'
          const failed = ['failed', 'expired', 'cancelled'].includes(st)
          return (
            <Box key={it.seg_no} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, px: 1, py: 0.6,
              border: '1px solid var(--line)', borderRadius: 1.5, bgcolor: 'var(--surface)' }}>
              <Box className="seg-badge" sx={{ height: 20, px: '6px', fontSize: 10.5 }}>镜 {it.seg_no}</Box>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontSize: 11.5, fontWeight: 600, lineHeight: 1.4,
                  color: failed ? 'error.main' : ok ? 'success.main' : running ? 'warning.main' : 'text.secondary' }}>
                  {CLIP_STATE_TEXT[st] || st || '—'}
                </Typography>
                {failed && j.error && (
                  <Typography title={j.error} sx={{ fontSize: 10, color: 'error.main',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{j.error}</Typography>
                )}
              </Box>
              {failed && (
                <Button size="small" variant="outlined" color="error" disabled={!!clipBusy}
                  onClick={() => handleClipStart(it.seg_no)}
                  sx={{ minWidth: 0, px: 0.9, py: 0, fontSize: 11, lineHeight: 1.7 }}>
                  {String(clipBusy) === String(it.seg_no) ? '提交中…' : '重试'}
                </Button>
              )}
              {ok && (
                <Button size="small" component="a" target="_blank" rel="noreferrer"
                  href={clipVideoUrl(String(j.file || '').split('/').pop())}
                  sx={{ minWidth: 0, px: 0.9, py: 0, fontSize: 11, lineHeight: 1.7 }}>查看</Button>
              )}
            </Box>
          )
        })}
      </Box>
    )
  )

  const costCard = () => (
    <Box className="ws-card">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <ReceiptLongIcon sx={{ color: 'var(--accent)', fontSize: 18 }} />
        <Typography className="ws-card-title" sx={{ flex: 1 }}>本会话消费</Typography>
        <Typography sx={{ fontSize: 17, fontWeight: 700, color: 'success.main', fontVariantNumeric: 'tabular-nums' }}>
          ¥{costShown.toFixed(2)}
        </Typography>
        <Button size="small" onClick={() => setShowUsage((v) => !v)} sx={{ minWidth: 0, px: 0.75, fontSize: 11.5 }}>
          {showUsage ? '收起' : '明细'}
        </Button>
      </Box>
      <Typography className="hint-text" sx={{ fontSize: 11, mt: 0.5 }}>
        输入 {usage.inputTokens.toLocaleString()} · 输出 {usage.outputTokens.toLocaleString()} token · 图片 {usage.images} 张
      </Typography>
      <Collapse in={showUsage}>
        <Box sx={{ mt: 1.25, pt: 1.25, borderTop: '1px solid var(--line)' }}>
          {usage.items?.length ? usage.items.map((it, i) => (
            <Box key={i} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.3 }}>
              <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', minWidth: 0 }}>
                {it.label || (it.type === 'chat' ? 'AI 调用' : '生图')}
                <Typography component="span" className="hint-text" sx={{ ml: 0.75, fontSize: 10.5 }}>
                  {it.type === 'chat' ? `${it.inputTokens}+${it.outputTokens} token` : `${it.count} 张`}
                </Typography>
              </Typography>
              <Typography sx={{ fontSize: 11.5, fontWeight: 600, color: 'success.main', flex: 'none' }}>¥{Number(it.cost || 0).toFixed(4)}</Typography>
            </Box>
          )) : <Typography className="hint-text">还没有消费记录，生成后这里会显示明细。</Typography>}
          <Typography className="hint-text" sx={{ mt: 0.75, fontSize: 10.5, lineHeight: 1.65 }}>
            按内置豆包价格表估算（输入 ¥6/百万、输出 ¥30/百万 token，生图 ¥0.8/张）；实际账单以火山方舟为准。
          </Typography>
        </Box>
      </Collapse>
    </Box>
  )

  return (
    <Box className="app-shell" sx={{ minHeight: '100vh' }}>
      {/* 顶栏：品牌 + 全局动作 */}
      <Box className="ws-header">
        <Container maxWidth="xl" sx={{ py: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 1, sm: 1.5 } }}>
              <Box sx={{ width: 36, height: 36, borderRadius: 2, display: 'grid', placeItems: 'center',
                background: 'linear-gradient(135deg,var(--accent),var(--accent-strong))', color: 'var(--surface)', fontSize: 18, fontWeight: 700 }}>影</Box>
              <Box>
                <Typography sx={{ fontSize: { xs: 15, sm: 17 }, fontWeight: 700, lineHeight: 1.3 }}>爆款视频拆解工具</Typography>
                <Typography sx={{ fontSize: 11, color: 'text.secondary', display: { xs: 'none', sm: 'block' } }}>
                  原片 → 拆解 → 参考图 → 分镜 → 成片，都在这一页
                </Typography>
              </Box>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Tooltip arrow title={runAllTip}>
                <span>
                  <Button size="small" variant="contained" startIcon={<AutoAwesomeIcon />}
                    className="btn-lift" disabled={!!runAllBlocked}
                    onClick={() => setConfirmRunAll(true)}
                    sx={{ whiteSpace: 'nowrap', px: 2, borderRadius: 2 }}>
                    一键生成全部
                  </Button>
                </span>
              </Tooltip>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, p: 0.5,
                border: '1px solid var(--line)', borderRadius: 3, bgcolor: 'var(--surface)' }}>
                <Tooltip title="加载演示数据">
                  <IconButton size="small" aria-label="加载演示数据" onClick={loadDemo}
                    sx={{ width: 30, height: 30, color: 'var(--muted)', '&:hover': { color: 'var(--accent)', bgcolor: 'var(--accent-soft)' } }}>
                    <ScienceIcon sx={{ fontSize: 17 }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title={cfg.apiKey ? `已配置：${cfg.model}` : '还没填 API Key'}>
                  <IconButton size="small" aria-label="剧本模型配置" onClick={() => openConfig('', 'text')}
                    sx={{ width: 30, height: 30, color: cfg.apiKey ? 'var(--accent)' : 'var(--muted)', '&:hover': { bgcolor: 'var(--accent-soft)' } }}>
                    <Box sx={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
                      <SettingsIcon sx={{ fontSize: 17 }} />
                      <StatusDot on={!!cfg.apiKey} />
                    </Box>
                  </IconButton>
                </Tooltip>
                <Tooltip title={
                  `出图：${cfg.imageModel}${imgSeparate ? '（独立平台）' : '（共用剧本的地址和 Key）'}\n` +
                  `视频：${videoModelOf(cfg.videoModel)?.label || cfg.videoModel}${vidSeparate ? '（独立平台）' : '（共用出图的地址和 Key）'}`
                }>
                  <IconButton size="small" aria-label="出图与视频模型配置" onClick={() => openConfig('', 'image')}
                    sx={{ width: 30, height: 30,
                      color: (imgSeparate && cfg.imageApiKey) || (vidSeparate && cfg.videoApiKey) ? 'var(--accent)' : 'var(--muted)',
                      '&:hover': { bgcolor: 'var(--accent-soft)' } }}>
                    <Box sx={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
                      <AutoAwesomeIcon sx={{ fontSize: 17 }} />
                      <StatusDot on={!!((imgSeparate && cfg.imageApiKey) || (vidSeparate && cfg.videoApiKey))} />
                    </Box>
                  </IconButton>
                </Tooltip>
                <Tooltip title="历史记录">
                  <IconButton size="small" aria-label="历史记录"
                    onClick={() => { setProjects(recordProject()); setShowProjects(true) }}
                    sx={{ width: 30, height: 30, color: 'var(--muted)', '&:hover': { color: 'var(--accent)', bgcolor: 'var(--accent-soft)' } }}>
                    <HistoryIcon sx={{ fontSize: 17 }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title="新建项目">
                  <IconButton size="small" aria-label="新建项目" onClick={() => setConfirmNewProject(true)}
                    sx={{ width: 30, height: 30, color: 'var(--muted)', '&:hover': { color: 'var(--accent)', bgcolor: 'var(--accent-soft)' } }}>
                    <AddIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Tooltip>
                <Tooltip title={mode === 'light' ? '切换到深色主题' : '切换到浅色主题'}>
                  <IconButton size="small"
                    aria-label={mode === 'light' ? '切换到深色主题' : '切换到浅色主题'}
                    onClick={toggleMode}
                    sx={{ width: 30, height: 30, color: 'var(--accent)', '&:hover': { bgcolor: 'var(--accent-soft)' } }}>
                    {mode === 'light' ? <DarkModeIcon sx={{ fontSize: 17 }} /> : <LightModeIcon sx={{ fontSize: 17 }} />}
                  </IconButton>
                </Tooltip>
              </Box>
            </Box>
          </Box>
        </Container>
      </Box>

      <Container maxWidth="xl" className="ws-body">
        <Box className="ws-grid">
          {/* 左导航：流程目录 + 每节待办数 */}
          <Box component="aside" className="ws-nav" aria-label="流程导航">
            <Typography className="ws-nav-title">流程</Typography>
            <Box className="ws-nav-list">
              {NAV_ITEMS.map((item, i) => {
                const info = secInfo[item.id] || {}
                const locked = item.needsResult && !result
                const on = focusSec === item.id
                return (
                  <React.Fragment key={item.id}>
                    {item.util && <Box className="ws-nav-sep" />}
                    <Box component="button" type="button"
                      disabled={locked || runAllBusy}
                      onClick={() => goSection(item.id)}
                      title={item.desc}
                      className={`ws-nav-item${on ? ' is-active' : ''}${info.done ? ' is-done' : ''}${locked ? ' is-locked' : ''}`}>
                      <Box component="span" className="ws-nav-idx">{item.num}</Box>
                      <Box component="span" className="ws-nav-label">{item.label}</Box>
                      <Box component="span" className="ws-nav-state">
                        {locked ? '未解锁' : info.done ? <CheckCircleIcon sx={{ fontSize: 14 }} /> : (info.badge || '')}
                      </Box>
                    </Box>
                  </React.Fragment>
                )
              })}
            </Box>
            <Typography className="ws-nav-foot">
              不用按顺序来：把左边当目录，点哪块就滚到哪块；每块底部也有「下一节」。
            </Typography>
          </Box>

          {/* 中栏：一屏流水线 */}
          <Box component="main" sx={{ minWidth: 0 }}>
            {busy && (
              <Box className="fade-in busy-strip ws-busy" sx={{ display: 'flex', alignItems: 'center', gap: 1.25,
                px: 2, py: 1.1, bgcolor: 'var(--surface)', border: '1px solid var(--accent-line)', borderRadius: 2 }}>
                <span className="form-spinner" />
                <Typography sx={{ fontSize: 12.5, color: 'var(--accent)' }}>
                  {busyNote || (busyKind === 'all'
                    ? `一键全流程：${(flowLog[flowLog.length - 1]?.text) || BUSY_LABEL.all}`
                    : BUSY_LABEL[busyKind])}
                </Typography>
              </Box>
            )}

            {/* 窄屏没有右侧检查器：消费卡片放在中栏顶部 */}
            <Box className="ws-cost-mobile">{costCard()}</Box>

            <SectionCard id="source" nextLabel={result ? '拆解结果' : ''} onNext={() => goSection('result')}>
              <UploadSection videos={videos} setVideos={setVideos} selected={selected}
                setSelected={setSelected} onUploaded={handleUploaded} busy={busy} />
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.2, my: 2.25 }}>
                <Box sx={{ flex: 1, height: '1px', bgcolor: 'var(--surface-alt)' }} />
                <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                  视频就绪后，接着接入 AI 拆解
                </Typography>
                <Box sx={{ flex: 1, height: '1px', bgcolor: 'var(--surface-alt)' }} />
              </Box>
              <DecomposeSection videos={videos} selected={selected} setSelected={setSelected}
                cfg={cfg} setCfg={setCfg} onDecompose={handleDecompose} busy={busy} msg={msg} kind={kind}
                apiConfigured={!!cfg.apiKey.trim()}
                onOpenConfig={() => openConfig()} />
            </SectionCard>

            {!result ? (
              <Box className="panel" sx={{ p: 2.5, mb: 2.25 }}>
                <Typography sx={{ fontSize: 14, fontWeight: 600, mb: 0.5 }}>拆解完成后，下面这些环节会出现在同一页</Typography>
                <Typography className="hint-text" sx={{ mb: 1.75 }}>不用翻页：每完成一步，下面的卡片会亮起来，直接往下做就行。</Typography>
                <Box className="ws-roadmap-grid">
                  {PIPE_ITEMS.filter((x) => x.needsResult).map((x) => (
                    <Box key={x.id} className="ws-roadmap-item">
                      <Box className="ws-nav-idx" sx={{ mt: '1px' }}>{x.num}</Box>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>{x.label}</Typography>
                        <Typography sx={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.6, mt: 0.25 }}>{x.desc}</Typography>
                      </Box>
                    </Box>
                  ))}
                </Box>
              </Box>
            ) : (
              <>
                <SectionCard id="result" nextLabel="人物设定图" onNext={() => goSection('char')}>
                  <ResultSection result={result} text={resultText} tab={tab} setTab={setTab}
                    onCopyJson={() => copy(JSON.stringify(result || {}, null, 2))}
                    onCopyText={() => copy(resultText)} onDownload={downloadText} meta={resultMeta}
                    onSaveCharacter={handleSaveCharacter} />
                </SectionCard>

                <SectionCard id="char" nextLabel="场景参考图" onNext={() => goSection('scene')}>
                  <CharacterViews characters={characters} charId={charId} setCharId={setCharId}
                    onGenOne={handleCharViews} onGenAll={handleGenAllChars}
                    busy={busy} busyId={charBusyId} state={charState} generated={charViews}
                    extras={charExtras} onExtraChange={setCharExtraLocal}
                    onExtraCommit={commitCharExtra} onExtraAll={applyExtraToAll}
                    onReplace={replaceCharImage} />
                </SectionCard>

                <SectionCard id="scene" nextLabel="道具参考图" onNext={() => goSection('prop')}>
                  <AssetBlock kind="scenes" onGenViews={handleScenes} busy={busy} state={sceneState}
                    items={result?.scenes} meta={assetMeta.scenes}
                    frames={frames} frameOf={sceneFrames}
                    onPickFrame={(id, path) => setSceneFrames((m) => ({ ...m, [id]: path }))}
                    onDropRef={(id, path) => handleAssign('scenes', id, path)}
                    onClearRef={(id) => handleClearAssign('scenes', id)}
                    onUploadTo={(id, f) => handleUploadToSlot('scenes', id, f)}
                    ratio={assetRatio.scenes} onRatio={(v) => setAssetRatio((m) => ({ ...m, scenes: v }))} />
                </SectionCard>

                <SectionCard id="prop" nextLabel="分镜提示词" onNext={() => goSection('storyboard')}>
                  <AssetBlock kind="props" onGenViews={handleProps} busy={busy} state={propState}
                    items={result?.props} meta={assetMeta.props}
                    onDropRef={(id, path) => handleAssign('props', id, path)}
                    onClearRef={(id) => handleClearAssign('props', id)}
                    onUploadTo={(id, f) => handleUploadToSlot('props', id, f)}
                    onDelete={handleDeleteProp}
                    ratio={assetRatio.props} onRatio={(v) => setAssetRatio((m) => ({ ...m, props: v }))} />
                </SectionCard>

                <SectionCard id="storyboard" nextLabel="视频成片" onNext={() => goSection('video')}>
                  <StoryboardSection
                    items={sbItems} style={sbStyle} setStyle={setSbStyle}
                    rule={sbRule} setRule={setSbRule}
                    busy={sbBusy} busyId={sbBusyId}
                    meta={sbMeta}
                    onChangeItem={changeSbItem} onGenAll={() => handleGenSb(0)} onGenOne={handleGenSb}
                    onSave={handleSbSave} onCopy={copy}
                    msg={sbState.msg} kind={sbState.kind} />
                </SectionCard>

                <SectionCard id="video">
                  <VideoSection
                    items={sbItems} jobs={clipJobs} opt={videoOpt} setOpt={setVideoOpt}
                    onStart={handleClipStart} onStartAll={handleClipAll} onRedo={handleClipRedo}
                    busy={clipBusy} pending={clipPending}
                    refImages={refImages} shotRefs={shotRefs}
                    onPickRefs={handlePickRefs}
                    onAutoPick={handleAutoPick}
                    onAutoPickAll={handleAutoPickAll}
                    msg={videoState.msg} kind={videoState.kind}
                    ready={!!cfg.apiKey.trim()}
                    videoModel={cfg.videoModel.trim()}
                    videoPrompts={videoPrompts}
                    onPromptChange={changeVideoPrompt}
                    refsManual={refsManual}
                    videoUrlOf={(file) => clipVideoUrl(String(file).split('/').pop())} />
                </SectionCard>

                <SectionCard id="library">
                  <AssetLibrary groups={assetLib.groups} busy={busy} onDelete={handleDeleteAsset} />
                  <Box sx={{ mt: 2 }}>
                    <LocalGallery images={localRefs} busy={galBusy}
                      onUpload={handleGalleryUpload} onDelete={handleGalleryDelete}
                      hint="上传到这里只是存着；要替换场景 / 道具，直接点对应槽位上的「换图」按钮即可" />
                  </Box>
                </SectionCard>
              </>
            )}

            <Box sx={{ height: 24 }} />
          </Box>

          {/* 右检查器：跟着左侧目录 / 滚动走，显示本环节明细、作业与消费 */}
          <Box component="aside" className="ws-inspect" aria-label="检查器">
            <Box className="ws-card">
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                <Typography className="ws-card-title">检查器</Typography>
                <Typography sx={{ fontSize: 10.5, color: 'var(--muted)' }}>随所在区块切换</Typography>
              </Box>
              <Typography sx={{ fontSize: 14, fontWeight: 500, mt: 0.75 }}>
                {focusedItem.num !== '库' ? `${focusedItem.num} · ` : ''}{focusedItem.label}
              </Typography>
              <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7, mt: 0.5 }}>{focusedItem.desc}</Typography>
              <Box sx={{ mt: 1 }}>
                <Chip size="small" variant="outlined"
                  color={focusedInfo.done ? 'success' : 'default'}
                  label={focusedInfo.done ? '本环节已就绪' : `待办：${focusedInfo.badge || '—'}`}
                  sx={{ height: 22, fontSize: 11 }} />
              </Box>
            </Box>

            <Box className="ws-card">
              <Typography className="ws-card-title">
                {focusSec === 'video' ? '镜头进度' : focusSec === 'library' ? '资产分组' : '本环节明细'}
              </Typography>
              <Box sx={{ mt: 0.75 }}>{renderFocusDetail()}</Box>
              {focusedNext && (focusedNext.id !== 'result' || result) && (
                <Button fullWidth size="small" variant="outlined" endIcon={<ArrowDownwardIcon sx={{ fontSize: 15 }} />}
                  onClick={() => goSection(focusedNext.id)} sx={{ mt: 1.25 }}>
                  下一节：{focusedNext.label}
                </Button>
              )}
            </Box>

            <Box className="ws-card">
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography className="ws-card-title" sx={{ flex: 1 }}>后台作业</Typography>
                {clipHasJobs && (
                  <Button size="small" onClick={() => goSection('video')} sx={{ minWidth: 0, px: 0.75, fontSize: 11.5 }}>去成片区</Button>
                )}
              </Box>
              <Box sx={{ mt: 0.75 }}>{renderJobRows()}</Box>
            </Box>

            {flowLog.length > 0 && (
              <Box className="ws-card">
                <Typography className="ws-card-title">全流程日志</Typography>
                <Box sx={{ mt: 0.75, maxHeight: 170, overflow: 'auto' }}>
                  {flowLog.map((l, i) => (
                    <Typography key={i} sx={{ fontSize: 11.5, py: 0.1, lineHeight: 1.6,
                      color: l.text.startsWith('✓') ? 'success.main' : l.text.startsWith('✗') ? 'error.main' : 'text.secondary' }}>
                      {l.text}
                    </Typography>
                  ))}
                </Box>
              </Box>
            )}

            {costCard()}
          </Box>
        </Box>
      </Container>

      {/* 窄屏作业浮钮（宽屏由右侧检查器显示） */}
      {clipHasJobs && (
        <span ref={jobBtnRef} className="ws-jobdock">
          <Button size="small" variant="contained"
            color={clipFailN ? 'error' : clipRunningN ? 'warning' : 'success'}
            startIcon={<TaskAltIcon sx={{ fontSize: 15 }} />}
            onClick={() => setShowJobs(true)}
            sx={{ minWidth: 0, px: 1.25, fontSize: 11.5, borderRadius: 2, boxShadow: 'var(--shadow-md)' }}>
            作业{clipRunningN ? ` · 生成中 ${clipRunningN}` : clipFailN ? ` · ${clipFailN} 失败` : ` · 已出片 ${clipDoneN}`}
          </Button>
        </span>
      )}

      {/* 窄屏作业弹层 */}
      <Popover open={showJobs} anchorEl={jobBtnRef.current} onClose={() => setShowJobs(false)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        PaperProps={{ sx: { width: 360, maxWidth: 'calc(100vw - 24px)', p: 1.5, borderRadius: 2.5 } }}>
        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
            <Typography sx={{ fontSize: 13, fontWeight: 700 }}>后台视频作业</Typography>
            <Typography sx={{ fontSize: 11, color: 'var(--muted)' }}>关掉页面也不会丢</Typography>
            <Box sx={{ flex: 1 }} />
            <Button size="small" onClick={() => { setShowJobs(false); goSection('video') }} sx={{ minWidth: 0 }}>去成片区</Button>
          </Box>
          {renderJobRows()}
        </Box>
      </Popover>

      {/* 剧本模型弹框 */}
      <Dialog open={showConfig === 'text'} onClose={closeConfig} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1.2, pb: 1 }}>
          <Box sx={{ width: 34, height: 34, borderRadius: 2, display: 'grid', placeItems: 'center',
            bgcolor: 'var(--accent-soft)', color: 'var(--accent)' }}>
            <SettingsIcon sx={{ fontSize: 19 }} />
          </Box>
          <Box>
            <Typography sx={{ fontSize: 16, fontWeight: 700 }}>剧本模型</Typography>
            <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>看懂视频、还原镜头</Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.75, pt: 0.5 }}>
            <Typography className="hint-text" sx={{ fontSize: 12 }}>
              默认已填好豆包（火山方舟）。用「接入点 ID」的话，把中间那栏换成 ID 就行，其他不用动。
            </Typography>
            <TextField size="small" label="API 地址" fullWidth value={cfg.baseUrl}
              onChange={(e) => setCfg((c) => ({ ...c, baseUrl: e.target.value }))} />
            <TextField size="small" label="模型名 / 接入点 ID" fullWidth value={cfg.model}
              onChange={(e) => setCfg((c) => ({ ...c, model: e.target.value }))}
              helperText="要能看画面的模型" />
            <TextField size="small" label="API Key" type="password" fullWidth value={cfg.apiKey}
              onChange={(e) => { setCfg((c) => ({ ...c, apiKey: e.target.value })); if (keyError) setKeyError('') }}
              placeholder="sk-..." error={!!keyError} helperText={keyError || ' '} />
            {renderRememberBox()}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Typography sx={{ flex: 1, fontSize: 11, color: 'var(--muted)' }}>只影响写剧本</Typography>
          <Button onClick={closeConfig} color="inherit">取消</Button>
          <Button onClick={saveTextConfig} variant="contained" sx={{ minWidth: 88 }}>完成</Button>
        </DialogActions>
      </Dialog>

      {/* 出图模型弹框 */}
      <Dialog open={showConfig === 'image'} onClose={closeConfig} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1.2, pb: 1 }}>
          <Box sx={{ width: 34, height: 34, borderRadius: 2, display: 'grid', placeItems: 'center',
            bgcolor: 'var(--warning-soft)', color: 'var(--warning-text)' }}>
            <AutoAwesomeIcon sx={{ fontSize: 19 }} />
          </Box>
          <Box>
            <Typography sx={{ fontSize: 16, fontWeight: 700 }}>出图 / 视频模型</Typography>
            <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>画人物设定图、场景、道具，以及「视频成片」里的视频</Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.75, pt: 0.5 }}>
            <Typography className="hint-text" sx={{ fontSize: 12 }}>
              默认跟剧本模型用同一个账号（地址和 Key 都沿用）。如果画图想用别家，勾选下面那一项单独填。
            </Typography>
            <TextField size="small" label="图片模型名" fullWidth value={cfg.imageModel}
              onChange={(e) => { setCfg((c) => ({ ...c, imageModel: e.target.value })); if (imgError) setImgError('') }}
              error={!!imgError} helperText={imgError || '默认已填豆包 Seedream'} />
            <Box sx={{ borderTop: '1px dashed var(--line)' }} />
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography sx={{ fontSize: 12.5, color: 'text.secondary', flex: 'none' }}>
                  视频模型（成片用）
                </Typography>
                <Tooltip title="都是方舟协议。切档位只改模型名，地址和 Key 不变。">
                  <Typography sx={{ fontSize: 11, color: 'var(--muted)', cursor: 'help' }}>?</Typography>
                </Tooltip>
              </Box>
              <Select size="small" fullWidth value={vidCustom ? '__custom' : cfg.videoModel}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === '__custom') { setVidCustom(true); return }
                  setVidCustom(false)
                  setCfg((c) => ({ ...c, videoModel: v }))
                }}
                sx={{ fontSize: 13, bgcolor: 'var(--surface)' }}>
                {VIDEO_MODELS.map((m) => (
                  <MenuItem key={m.key} value={m.key} sx={{ fontSize: 13, display: 'block', py: 0.75 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                      <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{m.label}</Typography>
                      {m.tag && (
                        <Box sx={{ fontSize: 10, px: 0.6, py: 0.1, borderRadius: 0.75,
                          bgcolor: m.tag === '默认' ? 'var(--accent-soft)' : 'var(--surface-alt)',
                          color: m.tag === '默认' ? '#2563eb' : 'var(--muted)' }}>{m.tag}</Box>
                      )}
                    </Box>
                    <Typography sx={{ fontSize: 11, color: 'var(--muted)', mt: 0.25 }}>{m.note}</Typography>
                  </MenuItem>
                ))}
                <MenuItem value="__custom" sx={{ fontSize: 13 }}>自定义模型名 / 接入点 ID</MenuItem>
              </Select>
              {vidCustom ? (
                <TextField size="small" fullWidth value={cfg.videoModel} autoFocus
                  onChange={(e) => setCfg((c) => ({ ...c, videoModel: e.target.value }))}
                  placeholder="例如 doubao-seedance-2-5-260628 或 ep-xxxx"
                  helperText="填方舟这边的模型 ID 或接入点 ID，协议不变" />
              ) : (
                <Typography sx={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  {videoModelOf(cfg.videoModel)
                    ? `${videoModelOf(cfg.videoModel).note}；时长与清晰度会在「视频成片」按这个模型收紧`
                    : '当前是自定义模型，能力未知，「视频成片」不会自动收紧参数'}
                </Typography>
              )}
            </Box>
            <Box sx={{ borderTop: '1px dashed var(--line)' }} />
            <Box sx={{ border: '1px dashed', borderColor: vidSeparate ? 'var(--accent-line)' : 'var(--line)',
              bgcolor: vidSeparate ? 'var(--surface-soft)' : 'transparent', borderRadius: 2, p: 1.5 }}>
              <FormControlLabel
                control={<Checkbox size="small" checked={vidSeparate}
                  onChange={(e) => {
                    const on = e.target.checked
                    setVidSeparate(on)
                    if (!on) {
                      setCfg((c) => ({ ...c, videoBaseUrl: '', videoApiKey: '' }))
                      storedVidKey.clear()
                    }
                  }} />}
                label={<Typography sx={{ fontSize: 12.5, fontWeight: 600 }}>视频用独立平台</Typography>}
                sx={{ ml: 0, my: -0.5 }}
              />
              {vidSeparate ? (
                <Box className="fade-in" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1.25 }}>
                  <TextField size="small" label="视频的 API 地址（可不填）" fullWidth value={cfg.videoBaseUrl}
                    onChange={(e) => setCfg((c) => ({ ...c, videoBaseUrl: e.target.value }))}
                    placeholder="https://ark.cn-beijing.volces.com/api/v3"
                    helperText={<span>留空就用出图的地址：{cfg.imageBaseUrl || cfg.baseUrl || '还没填'}</span>} />
                  <TextField size="small" label="视频的 API Key" type="password" fullWidth value={cfg.videoApiKey}
                    onChange={(e) => setCfg((c) => ({ ...c, videoApiKey: e.target.value }))}
                    placeholder="留空则仍用出图那个 Key" />
                </Box>
              ) : (
                <Typography sx={{ fontSize: 12, color: 'var(--muted)', mt: 0.75, ml: 0.2, wordBreak: 'break-all' }}>
                  现在用的是：{cfg.imageBaseUrl || cfg.baseUrl} 的账号
                </Typography>
              )}
              <Typography sx={{ fontSize: 11.5, color: 'var(--muted)', mt: 1.25, lineHeight: 1.7 }}>
                Seedance 和 Seedream 在同一个方舟平台时不用勾，共用一个 Key 就行。
                要换到别的视频平台（地址或账号不同）再勾上，填那边的地址和 Key。
              </Typography>
            </Box>
            <Box sx={{ borderTop: '1px dashed var(--line)' }} />
            <Box sx={{ border: '1px dashed', borderColor: imgSeparate ? 'var(--warning-line)' : 'var(--line)',
              bgcolor: imgSeparate ? 'var(--surface-soft)' : 'transparent', borderRadius: 2, p: 1.5 }}>
              <FormControlLabel
                control={<Checkbox size="small" checked={imgSeparate}
                  onChange={(e) => {
                    const on = e.target.checked
                    setImgSeparate(on)
                    if (!on) {
                      setCfg((c) => ({ ...c, imageBaseUrl: '', imageApiKey: '' }))
                      storedImgKey.clear()
                    }
                  }} />}
                label={<Typography sx={{ fontSize: 12.5, fontWeight: 600 }}>用另一个平台画图</Typography>}
                sx={{ ml: 0, my: -0.5 }}
              />
              {imgSeparate ? (
                <Box className="fade-in" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1.25 }}>
                  <TextField size="small" label="出图的 API 地址（可不填）" fullWidth value={cfg.imageBaseUrl}
                    onChange={(e) => setCfg((c) => ({ ...c, imageBaseUrl: e.target.value }))}
                    placeholder={cfg.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3'}
                    helperText={<span>留空就用剧本的地址：{cfg.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3'}</span>} />
                  <TextField size="small" label="出图的 API Key" type="password" fullWidth value={cfg.imageApiKey}
                    onChange={(e) => { setCfg((c) => ({ ...c, imageApiKey: e.target.value })); if (imgError) setImgError('') }}
                    placeholder="留空则仍用剧本那个 Key" />
                </Box>
              ) : (
                <Typography sx={{ fontSize: 12, color: 'var(--muted)', mt: 0.75, ml: 0.2, wordBreak: 'break-all' }}>
                  现在用的是：{cfg.baseUrl} 的账号
                </Typography>
              )}
              <Typography sx={{ fontSize: 11.5, color: 'var(--warning-text)', mt: 1.25, lineHeight: 1.7 }}>
                豆包的文字和画图是同一家平台，地址都是 https://ark.cn-beijing.volces.com/api/v3，Key 也通用。
                所以只要还用豆包，这一项不用勾，直接取消勾选即可。
              </Typography>
            </Box>
            {renderRememberBox()}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Typography sx={{ flex: 1, fontSize: 11, color: 'var(--muted)' }}>影响出图与视频生成</Typography>
          <Button onClick={closeConfig} color="inherit">取消</Button>
          <Button onClick={saveImageConfig} variant="contained" sx={{ minWidth: 88,
            bgcolor: '#d97706', '&:hover': { bgcolor: '#b45309' } }}>完成</Button>
        </DialogActions>
      </Dialog>

      {/* 一键全流程确认：这个动作会连续出很多张图，先让人看清再点 */}
      <Dialog open={confirmRunAll} onClose={() => setConfirmRunAll(false)} maxWidth="xs" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>确定一次跑完整个流程？</Typography>
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.9 }}>
            会按顺序自动执行，中途不用你管：
          </Typography>
          <Box component="ol" sx={{ m: 0, mt: 0.5, pl: 2.4, fontSize: 12.5, color: 'var(--ink)', lineHeight: 1.95 }}>
            <li>拆解 <b>{selected || '已选的视频'}</b>，得到剧本与人物、场景、道具清单</li>
            <li>给每个角色各出一张 16:9 设定图</li>
            <li>生成全部场景参考图（{assetRatio.scenes}）</li>
            <li>生成全部道具参考图（{assetRatio.props}）</li>
            <li>逐镜生成分镜提示词（视频生成留给你手动决定，避免一次跑太多）</li>
          </Box>
          <Box sx={{ mt: 1.5, p: 1.2, bgcolor: 'var(--warning-soft)', border: '1px solid var(--warning-line)', borderRadius: 1.5, fontSize: 11.5, color: 'var(--warning-text)', lineHeight: 1.7 }}>
            会消耗生图额度，张数 = 角色数 + 场景数 + 道具数，另外加一次文本调用出分镜提示词。跑的过程中可以随时关掉页面，已出的结果会留在会话里。
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setConfirmRunAll(false)} color="inherit">再想想</Button>
          <Button variant="contained" onClick={() => { setConfirmRunAll(false); handleRunAll() }} sx={{ minWidth: 96 }}>
            开始生成
          </Button>
        </DialogActions>
      </Dialog>

      {/* 新建项目确认 */}
      <Dialog open={confirmNewProject} onClose={() => setConfirmNewProject(false)} maxWidth="xs" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>开始一个全新项目？</Typography>
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.9 }}>
            新建后回到空白工作台，当前项目的进度（上传的视频、拆解结果、生成的图与视频）会留在旧项目里，不再显示在这里。
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setConfirmNewProject(false)} color="inherit">取消</Button>
          <Button variant="contained" color="warning" onClick={() => { setConfirmNewProject(false); doNewProject() }} sx={{ minWidth: 96 }}>
            新建项目
          </Button>
        </DialogActions>
      </Dialog>

      {/* 历史项目 */}
      <Dialog open={showProjects} onClose={() => setShowProjects(false)} maxWidth="sm" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>历史项目</Typography>
          <Typography sx={{ fontSize: 11, color: 'text.secondary', mt: 0.3 }}>
            每个项目的进度都存在本机浏览器里，点一下即可切回
          </Typography>
        </DialogTitle>
        <DialogContent dividers sx={{ p: 0 }}>
          {!projects.length ? (
            <Typography className="hint-text" sx={{ p: 2 }}>还没有历史项目</Typography>
          ) : (
            <Box sx={{ display: 'flex', flexDirection: 'column' }}>
              {projects.map((p) => {
                const cur = p.sid === localStorage.getItem('vd_sid')
                const editing = editingSid === p.sid
                return (
                  <Box key={p.sid}
                    onClick={editing ? undefined : () => { setShowProjects(false); switchToProject(p.sid) }}
                    sx={{
                      display: 'flex', alignItems: 'center', gap: 1.25, px: 2, py: 1.25,
                      cursor: editing ? 'default' : 'pointer',
                      borderBottom: '1px solid var(--line)', bgcolor: cur ? 'var(--accent-soft)' : 'transparent',
                      '&:hover': { bgcolor: 'var(--surface-soft)' },
                    }}>
                    <HistoryIcon sx={{ fontSize: 18, color: cur ? 'var(--accent)' : 'var(--muted)' }} />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      {editing ? (
                        <TextField autoFocus size="small" fullWidth value={editName}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditName(e.target.value)}
                          onBlur={saveRename}
                          onKeyDown={(e) => { if (e.key === 'Enter') saveRename(); if (e.key === 'Escape') setEditingSid('') }}
                          inputProps={{ style: { fontSize: 13, padding: '4px 8px' } }} />
                      ) : (
                        <Typography sx={{ fontSize: 13, fontWeight: cur ? 600 : 400, color: cur ? 'var(--accent)' : 'var(--ink)' }}>
                          {p.name || '未命名项目'}
                        </Typography>
                      )}
                      <Typography sx={{ fontSize: 11, color: 'var(--muted)' }}>
                        {fmtTime(p.at)} · {String(p.sid || '').slice(0, 8)}
                      </Typography>
                    </Box>
                    {!editing && (
                      <>
                        <Tooltip title="重命名">
                          <IconButton size="small" sx={{ p: 0.25, color: 'var(--muted)', '&:hover': { color: 'var(--accent)' } }}
                            onClick={(e) => { e.stopPropagation(); setEditingSid(p.sid); setEditName(p.name || '') }}>
                            <EditIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="删除项目">
                          <IconButton size="small" sx={{ p: 0.25, color: 'var(--muted)', '&:hover': { color: 'error.main' } }}
                            onClick={(e) => { e.stopPropagation(); setDelProject({ sid: p.sid, name: p.name || '未命名项目' }) }}>
                            <DeleteOutlineIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                      </>
                    )}
                    {cur && <Chip size="small" label="当前" color="primary" variant="outlined" sx={{ height: 20, fontSize: 11 }} />}
                  </Box>
                )
              })}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setShowProjects(false)}>关闭</Button>
        </DialogActions>
      </Dialog>

      {/* 删除历史项目确认 */}
      <Dialog open={!!delProject} onClose={() => setDelProject(null)} maxWidth="xs" fullWidth
        PaperProps={{ className: 'zoom-in', sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ pb: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 700 }}>删除这个项目？</Typography>
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.9 }}>
            项目「<b>{delProject?.name}</b>」会从本机历史列表里移除。
            {delProject?.sid === localStorage.getItem('vd_sid')
              ? '这是当前项目，删除后会回到全新的空白工作台。'
              : '服务器上的数据不会被删除，只是不再出现在列表里。'}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setDelProject(null)} color="inherit">取消</Button>
          <Button variant="contained" color="error" onClick={() => handleDeleteProject(delProject?.sid)} sx={{ minWidth: 88 }}>
            删除
          </Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={!!toast.text} autoHideDuration={2600} onClose={() => setToast({ text: '', severity: 'success' })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert onClose={() => setToast({ text: '', severity: 'success' })} severity={toast.severity} variant="filled" sx={{ width: '100%' }}>
          {toast.text}
        </Alert>
      </Snackbar>
    </Box>
  )
}
