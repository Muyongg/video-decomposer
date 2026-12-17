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

const SYSTEM_PROMPT = `你是一名资深分镜师兼场记。我会直接把一段视频交给你（不是图片序列）。请完整看完全片，按「镜头」逐镜还原它的拍摄方案，供他人照着复刻。只写画面和声音里确实存在的信息，不要编造。

严格返回 JSON（不要用代码块包裹，不要任何解释文字），结构如下：
{
  "shots": [{
    "seg_no": 1,
    "start": 0.0,
    "end": 3.2,
    "shot_size": "景别：大远景/远景/全景/中景/近景/特写/大特写",
    "camera": "机位与角度：平视/俯拍/仰拍/顶拍 + 正面/侧面/背面 + 手持或固定",
    "movement": "运镜：固定/推/拉/摇/移/跟/升降/环绕/手持晃动，写清起幅到落幅",
    "blocking": "角色站位与调度：谁在画面哪个位置、朝向、相对关系、进出画方向",
    "action": "动作：按先后顺序写身体动作、表情变化、与道具的接触",
    "dialogue": "本镜台词原文，无则填空字符串",
    "lighting": "光影：光源方向、软硬、色调、明暗对比",
    "scene": "本镜所在场景名",
    "plot": "本镜剧情要点，一句话"
  }],
  "characters": [{"char_id":"C01","name":"角色名或外观代称","appearance":"外貌","clothing":"服装","personality":"气质"}],
  "scenes": [{"scene_id":"S01","description":"场景描述","environment":"室内外与光线","at":12.5}],
  "props": [{"prop_id":"P01","name":"道具名","description":"外观与用途"}],
  "dialogue_full": "按时间顺序列出所有台词，每行：mm:ss 角色名：台词",
  "plot_full": "完整剧情梗概，200 字以内"
}

硬性要求：
- 只输出 JSON；上述键必须齐全；数组可为空但键不能少。
- shots 按时间顺序排列，seg_no 从 1 递增；start/end 是全片的秒数（数字，不是字符串），相邻镜头尽量首尾相接，镜头切在哪里就断在哪里，不要把多个镜头并成一条。
- 每个镜头的时长（end - start）不能超过 30 秒；遇到一个持续超过 30 秒的连续画面，必须按 30 秒上限切成多个镜头，每段仍是独立的一条 shot。
- 每个字段都要短：shot_size/camera/movement 各不超过 20 字，blocking/action 各不超过 60 字，lighting 不超过 30 字。宁可简洁也不要漏镜头。
- scenes[].at 填「这个场景第一次清晰出现的全片秒数」（数字）；无法判断填 0。
- char_id/scene_id/prop_id 用 C01/S01/P01 递增编号；同一人物、场景、道具在全片只保留一条，不要按镜头重复列。
- 台词听不清就写「（听不清）」，不要臆造。`

function parseModelJson(raw) {
  let text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const s = text.indexOf('{'), e = text.lastIndexOf('}')
  if (s < 0 || e < s) throw new Error('模型未返回 JSON：' + String(raw).slice(0, 200))
  try { return JSON.parse(text.slice(s, e + 1)) } catch { throw new Error('模型返回的 JSON 无法解析') }
}

// ---------- 视频直传解析（不再本地抽帧、不再分批） ----------
// 原片交给方舟 Files API，由平台在服务端按 fps 摘帧，Chat API 用 file_id 引用整段视频。
// 好处：模型看的是连续影像而非孤立静帧，运镜、动作、站位才读得出来；时间戳由平台给，不用我们推算。
const FILE_CACHE = 'video_files.json'

function readFileCache(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, FILE_CACHE), 'utf8')) || {} } catch { return {} }
}

// 同一个视频只传一次：file_id 默认存 7 天，重复拆解直接复用
async function ensureVideoFile(dir, cfg, videoName, videoPath, stage) {
  const cache = readFileCache(dir)
  const size = fs.statSync(videoPath).size
  const hit = cache[videoName]
  if (hit && hit.size === size && hit.fileId && Number(hit.expireAt) > Date.now() / 1000 + 3600) {
    const st = await fileStatus(cfg, hit.fileId).catch(() => null)
    if (st === 'active') return hit.fileId
  }

  stage('uploading')
  const fps = pickFps(await videoDuration(videoPath).catch(() => 0))
  const form = new FormData()
  form.append('purpose', 'user_data')
  form.append('file', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), videoName)
  form.append('preprocess_configs[video][model]', cfg.model)
  form.append('preprocess_configs[video][fps]', String(fps))

  let res
  try {
    res = await fetch(`${cfg.baseUrl}/files`, {
      method: 'POST', headers: { Authorization: `Bearer ${cfg.apiKey}` }, body: form,
    })
  } catch (e) { throw netError(e, '视频上传接口') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error?.message || `视频上传失败（HTTP ${res.status}）：请确认所用的剧本模型支持视频理解，且账号已开通该模型`)
  }
  const fileId = data?.id
  if (!fileId) throw new Error('视频上传后未返回 file_id')

  stage('preprocess')
  const t0 = Date.now()
  for (;;) {
    const st = await fileStatus(cfg, fileId)
    if (st === 'active') break
    if (st === 'failed') throw new Error('平台预处理这段视频失败，可能是格式或时长不受支持，建议先转成 mp4（H.264）再试')
    if (Date.now() - t0 > 5 * 60 * 1000) throw new Error('平台预处理超时，请稍后重试')
    await new Promise((r) => setTimeout(r, 2000))
  }

  cache[videoName] = { fileId, size, fps, expireAt: Number(data.expire_at) || (Date.now() / 1000 + 6 * 86400), at: Date.now() }
  try { fs.writeFileSync(path.join(dir, FILE_CACHE), JSON.stringify(cache, null, 2), 'utf8') } catch { /* ignore */ }
  return fileId
}

async function fileStatus(cfg, fileId) {
  let res
  try {
    res = await fetch(`${cfg.baseUrl}/files/${encodeURIComponent(fileId)}`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
    })
  } catch (e) { throw netError(e, '文件状态查询') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || `查询视频处理状态失败（HTTP ${res.status}）`)
  return data?.status || 'processing'
}

// 摘帧密度：太短看不清运镜，太密费用直线上升。目标 120 帧上下，短视频自动加密
function pickFps(duration) {
  const d = Number(duration) || 0
  if (!d) return 0.5
  return Math.min(1, Math.max(0.05, +(120 / d).toFixed(3)))
}

// ---------- 台词提取：把音轨单独送进「能听声音」的模型转写 ----------
// 方舟的视频预处理只按 fps 抽帧，音轨默认丢弃；文档写明 video.model 必须指定为支持音频理解的模型，平台才会处理音频。
// 所以拆解模型（视觉）根本听不到台词，dialogue 字段只能靠看嘴型猜。这里另走一路：抽音轨 → 全模态模型转写 → 按时间对齐回分镜。
const AUDIO_MODELS = ['doubao-seed-2-0-lite-260428', 'doubao-seed-2-1-lite-260915', 'doubao-seed-2-0-mini-260428']
const ASR_VERSION = 3

const ASR_PROMPT = (chars) => `把这段音频里所有人声逐句转写成文字，供分镜核对台词。只输出 JSON 数组，不要代码块和解释。

元素结构：{"start": 起始秒（数字，保留两位小数）, "end": 结束秒, "speaker": 说话人, "text": 台词原文}

要求：
- 逐字转写，保留口语、语气词、口音用字，不要润色、不要改写、不要省略。
- 一句一条，按时间顺序排；单条不超过 20 个字，遇到逗号、停顿就断开，宁可多切几条也不要糊成一长段。
- speaker：${chars ? `已知人物有「${chars}」。能从声音特征与上下文判断是谁，就写人物名；判断不了就用「男声A」「女声B」这类代称，不要瞎猜。` : '判断不了就用「男声A」「女声B」这类代称。'}
- 每一条都必须有 speaker，不许留空；同一段换人说话时要换 speaker。
- 听不清的片段用「（听不清）」占位，不要编造。
- 整段没有人声就返回 []。`

// 视频里到底有没有音轨（纯静音画面走 ASR 只会白烧钱）
async function hasAudioStream(file) {
  const info = await runFfmpeg(['-i', file])
  return /Stream #\d+:\d+(?:\[[^\]]*\])?.*: Audio:/.test(info)
}

// 抽一条单声道 16k mp3：体积小、识别率够，方舟音频理解直接认
async function extractAudio(dir, videoPath, videoName) {
  const outDir = path.join(dir, 'audio')
  fs.mkdirSync(outDir, { recursive: true })
  const out = path.join(outDir, `${path.parse(videoName).name}.mp3`)
  if (fs.existsSync(out) && fs.statSync(out).size > 1024) return out
  await runFfmpeg(['-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k', out])
  return fs.existsSync(out) && fs.statSync(out).size > 1024 ? out : ''
}

