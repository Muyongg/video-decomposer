import express from 'express'
import cookieParser from 'cookie-parser'
import ffmpegStatic from 'ffmpeg-static'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(__dirname, 'public')
const DATA_DIR = path.join(__dirname, 'storage')
const PORT = Number(process.env.PORT) || 3000

fs.mkdirSync(DATA_DIR, { recursive: true })
fs.mkdirSync(PUBLIC_DIR, { recursive: true })

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '24mb' }))
app.use(cookieParser())

// ---------- 会话隔离 ----------
// 优先用前端每个标签页生成的独立 ID（query/header），没有再用 cookie 兜底
function sessionDir(req, res) {
  const candidate = String(req.query?.sid || req.headers['x-session-id'] || req.cookies?.vd_sid || '')
  let sid = /^[a-f0-9]{32}$/.test(candidate) ? candidate : ''
  if (!sid) {
    sid = crypto.randomBytes(16).toString('hex')
    res.cookie('vd_sid', sid, { httpOnly: true, sameSite: 'lax', maxAge: 2592000000 })
  }
  const dir = path.join(DATA_DIR, sid)
  fs.mkdirSync(dir, { recursive: true })
  return { sid, dir }
}

// 只允许访问会话目录内的文件，防止路径穿越
function safePath(dir, name) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('文件名无效')
  const clean = path.normalize(name).replace(/^(\.\.[/\\])+/, '')
  const target = path.resolve(dir, clean)
  if (!target.startsWith(path.resolve(dir) + path.sep) && target !== path.resolve(dir)) {
    throw new Error('禁止访问此路径')
  }
  return target
}

// 文件名安全化：保留中文与字母数字，只把路径分隔符等非法字符换掉
function safeFileId(id, fallback = 'item') {
  const s = String(id ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim().slice(0, 60)
  return s || fallback
}

const wrap = (fn) => (req, res) => Promise.resolve()
  .then(() => fn(req, res))
  .catch((e) => {
    if (res.headersSent) return
    res.status(200).json({ ok: false, error: e?.message || String(e) })
  })

// 兜底错误处理：任何漏网的异常都返回简洁 JSON，不暴露堆栈和代码路径
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  res.status(200).json({ ok: false, error: err?.message || '服务内部错误' })
})

// ---------- 工具函数 ----------
async function runFfmpeg(args) {
  if (!ffmpegStatic) throw new Error('ffmpeg 未安装，请执行 npm install')
  try {
    const { stderr } = await execFileAsync(ffmpegStatic, ['-hide_banner', ...args], {
      maxBuffer: 32 * 1024 * 1024,
      timeout: 10 * 60 * 1000,
    })
    return stderr || ''
  } catch (e) {
    // ffmpeg 对 -i 探测会返回非 0，但 stderr 里有信息
    return e.stderr || ''
  }
}

async function videoDuration(file) {
  const info = await runFfmpeg(['-i', file])
  const m = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!m) throw new Error('无法读取视频时长，请确认文件是有效视频')
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

async function extractFrames(videoPath, outDir, count) {
  // 每次重抽都先清空：否则上次抽得多（比如 48 帧）时，这次只要 32 帧也会把旧帧一起算进去
  try { fs.rmSync(outDir, { recursive: true, force: true }) } catch { /* ignore */ }
  fs.mkdirSync(outDir, { recursive: true })
  // 10 分钟级别的视频要看清过程，8 帧远远不够；上限放到 48（分批送模型，见 FRAME_BATCH）
  const n = Math.max(1, Math.min(48, Number(count) || 8))
  const duration = await videoDuration(videoPath)
  const fps = (n / duration).toFixed(5)
  await runFfmpeg([
    '-y', '-i', videoPath,
    '-vf', `fps=${fps},scale=768:-2`,
    '-frames:v', String(n), '-q:v', '5',
    path.join(outDir, 'frame-%03d.jpg'),
  ])
  const files = fs.readdirSync(outDir).filter((f) => /^frame-\d+\.jpg$/.test(f)).sort()
  if (!files.length) throw new Error('抽帧失败，未生成任何画面帧')
  return files.map((f) => fs.readFileSync(path.join(outDir, f)).toString('base64'))
}

// 本次会话已抽取的视频关键帧（按视频分组），供场景参考图还原原片画面
function listFrames(dir) {
  const base = path.join(dir, 'frames')
  if (!fs.existsSync(base)) return []
  const out = []
  for (const v of fs.readdirSync(base).sort()) {
    const vd = path.join(base, v)
    let st
    try { st = fs.statSync(vd) } catch { continue }
    if (!st.isDirectory()) continue
    const files = fs.readdirSync(vd).filter((f) => /^frame-\d+\.(jpe?g|png)$/i.test(f)).sort()
    files.forEach((f, i) => {
      const n = Number((f.match(/frame-(\d+)/) || [])[1]) || i + 1
      out.push({ path: `frames/${v}/${f}`, video: v, index: n })
    })
  }
  return out
}

// 只认 frames/<视频>/frame-N.jpg 这种路径，返回绝对路径（不存在返回空）
function frameAbs(dir, rel) {
  const s = String(rel || '')
  if (!/^frames\/[^/]+\/frame-\d+\.(jpe?g|png)$/i.test(s)) return ''
  const abs = safePath(dir, s)
  return fs.existsSync(abs) ? abs : ''
}

const FRAME_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' }
const asDataUri = (abs) => `data:${FRAME_MIME[path.extname(abs).toLowerCase()] || 'image/jpeg'};base64,${fs.readFileSync(abs).toString('base64')}`

const SYSTEM_PROMPT = `你是一名专业视频内容分析师。我会提供一组按时间顺序排列的视频关键帧（图片）。请仅依据画面中可见的信息，对视频做完整拆解，不要编造画面里看不到的内容。

严格返回 JSON（不要用代码块包裹，不要任何解释文字），结构如下：
{
  "text_report": "完整文字剧本：按时间顺序描述剧情、场景、人物动作与台词",
  "storyboard": [{"seg_no":1,"time_range":"00:00-00:03","plot":"剧情要点","shot":"景别与画面","dialogue":"台词"}],
  "characters": [{"char_id":"C01","name":"角色名或外观代称","appearance":"外貌","clothing":"服装","personality":"气质"}],
  "scenes": [{"scene_id":"S01","description":"场景描述","environment":"室内外与光线","frame":2}],
  "props": [{"prop_id":"P01","name":"道具名","description":"外观与用途"}],
  "dialogue_full": "按顺序列出所有台词，每行：角色名：台词",
  "plot_full": "完整剧情梗概，200 字以内"
}
要求：只输出 JSON；字段齐全；数组可为空但键必须存在；char_id/scene_id/prop_id 用 C01/S01/P01 递增编号。
scenes[].frame 填「最能代表这个场景的关键帧序号」（按我给出的图片顺序，从 1 开始）；同一场景出现多帧填最清晰的那一帧；无法判断填 0。`

function parseModelJson(raw) {
  let text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const s = text.indexOf('{'), e = text.lastIndexOf('}')
  if (s < 0 || e < s) throw new Error('模型未返回 JSON：' + String(raw).slice(0, 200))
  try { return JSON.parse(text.slice(s, e + 1)) } catch { throw new Error('模型返回的 JSON 无法解析') }
}

// ---------- 长视频分批拆解 ----------
// 官方建议单次给 5~10 张图，塞三四十张反而看不清细节、时间也对不齐。
// 所以按 8 帧一批送，每批告诉模型它处在全片的哪个时间段，最后把各批结果合成一份剧本。
const FRAME_BATCH = 8

function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

function batchHint({ index, total, from, to, frameTotal, duration }) {
  const t1 = ((from - 1) / frameTotal) * duration
  const t2 = (to / frameTotal) * duration
  return `\n\n【分批说明】这段视频较长，我把它切成 ${total} 批依次给你看。本次是第 ${index} 批：全片第 ${from}~${to} 帧，对应 ${mmss(t1)}~${mmss(t2)}（全片共 ${frameTotal} 帧、${mmss(duration)}）。请只描述本批画面里的内容，不要臆造其他时间段；time_range 必须落在这个区间内；scenes[].frame 填全片帧序号（${from}~${to} 之间）。characters / scenes / props 只列本批出现的。`
}

// 模型给的 time_range 可能是「批内相对时间」，也可能是「全片时间」，统一校正到全片轴
function shiftRange(range, offsetSec) {
  const raw = String(range || '').trim()
  if (!offsetSec) return raw
  const parts = raw.split(/\s*[-–~至]\s*/)
  if (parts.length !== 2) return raw
  const parse = (s) => {
    const m = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(String(s).trim())
    if (!m) return null
    return m[3] !== undefined
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : Number(m[1]) * 60 + Number(m[2])
  }
  const a = parse(parts[0])
  const b = parse(parts[1])
  if (a == null || b == null) return raw
  // 结束时间已经明显过了这一批的起点，说明它本来就是全片时间
  if (b >= offsetSec + 1) return raw
  return `${mmss(a + offsetSec)}-${mmss(b + offsetSec)}`
}

