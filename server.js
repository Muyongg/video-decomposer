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
  fs.mkdirSync(outDir, { recursive: true })
  const n = Math.max(1, Math.min(16, Number(count) || 8))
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

const SYSTEM_PROMPT = `你是一名专业视频内容分析师。我会提供一组按时间顺序排列的视频关键帧（图片）。请仅依据画面中可见的信息，对视频做完整拆解，不要编造画面里看不到的内容。

严格返回 JSON（不要用代码块包裹，不要任何解释文字），结构如下：
{
  "text_report": "完整文字剧本：按时间顺序描述剧情、场景、人物动作与台词",
  "storyboard": [{"seg_no":1,"time_range":"00:00-00:03","plot":"剧情要点","shot":"景别与画面","dialogue":"台词"}],
  "characters": [{"char_id":"C01","name":"角色名或外观代称","appearance":"外貌","clothing":"服装","personality":"气质"}],
  "scenes": [{"scene_id":"S01","description":"场景描述","environment":"室内外与光线"}],
  "props": [{"prop_id":"P01","name":"道具名","description":"外观与用途"}],
  "dialogue_full": "按顺序列出所有台词，每行：角色名：台词",
  "plot_full": "完整剧情梗概，200 字以内"
}
要求：只输出 JSON；字段齐全；数组可为空但键必须存在；char_id/scene_id/prop_id 用 C01/S01/P01 递增编号。`

function parseModelJson(raw) {
  let text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const s = text.indexOf('{'), e = text.lastIndexOf('}')
  if (s < 0 || e < s) throw new Error('模型未返回 JSON：' + String(raw).slice(0, 200))
  try { return JSON.parse(text.slice(s, e + 1)) } catch { throw new Error('模型返回的 JSON 无法解析') }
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

async function aiChat({ baseUrl, apiKey, model, system, images = [] }) {
  const url = `${String(baseUrl).replace(/\/$/, '')}/chat/completions`
  const content = [{ type: 'text', text: system }]
  for (const b64 of images) {
    content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } })
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content }], temperature: 0.3, max_tokens: 4096 }),
  })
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
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  })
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

