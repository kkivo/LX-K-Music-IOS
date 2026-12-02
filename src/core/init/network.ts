import { AppState } from 'react-native'

import networkActions from '@/store/network/action'
import state from '@/store/network/state'

/**
 * 联网状态探测。
 *
 * 为什么不用 @react-native-community/netinfo：
 *   本工程没有这个依赖（package.json 里没有，iOS 侧也没有 Reachability），
 *   AGENTS.md 要求优先扩展已有编译单元、不新增原生文件，所以这里用纯 JS 的
 *   轻量 HTTP 探测近似「能不能连到外网」。
 *
 * 为什么探测的是「外网可达」而不是「有没有网卡」：
 *   本 App 的歌单、搜索、播放地址全部来自远端接口。连着 WiFi 但网关不给出网
 *   （机场掉线、需要认证的公共 WiFi）时，用户看到的就是「点了没反应」，
 *   这类场景用「有没有网卡」判断不出来。
 *
 * 策略：
 *   - 在线时 60s 一次心跳；
 *   - 离线时从 10s 起指数退避到最长 60s，避免断网时疯狂重试耗电；
 *   - 回前台立刻探一次（用户切回来最可能刚恢复网络）；
 *   - 只做 HEAD/GET 取回任意响应即视为通，不看状态码 —— 接口 4xx/5xx 也说明网络是通的。
 */

const PROBE_TIMEOUT = 6000
// 只用 App 自己真的会请求的域名，避免探测目标本身被墙造成的误判。
// 任一可达即算联网，因此多列几个做冗余。
const PROBE_URLS = [
  'https://music.163.com/favicon.ico',
  'https://y.gtimg.cn/favicon.ico',
  'https://www.baidu.com/favicon.ico',
]

const ONLINE_INTERVAL = 60000
const OFFLINE_MIN_INTERVAL = 10000
const OFFLINE_MAX_INTERVAL = 60000

let timer: ReturnType<typeof setTimeout> | null = null
let stopped = false
let probing = false
let offlineRetryDelay = OFFLINE_MIN_INTERVAL

const probeOnce = async(): Promise<boolean> => {
  for (const url of PROBE_URLS) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId = setTimeout(() => { controller?.abort() }, PROBE_TIMEOUT)
    try {
      await fetch(url, {
        method: 'GET',
        // 阻止复用缓存：缓存命中会让「断网但命中缓存」被误判成在线
        cache: 'no-store',
        signal: controller?.signal,
      })
      // 拿到任何响应都说明链路是通的（不看 status）
      return true
    } catch {
      // 这个地址不通，换下一个
    } finally {
      clearTimeout(timeoutId)
    }
  }
  return false
}

const schedule = (isOnline: boolean) => {
  if (stopped) return
  if (timer) clearTimeout(timer)
  const delay = isOnline ? ONLINE_INTERVAL : offlineRetryDelay
  timer = setTimeout(() => {
    timer = null
    void checkNow()
  }, delay)
}

const checkNow = async() => {
  if (stopped || probing) return
  probing = true
  try {
    const isOnline = await probeOnce()
    if (!isOnline) {
      // 离线时逐步拉长间隔，避免耗电
      offlineRetryDelay = Math.min(offlineRetryDelay * 2, OFFLINE_MAX_INTERVAL)
    } else {
      offlineRetryDelay = OFFLINE_MIN_INTERVAL
    }
    networkActions.setOnline(isOnline)
    schedule(isOnline)
  } finally {
    probing = false
  }
}

/** 主动触发一次探测（例如请求层收到「无法连接到服务器」时可以调它复核） */
export const recheckNetwork = () => {
  void checkNow()
}

export const startNetworkWatch = () => {
  stopped = false
  void checkNow()

  AppState.addEventListener('change', (next) => {
    if (next !== 'active') return
    // 回前台立即探一次，并把退避重置，否则刚恢复网络也要等最多 60s
    offlineRetryDelay = OFFLINE_MIN_INTERVAL
    void checkNow()
  })

  return () => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
}

/** 供 UI 直接读当前值（非响应式，响应式请用 @/store/network/hook） */
export const isOnlineNow = () => state.isOnline
