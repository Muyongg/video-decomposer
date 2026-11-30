// 浏览器本地抽帧：视频文件始终留在用户设备，不上传任何服务器
// 只把抽出的画面帧（base64 JPEG）交给 AI，用于视觉理解

export function extractFrames(file, count = 8) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.preload = 'auto'
    video.muted = true
    video.playsInline = true
    const url = URL.createObjectURL(file)
    video.src = url

    const cleanup = () => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }

    video.onerror = () => { cleanup(); reject(new Error('视频解码失败，请换一个 mp4/webm 文件试试')) }

    video.onloadedmetadata = async () => {
      try {
        const duration = video.duration
        if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取视频时长')
        const n = Math.max(1, Math.min(16, Number(count) || 8))
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        // 限制分辨率，控制发给 AI 的图片体积
        const maxW = 768
        const scale = Math.min(1, maxW / (video.videoWidth || maxW))
        canvas.width = Math.round((video.videoWidth || maxW) * scale)
        canvas.height = Math.round((video.videoHeight || 432) * scale)

        const frames = []
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) / n * duration
          await seek(video, t)
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
          frames.push(canvas.toDataURL('image/jpeg', 0.72).split(',')[1])
        }
        const poster = frames.length ? frames[0] : ''
        cleanup()
        resolve({ frames, poster, duration, width: canvas.width, height: canvas.height })
      } catch (e) {
        cleanup()
        reject(e)
      }
    }
  })
}

function seek(video, time) {
  return new Promise((resolve, reject) => {
    const onSeeked = () => { cleanup(); resolve() }
    const onError = () => { cleanup(); reject(new Error('视频跳转到指定时间失败')) }
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
    }
    video.addEventListener('seeked', onSeeked, { once: true })
    video.addEventListener('error', onError, { once: true })
    try {
      video.currentTime = time
    } catch {
      cleanup()
      resolve() // 某些格式 seek 抛错时跳过，用当前帧
    }
  })
}

// 内置“完整复刻”提示词
export const DEFAULT_SYSTEM_PROMPT = `你是一名专业视频内容分析师。我会提供一组按时间顺序排列的视频关键帧（图片）。请仅依据画面中可见的信息，对视频做完整拆解，不要编造画面里看不到的内容。

严格返回 JSON（不要用代码块包裹，不要任何解释文字），结构如下：
{
  "text_report": "完整文字剧本：按时间顺序描述剧情、场景、人物动作与台词，写成可直接阅读的剧本形式",
  "storyboard": [{"镜号":1,"时间":"00:00-00:03","景别":"近景","画面":"画面内容描述","动作":"人物动作","台词":"听到的台词或空字符串"}],
  "characters": [{"char_id":"C01","name":"角色名或外观代称","appearance":"外貌特征","clothing":"服装穿搭","personality":"从画面推断的性格或气质"}],
  "scenes": [{"scene_id":"S01","description":"场景描述","time":"白天/夜晚等","environment":"室内外环境与光线"}],
  "props": [{"prop_id":"P01","name":"道具名","description":"道具外观与用途"}],
  "dialogue_full": "按顺序列出所有台词，每行一句，格式：角色名：台词",
  "plot_full": "完整剧情梗概，200 字以内"
}

要求：
- 只输出 JSON，不要 markdown 代码块，不要前后缀
- 字段齐全，数组可以为空但键必须存在
- 台词听不清时写“（听不清）”，不要臆造
- char_id / scene_id / prop_id 用 C01/S01/P01 递增编号`
