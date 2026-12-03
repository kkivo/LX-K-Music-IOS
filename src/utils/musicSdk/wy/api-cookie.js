import { checkWyCookie } from '@/utils/wyCookie'
import settingState from '@/store/setting/state'
import { httpFetch } from '../../request'
import { weapi } from './utils/crypto'

const getSongId = songInfo => songInfo.songmid || songInfo.meta?.songId

const getNoCopyrightRcmdSongId = songInfo => {
  const noCopyrightRcmd = songInfo.noCopyrightRcmd || songInfo.meta?.noCopyrightRcmd
  if (!noCopyrightRcmd) return null

  return noCopyrightRcmd.songId || noCopyrightRcmd.id || noCopyrightRcmd.song?.id || null
}

const createFallbackSongInfo = (songInfo, songId) => ({
  ...songInfo,
  songmid: songId,
  meta: {
    ...songInfo.meta,
    songId,
    originalSongId: getSongId(songInfo),
  },
})

export const getMusicUrl = (songInfo, type, retryNum = 0, noCopyrightFallbackUsed = false) => {
  if (retryNum > 2) {
    const requestObj = {}
    requestObj.promise = Promise.reject(new Error('try max num'))
    requestObj.cancelHttp = () => { }
    return requestObj
  }

  const songId = getSongId(songInfo)
  const targetPrefer = {
    level: 'standard', // standard, higher, exhigh, lossless, hires, jyeffect, jymaster
    encodeType: 'flac',
  }
  switch (type) {
    case '128k':
      targetPrefer.level = 'standard'
      break
    case '320k':
      targetPrefer.level = 'exhigh'
      break
    case 'flac':
      targetPrefer.level = 'lossless'
      targetPrefer.encodeType = 'aac'
      break
    case 'hires':
      targetPrefer.level = 'hires'
      targetPrefer.encodeType = 'flac'
      break
    case 'master':
      targetPrefer.level = 'jymaster'
      targetPrefer.encodeType = 'flac'
      break
    default:
      targetPrefer.level = 'exhigh'
      break
  }

  const cookie = settingState.setting['common.wy_cookie']
  const requestObj = httpFetch('https://music.163.com/weapi/song/enhance/player/url/v1', {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 Edg/108.0.1462.54',
      origin: 'https://music.163.com',
      Referer: 'https://music.163.com',
      cookie,
    },
    form: weapi({
      ids: `[${songId}]`,
      level: targetPrefer.level,
      encodeType: targetPrefer.encodeType,
      csrf_token: (cookie.match(/_csrf=([^(;|$)]+)/) || [])[1] || '',
    }),
  })

  requestObj.promise = requestObj.promise.then(({ body, statusCode }) => {
    if (statusCode !== 200 || body.code !== 200) {
      throw new Error('Cookie request failed')
    }

    const data = body.data[0]
    if (!data.url) {
      const fallbackSongId = getNoCopyrightRcmdSongId(songInfo)
      console.log(`wy api-cookie no url for songId: ${songId}, noCopyrightRcmd songId: ${fallbackSongId || 'none'}`)
      if (
        fallbackSongId &&
        !noCopyrightFallbackUsed &&
        String(fallbackSongId) !== String(songId)
      ) {
        console.log(`wy api-cookie fallback to noCopyrightRcmd songId: ${songId} -> ${fallbackSongId}`)
        const newRequestObj = getMusicUrl(
          createFallbackSongInfo(songInfo, fallbackSongId),
          type,
          0,
          true,
        )
        requestObj.cancelHttp = newRequestObj.cancelHttp
        return newRequestObj.promise
      }
      // 这里必须把两种失败分开说，否则用户永远搞不清是自己的凭证问题还是歌本身要付费：
      //  · Cookie 里没有 MUSIC_U → 服务端把请求当匿名，任何会员曲都会走这条分支；
      //  · Cookie 有登录态但账号没有会员/该曲需要更高会员 → 才是「这首歌取不到」。
      // 以前一律报「VIP 歌曲或无版权」，账号明明是 VIP 的用户只会以为 App 坏了。
      const cookieState = checkWyCookie(cookie)
      if (!cookieState.hasLogin) {
        const err = new Error('网易云 Cookie 未登录（缺少 MUSIC_U），请重新登录')
        err.wyCookieInvalid = true
        return Promise.reject(err)
      }
      if (data.fee === 1 || data.fee === 4) {
        return Promise.reject(new Error('VIP 歌曲或无版权，无法通过 Cookie 获取'))
      }
      return Promise.reject(new Error('未能获取到播放链接'))
    }

    // 只给了试听片段时同样返回了 url，但那是「试听」不是整曲。
    // 直接拿去下载会得到一个几十秒的文件，却按整曲成功入库，用户听起来就是「音频不对」。
    // 判定方式：接口回传的片段时长（data.time）不超过试听区间终点 —— 真正的整曲一定远长于此。
    const freeTrialInfo = data.freeTrialInfo
    const trialEndMs = Number(freeTrialInfo?.end) * 1000
    const isTrialClip = trialEndMs > 0 && Number(data.time) > 0 && Number(data.time) <= trialEndMs + 5000
    if (isTrialClip) {
      const cookieState = checkWyCookie(cookie)
      if (!cookieState.hasLogin) {
        const err = new Error('网易云 Cookie 未登录（缺少 MUSIC_U），只能取到试听片段，请重新登录')
        err.wyCookieInvalid = true
        return Promise.reject(err)
      }
      const err = new Error('该曲当前账号只能取到试听片段，请确认会员权益是否可用')
      err.wyTrialOnly = true
      return Promise.reject(err)
    }

    return {
      type,
      url: data.url,
      level: data.level,
    }
  }).catch(err => {
    if (err.wyCookieInvalid || err.wyTrialOnly) {
      throw err
    }
    if (err.message.includes('VIP') || err.message.includes('未能获取') || err.message.includes('未登录') || err.message.includes('试听')) {
      throw err
    }

    console.log('wy api-cookie getMusicUrl error, retrying...', retryNum + 1)
    const newRequestObj = getMusicUrl(songInfo, type, retryNum + 1, noCopyrightFallbackUsed)
    requestObj.cancelHttp = newRequestObj.cancelHttp
    return newRequestObj.promise
  })

  return requestObj
}