async function uploadAudioFile(cfg, audioPath) {
  const form = new FormData()
  form.append('purpose', 'user_data')
  form.append('file', new Blob([fs.readFileSync(audioPath)], { type: 'audio/mpeg' }), path.basename(audioPath))
  let res
  try {
    res = await fetch(`${cfg.baseUrl}/files`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.apiKey}` }, body: form })
  } catch (e) { throw netError(e, '音频上传接口') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || `音频上传失败（HTTP ${res.status}）`)
  const fileId = data?.id
  if (!fileId) throw new Error('音频上传后未返回 file_id')
  for (let i = 0; i < 80; i++) {
    const st = await fileStatus(cfg, fileId)
    if (st === 'active') return fileId
    if (st === 'failed') throw new Error('平台预处理音频失败')
    await new Promise((r) => setTimeout(r, 1200))
  }
  throw new Error('音频预处理超时')
}

// 从模型回复里挖出 JSON 数组；时间戳可能是字符串，统一转数字
function parseAsrLines(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const s = text.indexOf('['), e = text.lastIndexOf(']')
  if (s < 0 || e < s) return []
  let arr
  try { arr = JSON.parse(text.slice(s, e + 1)) } catch { return [] }
  if (!Array.isArray(arr)) return []
  return arr.map((it) => ({
    start: Number(it?.start) || 0,
    end: Number(it?.end) || 0,
    speaker: String(it?.speaker || '').trim(),
    text: String(it?.text || '').trim(),
  })).filter((l) => l.text && !/^[（(]?无[)）]?$/.test(l.text)).sort((a, b) => a.start - b.start)
}

async function transcribeDialogue(dir, cfg, videoPath, videoName, characters) {
  const cacheFile = path.join(dir, 'audio', `${path.parse(videoName).name}.asr.json`)
  const cached = (() => {
    try { return JSON.parse(fs.readFileSync(cacheFile, 'utf8')) } catch { return null }
  })()
  if (cached && cached.version === ASR_VERSION && Array.isArray(cached.lines)) {
    return { lines: cached.lines, note: String(cached.note || '') }
  }

  if (!(await hasAudioStream(videoPath))) {
    return { lines: [], note: '这段视频没有音轨，台词无从提取' }
  }
  const audioPath = await extractAudio(dir, videoPath, videoName)
  if (!audioPath) return { lines: [], note: '音轨抽取失败，台词未提取' }

  const fileId = await uploadAudioFile(cfg, audioPath)
  const names = (Array.isArray(characters) ? characters : [])
    .map((c) => String(c?.name || '').trim()).filter(Boolean).slice(0, 12).join('、')
  const prompt = ASR_PROMPT(names)

  let lastErr = ''
  for (const model of AUDIO_MODELS) {
    let res
    try {
      res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: [
            { type: 'input_audio', input_audio: { file_id: fileId } },
            { type: 'text', text: prompt },
          ] }],
          max_tokens: 8192,
        }),
        signal: AbortSignal.timeout(600000),
      })
    } catch (e) {
      lastErr = netError(e, '音频转写接口').message
      continue
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      lastErr = data?.error?.message || `音频转写失败（HTTP ${res.status}）`
      continue
    }
    const lines = parseAsrLines(data?.choices?.[0]?.message?.content)
    const u = data?.usage || {}
    recordUsage(dir, {
      type: 'chat', model,
      inputTokens: Number(u.prompt_tokens) || 0,
      outputTokens: Number(u.completion_tokens) || 0,
      cost: 0, label: '台词提取（音频转写）',
    })
    const note = lines.length ? '' : '音频里没识别到人声'
    try {
      fs.writeFileSync(cacheFile, JSON.stringify({ version: ASR_VERSION, model, lines, note }, null, 2), 'utf8')
    } catch { /* ignore */ }
    return { lines, note }
  }
  return { lines: [], note: `台词提取失败：${lastErr || '当前账号没有可用的音频理解模型'}` }
}

// ASR 只能听声音、认不出脸，初始说话人只能是 spk0/spk1 这类代称。
// 这里用一次纯文本调用，拿「人物表 + 每镜画面里谁在场 + 台词里的称呼」把代称映射到具体人物。
function normalizeSpeaker(name, charNames) {
  const n = String(name || '').trim()
  if (!n) return ''
  const hit = charNames.find((c) => c && (n === c || n.includes(c) || c.includes(n)))
  return hit || n
}

async function assignSpeakers(dir, cfg, characters, shots, lines) {
  if (!Array.isArray(lines) || !lines.length) return lines
  const charNames = (Array.isArray(characters) ? characters : [])
    .map((c) => String(c?.name || '').trim()).filter(Boolean)
  // 已经把人物名认出来的，先统一成人物表里的标准名
  let out = lines.map((l) => ({ ...l, speaker: normalizeSpeaker(l.speaker, charNames) }))
  const labels = Array.from(new Set(out.map((l) => l.speaker).filter((s) => /^spk\d+$/i.test(s))))
  // 有些句子模型没给说话人，单独按下标问一遍
  const blank = out.map((l, i) => (l.speaker ? -1 : i)).filter((i) => i >= 0)
  if (!labels.length && !blank.length) return out

  const chars = (Array.isArray(characters) ? characters : []).map((c) => {
    const bits = [c?.appearance, c?.clothing, c?.personality].filter(Boolean).join('，')
    return `${c?.name || c?.char_id || '人物'}：${bits || '以画面为准'}`
  }).join('\n') || '（无）'
  const rows = (Array.isArray(shots) ? shots : []).map((s) => {
    const bits = [
      s.action && `画面动作：${s.action}`,
      s.blocking && `站位：${s.blocking}`,
      s.plot && `剧情：${s.plot}`,
    ].filter(Boolean).join('｜')
    return `${s.seg_no}. ${s.time_range || ''}｜${bits || '（无画面描述）'}`
  }).join('\n')
  const linesText = out.map((l, i) => `[${i}] ${Number(l.start).toFixed(2)}-${Number(l.end).toFixed(2)} ${l.speaker || '（未标说话人）'}：${l.text}`).join('\n')

  const system = `你是场记。下面是一段视频的台词转写，说话人还没有名字，用 ${labels.join('、')} 代指。

【人物表】
${chars}

【分镜画面（什么时候、画面里出现了谁、在做什么）】
${rows}

【逐句台词】
${linesText}

任务：把每个说话人代称对应到人物表里的某个人物。
判断依据：
1. 这句台词出现在哪一镜，那一镜画面里出现了谁——只有一个人在说话时就是他。
2. 台词里点名的称呼（爸、妈、老二、李国生……）和人物关系。
3. 台词内容与人物身份是否吻合（谁在讨债、谁在劝、谁在辩解）。
4. 同一个代称在全片只能对应同一个人物，不能一会在 A 一会在 B。

另外台词里标着「（未标说话人）」的句子，请按句子下标（就是行首方括号里的数字）一并判断是谁说的。

只返回一个 JSON 对象，不要代码块，不要解释：
{"spk":{"spk0":"人物名"},"lines":{"12":"人物名"}}
判断不了的值留空字符串。`

  let text = ''
  try {
    const r = await aiChat({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model, system, maxTokens: 800 })
    text = String(r.text || '')
    recordUsage(dir, { ...r.usage, label: '说话人归属' })
  } catch { return out }

  let raw = {}
  try {
    const s = text.indexOf('{'), e = text.lastIndexOf('}')
    if (s >= 0 && e > s) raw = JSON.parse(text.slice(s, e + 1)) || {}
  } catch { return out }

  // 兼容两种返回：{"spk0":"x","lines":{...}} 与扁平的 {"spk0":"x"}
  const spkMap = raw?.spk && typeof raw.spk === 'object' ? raw.spk : raw
  const lineMap = raw?.lines && typeof raw.lines === 'object' ? raw.lines : {}

  const mapped = out.map((l, i) => {
    const key = String(l.speaker || '')
    const candidates = []
    if (/^spk\d+$/i.test(key)) candidates.push(spkMap[key])
    if (!key || /^spk\d+$/i.test(key)) candidates.push(lineMap[String(i)])
    const name = candidates.map((x) => normalizeSpeaker(x, charNames)).find((x) => x && !/^spk\d+$/i.test(x))
    return name ? { ...l, speaker: name } : l
  })

  // 一次没问全：把还空着的句子单独再问一遍（带上下文），比按上一句硬套可靠
  return resolveBlankSpeakers(dir, cfg, characters, shots, mapped)
}

// 只问「这几句是谁说的」，上下文一并给出；返回结果直接改进 lines
async function resolveBlankSpeakers(dir, cfg, characters, shots, lines) {
  const blanks = lines.map((l, i) => (l.speaker ? -1 : i)).filter((i) => i >= 0)
  if (!blanks.length) return lines
  const charNames = (Array.isArray(characters) ? characters : [])
    .map((c) => String(c?.name || '').trim()).filter(Boolean)
  if (!charNames.length) return lines

  const shotOf = (t) => (Array.isArray(shots) ? shots : []).find((s) => t >= Number(s.start) - 0.35 && t <= Number(s.end) + 0.35) || null
  const blockFor = (i) => {
    const l = lines[i]
    const s = shotOf(Number(l.start) || 0)
    const ctx = [i - 1, i + 1].filter((k) => k >= 0 && k < lines.length)
      .map((k) => `  ${lines[k].speaker ? lines[k].speaker + '：' : '（未标）：'}${String(lines[k].text).slice(0, 60)}`)
      .join('\n')
    return `[${i}] ${Number(l.start).toFixed(2)}-${Number(l.end).toFixed(2)} 台词：${String(l.text).slice(0, 120)}
  所在镜头：${s ? `${s.seg_no}｜${s.action || ''}｜站位：${s.blocking || ''}` : '（未知）'}
  上下文：
${ctx || '  （无）'}`
  }
  const system = `这段视频的台词里，下面这些句子还没标出说话人。请判断每一句是谁说的。

【可选人物】（只能用这里面的名字）
${charNames.join('、')}

【待判断】
${blanks.map(blockFor).join('\n\n')}

判断依据：这句话所在镜头画面里出现了谁、在做什么；台词里点名的称呼和人物关系；内容的立场（谁在讨要、谁在辩解、谁在劝架）。
每一句都必须给答案，不能留空。只返回 JSON，键是方括号里的下标，值是人物名，不要代码块不要解释：
{"${blanks[0]}":"人物名"}`

  let text = ''
  try {
    const r = await aiChat({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model, system, maxTokens: 800 })
    text = String(r.text || '')
    recordUsage(dir, { ...r.usage, label: '说话人归属（补空）' })
  } catch { return lines }

  let map = {}
  try {
    const s = text.indexOf('{'), e = text.lastIndexOf('}')
    if (s >= 0 && e > s) map = JSON.parse(text.slice(s, e + 1)) || {}
  } catch { return lines }

  return lines.map((l, i) => {
    if (l.speaker) return l
    const name = normalizeSpeaker(map[String(i)], charNames)
    return name && charNames.includes(name) ? { ...l, speaker: name } : l
  })
}

// 把转写结果按时间落回各镜：一句台词归到它中点所在的那一镜
// 人物表里常是「中年男子（老二/李阳）」这种长名，台词前缀取真正的名字就够了
function shortPersonName(name) {
  const n = String(name || '').trim()
  if (!n) return ''
  const m = n.match(/[（(]([^）)]*)[）)]/)
  const before = n.split(/[（(]/)[0].trim()
  const inner = (m ? m[1] : '').split(/[\/／、,，]/).map((x) => x.trim()).filter(Boolean)
  const innerLast = inner.length ? inner[inner.length - 1] : ''
  const generic = /男子|女子|男人|女人|男性|女性|男孩|女孩|老人|老者|少年|身影|路人|群众/.test(before)
  const pick = generic && innerLast ? innerLast : before
  return pick.length > 10 ? pick.slice(0, 10) : pick
}

// 人物称呼表：人物表里的名字常带描述性前缀（「中年男子（老二/李阳）」），
// 模型照着前缀写，就会把主体写成「西装男子」「斗篷女子」这种没有姓名的代称。
// 这里统一给出「干净姓名 + 原名 + 外观」，分镜提示词只许用干净姓名。
function buildCastList(result) {
  return (Array.isArray(result?.characters) ? result.characters : [])
    .map((c) => {
      const full = String(c.name || c.char_id || '').trim()
      const short = shortPersonName(full) || full
      const look = [c.appearance, c.clothing].filter(Boolean).join('，')
      return { short, full, look }
    })
    .filter((x) => x.short)
}

function applyDialogue(shots, lines) {
  if (!Array.isArray(lines) || !lines.length) return
  const bucket = new Map() // seg_no -> [{ speaker, text }]
  const push = (seg, speaker, text) => {
    const t = String(text || '').trim()
    if (!t) return
    if (!bucket.has(seg)) bucket.set(seg, [])
    bucket.get(seg).push({ speaker: speaker || '', text: t })
  }

  for (const l of lines) {
    const ls = Number(l.start) || 0
    const le = Math.max(Number(l.end) || ls, ls)
    const spk = l.speaker && !/^spk\d+$/i.test(l.speaker) ? l.speaker : ''
    // 找这句落在哪些镜头里，按时间重叠加权
    const hits = (Array.isArray(shots) ? shots : [])
      .map((s) => ({
        seg: s.seg_no,
        ov: Math.max(0, Math.min(le, Number(s.end) || 0) - Math.max(ls, Number(s.start) || 0)),
      }))
      .filter((h) => h.ov > 0.2)
    if (!hits.length) {
      // 完全落在镜头缝隙里，归最近的一镜，别把台词丢了
      let best = shots[0]
      for (const s of shots) {
        if (Math.abs(Number(s.start) - ls) < Math.abs(Number(best.start) - ls)) best = s
      }
      if (best) push(best.seg_no, spk, l.text)
      continue
    }
    if (hits.length === 1) {
      push(hits[0].seg, spk, l.text)
      continue
    }
    // 一句横跨多镜：按标点拆成小句，再按各镜时长比例分过去，避免整段只落一镜
    let clauses = String(l.text).split(/(?<=[。！？!?；;])/).map((x) => x.trim()).filter(Boolean)
    if (clauses.length < hits.length) {
      clauses = String(l.text).split(/(?<=[，。！？!?；;、])/).map((x) => x.trim()).filter(Boolean)
    }
    if (clauses.length < hits.length) {
      // 连标点都没有（ASR 常把整段合成一句）：按各镜时长占比切字数，至少不让别的镜头空着
      const chars = Array.from(String(l.text).trim())
      const totalOv = hits.reduce((a, h) => a + h.ov, 0) || 1
      // 切口别落在字中间：往后找最近的语气词/标点，读起来才像人话
      const snap = (idx) => {
        for (let d = 0; d <= 8; d++) {
          for (const j of [idx + d, idx - d]) {
            if (j <= 0 || j >= chars.length) continue
            if (/[，。！？!?；;、啊呢吧吗嘛呀哦]/.test(chars[j - 1])) return j
          }
        }
        return idx
      }
      let cursor = 0
      hits.forEach((h, idx) => {
        const left = hits.length - idx - 1
        const raw = idx === hits.length - 1
          ? chars.length
          : Math.max(1, Math.min(chars.length - left, Math.round(chars.length * h.ov / totalOv) + cursor))
        const cut = idx === hits.length - 1 ? chars.length : snap(raw)
        const want = Math.max(0, cut - cursor)
        if (want > 0) push(h.seg, spk, chars.slice(cursor, cursor + want).join(''))
        cursor += want
      })
      continue
    }
    const total = hits.reduce((a, h) => a + h.ov, 0) || 1
    let rest = clauses.slice()
    hits.forEach((h, idx) => {
      const left = hits.length - idx - 1
      const want = idx === hits.length - 1
        ? rest.length
        : Math.max(1, Math.min(rest.length - left, Math.round(clauses.length * h.ov / total)))
      push(h.seg, spk, rest.slice(0, want).join(''))
      rest = rest.slice(want)
    })
    if (rest.length) push(hits[hits.length - 1].seg, spk, rest.join(''))
  }

  // ASR 有结果就以它为准：没人说话的镜头不再保留模型猜的台词
  for (const s of shots) {
    const parts = bucket.get(s.seg_no) || []
    // 同一个人连着说，合成一句，不要每个小句都重复一遍名字
    const merged = []
    for (const p of parts) {
      const last = merged[merged.length - 1]
      if (last && last.speaker === p.speaker) last.text += p.text
      else merged.push({ ...p })
    }
    s.dialogue = merged.map((p) => {
      const who = shortPersonName(p.speaker)
      return who ? `${who}：${p.text}` : p.text
    }).join('；')
  }
}

// 按模型给的时间点取该镜头的代表画面，供场景参考图和分镜首帧使用
async function grabFrameAt(videoPath, outFile, atSec) {
  const t = Math.max(0, Number(atSec) || 0)
  await runFfmpeg([
    '-y', '-ss', t.toFixed(2), '-i', videoPath,
    '-frames:v', '1', '-vf', 'scale=768:-2', '-q:v', '5', outFile,
  ])
  return fs.existsSync(outFile)
}

function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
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
  const name = e?.name || e?.cause?.name || ''
  const isTimeout = ['ETIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ABORT_ERR'].includes(code)
    || ['TimeoutError', 'AbortError'].includes(name)
  if (isTimeout) {
    return new Error(`${what}响应超时（已走流式请求，但整体仍未在时限内完成，通常是这一批内容太长或模型太慢）。请缩短这一批的分镜数量或换更快的模型重试`)
  }
  const tail = code === 'ECONNREFUSED' ? '（目标端口拒绝连接）'
    : code === 'ENOTFOUND' ? '（域名解析不到）'
      : code ? `（${code}）` : ''
  return new Error(`连不上${what}${tail}，请检查 API 地址是否正确、网络是否需要代理`)
}

async function aiChat({ baseUrl, apiKey, model, system, images = [], videoFileId = '', maxTokens = 4096, timeout = 600000 }) {
  const url = `${String(baseUrl).replace(/\/$/, '')}/chat/completions`
  // 视频必须放在文本之前：先给素材，再给要求
  const content = []
  if (videoFileId) content.push({ type: 'video_url', video_url: { file_id: videoFileId } })
  content.push({ type: 'text', text: system })
  for (const b64 of images) {
    content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } })
  }
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }
  const payload = (stream) => {
    const b = { model, messages: [{ role: 'user', content }], temperature: 0.3, max_tokens: maxTokens }
    if (stream) { b.stream = true; b.stream_options = { include_usage: true } }
    return JSON.stringify(b)
  }
  const ask = async (stream) => {
    try {
      return await fetch(url, {
        method: 'POST', headers, body: payload(stream),
        signal: AbortSignal.timeout(timeout),
      })
    } catch (e) { throw netError(e, '模型接口') }
  }

  // 默认走流式：长输出时响应头立刻返回，不会像非流式那样等整段生成完才给头，
  // 因此不会被 undici 默认 300s 的 headersTimeout 掐断（这也是一直“响应超时”的根因）
  let res = await ask(true)
  if (!res.ok) {
    // 个别兼容层不认 stream 参数：退回非流式再试一次
    const first = await res.json().catch(() => ({}))
    if (![400, 404, 422, 500, 501].includes(res.status)) {
      throw new Error(first?.error?.message || first?.message || `AI 接口返回 ${res.status}`)
    }
    res = await ask(false)
    if (!res.ok) {
      const second = await res.json().catch(() => ({}))
      throw new Error(second?.error?.message || second?.message || first?.error?.message || `AI 接口返回 ${res.status}`)
    }
  }

  let text = ''
  let usage = {}
  const ctype = String(res.headers.get('content-type') || '')
  if (res.body && !/application\/json/i.test(ctype)) {
    const reader = res.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buf = ''
    for (;;) {
      let chunk
      try { chunk = await reader.read() } catch (e) { throw netError(e, '模型接口') }
      if (chunk.done) break
      buf += decoder.decode(chunk.value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith('data:')) continue
        const s = line.slice(5).trim()
        if (!s || s === '[DONE]') continue
        let j
        try { j = JSON.parse(s) } catch { continue }
        if (j?.usage) usage = j.usage
        const delta = j?.choices?.[0]?.delta
        if (delta?.content) text += delta.content
      }
    }
  } else {
    const data = await res.json().catch(() => ({}))
    text = data?.choices?.[0]?.message?.content || ''
    usage = data?.usage || {}
  }
  if (typeof text !== 'string' || !text.trim()) throw new Error('AI 接口未返回文本内容')
  const u = usage || {}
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
// 模型可能给秒数，也可能只给 "mm:ss-mm:ss" 字符串，两种都收
function toSec(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const s = String(v ?? '').trim()
  if (!s) return NaN
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s)
  if (!m) return NaN
  return (Number(m[1]) || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

// Seedance 单条视频最长 30 秒：拆解出的镜头超过 30 秒就按上限切分，保证每镜都在可生成范围内
const MAX_SHOT_SEC = 30

function splitLongShots(shots) {
  const out = []
  for (const s of shots) {
    const len = s.end - s.start
    if (len <= MAX_SHOT_SEC + 0.01) { out.push(s); continue }
    const n = Math.ceil(len / MAX_SHOT_SEC)
    for (let k = 0; k < n; k++) {
      const start = +(s.start + k * MAX_SHOT_SEC).toFixed(2)
      const end = k === n - 1 ? s.end : +(start + MAX_SHOT_SEC).toFixed(2)
      out.push({
        ...s,
        start,
        end,
        time_range: `${mmss(start)}-${mmss(end)}`,
        plot: n > 1 ? `${String(s.plot || '')}（${k + 1}/${n}）`.trim() : s.plot,
      })
    }
  }
  return out.map((s, i) => ({ ...s, seg_no: i + 1 }))
}

// 逐镜文字抄本（模型没自带 text_report 时用它，台词补完后再重建一次）
function buildShotReport(shots) {
  return (Array.isArray(shots) ? shots : []).map((s) => [
    `【镜头 ${s.seg_no}｜${s.time_range}｜${s.shot_size || '景别未标'}】`,
    s.camera && `机位：${s.camera}`,
    s.movement && `运镜：${s.movement}`,
    s.scene && `场景：${s.scene}`,
    s.blocking && `站位：${s.blocking}`,
    s.action && `动作：${s.action}`,
    s.dialogue && `台词：${s.dialogue}`,
    s.lighting && `光影：${s.lighting}`,
    s.plot && `剧情：${s.plot}`,
  ].filter(Boolean).join('\n')).join('\n\n')
}

// 把模型输出整理成下游一直在用的结构：storyboard 逐镜一条，附机位/运镜/站位/动作
function normalizeAnalysis(parsed, duration) {
  const raw = Array.isArray(parsed?.shots) ? parsed.shots
    : Array.isArray(parsed?.storyboard) ? parsed.storyboard : []
  if (!raw.length) throw new Error('模型没有返回任何镜头，请重试；若多次如此，换一个支持视频理解的模型')

  const orderedRaw = raw.map((s, i) => {
    const range = String(s?.time_range || '')
    const [ra, rb] = range.split(/\s*[-–~至]\s*/)
    let start = toSec(s?.start)
    let end = toSec(s?.end)
    if (!Number.isFinite(start)) start = toSec(ra)
    if (!Number.isFinite(end)) end = toSec(rb)
    if (!Number.isFinite(start)) start = duration ? (duration * i) / raw.length : i * 3
    if (!Number.isFinite(end) || end <= start) end = start + 3
    if (duration) { start = Math.min(start, duration); end = Math.min(end, duration) }
    const shotSize = String(s?.shot_size || '').trim()
    const camera = String(s?.camera || '').trim()
    const movement = String(s?.movement || '').trim()
    return {
      seg_no: i + 1,
      start: +start.toFixed(2),
      end: +end.toFixed(2),
      time_range: `${mmss(start)}-${mmss(end)}`,
      shot_size: shotSize,
      camera,
      movement,
      blocking: String(s?.blocking || '').trim(),
      action: String(s?.action || '').trim(),
      dialogue: String(s?.dialogue || '').trim(),
      lighting: String(s?.lighting || '').trim(),
      scene: String(s?.scene || '').trim(),
      plot: String(s?.plot || '').trim(),
      // 下游分镜提示词一直读 shot 字段，这里把三项合成一句
      shot: [shotSize, camera, movement].filter(Boolean).join('｜'),
    }
  }).sort((a, b) => a.start - b.start).map((s, i) => ({ ...s, seg_no: i + 1 }))

  // 超 30 秒的镜头按上限切分，保证每镜都在 Seedance 单条时长范围内
  const shots = splitLongShots(orderedRaw)

  const autoReport = buildShotReport(shots)
  const report = String(parsed?.text_report || '').trim() || autoReport

  return { ...parsed, storyboard: shots, shots, text_report: report, _reportIsAuto: !String(parsed?.text_report || '').trim() }
}

async function runDecompose(dir, p, stage) {
  const videoName = p.video
  const videoPath = safePath(dir, path.join('uploads', videoName))
  if (!fs.existsSync(videoPath)) throw new Error('视频不存在，请重新上传')
  const { baseUrl, apiKey, model } = p

  const duration = await videoDuration(videoPath).catch(() => 0)
  const fileId = await ensureVideoFile(dir, { baseUrl, apiKey, model }, videoName, videoPath, stage)
  const baseSystem = String(p.systemPrompt || '').trim() || SYSTEM_PROMPT
  const skill = getSkill(String(p.skill || '').trim())
  const system = skill
    ? `${baseSystem}\n\n【必须遵守的剧本规范：${skill.name} v${skill.version}】\n以下规范只管剧本怎么写（格式、红线、时长、自检），不改变上面的 JSON 结构要求。\n\n${skill.content}`
    : baseSystem

  // 整段视频一次送模型：镜头由它自己切，时间戳也是它给
  stage('analyzing')
  const out = await aiChat({ baseUrl, apiKey, model, system, videoFileId: fileId, maxTokens: 32768, timeout: 600000 })
  recordUsage(dir, { ...out.usage, label: '视频解析（镜头级）' })
  const usage = out.usage
  const result = normalizeAnalysis(parseModelJson(out.text), duration)
  const shots = result.storyboard

  // 台词补齐：视频理解模型只拿到抽帧、听不到声音，台词基本是空的。
  // 这里单走一路音频转写，按时间落回每一镜；失败不阻断拆解，只记原因。
  let dialogueNote = ''
  try {
    stage('asr')
    let asr = await transcribeDialogue(dir, { baseUrl, apiKey }, videoPath, videoName, result.characters)
    if (asr.lines.length) {
      // 声音认不出脸，再补一次归属推断，把 spk0 换成人物名
      stage('asr:speaker')
      const resolved = await assignSpeakers(dir, { baseUrl, apiKey, model }, result.characters, shots, asr.lines)
      asr = { ...asr, lines: resolved }
      // 归属结果写回缓存，下次重跑不用再算
      try {
        fs.writeFileSync(
          path.join(dir, 'audio', `${path.parse(videoName).name}.asr.json`),
          JSON.stringify({ version: ASR_VERSION, lines: resolved, note: asr.note || '' }, null, 2),
          'utf8',
        )
      } catch { /* ignore */ }
      applyDialogue(shots, resolved)
      if (result._reportIsAuto) result.text_report = buildShotReport(shots)
      result.dialogue_full = resolved
        .map((l) => `${mmss(l.start)} ${l.speaker && !/^spk\d+$/i.test(l.speaker) ? l.speaker : '旁白'}：${l.text}`)
        .join('\n')
    }
    dialogueNote = asr.note || ''
  } catch (e) {
    dialogueNote = `台词提取失败：${e?.message || e}`
  }
  delete result._reportIsAuto
  if (dialogueNote) result.dialogue_note = dialogueNote

  // 按每镜的起点回原片取代表画面，供场景参考图与分镜首帧使用（不再是均匀抽帧）
  stage('frames')
  const vBase = path.parse(videoName).name
  const framesDir = path.join(dir, 'frames', vBase)
  try { fs.rmSync(framesDir, { recursive: true, force: true }) } catch { /* ignore */ }
  fs.mkdirSync(framesDir, { recursive: true })
  let cursor = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (;;) {
      const i = cursor++
      if (i >= shots.length) return
      const name = `frame-${String(i + 1).padStart(3, '0')}.jpg`
      const ok = await grabFrameAt(videoPath, path.join(framesDir, name), shots[i].start).catch(() => false)
      if (ok) shots[i].frame_src = `frames/${vBase}/${name}`
      stage(`frames:${Math.min(cursor, shots.length)}/${shots.length}`)
    }
  }))
  stage('saving')

  // 模型偶尔漏编号，补全后四视图才能按角色对上号
  const fillIds = (rows, key, prefix) => {
    if (!Array.isArray(rows)) return
    rows.forEach((r, i) => { if (!r?.[key]) r[key] = `${prefix}${String(i + 1).padStart(2, '0')}` })
  }
  fillIds(result.characters, 'char_id', 'C')
  fillIds(result.scenes, 'scene_id', 'S')
  fillIds(result.props, 'prop_id', 'P')

  // 场景参考画面：优先用模型给的秒数定位到那一镜，其次按场景名找首次出现的镜头
  for (const s of (Array.isArray(result.scenes) ? result.scenes : [])) {
    const at = Number(s?.at)
    const byTime = Number.isFinite(at) && at > 0
      ? shots.find((sh) => at >= sh.start && at <= sh.end)
      : null
    const key = String(s?.description || '').replace(/\s+/g, '').slice(0, 8)
    const byName = key ? shots.find((sh) => String(sh.scene || '').replace(/\s+/g, '').includes(key)) : null
    const hit = byTime || byName
    if (hit?.frame_src) {
      s.frame_src = hit.frame_src
      s.frame = hit.seg_no
      s.at = Number.isFinite(at) && at > 0 ? at : hit.start
    }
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
    mode: 'video',
    fileId,
    duration: Math.round(duration),
    shots: shots.length,
    frames: shots.filter((s) => s.frame_src).length,
    at: new Date().toISOString(),
  }, null, 2), 'utf8')

  return {
    ok: true, result, text_report: textReport, text_file: textFile,
    frames: shots.filter((s) => s.frame_src).length,
    shots: shots.length, duration: Math.round(duration), usage,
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

  // 同一会话已经在拆就复用：连点两下不会跑两份，超时后重试也能接回原来那次
  const cur = jobView(getJobState(dir, DECOMPOSE_JOB))
  if (cur && cur.status === 'running') {
    return res.json({
      ok: true, async: true, status: 'running', stage: cur.stage, resumed: true,
      elapsed: Math.max(0, Date.now() - Number(cur.startedAt || 0)),
    })
  }

  startJob(dir, DECOMPOSE_JOB, (stage) => runDecompose(dir, {
    video: videoName, baseUrl, apiKey, model,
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
// 每个角色的「补充要求」：生图跑偏（最常见是出成外国人）时在这里追加一句话
function charExtrasPath(dir) { return path.join(dir, 'char_extras.json') }
function readCharExtras(dir) {
  const p = charExtrasPath(dir)
  if (!fs.existsSync(p)) return {}
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'))
    const map = raw && typeof raw === 'object' ? raw : {}
    const out = {}
    for (const [k, v] of Object.entries(map)) {
      const t = String(v || '').trim()
      if (t) out[k] = t
    }
    return out
  } catch { return {} }
}
function writeCharExtras(dir, map) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(charExtrasPath(dir), JSON.stringify(map || {}, null, 2), 'utf8')
}

function charSheetPrompt(c, extra = '') {
  const name = c.name || '未知角色'
  const desc = [c.appearance, c.clothing, c.personality].filter(Boolean).join('；') || '以视频画面为准'
  const add = String(extra || '').trim()
  const fixed = `人物：${name}；外貌与穿搭：${desc}。全程保持同一张脸、同一套服装、同一发型。`
    + (add ? ` 补充要求：${add}。` : '')
  const lines = [
    '16:9横版角色设定图（character sheet），严格按横向2×2四宫格排版：四格等大、间距均匀、边距一致，格与格之间互不重叠。',
    '画面1（左上）：全身正面直立视角，正对镜头，双臂自然垂放，双脚并拢站立；',
    '画面2（右上）：全身正侧面视角，身体旋转90度侧对镜头，面部侧轮廓清晰，站姿与画面1等高；',
    '画面3（左下）：全身背面视角，背对镜头，可见后脑、背部与服装背面，站姿与画面1等高；',
    '画面4（右下）：面部紧致特写肖像，头肩构图，五官细节清晰，中性表情，正视镜头。',
    '背景为纯色中性中灰影棚背景（#808080），均匀柔光，背景纯净无渐变、无投影杂物、无道具、无文字、无水印。',
    `角色设定：${name}；外貌与穿搭：${desc}。`,
    '视觉对齐：四个画面为同一角色，身高比例严格一致，五官位置、发型、服装褶皱在不同视角下完全契合，表情中性。',
    '超高清，超写实，8K，CG建模渲染，细节锐利，均匀柔光。',
  ]
  // 补充要求放最后：优先级最高，但不能盖掉四宫格排版与「同一个人」这两条硬约束
  if (add) lines.push(`补充要求（优先满足，且不得改变四宫格排版与四格为同一人的设定）：${add}。`)
  const prompt = lines.join('')
  return { fixed, prompt, extra: add }
}

app.post('/api/gen_prompts', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const c = chars.find((x) => x.char_id === req.body?.char_id) || chars[0]
  if (!c) throw new Error('没有人物数据，请先完成阶段二拆解')
  const extra = typeof req.body?.extra === 'string' ? req.body.extra.trim() : (readCharExtras(dir)[c.char_id] || '')
  const { fixed, prompt } = charSheetPrompt(c, extra)
  res.json({
    ok: true, fixed_desc: fixed, prompts: { sheet: prompt }, extra,
    lock_strategy: '固定描述串逐字复用 + 同一张图内四宫格视角对齐 + 重生成时以已有设定图作参考',
  })
}))

// 生成人物设定图：单张也要二三十秒起步，同样走后台任务
async function runGenViews(dir, cfg, c, charId, stage, extra = '') {
  const add = String(extra || '').trim()
  const { fixed, prompt } = charSheetPrompt(c, add)
  const outDir = path.join(dir, 'characters', charId)
  fs.mkdirSync(outDir, { recursive: true })
  if (stage) stage('ai')

  const stored = path.join(dir, 'characters.json')
  let prevList = []
  if (fs.existsSync(stored)) {
    try {
      const raw = JSON.parse(fs.readFileSync(stored, 'utf8'))
      prevList = Array.isArray(raw) ? raw : (raw.characters || [])
    } catch { prevList = [] }
  }
  const prevEntry = prevList.find((x) => x.char_id === c.char_id)

  // 已生成过就把它当参考图，重生成还是同一张脸；
  // 但补充要求改过（比如上一次出成外国人）就故意不拿旧图当参考，否则错的脸会被一直锁住
  const sameRule = String(prevEntry?.extra || '') === add
  let reference = null
  const prevFile = path.join(outDir, 'sheet.png')
  if (sameRule && fs.existsSync(prevFile)) {
    reference = `data:image/png;base64,${fs.readFileSync(prevFile).toString('base64')}`
  }

  // 设定图固定 16:9 横版（横向 2×2 四宫格：正面/正侧面/背面全身 + 面部特写），尺寸自动逐档回退
  const buf = await genImage(cfg, { prompt, reference, ratio: '16:9' })
  fs.writeFileSync(prevFile, buf)

  const views = { sheet: `characters/${charId}/sheet.png` }
  const next = prevList.length ? prevList : []
  const idx = next.findIndex((x) => x.char_id === c.char_id)
  const entry = { ...c, locked: true, fixed_desc: fixed, prompt, extra: add, views }
  if (idx >= 0) next[idx] = entry; else next.push(entry)
  fs.writeFileSync(stored, JSON.stringify(next, null, 2), 'utf8')
  recordUsage(dir, { type: 'image', model: cfg.imageModel, count: 1, cost: +IMAGE_PRICE_PER.toFixed(4), label: `人物设定图（${c.name || '角色'}）` })
  return { ok: true, name: c.name || '未知角色', fixed_desc: fixed, prompt, extra: add, views }
}

app.post('/api/gen_views', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const cfg = imageCfgFrom(req)
  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const c = chars.find((x) => x.char_id === req.body?.char_id) || chars[0]
  if (!c) throw new Error('没有人物数据，请先完成阶段二拆解')
  const charId = String(c.char_id || 'C01').replace(/[^\w\-]/g, '_')
  // 补充要求：前端传了就存下来并直接用，没传就沿用上次存的那句
  const map = readCharExtras(dir)
  let extra = map[c.char_id] || ''
  if (typeof req.body?.extra === 'string') {
    extra = req.body.extra.trim()
    if (extra) map[c.char_id] = extra
    else delete map[c.char_id]
    writeCharExtras(dir, map)
  }
  const key = `views:${charId}`
  const cur = jobView(getJobState(dir, key))
  if (cur && cur.status === 'running') {
    return res.json({ ok: true, async: true, status: 'running', resumed: true, stage: cur.stage })
  }
  startJob(dir, key, (stage) => runGenViews(dir, cfg, c, charId, stage, extra))
  res.json({ ok: true, async: true, status: 'running' })
}))

// 角色「补充要求」：读写。生图跑偏时只改这一句，不用动拆解出来的人物描述
app.get('/api/char_extras', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  res.json({ ok: true, extras: readCharExtras(dir) })
}))

app.post('/api/char_extras', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const map = readCharExtras(dir)
  const body = req.body || {}
  if (body.extras && typeof body.extras === 'object') {
    // 整份覆盖（「应用到全部角色」用这条）
    for (const [k, v] of Object.entries(body.extras)) {
      const t = String(v == null ? '' : v).trim()
      if (t) map[k] = t; else delete map[k]
    }
  } else {
    const id = String(body.char_id || '').trim()
    if (!id) throw new Error('缺少角色 ID')
    const t = String(body.extra == null ? '' : body.extra).trim()
    if (t) map[id] = t; else delete map[id]
  }
  writeCharExtras(dir, map)
  res.json({ ok: true, extras: map })
}))

app.get('/api/character_image', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const parts = String(req.query.name || '').split('/').filter(Boolean)
  const tail = parts[0] === 'characters' ? parts.slice(1) : parts
  const rel = ['characters', ...tail.slice(-2)].join('/')
  const target = safePath(dir, rel)
  if (!fs.existsSync(target)) throw new Error('图片不存在')
  res.set('Cache-Control', 'no-store') // 本地替换后会覆盖原图，别让浏览器缓存旧图
  res.type(path.extname(target)).sendFile(target)
}))

// 用本地图片替换某个角色的设定图（直接覆盖 sheet 文件，重新生成时会恢复为 AI 图）
app.post('/api/character_replace', wrap(async (req, res) => {
  const { dir } = sessionDir(req, res)
  const charIdRaw = String(req.body?.char_id || '').trim()
  if (!charIdRaw) throw new Error('缺少角色 ID')
  const m = /^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.data || ''))
  if (!m) throw new Error('图片数据不合法，只支持 png / jpg / webp')
  const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg'
  const buf = Buffer.from(m[2], 'base64')
  if (!buf.length) throw new Error('图片为空')

  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const storedPath = path.join(dir, 'characters.json')
  let stored = []
  if (fs.existsSync(storedPath)) {
    try { const raw = JSON.parse(fs.readFileSync(storedPath, 'utf8')); stored = Array.isArray(raw) ? raw : (raw.characters || []) } catch { /* ignore */ }
  }
  const c = stored.find((x) => x.char_id === charIdRaw) || chars.find((x) => x.char_id === charIdRaw)
  if (!c) throw new Error('没有这个角色，请先完成拆解')

  const charId = String(c.char_id || charIdRaw).replace(/[^\w\-]/g, '_')
  const outDir = path.join(dir, 'characters', charId)
  fs.mkdirSync(outDir, { recursive: true })
  // 清掉可能存在的旧扩展名文件，避免 sheet.png 和 sheet.jpg 并存
  for (const old of ['png', 'jpg', 'jpeg', 'webp']) {
    if (old !== ext) { try { fs.rmSync(path.join(outDir, `sheet.${old}`), { force: true }) } catch { /* ignore */ } }
  }
  fs.writeFileSync(path.join(outDir, `sheet.${ext}`), buf)

  const view = `characters/${charId}/sheet.${ext}`
  const entry = { ...c, views: { sheet: view }, source: 'local', replaced_at: Date.now() }
  const idx = stored.findIndex((x) => x.char_id === charIdRaw)
  if (idx >= 0) stored[idx] = entry; else stored.push(entry)
  fs.writeFileSync(storedPath, JSON.stringify(stored, null, 2), 'utf8')
  res.json({ ok: true, view })
}))

// 编辑拆解出的人物（名字/外貌/穿搭/气质）。识别错（比如把人种写错）不用重跑第一步，直接改。
// 改完后续生成设定图、分镜提示词、视频都用新描述；该角色旧设定图作废，需重新生成。
app.post('/api/update_character', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const charId = String(req.body?.char_id || '').trim()
  const patch = req.body?.patch || {}
  if (!charId) throw new Error('缺少角色 ID')

  const result = readLatest(dir)
  const chars = Array.isArray(result.characters) ? result.characters : []
  const c = chars.find((x) => x.char_id === charId)
  if (!c) throw new Error('没有这个角色，请先完成拆解')

  for (const k of ['name', 'appearance', 'clothing', 'personality']) {
    if (patch[k] != null) c[k] = String(patch[k]).trim()
  }
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(result, null, 2), 'utf8')

  // 描述变了，之前锁定的设定图作废：删掉该角色在 characters.json 里的条目，逼它重新出图
  const storedPath = path.join(dir, 'characters.json')
  if (fs.existsSync(storedPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(storedPath, 'utf8'))
      const arr = Array.isArray(raw) ? raw : (raw.characters || [])
      fs.writeFileSync(storedPath, JSON.stringify(arr.filter((x) => x.char_id !== charId), null, 2), 'utf8')
    } catch { /* ignore */ }
  }
  res.json({ ok: true, character: c })
}))

// 删除某个道具：识别多了、用不到的，直接从清单里去掉，连同已生成的参考图一起清
app.post('/api/delete_prop', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const propId = String(req.body?.prop_id || '').trim()
  if (!propId) throw new Error('缺少道具 ID')

  const result = readLatest(dir)
  const props = Array.isArray(result.props) ? result.props : []
  const idx = props.findIndex((x) => String(x.prop_id || x.name) === propId)
  if (idx < 0) throw new Error('没有这个道具')
  const removed = props[idx]
  props.splice(idx, 1)
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(result, null, 2), 'utf8')

  // 删除磁盘上的参考图（文件名是 sanitize 后的 prop_id/name）
  const safe = String(removed.prop_id || removed.name).replace(/[^\w\-\u4e00-\u9fa5]/g, '_')
  for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
    try { fs.rmSync(path.join(dir, 'props', `${safe}.${ext}`), { force: true }) } catch { /* ignore */ }
  }
  res.json({ ok: true })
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
    if (!id) continue
    // 与分镜提示词「场景设定」里的「」短名保持一致（逗号/句号前第一段），否则 @场景名 对不上参考图
    const desc = String(s.description || '').trim()
    const short = desc.split(/[，,。；;、]/)[0].trim()
    scName[id] = String(short || s.name || s.location || desc || id).trim().slice(0, 20)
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
      const sheet = fs.readdirSync(path.join(cDir, d)).find((f) => /^sheet\.(png|jpe?g|webp)$/i.test(f))
      if (!sheet) continue
      const nm = charName[d] || d
      images.push({ path: `characters/${d}/${sheet}`, kind: '人物', id: d, name: nm, role: '角色', label: `角色 · ${nm}（定妆）` })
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

  // 未指派的本地上传图也加入列表，方便用户手动选择；标记 kind 为「本地图」以便前端分组
  const ld = path.join(dir, LOCAL_REF_DIR)
  const assignedPaths = new Set(images.map((x) => x.path))
  if (fs.existsSync(ld)) {
    for (const it of readLocalRefMeta(dir)) {
      const f = String(it.file || '')
      if (!f || !fs.existsSync(path.join(ld, f))) continue
      const p = `${LOCAL_REF_DIR}/${f}`
      if (assignedPaths.has(p)) continue
      images.push({ path: p, kind: '本地图', id: f, name: String(it.name || f), role: '本地', label: `本地 · ${String(it.name || f)}` })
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

// ---------- 资产库：本项目所有图片资产汇总（人物/场景/道具/本地图），统一看板 ----------
app.get('/api/asset_library', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const result = readLatest(dir)
  const ov = readOverrides(dir)

  const charName = {}
  for (const c of (Array.isArray(result.characters) ? result.characters : [])) charName[String(c.char_id || '')] = String(c.name || '').trim()
  const scName = {}
  for (const s of (Array.isArray(result.scenes) ? result.scenes : [])) {
    const id = String(s.scene_id || s.name || '').trim()
    scName[id] = String(s.description || s.name || id).trim()
  }
  const propName = {}
  for (const p of (Array.isArray(result.props) ? result.props : [])) {
    const id = String(p.prop_id || p.name || '').trim()
    propName[id] = String(p.name || id).trim()
  }

  let storedChars = []
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'characters.json'), 'utf8'))
    storedChars = Array.isArray(raw) ? raw : (raw.characters || [])
  } catch { /* ignore */ }
  const charSource = (id) => {
    const rec = storedChars.find((x) => String(x.char_id || '').replace(/[^\w\-]/g, '_') === id)
    return rec?.source === 'local' ? 'local' : 'gen'
  }

  const groups = []

  // 人物设定图
  const charItems = []
  const charDir = path.join(dir, 'characters')
  if (fs.existsSync(charDir)) {
    for (const sub of fs.readdirSync(charDir).sort()) {
      const sd = path.join(charDir, sub)
      if (!fs.statSync(sd).isDirectory()) continue
      const sheet = fs.readdirSync(sd).find((f) => /^sheet\.(png|jpe?g|webp)$/i.test(f))
      if (!sheet) continue
      charItems.push({ id: sub, name: charName[sub] || sub, path: `characters/${sub}/${sheet}`, source: charSource(sub) })
    }
  }
  if (charItems.length) groups.push({ kind: 'char', label: '人物设定图', items: charItems })

  // 场景 / 道具（本地覆盖优先）
  const collect = (kd, nameMap, label) => {
    const items = []
    const kdDir = path.join(dir, kd)
    if (fs.existsSync(kdDir)) {
      for (const f of fs.readdirSync(kdDir).sort()) {
        if (!/\.(png|jpe?g|webp)$/i.test(f)) continue
        const id = f.replace(/\.\w+$/, '')
        const o = ov[ovKey(kd, id)]
        items.push(o
          ? { id, name: o.name || nameMap[id] || id, path: o.path, source: 'local' }
          : { id, name: nameMap[id] || id, path: `${kd}/${f}`, source: 'gen' })
      }
    }
    // 只有本地覆盖、没有 gen 图的，也要列出来
    for (const [k, v] of Object.entries(ov)) {
      const [kdn, id] = k.split(':')
      if (kdn !== kd || items.some((x) => x.id === id)) continue
      items.push({ id, name: v.name || nameMap[id] || id, path: v.path, source: 'local' })
    }
    if (items.length) groups.push({ kind: kd === 'scenes' ? 'scene' : 'prop', label, items })
  }
  collect('scenes', scName, '场景图')
  collect('props', propName, '道具图')

  // 本地图库
  const localItems = []
  const ld = path.join(dir, LOCAL_REF_DIR)
  for (const it of readLocalRefMeta(dir)) {
    const f = String(it.file || '')
    if (!f || !fs.existsSync(path.join(ld, f))) continue
    localItems.push({ id: f.replace(/\.\w+$/, ''), name: String(it.name || f), path: `${LOCAL_REF_DIR}/${f}`, source: 'local' })
  }
  if (localItems.length) groups.push({ kind: 'local', label: '本地图库', items: localItems })

  res.json({ ok: true, groups, total: groups.reduce((s, g) => s + g.items.length, 0) })
}))

// 删除任意资产（人物/场景/道具/本地图）
app.post('/api/delete_asset', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const kind = String(req.body?.kind || '')
  const id = safeId(req.body?.id)
  if (!['char', 'scene', 'prop', 'local'].includes(kind)) throw new Error('资产类型无效')
  if (!id) throw new Error('缺少资产编号')

  if (kind === 'local') {
    const meta = readLocalRefMeta(dir)
    const it = meta.find((x) => String(x.file || '').replace(/\.\w+$/, '') === id)
    const file = it?.file || ''
    if (file) { try { fs.rmSync(path.join(dir, LOCAL_REF_DIR, file), { force: true }) } catch { /* ignore */ } }
    writeLocalRefMeta(dir, meta.filter((x) => x.file !== file))
    return res.json({ ok: true })
  }

  if (kind === 'char') {
    try { fs.rmSync(path.join(dir, 'characters', id), { recursive: true, force: true }) } catch { /* ignore */ }
    const storedPath = path.join(dir, 'characters.json')
    if (fs.existsSync(storedPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(storedPath, 'utf8'))
        const list = Array.isArray(raw) ? raw : (raw.characters || [])
        fs.writeFileSync(storedPath, JSON.stringify(list.filter((x) => String(x.char_id || '').replace(/[^\w\-]/g, '_') !== id), null, 2), 'utf8')
      } catch { /* ignore */ }
    }
    return res.json({ ok: true })
  }

  const kd = kind === 'scene' ? 'scenes' : 'props'
  for (const d of [path.join(dir, kd), path.join(dir, OVERRIDE_DIR, kd)]) {
    if (!fs.existsSync(d)) continue
    for (const f of fs.readdirSync(d)) {
      if (f.replace(/\.\w+$/, '') === id) { try { fs.rmSync(path.join(d, f), { force: true }) } catch { /* ignore */ } }
    }
  }
  const ov = readOverrides(dir)
  delete ov[ovKey(kd, id)]
  writeOverrides(dir, ov)
  res.json({ ok: true })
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
  const cast = buildCastList(result)
  // 人物设定里保留原名（分镜表、台词里用的是它），但上方另给一张「只写姓名」的称呼表，
  // 否则模型会照着「中年男子（老二/李阳）」的前缀把主体写成「西装男子」这种代称。
  const chars = (Array.isArray(result.characters) ? result.characters : [])
    .map((c) => `${c.name || c.char_id}（${[c.appearance, c.clothing].filter(Boolean).join('，') || '以画面为准'}）`)
    .join('；') || '（无）'
  const castList = cast
    .map((c) => `- ${c.short}（人物表原名：${c.full}）｜外观：${c.look || '以画面为准'}`)
    .join('\n') || '（无）'
  const scenes = (Array.isArray(result.scenes) ? result.scenes : [])
    // 场景描述往往很长，引用标记只需要「」里的短名，长描述只用来对齐画面
    .map((s) => {
      const desc = String(s.description || '').trim()
      const short = desc.split(/[，,。；;、]/)[0].trim()
      const tail = desc && short && desc !== short ? `（完整描述：${desc}）` : ''
      return `「${short || desc || '未命名场景'}」${tail}${s.environment ? '｜' + s.environment : ''}`
    })
    .join('；') || '（无）'
  const props = (Array.isArray(result.props) ? result.props : [])
    .map((p) => `「${p.name || ''}」：${p.description || ''}`)
    .join('；') || '（无）'
  // 从 dialogue_full 建「台词原文 → 说话人」映射，用于给分镜台词补上角色名
  const speakerMap = {}
  if (result.dialogue_full) {
    for (const raw of String(result.dialogue_full).split('\n')) {
      // 支持 "mm:ss 角色名：台词" 和 "角色名：台词" 两种格式
      const m = String(raw).match(/^(?:\d{1,2}:\d{2}\s+)?([^：:]+)[：:]\s*(.+)$/)
      if (m) speakerMap[m[2].trim()] = m[1].trim()
    }
  }
  const rows = segs
    .map((s) => {
      const line = String(s.dialogue || '').trim()
      const spk = line ? (speakerMap[line] || '') : ''
      const tagged = spk ? `${spk}：${line}` : (line || '无')
      return `${s.seg_no}. 时间 ${s.time_range || '未给'}｜景别画面：${s.shot || '未给'}｜剧情：${s.plot || '未给'}｜台词：${tagged}`
    })
    .join('\n')
  const brief = `你是短剧分镜师，任务是把分镜表改写成「AI 视频生成提示词」。

【完整剧情】
${String(result.plot_full || '').slice(0, 1200) || '（未提供）'}

【人物设定】
${chars}

【本片人物称呼 · action 与 audio 只能写左列姓名，不许换成代称】
${castList}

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

【补充约定 · 人物必须写名字】
- action 里出现几个人，就写几个人的姓名，姓名严格用上方【本片人物称呼】左列那一个，不许自造、不许缩写、不许换称呼。
- **严禁**用「西装男子」「斗篷女子」「短发微胖男子」「年轻男子」「老年男女」「二人」这类只有外貌没有姓名的说法指代人物——视频模型会当成另一个人，参考图也对不上号。同一镜有多人时必须逐人写名字，例如「李阳抬手把麦克风拉到嘴边，李国生背抵围墙，随行女子站在他侧后半步」。
- 需要强调外观差异时姓名在前：写成「李阳（黑色丝绒西装）」，不要写成「穿黑色丝绒西装的男子」。
- audio 里的说话人前缀同样只写姓名。
- 有对应人物图参考时，姓名之后不再复述发型服装；没有参考图时，可在姓名后加 8～15 字关键外观锚定（年龄段＋发型＋标志性服装或道具）。
- 输出前逐条自检：action 里出现的每个人是不是都带了姓名？没带就把代称换成【本片人物称呼】里的姓名。

【输出格式 · 必须严格遵守】
只返回 JSON 数组，不要代码块，不要任何解释文字。每一镜是一个对象，五个字段**分开返回**，不要自己拼换行：

[{"seg_no":1,"duration":6,"frame":"景别／机位角度／运镜与起止","action":"主体与动作","scene":"场景与光影","style":"风格与画质","audio":"配音与音效"}]

字段说明：
- frame：景别／机位角度／运镜，三段用全角「／」隔开，只写一个主运镜，写清起幅与落幅。
- action：**人物姓名**（【本片人物称呼】左列的名字，一镜多人就逐个写名字）+ 本镜变化点，按「原有任务→触发→感知识别→判断→主导冲动＋反向力道→行动＋余波」编排，动作精确到肢体与表情并写全全身四层；情绪一律物理化，禁情绪词。
- scene：光照落在皮肤上的分布 + 环境动态三到四项 + 前景中景背景空气四层。
- style：全片统一风格词 + 反 CG 三锁，逐镜同一组文字；画幅由参数控制，不写进提示词。
- audio：先写对白，再写环境音与动作音。对白必须逐字照搬分镜表里「台词」列的原文，按「姓名：台词」写（姓名同上，只写名字不写「年轻男子」这类代称），一句一行用「｜」隔开，不要改写、不要润色、不要翻译；分镜表里该镜台词为「无」就不写对白。环境音与动作音放在对白之后，不要背景音乐（BGM）。**绝对不要写「字幕」「画外音文字」「屏幕文字」这类会烧进画面的内容**——台词是给人演的，不是给画面打字幕的。
  示例：李阳：你给我的我早就还清了。｜李国生：那是我给你的最后一点孝心。｜环境音：铁门吱呀、风吹塑料布；动作音：皮鞋踩在水泥地上
- **action 字段末尾添加参考图引用标记**：如果该镜涉及角色/场景/道具，在 action 文本末尾加上引用标记，格式为 [ref:角色:角色名]、[ref:场景:场景名]、[ref:道具:道具名]，三个类型只能写「角色」「场景」「道具」。例如：「林锋站在雨夜码头，手持手枪 [ref:角色:林锋] [ref:场景:雨夜码头] [ref:道具:手枪]」。
  - 标记里只写「[ref:类型:名称]」，**不要在里面写 @ 号**，也不要加其它说明；同一镜同一个名称只写一次。
  - 名称一律照抄：【人物设定】里的姓名、【场景设定】里「」内的短名、【重要道具】里「」内的道具名。不许缩写、不许加 S01 这类编号、不许自己补描述。
- 所有字段都是纯文本，不得含换行符；不得出现「镜号」「时长」等额外字段。
- 五字段合计 280～450 字，六条必写内容全部覆盖。audio 里的对白是逐字照搬的，对白本身不计入这个字数上限。

数组必须正好 ${segs.length} 项，seg_no 与分镜表一一对应。`
  }

  return `${brief}

写作要求：
1. 为每一镜写一条中文提示词，只描述画面里发生什么，不写镜头分析、不写解释。
2. 每条包含：主体（**写【本片人物称呼】里的姓名**，一镜多人就逐个写名字，严禁用「西装男子」「黑衣女子」这类无姓名代称；外貌与服装必须与人物设定完全一致）+ 具体动作与表情 + 环境与时间光线 + 镜头运动（推/拉/摇/移/跟/固定）+ 整体风格（${style}）。
3. 每条 60～120 字，不要出现「第X镜」「分镜」「提示词」这类词，不要用分号罗列，写成连贯描述。
4. 台词按「姓名：台词」照搬分镜表原文（姓名只写名字，不写代称），逐字不改写、不翻译；不要写「字幕」。分镜表该镜台词为「无」就不写台词，只描述画面动作和表情。
5. **在提示词末尾添加参考图引用标记**：如果该镜涉及角色/场景/道具，在提示词最后加上引用标记，格式为 [ref:角色:角色名]、[ref:场景:场景名]、[ref:道具:道具名]，标记里不要写 @ 号。例如：「林锋站在雨夜码头，手持手枪 [ref:角色:林锋] [ref:场景:雨夜码头] [ref:道具:手枪]」。
6. 时长按台词量与动作量给 4～30 的整数秒；纯环境空镜给 4～5 秒；台词多的镜头给 8～15 秒。
7. 同一角色在不同镜头中的外貌、发型、服装描述必须逐字一致，不能换说法。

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

// 引用标记清洗：模型有时把技能包里的 @素材语法混进来（[ref:角色:李阳 @李阳]、
// [ref:随行女子]），前端按「[ref:类型:名称]」解析，混了 @ 或缺类型就匹配不到素材图。
function refTypeIndex(result) {
  const idx = new Map()
  const put = (type, name) => {
    const k = String(name || '').trim()
    if (k && !idx.has(k)) idx.set(k, type)
  }
  for (const c of (Array.isArray(result?.characters) ? result.characters : [])) {
    put('角色', c.name)
    put('角色', c.char_id)
    put('角色', shortPersonName(c.name || c.char_id))
  }
  for (const p of (Array.isArray(result?.props) ? result.props : [])) put('道具', p.name)
  for (const s of (Array.isArray(result?.scenes) ? result.scenes : [])) {
    put('场景', s.description)
    // 场景短名（第一个逗号前）也登记，模型一般就写这个
    put('场景', String(s.description || '').split(/[，,。；;、]/)[0].trim())
  }
  return idx
}

function normalizeRefTags(text, idx, alias) {
  const seen = new Set()
  return String(text ?? '')
    .replace(/\[\s*ref\s*[:：]\s*([^\]]*?)\s*\]/gi, (all, body) => {
      // 标记里常塞了「名称 @名称」或「名称 @名称+补充说明」，先按空白切词再去重
      const toks = String(body).replace(/@+/g, ' ').split(/\s+/).map((x) => x.trim()).filter(Boolean)
      if (!toks.length) return ''
      let type = ''
      let rest = toks
      const m = toks[0].match(/^(角色|场景|道具)\s*[:：]?\s*(.*)$/)
      if (m) {
        type = m[1]
        rest = [m[2], ...toks.slice(1)].filter(Boolean)
      }
      // 「李阳 李阳」「门口 门口，旁有金属入户门」这种重复只留第一次出现的那个
      const uniq = []
      for (const t of rest) {
        if (!uniq.some((u) => u === t || u.startsWith(t) || t.startsWith(u))) uniq.push(t)
      }
      let name = uniq.join(' ').replace(/^[「『\[(（]+|[」』\])）]+$/g, '').trim()
      if (!name) return ''
      // 模型爱加编号：「S01 独栋住宅庭院入口」→ 去掉编号再对齐
      name = name.replace(/^[A-Za-z]{1,3}\s?\d{1,3}\s*[·:：、-]?\s*/, '').trim() || name
      // 人物表原名（李国生（老年父亲））换成简称，和素材名对得上
      if (alias?.has(name)) name = alias.get(name)
      // 名称对不上素材库时，取能作为前缀的最短素材名（多出来的补充说明是模型自己加的）
      if (!idx.has(name)) {
        const pref = [...idx.keys()]
          .filter((k) => k.length >= 2 && (name.startsWith(k) || k.startsWith(name) && name.length >= 2))
          .sort((a, b) => a.length - b.length)
        if (pref.length) name = pref[0]
      }
      // 对不上任何素材/人物的名称不往外留（留着也只是给提示词添乱）
      if (!idx.has(name)) return ''
      if (seen.has(name)) return ''
      seen.add(name)
      // 对用户和视频模型都按「@名称」呈现：前端会显示成蓝色引用并据此挑参考图
      return ` @${name}`
    })
    .replace(/\s{2,}/g, ' ')
    .trim()
}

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
      duration: Math.max(4, Math.min(30, Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 5)),
      prompt: composeStoryboardPrompt(hit),
    }
  })
}