// 把各批结果合成一份：分镜按顺序接起来，人物/场景/道具去重后统一编号
function mergeParts(parts, { frameCount, duration, batchSize }) {
  const merged = { text_report: '', storyboard: [], characters: [], scenes: [], props: [], dialogue_full: '', plot_full: '' }
  const charMap = new Map()
  const sceneMap = new Map()
  const propMap = new Map()
  const dkey = (v) => String(v || '').replace(/\s+/g, '').slice(0, 24)

  parts.forEach((part, bi) => {
    const from = bi * batchSize + 1
    const last = Math.min(from + batchSize - 1, frameCount)
    const t1 = ((from - 1) / frameCount) * duration
    const t2 = (last / frameCount) * duration
    const label = `【第${bi + 1}段 ${mmss(t1)}–${mmss(t2)}】`

    // 模型可能给批内序号，也可能给全片序号，两种都收成全片序号
    const toGlobalFrame = (n) => {
      const v = Number(n) || 0
      if (!v) return 0
      if (v >= from && v <= last) return v
      if (v >= 1 && v <= batchSize) return Math.min(frameCount, v + from - 1)
      return Math.min(frameCount, Math.max(1, v))
    }

    const report = String(part?.text_report || '').trim()
    if (report) merged.text_report += `${label}\n${report}\n\n`

    for (const s of (Array.isArray(part?.storyboard) ? part.storyboard : [])) {
      merged.storyboard.push({
        seg_no: merged.storyboard.length + 1,
        time_range: shiftRange(s?.time_range || `${mmss(t1)}-${mmss(t2)}`, t1),
        plot: String(s?.plot || ''),
        shot: String(s?.shot || ''),
        dialogue: String(s?.dialogue || ''),
      })
    }

    for (const c of (Array.isArray(part?.characters) ? part.characters : [])) {
      const k = dkey(c?.name)
      if (!k) continue
      const prev = charMap.get(k)
      if (!prev) { charMap.set(k, { ...c }); continue }
      // 同一角色跨批次出现：各字段留信息更全的那份
      for (const f of ['appearance', 'clothing', 'personality']) {
        if (String(c?.[f] || '').length > String(prev[f] || '').length) prev[f] = c[f]
      }
    }

    for (const s of (Array.isArray(part?.scenes) ? part.scenes : [])) {
      const k = dkey(s?.description)
      if (!k) continue
      const frame = toGlobalFrame(s?.frame)
      const prev = sceneMap.get(k)
      if (!prev) sceneMap.set(k, { ...s, frame })
      else if (!prev.frame && frame) prev.frame = frame
    }

    for (const p of (Array.isArray(part?.props) ? part.props : [])) {
      const k = dkey(p?.name)
      if (!k) continue
      const prev = propMap.get(k)
      if (!prev) propMap.set(k, { ...p })
      else if (String(p?.description || '').length > String(prev.description || '').length) prev.description = p.description
    }

    if (part?.dialogue_full) merged.dialogue_full += `${String(part.dialogue_full).trim()}\n`
    if (part?.plot_full) merged.plot_full += `${label}${String(part.plot_full).trim()}\n`
  })

  const num = (i, p) => `${p}${String(i + 1).padStart(2, '0')}`
  merged.characters = [...charMap.values()].map((c, i) => ({ ...c, char_id: num(i, 'C') }))
  merged.scenes = [...sceneMap.values()].map((s, i) => ({ ...s, scene_id: num(i, 'S') }))
  merged.props = [...propMap.values()].map((p, i) => ({ ...p, prop_id: num(i, 'P') }))
  merged.text_report = merged.text_report.trim()
  merged.dialogue_full = merged.dialogue_full.trim()
  merged.plot_full = merged.plot_full.trim()
  return merged
}

// ---------- 剧本规范（skills 目录下的 md，按需拼进系统提示词） ----------
const SKILLS_DIR = path.join(__dirname, 'skills')

function parseFrontmatter(raw) {
  const m = String(raw).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  const meta = {}
  if (m) {
    m[1].split(/\r?\n/).forEach((line) => {
      const i = line.indexOf(':')
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
    })
  }
  return { meta, body: m ? raw.slice(m[0].length) : raw }
}

function listSkills() {
  if (!fs.existsSync(SKILLS_DIR)) return []
  return fs.readdirSync(SKILLS_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(SKILLS_DIR, file), 'utf8'))
      return {
        id: meta.id || file.replace(/\.md$/, ''),
        name: meta.name || file.replace(/\.md$/, ''),
        desc: meta.desc || '',
        version: meta.version || '1.0',
        chars: body.trim().length,
        file,
      }
    })
}

function getSkill(id) {
  if (!id || id === 'none') return null
  const hit = listSkills().find((s) => s.id === id)
  if (!hit) return null
  const { body } = parseFrontmatter(fs.readFileSync(path.join(SKILLS_DIR, hit.file), 'utf8'))
  return { ...hit, content: body.trim() }
}

app.get('/api/skills', wrap((req, res) => {
  res.json({ ok: true, skills: listSkills().map(({ file, ...s }) => s) })
}))

app.get('/api/skill', wrap((req, res) => {
  const s = getSkill(String(req.query.id || ''))
  if (!s) throw new Error('没有这个规范')
  const { file, chars, ...rest } = s
  res.json({ ok: true, ...rest })
}))


// 内置价格表（元 / 百万 token）；生图按张计，单独记张数
const PRICES = {
  'doubao-seed-2.1-pro': { in: 6, out: 30 },
  'doubao-seed-2.1-turbo': { in: 3, out: 15 },
  'doubao-seed-2.1-lite': { in: 0.4, out: 1.35 },
}

const IMAGE_PRICE_PER = 0.8 // 生图按张估算（元/张），实际以火山方舟账单为准

function priceOf(model) {
  const key = Object.keys(PRICES).find((k) => model?.includes(k))
  return PRICES[key] || { in: 6, out: 30 } // 未知模型按 pro 估算
}

function recordUsage(dir, entry) {
  try {
    const p = path.join(dir, 'usage.json')
    let list = []
    if (fs.existsSync(p)) {
      try { list = JSON.parse(fs.readFileSync(p, 'utf8')) } catch { list = [] }
    }
    list.push({ ...entry, at: new Date().toISOString() })
    if (list.length > 500) list = list.slice(-500)
    fs.writeFileSync(p, JSON.stringify(list, null, 2), 'utf8')
  } catch { /* 用量记录失败不影响主流程 */ }
}

// 网络层失败（DNS、拒绝连接、证书、被墙）统一换成看得懂的话
function netError(e, what = '模型接口') {
  const code = e?.cause?.code || e?.code || ''
  const tail = code === 'ECONNREFUSED' ? '（目标端口拒绝连接）'
    : code === 'ENOTFOUND' ? '（域名解析不到）'
      : code === 'ETIMEDOUT' ? '（连接超时）'
        : code ? `（${code}）` : ''
  return new Error(`连不上${what}${tail}，请检查 API 地址是否正确、网络是否需要代理`)
}

async function aiChat({ baseUrl, apiKey, model, system, images = [] }) {
  const url = `${String(baseUrl).replace(/\/$/, '')}/chat/completions`
  const content = [{ type: 'text', text: system }]
  for (const b64 of images) {
    content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } })
  }
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }], temperature: 0.3, max_tokens: 4096 }),
    })
  } catch (e) {
    throw netError(e, '模型接口')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || data?.message || `AI 接口返回 ${res.status}`)
  const text = data?.choices?.[0]?.message?.content
  if (typeof text !== 'string') throw new Error('AI 接口未返回文本内容')
  const u = data?.usage || {}
  const tin = Number(u.prompt_tokens) || 0
  const tout = Number(u.completion_tokens) || 0
  const price = priceOf(model)
  return {
    text,
    usage: {
      type: 'chat', model,
      inputTokens: tin, outputTokens: tout,
      cost: +(tin / 1e6 * price.in + tout / 1e6 * price.out).toFixed(4),
    },
  }
}

async function aiImage({ baseUrl, apiKey, model, prompt, reference, size }) {
  const url = `${String(baseUrl).replace(/\/$/, '')}/images/generations`
  const body = { model, prompt, n: 1, size: size || '1024x1024' }
  if (reference) body.image = reference
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    })
  } catch (e) {
    throw netError(e, '生图接口')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || data?.message || `生图接口返回 ${res.status}`)
  const item = data?.data?.[0]
  if (!item) throw new Error('生图接口未返回图片')
  if (item.b64_json) return Buffer.from(item.b64_json, 'base64')
  if (item.url) {
    const r = await fetch(item.url, { headers: { Authorization: `Bearer ${apiKey}` } })
    if (!r.ok) throw new Error(`下载生成图片失败 HTTP ${r.status}`)
    return Buffer.from(await r.arrayBuffer())
  }
  throw new Error('生图接口返回格式无法识别')
}

// 尺寸档位：每个比例给一条从大到小的回退链，模型不认就退一档
const SIZE_CHAINS = {
  '16:9': ['2048x1152', '1344x768', '1280x720'],
  '9:16': ['1152x2048', '768x1344', '720x1280'],
  '1:1': ['2048x2048', '1024x1024', '768x768'],
  '4:3': ['2048x1536', '1024x768'],
}
const RATIO_WORD = {
  '16:9': '16:9 宽银幕横构图',
  '9:16': '9:16 竖屏构图',
  '1:1': '1:1 方形构图',
  '4:3': '4:3 横构图',
}
const normRatio = (v, fallback = '16:9') => {
  const s = String(v || '').trim().replace('x', ':').replace('/', ':')
  return SIZE_CHAINS[s] ? s : fallback
}

// 按比例出图，自动逐档回退尺寸
async function genImage(cfg, { prompt, reference, ratio = '16:9' }) {
  const chain = SIZE_CHAINS[normRatio(ratio)] || SIZE_CHAINS['16:9']
  let lastErr = null
  for (const size of chain) {
    try {
      return await aiImage({ ...cfg, model: cfg.imageModel, prompt, reference, size })
    } catch (e) { lastErr = e }
  }
  throw lastErr || new Error('生图失败')
}

function cfgFrom(req, extra = {}) {
  const baseUrl = String(req.body?.base_url || req.body?.baseUrl || '').trim()
  const apiKey = String(req.body?.api_key || req.body?.apiKey || '').trim()
  if (!baseUrl) throw new Error('缺少 API 地址')
  if (!apiKey) throw new Error('缺少 API Key')
  return { baseUrl, apiKey, ...extra }
}

// 出图配置：模型名必填；地址与 Key 独立填写时优先用独立的，没填就沿用剧本那套
function imageCfgFrom(req) {
  const cfg = cfgFrom(req, { imageModel: String(req.body?.image_model || '').trim() })
  if (!cfg.imageModel) throw new Error('缺少图片模型名')
  return {
    ...cfg,
    baseUrl: String(req.body?.image_base_url || '').trim() || cfg.baseUrl,
    apiKey: String(req.body?.image_api_key || '').trim() || cfg.apiKey,
  }
}

