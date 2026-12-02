/**
 * 播放地址可用性探测。
 *
 * 背景（用户反馈「部分歌曲一直卡在获取中 / 缓冲中 / URL 已过期」）：
 * 自定义音源脚本有时会返回一个已失效的固定地址（例如 106.0.55.102 上的旧文件），
 * 而取链链路原先只对地址发一次 HEAD 用来推断音质，**HEAD 失败被吞掉后照样把地址
 * 当作可用链接返回**，于是：
 *   1) 播放器拿到死链 → 报错 → 刷新 URL → 又拿到同一条死链 → 无限循环；
 *   2) 死链被 saveMusicUrl 永久缓存（缓存无 TTL），下次播放直接命中缓存，更没机会自救。
 *
 * 这里提供一个轻量的探测函数，让上层在「把地址交给播放器之前」以及「从缓存取到地址之后」
 * 都能确认地址真的可达，从而让音质降级 / 换源 / 重新取链等兜底链路正常生效。
 */

const DEFAULT_TIMEOUT = 4000
/**
 * 统一的「地址不可用」错误标识。
 * 上层用它区分「这次请求失败」和「地址本身是死的」——后者换音质重试没有意义
 * （音源脚本对同一首歌往往返回同一条死链），应当直接去降级/换源。
 */
export const AUDIO_URL_UNAVAILABLE = 'audio url unavailable'
// 本次运行内已确认可用的地址，避免同一首歌反复播放时每次都探测（探测是一次额外网络往返）。
// 只缓存「可用」结果，不缓存失败：地址失效往往发生在会话中途，缓存失败会让用户等更久。
const verifiedUrls = new Set<string>()
const VERIFIED_CACHE_LIMIT = 200
// 认为「可达」的状态码：部分 CDN 对 HEAD 返回 206，对 Range 请求也返回 206
const OK_STATUS = new Set([200, 206, 301, 302, 303, 307, 308])

export interface AudioUrlProbeResult {
  ok: boolean
  statusCode: number
  /** content-length（字节）；探测失败或服务器未返回时为 null */
  contentLength: number | null
  contentType: string
}

const requestWithTimeout = async(url: string, init: RequestInit, timeout: number): Promise<Response | null> => {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timer = null
    controller.abort()
  }, timeout)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

const readProbe = (resp: Response): AudioUrlProbeResult => {
  const lengthHeader = resp.headers?.get?.('content-length')
  const length = lengthHeader ? parseInt(lengthHeader, 10) : NaN
  return {
    ok: OK_STATUS.has(resp.status),
    statusCode: resp.status,
    contentLength: Number.isFinite(length) && length > 0 ? length : null,
    contentType: resp.headers?.get?.('content-type') || '',
  }
}

/**
 * 探测音频地址是否可用。先 HEAD，失败再退化为「只取 1 字节」的 Range GET ——
 * 有些对象存储 / 反代不支持 HEAD，但支持 Range，单靠 HEAD 会误判为死链。
 *
 * 注意：这里把「网络异常 / 超时 / 非 2xx-3xx 状态码」都视为不可用。
 * 对音频地址来说这是安全的：真能播的地址必然能响应这两个请求之一。
 */
export const probeAudioUrl = async(url: string, timeout: number = DEFAULT_TIMEOUT): Promise<AudioUrlProbeResult> => {
  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, statusCode: 0, contentLength: null, contentType: '' }
  }

  if (verifiedUrls.has(url)) {
    return { ok: true, statusCode: 200, contentLength: null, contentType: '' }
  }

  const remember = (result: AudioUrlProbeResult) => {
    if (!result.ok) return result
    if (verifiedUrls.size >= VERIFIED_CACHE_LIMIT) verifiedUrls.clear()
    verifiedUrls.add(url)
    return result
  }

  let headTimedOut = false
  try {
    const resp = await requestWithTimeout(url, { method: 'HEAD' }, timeout)
    if (resp) {
      const result = readProbe(resp)
      if (result.ok) return remember(result)
    }
  } catch (err: any) {
    // 超时（AbortError）意味着主机根本连不上，再发 Range 也只会再等一个超时，
    // 白白把「获取中」的时间翻倍；只有明确的「不支持 HEAD」才值得退化重试。
    headTimedOut = err?.name === 'AbortError'
  }
  if (headTimedOut) {
    return { ok: false, statusCode: 0, contentLength: null, contentType: '' }
  }

  try {
    const resp = await requestWithTimeout(url, { method: 'GET', headers: { Range: 'bytes=0-1' } }, timeout)
    if (resp) return remember(readProbe(resp))
  } catch {
    // 两种方式都失败 → 判定为不可用
  }

  return { ok: false, statusCode: 0, contentLength: null, contentType: '' }
}

/** 地址被判定失效时调用，丢掉本次运行的可用标记 */
export const forgetAudioUrl = (url: string) => {
  verifiedUrls.delete(url)
}