// audio 里的说话人前缀模型常写成「年轻男子：」，分镜表里其实已经有姓名。
// 台词原文能对上时直接把前缀改回姓名，这一步不需要再问模型。
function fixAudioSpeakers(audio, dialogue) {
  let out = String(audio || '')
  if (!out || !dialogue) return out
  for (const part of String(dialogue).split(/[；;]/)) {
    const m = part.match(/^([^：:]{1,24})[：:](.+)$/)
    if (!m) continue
    const name = shortPersonName(m[1])
    const text = m[2].trim()
    if (!name || !text) continue
    if (out.includes(`${name}：${text}`)) continue
    const esc = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // 只在「｜姓名：台词」的位置替换，别误伤环境音/动作音
    const re = new RegExp(`(^|[｜|\\s])([^｜|\\s：:]{1,16})[：:](${esc})`, 'g')
    out = out.replace(re, (all, pre, who, t) => `${pre}${name}：${t}`)
  }
  return out
}

// 规则写清楚了模型偶尔还是只写「西装男子」「斗篷女子」：这里做一次定点返修，
// 只把主体里的代称换成姓名，其它文字一字不动。没有违例就完全不发请求。
async function repairActionNames(result, parts, cfg) {
  const cast = buildCastList(result)
  const names = cast.map((c) => c.short)
  if (!names.length) return { parts, usage: null }
  // 标记里可能写人物表原名（「李国生（老年父亲）」），正文写的是简称，两边都算命中
  const alias = new Map(cast.map((c) => [c.full, c.short]))
  const hitName = (n, body) => body.includes(n) || body.includes(alias.get(n) || n)
  // 五字段模式改 action；老的单段 prompt 模式必须写回 prompt，否则会被当成五字段渲染
  const fieldOf = (p) => (String(p.action ?? '').trim() ? 'action' : 'prompt')
  // 姓名必须出现在正文里；末尾的 [ref:…] 标记里本来就有角色名，不能算数。
  // 有角色标记时按标记逐个核对（一镜多人都得写名字），没有标记就要求至少出现一个姓名。
  const bad = parts.filter((p) => {
    const raw = String(p[fieldOf(p)] || '')
    const body = raw.replace(/\[ref:[^\]]*\]/g, '')
    if (!body.trim()) return false
    const tagged = [...raw.matchAll(/\[ref:\s*角色\s*[:：]\s*([^\]]+?)\s*\]/g)]
      .map((m) => m[1].replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    if (tagged.length) return tagged.some((n) => !hitName(n, body))
    return !names.some((n) => hitName(n, body))
  })
  if (!bad.length) return { parts, usage: null }

  const castList = cast.map((c) => `- ${c.short}｜外观：${c.look || '以画面为准'}`).join('\n')
  const system = `你是分镜提示词校对员。下面每条里的人物只用外貌代称（「西装男子」「斗篷女子」「短发微胖男子」「年轻男子」「二人」等）指代，没有写姓名，视频模型会把它们当成另外的人。

任务：只把这些代称换成【本片人物称呼】里对应的人名，其余文字**一字不改**（顺序、动作、表情、光影、字数、末尾的 [ref:...] 标记全部保留）。不确定是谁时，按外观描述对应最接近的那一个。同一镜多人时逐个写名字。

【本片人物称呼】
${castList}

只返回 JSON 数组，不要代码块、不要解释：
[{"seg_no":1,"text":"改好后的整段文字"}]

每条都要返回，text 必须是完整的、能直接替换原字段的整段文字。

【待校对】
${bad.map((p) => `${p.seg_no}. ${String(p[fieldOf(p)] || '')}`).join('\n')}`

  try {
    const out = await aiChat({
      baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model,
      system, maxTokens: 6144,
    })
    const arr = parseModelArray(out.text)
    const map = new Map(arr.map((x) => [Number(x?.seg_no), String(x?.text || x?.action || '').trim()]))
    const hit = bad.filter((p) => map.get(Number(p.seg_no))).length
    console.log(`[storyboard] 主体缺姓名返修 ${bad.length} 镜，命中 ${hit} 镜`)
    return {
      parts: parts.map((p) => {
        const fixed = map.get(Number(p.seg_no))
        if (!fixed) return p
        const k = fieldOf(p)
        // 五字段模式下如果模型把标记塞进了别的地方，只认 action/prompt 这一个字段
        return k === 'action' ? { ...p, action: fixed } : { ...p, prompt: fixed }
      }),
      usage: out.usage,
    }
  } catch (e) {
    console.warn('[storyboard] 主体姓名返修失败，保留原文：' + e.message)
    return { parts, usage: null }
  }
}