// ---------- 阶段一：上传 ----------
app.post('/api/upload_chunk', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const { name, index, total, b64, mime } = req.body || {}
  if (!name || typeof b64 !== 'string') throw new Error('上传参数不完整')
  const safeName = path.basename(String(name)).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')
  const uploadDir = path.join(dir, 'uploads')
  fs.mkdirSync(uploadDir, { recursive: true })
  const tmp = path.join(uploadDir, `${safeName}.part${index}`)
  fs.writeFileSync(tmp, Buffer.from(b64, 'base64'))
  const totalNum = Number(total) || 1
  const idxNum = Number(index) || 0
  if (idxNum === totalNum - 1) {
    const out = path.join(uploadDir, safeName)
    const chunks = []
    for (let i = 0; i < totalNum; i++) {
      const p = path.join(uploadDir, `${safeName}.part${i}`)
      if (!fs.existsSync(p)) throw new Error(`缺少分片 ${i}`)
      chunks.push(fs.readFileSync(p))
    }
    fs.writeFileSync(out, Buffer.concat(chunks))
    for (let i = 0; i < totalNum; i++) {
      try { fs.unlinkSync(path.join(uploadDir, `${safeName}.part${i}`)) } catch { /* ignore */ }
    }
    return res.json({ ok: true, complete: true, size_bytes: fs.statSync(out).size, name: safeName })
  }
  res.json({ ok: true, complete: false })
}))

// 视频时长：推荐帧数要用，读到就缓存，避免每次列表都重新探测
function readVideoMeta(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'video_meta.json'), 'utf8')) || {} } catch { return {} }
}

async function videoDurationCached(dir, name, size) {
  const meta = readVideoMeta(dir)
  const hit = meta[name]
  if (hit && hit.size === size && hit.duration) return hit.duration
  const d = await videoDuration(path.join(dir, 'uploads', name)).catch(() => 0)
  if (d) {
    meta[name] = { size, duration: d, at: Date.now() }
    try { fs.writeFileSync(path.join(dir, 'video_meta.json'), JSON.stringify(meta, null, 2), 'utf8') } catch { /* ignore */ }
  }
  return d
}

app.get('/api/video', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const uploadDir = path.join(dir, 'uploads')
  const videos = []
  if (fs.existsSync(uploadDir)) {
    for (const f of fs.readdirSync(uploadDir)) {
      if (f.endsWith('.part') || /\.part\d+$/.test(f)) continue
      const p = path.join(uploadDir, f)
      if (fs.statSync(p).isFile()) {
        const size = fs.statSync(p).size
        videos.push({ name: f, size, duration: await videoDurationCached(dir, f, size) })
      }
    }
  }
  res.json({ ok: true, videos })
}))

// 删除一个已上传的视频（顺带清掉它抽出的帧序列，避免占空间）
app.delete('/api/video', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const raw = String(req.query.name || '')
  if (/[\\/]|\.\./.test(raw)) throw new Error('视频名无效')
  const name = path.basename(raw)
  if (!name || /\.part\d*$/.test(name)) throw new Error('视频名无效')
  const target = safePath(dir, path.join('uploads', name))
  if (fs.existsSync(target)) fs.unlinkSync(target)
  const frameDir = path.join(dir, 'frames', path.parse(name).name)
  try { fs.rmSync(frameDir, { recursive: true, force: true }) } catch { /* ignore */ }
  res.json({ ok: true })
}))

// ---------- 长耗时任务：后台跑 + 短请求轮询 ----------
// 线上入口有反向代理，单个请求等太久会被回一个 504 的 HTML 错误页，
// 前端解析 JSON 就会报「响应不是合法 JSON（HTTP 504）」。
// 所以「抽帧 + 调模型」这种几十秒起步的活不直接对着浏览器响应，改成发任务号 + 查进度。
const JOB_FILE = 'jobs_state.json'

function readJobState(dir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, JOB_FILE), 'utf8'))
    return data && typeof data === 'object' ? data : {}
  } catch { return {} }
}

function writeJobState(dir, jobs) {
  try { fs.writeFileSync(path.join(dir, JOB_FILE), JSON.stringify(jobs, null, 2), 'utf8') } catch { /* ignore */ }
}

function getJobState(dir, key) {
  return readJobState(dir)[key] || null
}

function patchJobState(dir, key, patch) {
  const jobs = readJobState(dir)
  jobs[key] = { ...(jobs[key] || {}), ...patch, updatedAt: Date.now() }
  writeJobState(dir, jobs)
  return jobs[key]
}

// 进程重启后 running 的任务其实已经死了，别让前端一直等下去
function jobView(job) {
  if (!job) return null
  const stale = job.status === 'running' && Date.now() - Number(job.startedAt || 0) > 20 * 60 * 1000
  return stale ? { ...job, status: 'failed', error: job.error || '任务已中断，请重新发起' } : job
}

function startJob(dir, key, runner) {
  const job = { status: 'running', stage: 'start', startedAt: Date.now(), updatedAt: Date.now() }
  const jobs = readJobState(dir)
  jobs[key] = job
  writeJobState(dir, jobs)
  setImmediate(async () => {
    try {
      const payload = await runner((stage) => patchJobState(dir, key, { stage }))
      patchJobState(dir, key, { status: 'done', stage: 'done', payload })
    } catch (e) {
      patchJobState(dir, key, { status: 'failed', stage: 'failed', error: e?.message || String(e) })
    }
  })
  return job
}

const DECOMPOSE_JOB = 'decompose'

// ---------- 阶段二：拆解 ----------
// 真正的活：抽帧 → 交给视觉模型写剧本，只在后台跑
async function runDecompose(dir, p, stage) {
  const videoName = p.video
  const videoPath = safePath(dir, path.join('uploads', videoName))
  if (!fs.existsSync(videoPath)) throw new Error('视频不存在，请重新上传')
  const { baseUrl, apiKey, model } = p

  const framesDir = path.join(dir, 'frames', path.parse(videoName).name)
  stage('extracting')
  const frames = await extractFrames(videoPath, framesDir, p.frameCount)
  const duration = await videoDuration(videoPath).catch(() => 0)
  const baseSystem = String(p.systemPrompt || '').trim() || SYSTEM_PROMPT
  const skill = getSkill(String(p.skill || '').trim())
  const system = skill
    ? `${baseSystem}\n\n【必须遵守的剧本规范：${skill.name} v${skill.version}】\n以下规范只管剧本怎么写（格式、红线、时长、自检），不改变上面的 JSON 结构要求。\n\n${skill.content}`
    : baseSystem

  // 按每批 8 帧送模型；只有一批时保持原来的单次行为
  const batches = []
  for (let i = 0; i < frames.length; i += FRAME_BATCH) batches.push(frames.slice(i, i + FRAME_BATCH))
  const parts = []
  let usage = { type: 'chat', model, inputTokens: 0, outputTokens: 0, cost: 0 }
  for (let bi = 0; bi < batches.length; bi++) {
    const from = bi * FRAME_BATCH + 1
    const to = Math.min(from + batches[bi].length - 1, frames.length)
    stage(batches.length > 1 ? `batch:${bi + 1}/${batches.length}` : 'ai')
    const sys = batches.length > 1
      ? system + batchHint({ index: bi + 1, total: batches.length, from, to, frameTotal: frames.length, duration })
      : system
    const out = await aiChat({ baseUrl, apiKey, model, system: sys, images: batches[bi] })
    recordUsage(dir, { ...out.usage, label: batches.length > 1 ? `视频拆解（第 ${bi + 1}/${batches.length} 段）` : '视频拆解' })
    usage = {
      ...usage,
      inputTokens: usage.inputTokens + (out.usage.inputTokens || 0),
      outputTokens: usage.outputTokens + (out.usage.outputTokens || 0),
      cost: +(usage.cost + (out.usage.cost || 0)).toFixed(4),
    }
    parts.push(parseModelJson(out.text))
  }
  stage('saving')
  const result = parts.length === 1
    ? parts[0]
    : mergeParts(parts, { frameCount: frames.length, duration, batchSize: FRAME_BATCH })

  // 模型偶尔漏编号，补全后四视图才能按角色对上号
  const fillIds = (rows, key, prefix) => {
    if (!Array.isArray(rows)) return
    rows.forEach((r, i) => { if (!r?.[key]) r[key] = `${prefix}${String(i + 1).padStart(2, '0')}` })
  }
  fillIds(result.characters, 'char_id', 'C')
  fillIds(result.scenes, 'scene_id', 'S')
  fillIds(result.props, 'prop_id', 'P')

  // 把「场景用的关键帧序号」固化成本次视频的具体帧路径，后面生成场景图直接拿来当参考
  const vBase = path.parse(videoName).name
  const vFrames = listFrames(dir).filter((x) => x.video === vBase)
  for (const s of (Array.isArray(result.scenes) ? result.scenes : [])) {
    const n = Number(s?.frame || 0)
    const f = n > 0 ? (vFrames.find((x) => x.index === n) || vFrames[n - 1]) : null
    if (f) s.frame_src = f.path
  }
  // 换了新剧本，上一版的人物四视图、分镜提示词、视频任务都不再沿用
  for (const f of ['characters.json', 'storyboard_prompts.json', path.join('clips', 'jobs.json')]) {
    try { fs.rmSync(path.join(dir, f), { force: true }) } catch { /* ignore */ }
  }

  const reportsDir = path.join(dir, 'reports')
  fs.mkdirSync(reportsDir, { recursive: true })
  const textFile = `${path.parse(videoName).name}.txt`
  const textReport = typeof result.text_report === 'string'
    ? result.text_report
    : JSON.stringify(result, null, 2)
  fs.writeFileSync(path.join(reportsDir, textFile), textReport, 'utf8')
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(result, null, 2), 'utf8')
  fs.writeFileSync(path.join(dir, 'latest.meta.json'), JSON.stringify({
    video: videoName,
    skill: skill ? { id: skill.id, name: skill.name, version: skill.version } : null,
    frames: frames.length,
    at: new Date().toISOString(),
  }, null, 2), 'utf8')

  return {
    ok: true, result, text_report: textReport, text_file: textFile,
    frames: frames.length, usage,
    skill: skill ? { id: skill.id, name: skill.name, version: skill.version } : null,
  }
}

// 发起拆解：只做便宜的前置校验，把活丢给后台，接口立刻返回
app.post('/api/decompose', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const videoName = path.basename(String(req.body?.video || ''))
  const videoPath = safePath(dir, path.join('uploads', videoName))
  if (!fs.existsSync(videoPath)) throw new Error('视频不存在，请重新上传')
  const { baseUrl, apiKey } = cfgFrom(req)
  const model = String(req.body?.model || '').trim()
  if (!model) throw new Error('缺少模型名')
  const frameCount = Math.max(1, Math.min(48, Number(req.body?.frame_count) || 8))

  // 同一会话已经在拆就复用：连点两下不会跑两份，超时后重试也能接回原来那次
  const cur = jobView(getJobState(dir, DECOMPOSE_JOB))
  if (cur && cur.status === 'running') {
    return res.json({
      ok: true, async: true, status: 'running', stage: cur.stage, resumed: true,
      elapsed: Math.max(0, Date.now() - Number(cur.startedAt || 0)),
    })
  }

  startJob(dir, DECOMPOSE_JOB, (stage) => runDecompose(dir, {
    video: videoName, baseUrl, apiKey, model, frameCount,
    systemPrompt: req.body?.system_prompt, skill: req.body?.skill,
  }, stage))
  res.json({ ok: true, async: true, status: 'running', stage: 'start' })
}))

