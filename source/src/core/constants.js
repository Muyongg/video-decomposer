export const DOUBAO_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
export const DOUBAO_MODEL = 'doubao-seed-2-1-pro-260915'
export const IMAGE_MODEL = 'doubao-seedream-5-5-261028'
export const VIDEO_MODEL = 'doubao-seedance-2-5-260628'

// 可切换的视频模型档位（方舟协议，模型 ID 取自官方文档）
// maxDuration / resolutions / refMax 用于界面按能力收紧选项，避免选到模型不支持的档位
export const VIDEO_MODELS = [
  {
    key: 'doubao-seedance-2-5-260628',
    label: 'Seedance 2.5',
    tag: '默认',
    note: '4～30 秒 · 参考图最多 30 张 · 带参考图时最高 720p · 支持生成声音',
    maxDuration: 30,
    resolutions: ['480p', '720p', '1080p'],
    refMax: 30,
    audio: true,
  },
  {
    key: 'doubao-seedance-2-0-260128',
    label: 'Seedance 2.0',
    tag: '4K',
    note: '4～15 秒 · 唯一支持 4K · 参考图最多 9 张 · 带图时最高 720p · 不支持出声',
    maxDuration: 15,
    resolutions: ['480p', '720p', '1080p', '4k'],
    refMax: 9,
    audio: false,
  },
  {
    key: 'doubao-seedance-2-0-fast-260128',
    label: 'Seedance 2.0 Fast',
    tag: '快',
    note: '4～15 秒 · 最高 720p · 出片更快更便宜 · 不支持出声',
    maxDuration: 15,
    resolutions: ['480p', '720p'],
    refMax: 9,
    audio: false,
  },
  {
    key: 'doubao-seedance-2-0-mini-260615',
    label: 'Seedance 2.0 Mini',
    tag: '省',
    note: '4～15 秒 · 最高 720p · 适合先跑草稿 · 不支持出声',
    maxDuration: 15,
    resolutions: ['480p', '720p'],
    refMax: 9,
    audio: false,
  },
]

export const videoModelOf = (key) => VIDEO_MODELS.find((m) => m.key === key) || null

// 视频生成参数档位（Seedance）
export const VIDEO_RATIOS = [
  { key: '16:9', label: '16:9 横屏' },
  { key: '9:16', label: '9:16 竖屏' },
  { key: '1:1', label: '1:1 方形' },
  { key: '4:3', label: '4:3 宽幅' },
  { key: '21:9', label: '21:9 宽银幕' },
]
export const VIDEO_RESOLUTIONS = [
  { key: '480p', label: '480p 草稿' },
  { key: '720p', label: '720p 标准' },
  { key: '1080p', label: '1080p 高清' },
  { key: '4k', label: '4K 超清（慢）' },
]

// 参考图可选尺寸：key 传给后端，aspect 用于前端卡片比例预览
export const SIZE_OPTIONS = [
  { key: '16:9', label: '16:9 横屏', aspect: '16/9', hint: '场景 / 横屏短剧' },
  { key: '9:16', label: '9:16 竖屏', aspect: '9/16', hint: '竖屏短剧' },
  { key: '1:1', label: '1:1 方形', aspect: '1/1', hint: '道具 / 头像' },
  { key: '4:3', label: '4:3 宽幅', aspect: '4/3', hint: '室内场景' },
]

export const aspectOf = (key) => (SIZE_OPTIONS.find((x) => x.key === key) || SIZE_OPTIONS[0]).aspect

export const VIEW_NAMES = {
  sheet: '设定图',
  front: '正面全身',
  closeup: '正面特写',
  side: '侧面',
  back: '背面',
}

export const RESULT_TABS = [
  { key: 'text', label: '完整文字剧本' },
  { key: 'storyboard', label: '逐镜解析' },
  { key: 'characters', label: '人物' },
  { key: 'scenes', label: '场景' },
  { key: 'props', label: '重要道具' },
  { key: 'dialogue', label: '台词' },
  { key: 'raw', label: '原始 JSON' },
]

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]))