app.get('/api/storyboard_prompts', wrap((req, res) => {
  const { dir } = sessionDir(req, res)
  const sb = readSbPrompts(dir)
  res.json({ ok: true, items: sb.items, savedAt: sb.savedAt, source: sb.source })
}))

// 分镜提示词：一次写全部镜头输出太长，慢到触发连接/网关超时（UND_ERR_HEADERS_TIMEOUT）。
// 改成每批 6 镜，单批输出小、几十秒内返回，最后按 seg_no 合并。
const SB_BATCH = 6

async function runStoryboardPrompts(dir, p, stage = () => {}) {
  const result = readLatest(dir)
  const segs = Array.isArray(result.storyboard) ? result.storyboard : []
  const target = p.onlySeg ? segs.filter((s) => Number(s.seg_no) === p.onlySeg) : segs

  const batches = []
  for (let i = 0; i < target.length; i += SB_BATCH) batches.push(target.slice(i, i + SB_BATCH))

  // 3 批并行，总时长从「批数 × 单批」降到约「批数 / 3 × 单批」；结果按原批次顺序落位
  const CONCURRENCY = 3
  const results = new Array(batches.length)
  let done = 0
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
    for (;;) {
      const bi = cursor++
      if (bi >= batches.length) return
      const out = await aiChat({
        baseUrl: p.cfg.baseUrl, apiKey: p.cfg.apiKey, model: p.cfg.model,
        system: buildStoryboardSystem(result, batches[bi], p.style, p.rule),
        maxTokens: 8192,
      })
      results[bi] = out
      done++
      stage(batches.length > 1 ? `sb:${done}/${batches.length}` : 'sb')
    }
  }))

  // 串行记账与合并，避免并发写 usage.json 互相覆盖
  let usage = { type: 'chat', model: p.cfg.model, inputTokens: 0, outputTokens: 0, cost: 0 }
  const parts = []
  results.forEach((out, bi) => {
    recordUsage(dir, { ...out.usage, label: batches.length > 1 ? `分镜提示词（第 ${bi + 1}/${batches.length} 批）` : '分镜提示词' })
    usage.inputTokens += out.usage.inputTokens || 0
    usage.outputTokens += out.usage.outputTokens || 0
    usage.cost = +(usage.cost + (out.usage.cost || 0)).toFixed(4)
    parts.push(...parseModelArray(out.text))
  })

  // 主体里只写代称（西装男子/斗篷女子）的镜头，定点返修成姓名。
  // 必须在清洗引用标记之前做：返修要按标记里出现的角色名逐个人核对。
  const fixed = await repairActionNames(result, parts, p.cfg)
  if (fixed.usage) {
    recordUsage(dir, { ...fixed.usage, label: '分镜提示词（主体姓名返修）' })
    usage.inputTokens += fixed.usage.inputTokens || 0
    usage.outputTokens += fixed.usage.outputTokens || 0
    usage.cost = +(usage.cost + (fixed.usage.cost || 0)).toFixed(4)
  }

  // 引用标记统一成「@名称」（去掉标记里的 @、编号、重复），配音说话人改回姓名
  const idx = refTypeIndex(result)
  const alias = new Map(buildCastList(result).map((c) => [c.full, c.short]))
  const segByNo = new Map(target.map((s) => [Number(s.seg_no), s]))
  for (const hit of fixed.parts) {
    for (const k of ['frame', 'action', 'scene', 'style', 'audio', 'prompt']) {
      if (typeof hit?.[k] === 'string') hit[k] = normalizeRefTags(hit[k], idx, alias)
    }
    const s = segByNo.get(Number(hit?.seg_no))
    if (s?.dialogue) {
      if (typeof hit.audio === 'string') hit.audio = fixAudioSpeakers(hit.audio, s.dialogue)
      else if (typeof hit.prompt === 'string') hit.prompt = fixAudioSpeakers(hit.prompt, s.dialogue)
    }
  }

  const next = mergeStoryboardPrompts(target, fixed.parts)

  // 单镜重生成：与已有结果合并，不动其他镜头
  const prev = readSbPrompts(dir).items
  let items = next
  if (p.onlySeg) {
    const base = Array.isArray(prev) && prev.length ? prev : mergeStoryboardPrompts(segs, [])
    items = base.map((it) => next.find((n) => Number(n.seg_no) === Number(it.seg_no)) || it)
  }
  const saved = writeSbPrompts(dir, items, p.onlySeg ? 'ai-single' : 'ai')
  return { ok: true, items: saved.items, savedAt: saved.savedAt, source: saved.source, usage, partial: !!p.onlySeg }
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
  startJob(dir, key, (stage) => runStoryboardPrompts(dir, { cfg, style, rule, onlySeg }, stage))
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