// 查进度：每次都是毫秒级返回，不会被网关掐 timeout
app.get('/api/decompose_status', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const job = jobView(getJobState(dir, DECOMPOSE_JOB))
  if (!job) return res.json({ ok: true, status: 'none' })
  const out = {
    ok: true, status: job.status, stage: job.stage,
    elapsed: Math.max(0, Date.now() - Number(job.startedAt || 0)),
  }
  if (job.status === 'done') out.payload = job.payload
  if (job.status === 'failed') out.error = job.error || '拆解失败'
  res.json(out)
}))

// 通用任务进度查询：拆解 / 人物设定图 / 场景图 / 道具图共用
app.get('/api/job_status', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const key = String(req.query.key || '')
  if (!key) throw new Error('缺少任务标识')
  const job = jobView(getJobState(dir, key))
  if (!job) return res.json({ ok: true, status: 'none' })
  const out = {
    ok: true, status: job.status, stage: job.stage,
    elapsed: Math.max(0, Date.now() - Number(job.startedAt || 0)),
  }
  if (job.status === 'done') out.payload = job.payload
  if (job.status === 'failed') out.error = job.error || '任务失败'
  res.json(out)
}))

app.get('/api/result', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const target = safePath(dir, path.join('reports', String(req.query.name || '')))
  if (!fs.existsSync(target)) throw new Error('文件不存在')
  res.json({ ok: true, content: fs.readFileSync(target, 'utf8') })
}))

app.get('/api/characters', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const latest = path.join(dir, 'latest.json')
  let result = {}
  if (fs.existsSync(latest)) {
    try { result = JSON.parse(fs.readFileSync(latest, 'utf8')) } catch { /* ignore */ }
  }
  const stored = path.join(dir, 'characters.json')
  if (fs.existsSync(stored)) {
    try {
      const c = JSON.parse(fs.readFileSync(stored, 'utf8'))
      const arr = Array.isArray(c) ? c : c.characters || []
      const merged = arr.map((x) => {
        const base = (result.characters || []).find((y) => y.char_id === x.char_id) || {}
        return { ...base, ...x }
      })
      return res.json({ ok: true, characters: merged })
    } catch { /* ignore */ }
  }
  res.json({ ok: true, characters: Array.isArray(result.characters) ? result.characters : [] })
}))

app.get('/api/storyboard', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const latest = path.join(dir, 'latest.json')
  let result = {}
  if (fs.existsSync(latest)) {
    try { result = JSON.parse(fs.readFileSync(latest, 'utf8')) } catch { /* ignore */ }
  }
  res.json({ ok: true, segments: Array.isArray(result.storyboard) ? result.storyboard : [] })
}))

const readLatest = (dir) => {
  const p = path.join(dir, 'latest.json')
  if (!fs.existsSync(p)) return {}
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return {} }
}

// 刷新页面后把上一次的拆解结果读回来，场景/道具/角色列表不至于整片空掉
app.get('/api/latest', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  res.json({ ok: true, result: readLatest(dir) })
}))

// ---------- 阶段三A：人物设定图（单张 16:9 四宫格） ----------
// 规范：横向 2×2 四宫格 = 正面全身 / 正侧面全身 / 背面全身 / 面部特写，纯色中性中灰背景(#808080)
function charSheetPrompt(c) {
  const name = c.name || '未知角色'
  const desc = [c.appearance, c.clothing, c.personality].filter(Boolean).join('；') || '以视频画面为准'
  const fixed = `人物：${name}；外貌与穿搭：${desc}。全程保持同一张脸、同一套服装、同一发型。`
  const prompt = [
    '16:9横版角色设定图（character sheet），严格按横向2×2四宫格排版：四格等大、间距均匀、边距一致，格与格之间互不重叠。',
    '画面1（左上）：全身正面直立视角，正对镜头，双臂自然垂放，双脚并拢站立；',
    '画面2（右上）：全身正侧面视角，身体旋转90度侧对镜头，面部侧轮廓清晰，站姿与画面1等高；',
    '画面3（左下）：全身背面视角，背对镜头，可见后脑、背部与服装背面，站姿与画面1等高；',
    '画面4（右下）：面部紧致特写肖像，头肩构图，五官细节清晰，中性表情，正视镜头。',
    '背景为纯色中性中灰影棚背景（#808080），均匀柔光，背景纯净无渐变、无投影杂物、无道具、无文字、无水印。',
    `角色设定：${name}；外貌与穿搭：${desc}。`,
    '视觉对齐：四个画面为同一角色，身高比例严格一致，五官位置、发型、服装褶皱在不同视角下完全契合，表情中性。',
    '超高清，超写实，8K，CG建模渲染，细节锐利，均匀柔光。',
  ].join('')
  return { fixed, prompt }
}

app.post('/api/gen_prompts', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const c = chars.find((x) => x.char_id === req.body?.char_id) || chars[0]
  if (!c) throw new Error('没有人物数据，请先完成阶段二拆解')
  const { fixed, prompt } = charSheetPrompt(c)
  res.json({
    ok: true, fixed_desc: fixed, prompts: { sheet: prompt },
    lock_strategy: '固定描述串逐字复用 + 同一张图内四宫格视角对齐 + 重生成时以已有设定图作参考',
  })
}))

// 生成人物设定图：单张也要二三十秒起步，同样走后台任务
async function runGenViews(dir, cfg, c, charId, stage) {
  const { fixed, prompt } = charSheetPrompt(c)
  const outDir = path.join(dir, 'characters', charId)
  fs.mkdirSync(outDir, { recursive: true })
  if (stage) stage('ai')

  // 已生成过就把它当参考图，重生成还是同一张脸
  let reference = null
  const prevFile = path.join(outDir, 'sheet.png')
  if (fs.existsSync(prevFile)) {
    reference = `data:image/png;base64,${fs.readFileSync(prevFile).toString('base64')}`
  }

  // 设定图固定 16:9 横版（横向 2×2 四宫格：正面/正侧面/背面全身 + 面部特写），尺寸自动逐档回退
  const buf = await genImage(cfg, { prompt, reference, ratio: '16:9' })
  fs.writeFileSync(prevFile, buf)

  const views = { sheet: `characters/${charId}/sheet.png` }
  const stored = path.join(dir, 'characters.json')
  const prev = fs.existsSync(stored) ? JSON.parse(fs.readFileSync(stored, 'utf8')) : []
  const next = Array.isArray(prev) ? prev : []
  const idx = next.findIndex((x) => x.char_id === c.char_id)
  const entry = { ...c, locked: true, fixed_desc: fixed, prompt, views }
  if (idx >= 0) next[idx] = entry; else next.push(entry)
  fs.writeFileSync(stored, JSON.stringify(next, null, 2), 'utf8')
  recordUsage(dir, { type: 'image', model: cfg.imageModel, count: 1, cost: +IMAGE_PRICE_PER.toFixed(4), label: `人物设定图（${c.name || '角色'}）` })
  return { ok: true, name: c.name || '未知角色', fixed_desc: fixed, prompt, views }
}

app.post('/api/gen_views', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const cfg = imageCfgFrom(req)
  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const c = chars.find((x) => x.char_id === req.body?.char_id) || chars[0]
  if (!c) throw new Error('没有人物数据，请先完成阶段二拆解')
  const charId = String(c.char_id || 'C01').replace(/[^\w\-]/g, '_')
  const key = `views:${charId}`
  const cur = jobView(getJobState(dir, key))
  if (cur && cur.status === 'running') {
    return res.json({ ok: true, async: true, status: 'running', resumed: true, stage: cur.stage })
  }
  startJob(dir, key, (stage) => runGenViews(dir, cfg, c, charId, stage))
  res.json({ ok: true, async: true, status: 'running' })
}))

app.get('/api/character_image', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const parts = String(req.query.name || '').split('/').filter(Boolean)
  const tail = parts[0] === 'characters' ? parts.slice(1) : parts
  const rel = ['characters', ...tail.slice(-2)].join('/')
  const target = safePath(dir, rel)
  if (!fs.existsSync(target)) throw new Error('图片不存在')
  res.type(path.extname(target)).sendFile(target)
}))

// ---------- 阶段三B/C：场景、道具 ----------
// refIds：这次会用原片画面当参考的场景编号，提示词需要按「还原参考图」来写
function assetPrompts(result, kind, ratio = '16:9', refIds = new Set()) {
  const rows = Array.isArray(result[kind]) ? result[kind] : []
  const out = {}
  const word = RATIO_WORD[normRatio(ratio)] || RATIO_WORD['16:9']
  rows.forEach((r, i) => {
    const id = r.scene_id || r.prop_id || r.name || `${kind === 'scenes' ? 'S' : 'P'}${String(i + 1).padStart(2, '0')}`
    const desc = Object.entries(r).filter(([k]) => !['scene_id', 'prop_id', 'frame', 'frame_src'].includes(k)).map(([k, v]) => `${k}：${v}`).join('；')
    if (kind === 'scenes') {
      const base = r.description || desc
      out[id] = refIds.has(id)
        ? `以参考图（视频原画面）为场景基准：保持相同的空间结构、陈设位置、材质、色调与光位，去掉画面中的全部人物并把被遮挡的环境补全，生成可直接用于拍摄的空场景概念图。场景内容：${base}。电影级布光，写实风格，${word}，无人物、无文字、无水印`
        : `空场景概念图，无人物，${base}，电影级布光，写实风格，${word}`
    } else {
      out[id] = `单件道具特写，${r.name || ''} ${r.description || desc}，纯色背景，产品级布光，写实风格，${word}`
    }
  })
  return out
}

