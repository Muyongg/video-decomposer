// 图片下来用的工具：把图片存成文件到本机
export function safeName(s, max = 48) {
  return String(s ?? '')
    .replace(/[\\/:*?"'<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || '图片'
}

function extOf(url) {
  if (/^data:image\/svg/i.test(url)) return 'svg'
  if (/^data:image\/jpe?g/i.test(url)) return 'jpg'
  if (/^data:image\/webp/i.test(url)) return 'webp'
  const m = String(url).match(/\.(png|jpe?g|webp|svg)(?:\?|$)/i)
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'png'
}

function clickAnchor(href, filename) {
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

// 下载单张图片，返回是否成功拿到原图
export async function saveImage(url, filename) {
  const name = `${safeName(filename, 80)}.${extOf(url)}`
  try {
    const res = await fetch(url, { credentials: 'include' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    const href = URL.createObjectURL(blob)
    clickAnchor(href, name)
    setTimeout(() => URL.revokeObjectURL(href), 8000)
    return true
  } catch {
    // 拿不到文件就走浏览器直接下载，失败时至少能另开一张图
    clickAnchor(url, name)
    return false
  }
}

// 依次下载多张，浏览器可能提示「允许下载多个文件」
export async function saveImages(items) {
  let ok = 0
  for (let i = 0; i < items.length; i += 1) {
    // 串行，避免被浏览器拦掉
    // eslint-disable-next-line no-await-in-loop
    if (await saveImage(items[i].url, items[i].name)) ok += 1
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 320))
  }
  return ok
}