app.get('/api/video', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const uploadDir = path.join(dir, 'uploads')
  const videos = []
  if (fs.existsSync(uploadDir)) {
    for (const f of fs.readdirSync(uploadDir)) {
      if (f.endsWith('.part') || /\.part\d+$/.test(f)) continue
      const p = path.join(uploadDir, f)
      if (fs.statSync(p).isFile()) videos.push({ name: f, size: fs.statSync(p).size })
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

// ---------- 阶段二：拆解 ----------
app.post('/api/decompose', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const videoName = path.basename(String(req.body?.video || ''))
  const videoPath = safePath(dir, path.join('uploads', videoName))
  if (!fs.existsSync(videoPath)) throw new Error('视频不存在，请重新上传')
  const { baseUrl, apiKey } = cfgFrom(req)
  const model = String(req.body?.model || '').trim()
  if (!model) throw new Error('缺少模型名')

  const framesDir = path.join(dir, 'frames', path.parse(videoName).name)
  const frames = await extractFrames(videoPath, framesDir, req.body?.frame_count || 8)
  const baseSystem = String(req.body?.system_prompt || '').trim() || SYSTEM_PROMPT
  const skill = getSkill(String(req.body?.skill || '').trim())
  const system = skill
    ? `${baseSystem}\n\n【必须遵守的剧本规范：${skill.name} v${skill.version}】\n以下规范只管剧本怎么写（格式、红线、时长、自检），不改变上面的 JSON 结构要求。\n\n${skill.content}`
    : baseSystem
  const { text: raw, usage } = await aiChat({ baseUrl, apiKey, model, system, images: frames })
  recordUsage(dir, { ...usage, label: '视频拆解' })
  const result = parseModelJson(raw)

  // 模型偶尔漏编号，补全后四视图才能按角色对上号
  const fillIds = (rows, key, prefix) => {
    if (!Array.isArray(rows)) return
    rows.forEach((r, i) => { if (!r?.[key]) r[key] = `${prefix}${String(i + 1).padStart(2, '0')}` })
  }
  fillIds(result.characters, 'char_id', 'C')
  fillIds(result.scenes, 'scene_id', 'S')
  fillIds(result.props, 'prop_id', 'P')
  // 换了新剧本，上一版的人物四视图不再沿用
  try { fs.rmSync(path.join(dir, 'characters.json'), { force: true }) } catch { /* ignore */ }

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

  res.json({
    ok: true, result, text_report: textReport, text_file: textFile,
    frames: frames.length, usage,
    skill: skill ? { id: skill.id, name: skill.name, version: skill.version } : null,
  })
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

// ---------- 阶段三A：人物三视图（单张 16:9 设定图） ----------
// 规范：左侧 1/3 面部特写 + 右侧 2/3 正面/侧面/背面全身，纯白背景、严格等比对齐
function charSheetPrompt(c) {
  const name = c.name || '未知角色'
  const desc = [c.appearance, c.clothing, c.personality].filter(Boolean).join('；') || '以视频画面为准'
  const fixed = `人物：${name}；外貌与穿搭：${desc}。全程保持同一张脸、同一套服装、同一发型。`
  const prompt = [
    '16:9横版构图，角色设定图（character sheet）。',
    '左侧1/3区域为超大高清面部特写，右侧2/3区域整齐排布同一角色的三张全身三视图，',
    '从左到右依次为正面（Front）、侧面（Profile）、背面（Back）三个维度的全身站姿视图，',
    '三个视图等高对齐、间距均匀。背景为纯白色背景，干净无阴影、无文字、无水印。',
    `角色设定：${name}；外貌与穿搭：${desc}。`,
    '视觉对齐：所有角度的比例必须严格一致，确保角色身高、五官位置、服装褶皱在不同视角下完美契合，',
    '同一张脸、同一发型、同一套服装，表情中性。',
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
    lock_strategy: '固定描述串逐字复用 + 同一张图内三视图对齐 + 重生成时以已有设定图作参考',
  })
}))

app.post('/api/gen_views', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const cfg = imageCfgFrom(req)
  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const c = chars.find((x) => x.char_id === req.body?.char_id) || chars[0]
  if (!c) throw new Error('没有人物数据，请先完成阶段二拆解')

  const { fixed, prompt } = charSheetPrompt(c)
  const charId = String(c.char_id || 'C01').replace(/[^\w\-]/g, '_')
  const outDir = path.join(dir, 'characters', charId)
  fs.mkdirSync(outDir, { recursive: true })

  // 已生成过就把它当参考图，重生成还是同一张脸
  let reference = null
  const prevFile = path.join(outDir, 'sheet.png')
  if (fs.existsSync(prevFile)) {
    reference = `data:image/png;base64,${fs.readFileSync(prevFile).toString('base64')}`
  }

  // 三视图固定 16:9 横版（左 1/3 特写 + 右 2/3 三视角），尺寸自动逐档回退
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
  recordUsage(dir, { type: 'image', model: cfg.imageModel, count: 1, cost: +IMAGE_PRICE_PER.toFixed(4), label: `人物三视图（${c.name || '角色'}）` })
  res.json({ ok: true, name: c.name || '未知角色', fixed_desc: fixed, prompt, views })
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
function assetPrompts(result, kind, ratio = '16:9') {
  const rows = Array.isArray(result[kind]) ? result[kind] : []
  const out = {}
  const word = RATIO_WORD[normRatio(ratio)] || RATIO_WORD['16:9']
  rows.forEach((r, i) => {
    const id = r.scene_id || r.prop_id || r.name || `${kind === 'scenes' ? 'S' : 'P'}${String(i + 1).padStart(2, '0')}`
    const desc = Object.entries(r).filter(([k]) => !['scene_id', 'prop_id'].includes(k)).map(([k, v]) => `${k}：${v}`).join('；')
    out[id] = kind === 'scenes'
      ? `空场景概念图，无人物，${r.description || desc}，电影级布光，写实风格，${word}`
      : `单件道具特写，${r.name || ''} ${r.description || desc}，纯色背景，产品级布光，写实风格，${word}`
  })
  return out
}

for (const kind of ['scenes', 'props']) {
  app.post(`/api/gen_${kind}_prompts`, wrap(async (req, res) => {
    const { dir } = sessionDir(req, res)
    const result = readLatest(dir)
    const ratio = normRatio(req.body?.size, kind === 'scenes' ? '16:9' : '1:1')
    res.json({ ok: true, ratio, prompts: { [kind]: assetPrompts(result, kind, ratio) } })
  }))

  app.post(`/api/gen_${kind}`, wrap(async (req, res) => {
    const { dir } = sessionDir(req, res)
    const cfg = imageCfgFrom(req)
    const ratio = normRatio(req.body?.size, kind === 'scenes' ? '16:9' : '1:1')
    const prompts = assetPrompts(readLatest(dir), kind, ratio)
    const ids = Object.keys(prompts)
    if (!ids.length) throw new Error(`拆解结果里没有${kind === 'scenes' ? '场景' : '道具'}数据`)
    const outDir = path.join(dir, kind)
    fs.mkdirSync(outDir, { recursive: true })
    const items = {}
    for (const id of ids) {
      const buf = await genImage(cfg, { prompt: prompts[id], ratio })
      const file = `${String(id).replace(/[^\w\-]/g, '_')}.png`
      fs.writeFileSync(path.join(outDir, file), buf)
      items[id] = `${kind}/${file}`
    }
    const n = Object.keys(items).length
    recordUsage(dir, { type: 'image', model: cfg.imageModel, count: n, cost: +(n * IMAGE_PRICE_PER).toFixed(4), label: `${kind === 'scenes' ? '场景' : '道具'}参考图` })
    res.json({ ok: true, ratio, [kind]: items })
  }))
}

app.get('/api/asset_image', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const target = safePath(dir, String(req.query.name || ''))
  if (!fs.existsSync(target)) throw new Error('图片不存在')
  res.type(path.extname(target)).sendFile(target)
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

// ---------- 阶段四：视频生成（占位，待接入 Seedance 异步接口） ----------
app.post('/api/clip/start', wrap((req, res) => {
  throw new Error('阶段④视频生成尚未接入：需要豆包 Seedance 异步任务接口，可后续补充')
}))
app.post('/api/clip/poll', wrap((req, res) => {
  throw new Error('阶段④视频生成尚未接入')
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