// 场景 → 原片画面：前端显式指定的优先，其次用拆解时模型标的关键帧序号
function sceneFrameMap(dir, result, picked = {}) {
  const frames = listFrames(dir)
  const map = {}
  let idx = -1
  for (const row of (Array.isArray(result.scenes) ? result.scenes : [])) {
    idx++
    const id = String(row.scene_id || row.name || '')
    if (!id) continue
    const hasPick = picked && Object.prototype.hasOwnProperty.call(picked, id)
    // 前端显式选过就尊重它（选「不用」就是不参考），否则用拆解时固化的那一帧
    let rel = hasPick ? String(picked[id] || '') : String(row.frame_src || '')
    if (!rel && !hasPick) {
      const n = Number(row.frame || 0)
      if (n > 0) {
        const f = frames.find((x) => x.index === n) || frames[n - 1]
        if (f) rel = f.path
      }
    }
    // 老会话没有 frame 信息：按场景顺序对应关键帧兜底，保证「参考原片」默认成立
    if (!rel && !hasPick && frames.length) rel = (frames[Math.min(idx, frames.length - 1)] || {}).path || ''
    const abs = frameAbs(dir, rel)
    if (abs) map[id] = abs
  }
  return map
}

// 场景 / 道具：一张一张串行出图，几张下来必然超过网关超时，统一丢后台跑
async function runGenAssets(dir, cfg, { kind, ratio, prompts, ids, frameMap, stage }) {
  const outDir = path.join(dir, kind)
  fs.mkdirSync(outDir, { recursive: true })
  const items = {}
  let i = 0
  for (const id of ids) {
    i++
    if (stage) stage(`gen:${kind}:${i}/${ids.length}`)
    // 有原片画面就以它为参考，出图更贴近视频里的真实场景；没有就退化为纯文字
    const reference = frameMap[id] ? asDataUri(frameMap[id]) : undefined
    const buf = await genImage(cfg, { prompt: prompts[id], reference, ratio })
    // 道具常常只有中文名，文件名必须保留中文，否则会互相覆盖成 ___.png
    const file = `${String(id).replace(/[^\w\-\u4e00-\u9fa5]/g, '_')}.png`
    fs.writeFileSync(path.join(outDir, file), buf)
    items[id] = `${kind}/${file}`
  }
  const n = Object.keys(items).length
  recordUsage(dir, { type: 'image', model: cfg.imageModel, count: n, cost: +(n * IMAGE_PRICE_PER).toFixed(4), label: `${kind === 'scenes' ? '场景' : '道具'}参考图` })
  return { ok: true, ratio, [kind]: items }
}

for (const kind of ['scenes', 'props']) {
  app.post(`/api/gen_${kind}_prompts`, wrap(async (req, res) => {
    const { dir } = sessionDir(req, res)
    const result = readLatest(dir)
    const ratio = normRatio(req.body?.size, kind === 'scenes' ? '16:9' : '1:1')
    const refIds = kind === 'scenes' ? new Set(Object.keys(sceneFrameMap(dir, result, req.body?.frames))) : new Set()
    res.json({ ok: true, ratio, prompts: { [kind]: assetPrompts(result, kind, ratio, refIds) } })
  }))

  app.post(`/api/gen_${kind}`, wrap(async (req, res) => {
    const { dir } = sessionDir(req, res)
    const cfg = imageCfgFrom(req)
    const ratio = normRatio(req.body?.size, kind === 'scenes' ? '16:9' : '1:1')
    const result = readLatest(dir)
    const frameMap = kind === 'scenes' ? sceneFrameMap(dir, result, req.body?.frames) : {}
    const prompts = assetPrompts(result, kind, ratio, new Set(Object.keys(frameMap)))
    const ids = Object.keys(prompts)
    if (!ids.length) throw new Error(`拆解结果里没有${kind === 'scenes' ? '场景' : '道具'}数据`)

    const key = `gen:${kind}`
    const cur = jobView(getJobState(dir, key))
    if (cur && cur.status === 'running') {
      return res.json({ ok: true, async: true, status: 'running', resumed: true, stage: cur.stage })
    }
    startJob(dir, key, (stage) => runGenAssets(dir, cfg, { kind, ratio, prompts, ids, frameMap, stage }))
    res.json({ ok: true, async: true, status: 'running' })
  }))
}

// 上传视频抽出的关键帧清单（场景参考图用）
app.get('/api/frames', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  res.json({ ok: true, frames: listFrames(dir) })
}))

app.get('/api/asset_image', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const target = safePath(dir, String(req.query.name || ''))
  if (!fs.existsSync(target)) throw new Error('图片不存在')
  res.type(path.extname(target)).sendFile(target)
}))

// 可供视频首帧使用的参考图：本次会话已生成的场景图 + 人物定妆图
// 道具图是 1:1 方图，不适合当视频首帧，不列出
// 本地参考图的存储位置与校验参数（用户从自己电脑上传的图）
const LOCAL_REF_DIR = 'localrefs'
const LOCAL_REF_META = 'localrefs.json'
const LOCAL_REF_MAX = 12 * 1024 * 1024
const LOCAL_REF_EXT = { png: 'png', jpeg: 'jpg', jpg: 'jpg', webp: 'webp' }

function readLocalRefMeta(dir) {
  const meta = readJsonFile(path.join(dir, LOCAL_REF_META), [])
  return Array.isArray(meta) ? meta : []
}

function writeLocalRefMeta(dir, list) {
  fs.writeFileSync(path.join(dir, LOCAL_REF_META), JSON.stringify(list, null, 2), 'utf8')
}

// 素材清单：人物设定图 / 场景图 / 道具图，每张都带「名称」，供视频生成逐图标注
app.get('/api/ref_images', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const result = readLatest(dir)
  const scName = {}
  for (const s of (Array.isArray(result.scenes) ? result.scenes : [])) {
    const id = String(s.scene_id || s.name || '').trim()
    if (id) scName[id] = String(s.name || s.location || s.description || id).trim().slice(0, 20)
  }
  const charName = {}
  for (const c of (Array.isArray(result.characters) ? result.characters : [])) {
    const id = String(c.char_id || '').trim()
    if (id) charName[id] = String(c.name || '').trim()
  }
  const propName = {}
  for (const p of (Array.isArray(result.props) ? result.props : [])) {
    const id = String(p.prop_id || p.name || '').trim()
    if (id) propName[id] = String(p.name || id).trim()
  }
  const images = []
  const ov = readOverrides(dir)
  const used = new Set()

  const sDir = path.join(dir, 'scenes')
  if (fs.existsSync(sDir)) {
    for (const f of fs.readdirSync(sDir).sort()) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue
      const id = f.replace(/\.\w+$/, '')
      const nm = scName[id] || id
      const o = ov[ovKey('scenes', id)]
      if (o) {
        used.add(ovKey('scenes', id))
        images.push({ path: o.path, kind: '场景', id, name: nm, role: '场景', label: `场景 · ${nm}（本地图）` })
      } else {
        images.push({ path: `scenes/${f}`, kind: '场景', id, name: nm, role: '场景', label: `场景 · ${nm}` })
      }
    }
  }

  const cDir = path.join(dir, 'characters')
  if (fs.existsSync(cDir)) {
    for (const d of fs.readdirSync(cDir).sort()) {
      if (!fs.existsSync(path.join(cDir, d, 'sheet.png'))) continue
      const nm = charName[d] || d
      images.push({ path: `characters/${d}/sheet.png`, kind: '人物', id: d, name: nm, role: '角色', label: `角色 · ${nm}（定妆）` })
    }
  }

  // 道具图：1:1 方图，不再排除，视频生成需要它给道具定型
  const pDir = path.join(dir, 'props')
  if (fs.existsSync(pDir)) {
    for (const f of fs.readdirSync(pDir).sort()) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue
      const id = f.replace(/\.\w+$/, '')
      const nm = propName[id] || id
      const o = ov[ovKey('props', id)]
      if (o) {
        used.add(ovKey('props', id))
        images.push({ path: o.path, kind: '道具', id, name: nm, role: '道具', label: `道具 · ${nm}（本地图）` })
      } else {
        images.push({ path: `props/${f}`, kind: '道具', id, name: nm, role: '道具', label: `道具 · ${nm}` })
      }
    }
  }

  // 只指派了本地图、还没有 AI 生成图的，也要出现在列表里（人物已不支持本地图，跳过）
  for (const [k, v] of Object.entries(ov)) {
    if (used.has(k)) continue
    const [kd, id] = k.split(':')
    if (kd === 'scenes') {
      images.push({ path: v.path, kind: '场景', id, name: scName[id] || id, role: '场景', label: `场景 · ${scName[id] || id}（本地图）` })
    } else if (kd === 'props') {
      images.push({ path: v.path, kind: '道具', id, name: propName[id] || id, role: '道具', label: `道具 · ${propName[id] || id}（本地图）` })
    }
  }

  res.json({ ok: true, images })
}))