// 本服务自己的素材图地址（/api/asset_image?name=<会话内相对路径>）→ 相对路径
// @ 引用上传素材时，提示词里给用户看到的是公网 URL，但服务端优先本地读文件，
// 这样即使方舟拉不到这个域名也能把图带上，不会静默丢图
function assetUrlToRel(u) {
  try {
    const parsed = new URL(u)
    if (!/\/api\/asset_image\/?$/.test(parsed.pathname)) return ''
    return String(parsed.searchParams.get('name') || '')
  } catch {
    return ''
  }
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
  'doubao-seedance-2-5-260628': { maxDuration: 30, resolutions: ['480p', '720p', '1080p'], refMax: 30, audio: true },
  'doubao-seedance-2-0-260128': { maxDuration: 15, resolutions: ['480p', '720p', '1080p', '4k'], refMax: 9, audio: false },
  'doubao-seedance-2-0-fast-260128': { maxDuration: 15, resolutions: ['480p', '720p'], refMax: 9, audio: false },
  'doubao-seedance-2-0-mini-260615': { maxDuration: 15, resolutions: ['480p', '720p'], refMax: 9, audio: false },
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

// 构造 content：方舟要求 content 里最多只能有一条 text，
// 所以参考图标注必须全部并入这一条 text，不能每张图再追加一条 text（否则报 at most one text content）
function buildContent(prompt, refs, mode = 'multi') {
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
  for (const r of use) {
    // 方舟全模态参考图要求 role 位于 content 元素顶层，缺少该字段会被拒收
    content.push({ type: 'image_url', image_url: { url: r.uri }, role: 'reference_image' })
  }
  return content
}

async function createVideoTask(cfg, { prompt, refs = [], ratio, duration, resolution, watermark, audio }) {
  const url = `${String(cfg.baseUrl).replace(/\/$/, '')}/contents/generations/tasks`
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` }
  const base = {
    model: cfg.videoModel,
    ratio: ratio || '16:9',
    duration: Number(duration) || 5,
    resolution: resolution || '720p',
    watermark: !!watermark,
    // 2.5 支持出声：台词写进 audio 字段后，这里打开才会真的说话；2.0 系列没有音频能力
    generate_audio: !!audio,
  }
  // 参考图只按「多图 → 单图」降级；绝不静默退化成纯文字，避免用户误以为参考图已生效
  const ladder = refs.length
    ? (refs.length > 1 ? ['multi', 'single'] : ['single'])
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
        : mode === 'multi' ? ''
          : mode === 'single' ? (refs.length > 1 ? 'single' : '')
            : 'text'
      return { taskId: data.id, degraded, mode, refUsed: mode === 'text' ? 0 : mode === 'single' ? 1 : refs.length }
    }
    lastErr = data?.error?.message || data?.message || `视频接口返回 ${resp.status}`
    // 认证/参数类错误换阶梯也没用，直接抛
    if ([400, 401, 403, 404, 413, 422].includes(resp.status)) throw new Error(lastErr)
  }
  throw new Error(lastErr || '视频接口不接受本次请求；参考图未生成，检查格式/大小后重试')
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
    const directUrl = String(it?.url || '').trim()
    // 外链图片：默认直接把 URL 交给方舟，不落地、不转 base64
    if (/^https?:\/\//i.test(directUrl)) {
      // 如果这个 URL 是本服务的素材图地址，先尝试本地读取，读到了就优先用 base64，
      // 避免方舟侧拉不到域名导致图片被静默丢弃
      const localRel = assetUrlToRel(directUrl)
      const localUri = localRel ? localImageDataUri(dir, localRel) : ''
      if (localUri) {
        if (bytes + localUri.length > REF_BYTES_MAX) { skipped += 1; continue }
        bytes += localUri.length
        refs.push({
          uri: localUri,
          role: String(it?.role || it?.kind || '参考').slice(0, 8),
          name: String(it?.name || '').slice(0, 40),
          path: rel || localRel,
          url: directUrl,
        })
        continue
      }
      if (bytes + directUrl.length > REF_BYTES_MAX) { skipped += 1; continue }
      bytes += directUrl.length
      refs.push({
        uri: directUrl,
        role: String(it?.role || it?.kind || '参考').slice(0, 8),
        name: String(it?.name || '').slice(0, 40),
        path: rel || directUrl,
        url: directUrl,
      })
      continue
    }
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
  // 出声要模型支持：2.5 可以，2.0 系列不支持，旧参数或自定义模型一律按不支持处理
  let useAudio = !!req.body?.audio
  if (useAudio && !(caps && caps.audio)) {
    useAudio = false
    notes.push('该模型不支持生成声音，本条按无声出片')
  }

  const { taskId, degraded, mode, refUsed } = await createVideoTask(cfg, {
    prompt, refs, ratio, duration: useDur, resolution: useRes,
    watermark: !!req.body?.watermark, audio: useAudio,
  })

  const jobs = readJobs(dir)
  jobs[String(segNo)] = {
    seg_no: segNo, taskId, status: 'queued', prompt, ratio, duration: useDur, resolution: useRes, audio: useAudio,
    createdAt: Date.now(), error: '', file: '', degraded, mode,
    notes,
    refCount: refUsed,
    refSkipped: skipped,
    // 落盘实际用到的参考图，刷新页面后仍能回看「这条片子参考了哪几张图」
    refs: refs.slice(0, refUsed).map((r) => ({ path: r.path, role: r.role, name: r.name, url: r.url || '' })),
    refNames: refs.slice(0, refUsed).map((r) => `${r.role}「${r.name}」`),
  }
  writeJobs(dir, jobs)
  res.json({ ok: true, seg_no: segNo, taskId, degraded, refUsed, refs: refs.length, skipped, notes, resolution: useRes, duration: useDur, audio: useAudio })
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
