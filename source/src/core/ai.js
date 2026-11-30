// 前端直连 OpenAI 兼容接口（豆包等），不经过任何自建后端
// 视频帧 / 提示词 / Key 只在用户浏览器与 AI 服务之间流转

import { DEFAULT_SYSTEM_PROMPT } from './frames.js'

const normalizeBase = (url) => (url || '').replace(/\/$/, '')

export function extractMessage(obj) {
  if (typeof obj !== 'object' || obj === null) return ''
  if (typeof obj.message === 'string') return obj.message
  if (typeof obj.error?.message === 'string') return obj.error.message
  return ''
}

async function postJson(url, body, apiKey) {
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    })
  } catch (e) {
    throw new Error(`网络请求失败（${e instanceof Error ? e.message : String(e)}）。若浏览器报跨域（CORS），说明该端点不允许网页直连，需要换支持 CORS 的服务端点。`)
  }
  if (!res.ok) {
    let detail = ''
    try { detail = extractMessage(await res.json()) } catch { /* ignore */ }
    const hint = res.status >= 500 ? '（服务端错误）' : '（请核对 Key、模型名、端点与额度）'
    throw new Error(`接口返回 ${res.status}${detail ? `：${detail}` : ''}${hint}`)
  }
  return res.json()
}

// 视觉拆解：把本地抽出的帧直接发给多模态模型
export async function decomposeFrames({ frames, cfg, customPrompt }) {
  const content = [
    {
      type: 'text',
      text: `${(customPrompt || DEFAULT_SYSTEM_PROMPT).trim()}\n\n以下是按时间顺序排列的 ${frames.length} 帧画面。`,
    },
    ...frames.map((b64) => ({
      type: 'image_url',
      image_url: { url: `data:image/jpeg;base64,${b64}` },
    })),
  ]

  const data = await postJson(
    `${normalizeBase(cfg.baseUrl)}/chat/completions`,
    {
      model: cfg.model,
      messages: [{ role: 'user', content }],
      temperature: 0.3,
      max_tokens: 4096,
    },
    cfg.apiKey,
  )

  const raw = data?.choices?.[0]?.message?.content
  if (typeof raw !== 'string') throw new Error('接口未返回有效的文本内容')
  return parseResult(raw)
}

export function parseResult(raw) {
  let text = raw.trim()
  // 去掉可能的 markdown 代码块
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) {
    return { ok: false, error: '模型未返回 JSON，原始内容：' + raw.slice(0, 300) }
  }
  try {
    const result = JSON.parse(text.slice(start, end + 1))
    return {
      ok: true,
      result,
      text: typeof result.text_report === 'string' ? result.text_report : JSON.stringify(result, null, 2),
    }
  } catch {
    return { ok: false, error: '模型返回的 JSON 无法解析，原始内容：' + raw.slice(0, 300) }
  }
}

// 生图：OpenAI 兼容 images/generations（豆包 Seedream 等）
export async function generateImage({ prompt, cfg, reference }) {
  const body = {
    model: cfg.imageModel,
    prompt,
    n: 1,
    size: '1024x1024',
    response_format: 'url',
  }
  // 若模型支持参考图（image-to-image），把基准图附上以锁定长相
  if (reference) {
    body.image = reference
  }
  const data = await postJson(`${normalizeBase(cfg.baseUrl)}/images/generations`, body, cfg.apiKey)
  const item = data?.data?.[0]
  if (!item) throw new Error('生图接口未返回图片，请确认模型名是否正确')
  if (item.url) return item.url
  if (item.b64_json) return `data:image/png;base64,${item.b64_json}`
  throw new Error('生图接口返回格式无法识别')
}

// 把图片 URL 或 data URL 转成 data URL（便于本地展示与下载，避免外链失效）
export async function imageToDataUrl(url, apiKey) {
  if (url.startsWith('data:')) return url
  try {
    const res = await fetch(url, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {} })
    const blob = await res.blob()
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => resolve(url)
      reader.readAsDataURL(blob)
    })
  } catch {
    return url
  }
}

// 本地存储：视频不落盘，只存拆解结果与生成的提示词
const PREFIX = 'vd_react:'

export const local = {
  save(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)) } catch { /* 容量不足等，静默 */ }
  },
  load(key, fallback = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key)
      return raw ? JSON.parse(raw) : fallback
    } catch { return fallback }
  },
  remove(key) {
    try { localStorage.removeItem(PREFIX + key) } catch { /* ignore */ }
  },
}