// ---------- 本地参考图：用户从自己电脑上传，供视频生成当首帧 ----------
app.post('/api/local_ref', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const raw = String(req.body?.data || '')
  const name = String(req.body?.name || '图片').slice(0, 60)
  const m = /^data:image\/([a-z]+);base64,([\s\S]+)$/i.exec(raw)
  if (!m) throw new Error('不是有效的图片数据')
  const ext = LOCAL_REF_EXT[m[1].toLowerCase()]
  if (!ext) throw new Error('只支持 png / jpg / webp')
  let buf
  try { buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64') } catch { throw new Error('图片解码失败') }
  if (!buf.length) throw new Error('图片内容为空')
  if (buf.length > LOCAL_REF_MAX) throw new Error(`图片超过 ${LOCAL_REF_MAX / 1024 / 1024}MB，请压缩后再上传`)

  const ld = path.join(dir, LOCAL_REF_DIR)
  fs.mkdirSync(ld, { recursive: true })
  const file = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}.${ext}`
  fs.writeFileSync(path.join(ld, file), buf)

  const meta = readLocalRefMeta(dir).filter((x) => fs.existsSync(path.join(ld, String(x.file || ''))))
  meta.push({ file, name, size: buf.length, at: new Date().toISOString() })
  writeLocalRefMeta(dir, meta.slice(-40))

  res.json({
    ok: true,
    image: { path: `${LOCAL_REF_DIR}/${file}`, kind: '本地', id: file, label: `本地 · ${name}` },
  })
}))

app.delete('/api/local_ref', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const rel = String(req.body?.path || req.query?.path || '')
  const base = path.basename(rel)
  if (!base || base !== rel.replace(/^localrefs\//, '')) throw new Error('文件名无效')
  const abs = path.join(dir, LOCAL_REF_DIR, base)
  if (fs.existsSync(abs)) fs.unlinkSync(abs)
  writeLocalRefMeta(dir, readLocalRefMeta(dir).filter((x) => x.file !== base))
  res.json({ ok: true })
}))

// ---------- 参考图覆盖：把本地图指派给某个角色/场景/道具，优先于 AI 生成的图 ----------
const OVERRIDE_DIR = 'overrides'
const OVERRIDE_META = 'overrides.json'
const REF_KINDS_ALLOWED = ['characters', 'scenes', 'props']

function readOverrides(dir) {
  const o = readJsonFile(path.join(dir, OVERRIDE_META), {})
  return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
}

function writeOverrides(dir, o) {
  fs.writeFileSync(path.join(dir, OVERRIDE_META), JSON.stringify(o, null, 2), 'utf8')
}

const ovKey = (kind, id) => `${kind}:${id}`

// 角色/场景/道具的编号：保留中文，去掉会破坏路径和键名的字符
function safeId(raw) {
  return String(raw || '').replace(/[^\w\-\u4e00-\u9fa5]/g, '_').slice(0, 80)
}

// 本地图库：本会话上传过的所有图（第 3/4/5 步共用）
app.get('/api/local_refs', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const ld = path.join(dir, LOCAL_REF_DIR)
  const images = []
  for (const it of readLocalRefMeta(dir)) {
    const f = String(it.file || '')
    if (!f || !fs.existsSync(path.join(ld, f))) continue
    images.push({ path: `${LOCAL_REF_DIR}/${f}`, name: String(it.name || f), at: it.at || '' })
  }
  res.json({ ok: true, images })
}))

// 把一张本地图指派给某个角色/场景/道具：复制到 overrides/，不覆盖 AI 原图
app.post('/api/assign_ref', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const kind = String(req.body?.kind || '')
  const id = safeId(req.body?.id)
  const src = String(req.body?.path || '')
  if (!REF_KINDS_ALLOWED.includes(kind)) throw new Error('kind 参数无效')
  if (kind === 'characters') throw new Error('人物设定图不再支持本地图，请直接生成')
  if (!id) throw new Error('缺少角色/场景/道具编号')
  const base = path.basename(src)
  if (!base || base !== src.replace(/^localrefs\//, '')) throw new Error('只能指派图库里的图')
  const srcAbs = path.join(dir, LOCAL_REF_DIR, base)
  if (!fs.existsSync(srcAbs)) throw new Error('这张图已经不在图库里了')

  const ext = (path.extname(base) || '.png').toLowerCase()
  const outDir = path.join(dir, OVERRIDE_DIR, kind)
  fs.mkdirSync(outDir, { recursive: true })
  // 同一编号只留一张，换图时清掉旧扩展名
  for (const f of fs.readdirSync(outDir)) {
    if (f.replace(/\.\w+$/, '') === id) fs.unlinkSync(path.join(outDir, f))
  }
  fs.writeFileSync(path.join(outDir, `${id}${ext}`), fs.readFileSync(srcAbs))

  const meta = readLocalRefMeta(dir).find((x) => x.file === base) || {}
  const rel = `${OVERRIDE_DIR}/${kind}/${id}${ext}`
  const ov = readOverrides(dir)
  ov[ovKey(kind, id)] = { path: rel, name: String(meta.name || base), at: new Date().toISOString() }
  writeOverrides(dir, ov)
  res.json({ ok: true, item: { kind, id, path: rel, name: ov[ovKey(kind, id)].name } })
}))

// 撤销指派，回到 AI 生成的图
app.delete('/api/assign_ref', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const kind = String(req.body?.kind || req.query?.kind || '')
  const id = safeId(req.body?.id || req.query?.id)
  if (!REF_KINDS_ALLOWED.includes(kind) || !id) throw new Error('参数无效')
  const outDir = path.join(dir, OVERRIDE_DIR, kind)
  if (fs.existsSync(outDir)) {
    for (const f of fs.readdirSync(outDir)) {
      if (f.replace(/\.\w+$/, '') === id) fs.unlinkSync(path.join(outDir, f))
    }
  }
  const ov = readOverrides(dir)
  delete ov[ovKey(kind, id)]
  writeOverrides(dir, ov)
  res.json({ ok: true })
}))

// 场景/道具的资产列表：已生成的 + 被本地图覆盖的（本地图优先）
app.get('/api/assets', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const kind = String(req.query.kind || '')
  if (!['scenes', 'props'].includes(kind)) throw new Error('kind 参数无效')
  const items = {}
  const kd = path.join(dir, kind)
  if (fs.existsSync(kd)) {
    for (const f of fs.readdirSync(kd).sort()) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue
      const id = f.replace(/\.\w+$/, '')
      items[id] = { path: `${kind}/${f}`, source: 'gen' }
    }
  }
  const ov = readOverrides(dir)
  for (const [k, v] of Object.entries(ov)) {
    const [kdName, id] = k.split(':')
    if (kdName !== kind) continue
    items[id] = { path: v.path, source: 'local', name: v.name || '', at: v.at || '' }
  }
  res.json({ ok: true, items })
}))

// 本会话的费用统计（只统计该会话自己的调用，按标签页隔离）
app.get('/api/usage', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const p = path.join(dir, 'usage.json')
  let list = []
  if (fs.existsSync(p)) {
    try { list = JSON.parse(fs.readFileSync(p, 'utf8')) } catch { list = [] }
  }
  const total = list.reduce((s, x) => s + (Number(x.cost) || 0), 0)
  const inputTokens = list.reduce((s, x) => s + (Number(x.inputTokens) || 0), 0)
  const outputTokens = list.reduce((s, x) => s + (Number(x.outputTokens) || 0), 0)
  const images = list.reduce((s, x) => s + (Number(x.count) || 0), 0)
  res.json({ ok: true, total: +total.toFixed(4), inputTokens, outputTokens, images, items: list })
}))

// ---------- 阶段五：分镜表 → 视频生成提示词 ----------
const SB_PROMPTS = 'storyboard_prompts.json'

// 存盘统一带元信息 { savedAt, source, items }，便于前端标明「这份记录是什么时候、怎么来的」
// 兼容早期只存纯数组的文件
function readSbPrompts(dir) {
  const raw = readJsonFile(path.join(dir, SB_PROMPTS), null)
  if (!raw) return { items: [], savedAt: 0, source: '' }
  if (Array.isArray(raw)) return { items: raw, savedAt: 0, source: 'legacy' }
  return {
    items: Array.isArray(raw.items) ? raw.items : [],
    savedAt: Number(raw.savedAt) || 0,
    source: String(raw.source || ''),
  }
}

function writeSbPrompts(dir, items, source) {
  const payload = { savedAt: Date.now(), source: String(source || 'manual'), items }
  fs.writeFileSync(path.join(dir, SB_PROMPTS), JSON.stringify(payload, null, 2), 'utf8')
  return payload
}

// 分镜提示词档位：basic 轻量（60～120 字一段）｜seedance25 文字分镜脚本（五字段，280～450 字）
const SB_RULES = ['basic', 'seedance25']
const SB_VIDEO_RULE_FILE = path.join(SKILLS_DIR, 'video', 'storyboard-seedance25.md')

function readVideoRule() {
  try { return fs.readFileSync(SB_VIDEO_RULE_FILE, 'utf8').trim() } catch { return '' }
}

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function parseModelArray(raw) {
  let text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const s = text.indexOf('['), e = text.lastIndexOf(']')
  if (s < 0 || e < s) throw new Error('模型未返回 JSON 数组：' + String(raw).slice(0, 200))
  try {
    const arr = JSON.parse(text.slice(s, e + 1))
    if (!Array.isArray(arr)) throw new Error('不是数组')
    return arr
  } catch (err) {
    throw new Error('提示词解析失败：' + err.message)
  }
}

// 分镜提示词 system：把分镜表转成可直接喂给 Seedance 的中文提示词
function buildStoryboardSystem(result, segs, style, rule = 'basic') {
  const chars = (Array.isArray(result.characters) ? result.characters : [])
    .map((c) => `${c.name || c.char_id}（${[c.appearance, c.clothing].filter(Boolean).join('，') || '以画面为准'}）`)
    .join('；') || '（无）'
  const scenes = (Array.isArray(result.scenes) ? result.scenes : [])
    .map((s) => `${s.scene_id || ''} ${s.description || ''}${s.environment ? '，' + s.environment : ''}`)
    .join('；') || '（无）'
  const props = (Array.isArray(result.props) ? result.props : [])
    .map((p) => `${p.name || ''}：${p.description || ''}`)
    .join('；') || '（无）'
  const rows = segs
    .map((s) => `${s.seg_no}. 时间 ${s.time_range || '未给'}｜景别画面：${s.shot || '未给'}｜剧情：${s.plot || '未给'}｜台词：${s.dialogue || '无'}`)
    .join('\n')
  const brief = `你是短剧分镜师，任务是把分镜表改写成「AI 视频生成提示词」。

【完整剧情】
${String(result.plot_full || '').slice(0, 1200) || '（未提供）'}

【人物设定】
${chars}

【场景设定】
${scenes}

【重要道具】
${props}

【台词全集】
${String(result.dialogue_full || '').slice(0, 900) || '（无）'}

【分镜表，共 ${segs.length} 镜】
${rows}`

  if (rule === 'seedance25') {
    const doc = readVideoRule()
    return `${brief}

【逐镜写作规范 · 必须逐条执行】
${doc || '（规范文件缺失，按此写：五字段分别是景别/机位/镜头、主体/动作、场景/光影、风格/画质、配音/音效，合计 280～450 字，台词逐字照搬）'}

【本片统一画面风格】
${style}

【输出格式 · 必须严格遵守】
只返回 JSON 数组，不要代码块，不要任何解释文字。每一镜是一个对象，五个字段**分开返回**，不要自己拼换行：

[{"seg_no":1,"duration":6,"frame":"景别／机位角度／运镜与起止","action":"主体与动作","scene":"场景与光影","style":"风格与画质","audio":"配音与音效"}]

字段说明：
- frame：景别／机位角度／运镜，三段用全角「／」隔开，只写一个主运镜。
- action：谁在做什么，精确到肢体与表情，含全身动力学链四层与服装发型。
- scene：光照落在皮肤上的分布 + 环境动态三到四项 + 前景中景背景空气四层。
- style：全片统一风格词 + 反 CG 三锁 + 画幅，逐镜同一组文字。
- audio：台词原文（有则逐字照搬，标角色名）→ 环境音 → 动作音；无台词写「无台词」。
- 所有字段都是纯文本，不得含换行符；不得出现「镜号」「时长」等额外字段。
- 五字段合计 280～450 字，六条必写内容全部覆盖。

数组必须正好 ${segs.length} 项，seg_no 与分镜表一一对应。`
  }

  return `${brief}

写作要求：
1. 为每一镜写一条中文提示词，只描述画面里发生什么，不写镜头分析、不写解释。
2. 每条包含：主体（谁，外貌与服装必须与人物设定完全一致）+ 具体动作与表情 + 环境与时间光线 + 镜头运动（推/拉/摇/移/跟/固定）+ 整体风格（${style}）。
3. 每条 60～120 字，不要出现「第X镜」「分镜」「提示词」这类词，不要用分号罗列，写成连贯描述。
4. 若该镜有台词，在提示词结尾写「，人物开口说话：台词内容」，台词不加引号，不要加语气描述。
5. 时长按台词量与动作量给 4～15 的整数秒；纯环境空镜给 4～5 秒；台词多的镜头给 8～12 秒。
6. 同一角色在不同镜头中的外貌、发型、服装描述必须逐字一致，不能换说法。

只返回 JSON 数组，不要代码块，不要任何解释文字：
[{"seg_no":1,"duration":5,"prompt":"..."}]
数组必须正好 ${segs.length} 项，seg_no 与分镜表一一对应。`
}

// 把五字段拼成固定格式的文字分镜脚本（首行无短横，其余四行带「- 」）
const SB_FIELDS = [
  ['景别/机位/镜头', 'frame', false],
  ['主体/动作', 'action', true],
  ['场景/光影', 'scene', true],
  ['风格/画质', 'style', true],
  ['配音/音效', 'audio', true],
]

function composeStoryboardPrompt(hit) {
  const hasField = SB_FIELDS.some(([, k]) => String(hit?.[k] ?? '').trim())
  if (!hasField) return String(hit?.prompt || '').trim()
  return SB_FIELDS
    .map(([label, key, dash]) => `${dash ? '- ' : ''}${label}：${String(hit[key] ?? '').trim().replace(/\s*\n+\s*/g, ' ') || '无'}`)
    .join('\n')
}

function mergeStoryboardPrompts(segs, arr) {
  return segs.map((s, i) => {
    const hit = arr.find((x) => Number(x?.seg_no) === Number(s.seg_no)) || arr[i] || {}
    const dur = Number(hit.duration)
    return {
      seg_no: s.seg_no,
      time_range: s.time_range || '',
      shot: s.shot || '',
      plot: s.plot || '',
      dialogue: s.dialogue || '',
      duration: Math.max(4, Math.min(15, Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 5)),
      prompt: composeStoryboardPrompt(hit),
    }
  })
}

app.get('/api/storyboard_prompts', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const sb = readSbPrompts(dir)
  res.json({ ok: true, items: sb.items, savedAt: sb.savedAt, source: sb.source })
}))

// 分镜提示词：一次让模型写整段镜头描述，输出长、耗时不比拆解短，同样走后台任务
async function runStoryboardPrompts(dir, p) {
  const result = readLatest(dir)
  const segs = Array.isArray(result.storyboard) ? result.storyboard : []
  const target = p.onlySeg ? segs.filter((s) => Number(s.seg_no) === p.onlySeg) : segs
  const out = await aiChat({ baseUrl: p.cfg.baseUrl, apiKey: p.cfg.apiKey, model: p.cfg.model, system: buildStoryboardSystem(result, target, p.style, p.rule) })
  recordUsage(dir, out.usage)

  const next = mergeStoryboardPrompts(target, parseModelArray(out.text))

  // 单镜重生成：与已有结果合并，不动其他镜头
  const prev = readSbPrompts(dir).items
  let items = next
  if (p.onlySeg) {
    const base = Array.isArray(prev) && prev.length ? prev : mergeStoryboardPrompts(segs, [])
    items = base.map((it) => next.find((n) => Number(n.seg_no) === Number(it.seg_no)) || it)
  }
  const saved = writeSbPrompts(dir, items, p.onlySeg ? 'ai-single' : 'ai')
  return { ok: true, items: saved.items, savedAt: saved.savedAt, source: saved.source, usage: out.usage, partial: !!p.onlySeg }
}

app.post('/api/storyboard_prompts', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const result = readLatest(dir)
  const segs = Array.isArray(result.storyboard) ? result.storyboard : []
  if (!segs.length) throw new Error('还没有分镜数据，请先在第 1 步完成拆解')

  const cfg = cfgFrom(req, { model: String(req.body?.model || '').trim() })
  if (!cfg.model) throw new Error('缺少剧本模型名')
  const style = String(req.body?.style || '写实电影感，浅景深，自然光').trim()
  const rule = SB_RULES.includes(String(req.body?.rule || '')) ? String(req.body.rule) : 'basic'
  const onlySeg = Number(req.body?.seg_no) || 0

  const target = onlySeg ? segs.filter((s) => Number(s.seg_no) === onlySeg) : segs
  if (!target.length) throw new Error('没有这个镜号')

  const key = `sb:${onlySeg || 'all'}`
  const cur = jobView(getJobState(dir, key))
  if (cur && cur.status === 'running') {
    return res.json({ ok: true, async: true, status: 'running', resumed: true, stage: cur.stage })
  }
  startJob(dir, key, () => runStoryboardPrompts(dir, { cfg, style, rule, onlySeg }))
  res.json({ ok: true, async: true, status: 'running' })
}))

app.post('/api/storyboard_prompt_save', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  // 演示数据只用于界面预览，任何情况下都不落盘，避免被当成真实结果继续往下跑
  if (req.body?.demo) throw new Error('当前是演示数据，不会写入记录；请先生成真实提示词再保存')
  const items = Array.isArray(req.body?.items) ? req.body.items : []
  if (!items.length) throw new Error('没有要保存的内容')
  const clean = items.map((it) => ({
    seg_no: Number(it.seg_no) || 0,
    time_range: String(it.time_range || ''),
    shot: String(it.shot || ''),
    plot: String(it.plot || ''),
    dialogue: String(it.dialogue || ''),
    duration: Math.max(4, Math.min(30, Number(it.duration) || 5)),
    prompt: String(it.prompt || '').trim(),
  }))
  const saved = writeSbPrompts(dir, clean, 'manual')
  res.json({ ok: true, items: saved.items, savedAt: saved.savedAt, source: saved.source })
}))

// ---------- 阶段六：视频生成（Seedance 异步任务） ----------
const VIDEO_PRICE_PER_SEC = { '480p': 0.24, '720p': 0.74, '1080p': 1.6, '4k': 3.2 }

// 视频配置：模型名必填；地址与 Key 复用出图那套（同平台），出图没填就回落到剧本那套
function videoCfgFrom(req) {
  const videoModel = String(req.body?.video_model || '').trim()
  if (!videoModel) throw new Error('缺少视频模型名，例如 doubao-seedance-2-5-260628')
  // 视频可以完全独立：优先视频自己的地址/Key，其次出图的，最后剧本的。
  // 不走 cfgFrom 的强校验，否则只配了视频平台、没配剧本 Key 时会被误拦
  const baseUrl = String(req.body?.video_base_url || '').trim()
    || String(req.body?.image_base_url || '').trim()
    || String(req.body?.base_url || req.body?.baseUrl || '').trim()
  const apiKey = String(req.body?.video_api_key || '').trim()
    || String(req.body?.image_api_key || '').trim()
    || String(req.body?.api_key || req.body?.apiKey || '').trim()
  if (!baseUrl) throw new Error('缺少视频 API 地址，请在「出图/视频模型」里填写')
  if (!apiKey) throw new Error('缺少视频 API Key，请在「出图/视频模型」里填写')
  return { baseUrl, apiKey, videoModel }
}

const clipsFile = (dir) => path.join(dir, 'clips', 'jobs.json')
const readJobs = (dir) => readJsonFile(clipsFile(dir), {})
function writeJobs(dir, jobs) {
  fs.mkdirSync(path.join(dir, 'clips'), { recursive: true })
  fs.writeFileSync(clipsFile(dir), JSON.stringify(jobs, null, 2), 'utf8')
}

// 读本地图片转 data URI，供首帧参考；模型不认时上层会降级
function localImageDataUri(dir, rel) {
  const abs = safePath(dir, String(rel))
  if (!fs.existsSync(abs)) return ''
  const ext = path.extname(abs).toLowerCase()
  const mime = ext === '.png' ? 'png' : ext === '.webp' ? 'webp' : 'jpeg'
  return `data:image/${mime};base64,${fs.readFileSync(abs).toString('base64')}`
}

// 参考图对照表：让模型知道「第几张图是谁」，这是多主体参考能对齐的关键
function refLegend(refs) {
  return refs.map((r, i) => `参考图${i + 1}＝${r.role || '参考'}「${r.name || '未命名'}」`).join('；')
}

// 参考图对画面的一致性约束，只对有该类参考的部分生效
function refConstraint(refs) {
  const roles = new Set(refs.map((r) => r.role))
  const lines = []
  if (roles.has('角色')) lines.push('人物的脸型、发型、服装、体态严格按对应角色设定图，不要换人')
  if (roles.has('场景')) lines.push('场景的空间结构、陈设位置、材质、色调与光位严格按对应场景图')
  if (roles.has('道具')) lines.push('道具的形制、比例、颜色、材质严格按对应道具图')
  return lines
}

const REF_MAX = 6

// 视频模型能力表（与前端 constants.js 的 VIDEO_MODELS 对齐，数值取自方舟官方文档）
// 前端已经按模型收紧过选项，这里再兜一道：旧参数、自定义模型、直接调接口的情况都能对上
const VIDEO_CAPS = {
  'doubao-seedance-2-5-260628': { maxDuration: 30, resolutions: ['480p', '720p', '1080p'], refMax: 30 },
  'doubao-seedance-2-0-260128': { maxDuration: 15, resolutions: ['480p', '720p', '1080p', '4k'], refMax: 9 },
  'doubao-seedance-2-0-fast-260128': { maxDuration: 15, resolutions: ['480p', '720p'], refMax: 9 },
  'doubao-seedance-2-0-mini-260615': { maxDuration: 15, resolutions: ['480p', '720p'], refMax: 9 },
}
const videoCapsOf = (m) => VIDEO_CAPS[String(m || '').trim()] || null

// 把要提交的清晰度/时长/参考图数量压到模型能力范围内，返回实际值与调整说明
function fitVideoParams(caps, { resolution, duration, refCount }) {
  const notes = []
  let res = resolution
  let dur = duration
  let count = refCount
  if (!caps) return { res, dur, count, notes }
  if (!caps.resolutions.includes(res)) {
    res = caps.resolutions.includes('720p') ? '720p' : caps.resolutions[0]
    notes.push(`该模型不支持 ${resolution}，已改用 ${res}`)
  }
  // 官方说明：带参考图时不支持 1080p / 4K
  if (count > 0 && (res === '1080p' || res === '4k')) {
    res = '720p'
    notes.push(`带参考图时 ${resolution} 不可用，已改用 720p`)
  }
  if (dur > caps.maxDuration) {
    dur = caps.maxDuration
    notes.push(`该模型单条最长 ${caps.maxDuration} 秒，已压到 ${dur} 秒`)
  }
  if (count > caps.refMax) {
    notes.push(`该模型最多 ${caps.refMax} 张参考图，超出的已略过`)
    count = caps.refMax
  }
  return { res, dur, count, notes }
}

// 按降级阶梯构造 content：带标注多图 → 多图无标注 → 单图 → 纯文字
function buildContent(prompt, refs, mode) {
  const content = []
  if (!refs.length || mode === 'text') {
    content.push({ type: 'text', text: prompt })
    return content
  }
  const use = mode === 'single' ? refs.slice(0, 1) : refs
  const legend = refLegend(use)
  const rules = refConstraint(use)
  const head = `【参考图对照】${legend}${rules.length ? '\n【一致性要求】' + rules.join('；') : ''}\n\n【镜头要求】\n${prompt}`
  content.push({ type: 'text', text: head })
  use.forEach((r, i) => {
    if (mode === 'labeled') {
      content.push({ type: 'text', text: `参考图${i + 1}：${r.role || '参考'}「${r.name || '未命名'}」` })
    }
    content.push({ type: 'image_url', image_url: { url: r.uri } })
  })
  return content
}

async function createVideoTask(cfg, { prompt, refs = [], ratio, duration, resolution, watermark, generateAudio }) {
  const url = `${String(cfg.baseUrl).replace(/\/$/, '')}/contents/generations/tasks`
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` }
  const base = {
    model: cfg.videoModel,
    ratio: ratio || '16:9',
    duration: Number(duration) || 5,
    resolution: resolution || '720p',
    watermark: !!watermark,
    generate_audio: generateAudio !== false,
  }
  // 阶梯逐级降级，保证「宁可少带图也别整镜失败」
  const ladder = refs.length
    ? ['labeled', ...(refs.length > 1 ? ['plain', 'single'] : ['single']), 'text']
    : ['text']
  let lastErr = ''
  for (let i = 0; i < ladder.length; i++) {
    const mode = ladder[i]
    const body = { ...base, content: buildContent(prompt, refs, mode) }
    let resp, data
    try {
      resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
      data = await resp.json().catch(() => ({}))
    } catch (e) {
      lastErr = e.message
      continue
    }
    if (resp.ok && data?.id) {
      // 本来就没选参考图时，纯文字是用户的选择，不算降级
      const degraded = !refs.length ? ''
        : mode === 'labeled' ? ''
          : mode === 'plain' ? 'nolabel'
            : mode === 'single' ? (refs.length > 1 ? 'single' : '')
              : 'text'
      return { taskId: data.id, degraded, mode, refUsed: mode === 'text' ? 0 : mode === 'single' ? 1 : refs.length }
    }
    lastErr = data?.error?.message || data?.message || `视频接口返回 ${resp.status}`
    // 认证/参数类错误换阶梯也没用，直接抛
    if ([401, 403, 404].includes(resp.status)) throw new Error(lastErr)
  }
  throw new Error(lastErr || '视频接口不接受本次请求')
}

app.post('/api/clip/start', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const cfg = videoCfgFrom(req)
  const segNo = Number(req.body?.seg_no)
  const prompt = String(req.body?.prompt || '').trim()
  if (!segNo) throw new Error('缺少镜号')
  if (!prompt) throw new Error('这一镜还没有提示词，请先生成或填写')

  const ratio = String(req.body?.ratio || '16:9')
  const resolution = String(req.body?.resolution || '720p').toLowerCase()
  const duration = Math.max(4, Math.min(30, Number(req.body?.duration) || 5))

  // 参考图：优先用 refs 数组（可含角色/场景/道具并带名称），退化兼容旧的 first_frame 单图
  let refs = []
  let skipped = 0
  let bytes = 0
  const REF_BYTES_MAX = 8 * 1024 * 1024
  const rawRefs = Array.isArray(req.body?.refs) ? req.body.refs : []
  for (const it of rawRefs.slice(0, REF_MAX)) {
    const rel = String(it?.path || '').trim()
    if (!rel) continue
    const uri = localImageDataUri(dir, rel)
    if (!uri) continue
    if (bytes + uri.length > REF_BYTES_MAX) { skipped += 1; continue }
    bytes += uri.length
    refs.push({
      uri,
      role: String(it?.role || it?.kind || '参考').slice(0, 8),
      name: String(it?.name || '').slice(0, 40),
      path: rel,
    })
  }
  const firstFrame = String(req.body?.first_frame || '').trim()
  if (!refs.length && firstFrame) {
    const uri = localImageDataUri(dir, firstFrame)
    if (uri) refs.push({ uri, role: '参考', name: '首帧', path: firstFrame })
  }

  const caps = videoCapsOf(cfg.videoModel)
  const fit = fitVideoParams(caps, { resolution, duration, refCount: refs.length })
  if (fit.count < refs.length) {
    refs = refs.slice(0, fit.count)
    skipped += 1
  }
  const useRes = fit.res
  const useDur = fit.dur
  const notes = fit.notes.slice()
  if (rawRefs.length > REF_MAX) notes.push(`参考图最多 ${REF_MAX} 张，超出的已略过`)

  const { taskId, degraded, mode, refUsed } = await createVideoTask(cfg, {
    prompt, refs, ratio, duration: useDur, resolution: useRes,
    watermark: !!req.body?.watermark,
    generateAudio: req.body?.generate_audio !== false,
  })

  const jobs = readJobs(dir)
  jobs[String(segNo)] = {
    seg_no: segNo, taskId, status: 'queued', prompt, ratio, duration: useDur, resolution: useRes,
    createdAt: Date.now(), error: '', file: '', degraded, mode,
    notes,
    refCount: refUsed,
    refSkipped: skipped,
    // 落盘实际用到的参考图，刷新页面后仍能回看「这条片子参考了哪几张图」
    refs: refs.slice(0, refUsed).map((r) => ({ path: r.path, role: r.role, name: r.name })),
    refNames: refs.slice(0, refUsed).map((r) => `${r.role}「${r.name}」`),
  }
  writeJobs(dir, jobs)
  res.json({ ok: true, seg_no: segNo, taskId, degraded, refUsed, refs: refs.length, skipped, notes, resolution: useRes, duration: useDur })
}))

// 轮询：把已完成的视频下载到本地（官方视频 URL 24 小时过期，必须落地）
app.post('/api/clip/poll', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const cfg = videoCfgFrom(req)
  const jobs = readJobs(dir)
  const base = `${String(cfg.baseUrl).replace(/\/$/, '')}/contents/generations/tasks`
  const headers = { Authorization: `Bearer ${cfg.apiKey}` }
  const active = Object.values(jobs).filter((j) => ['queued', 'running'].includes(j.status)).slice(0, 8)

  for (const job of active) {
    try {
      const r = await fetch(`${base}/${job.taskId}`, { headers })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) continue
      const st = String(d.status || job.status)
      job.status = st
      if (st === 'succeeded') {
        const vu = d?.content?.video_url
        if (vu) {
          const vr = await fetch(vu)
          if (!vr.ok) throw new Error(`下载视频失败 HTTP ${vr.status}`)
          const file = `seg_${String(job.seg_no).padStart(2, '0')}.mp4`
          fs.writeFileSync(path.join(dir, 'clips', file), Buffer.from(await vr.arrayBuffer()))
          job.file = `clips/${file}`
          job.error = ''
          const per = VIDEO_PRICE_PER_SEC[job.resolution] || 0.74
          recordUsage(dir, {
            type: 'video', model: cfg.videoModel, count: 1,
            cost: +(per * (Number(job.duration) || 5)).toFixed(4),
            label: `视频 第 ${job.seg_no} 镜`,
          })
        } else {
          job.status = 'failed'
          job.error = '任务成功但没有返回视频地址'
        }
      } else if (['failed', 'expired', 'cancelled'].includes(st)) {
        job.error = d?.error?.message || (st === 'expired' ? '任务超时' : '生成失败')
      }
    } catch (e) {
      job.error = e.message
    }
  }
  writeJobs(dir, jobs)
  const pending = Object.values(jobs).filter((j) => ['queued', 'running'].includes(j.status)).length
  res.json({ ok: true, jobs, pending })
}))

app.post('/api/clip/reset', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const segNo = String(Number(req.body?.seg_no) || '')
  const jobs = readJobs(dir)
  if (segNo && jobs[segNo]) delete jobs[segNo]
  writeJobs(dir, jobs)
  res.json({ ok: true, jobs })
}))

app.get('/api/clip_video', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const target = safePath(dir, path.join('clips', path.basename(String(req.query.name || ''))))
  if (!fs.existsSync(target)) throw new Error('视频片段不存在')
  res.type('video/mp4').sendFile(target)
}))

// ---------- 静态前端 ----------
app.use(express.static(PUBLIC_DIR))
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')))

app.listen(PORT, '0.0.0.0', () => {
  console.log(`视频拆解后端已启动: http://localhost:${PORT}`)
  console.log(`会话数据目录: ${DATA_DIR}`)
})
