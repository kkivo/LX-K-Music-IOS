import {
  type InitParams,
  onScriptAction,
  sendAction,
  type ResponseParams,
  type UpdateInfoParams,
  type RequestParams,
} from '@/utils/nativeModules/userApi'
import { log, setUserApiList, setUserApiStatus } from '@/core/userApi'
import settingState from '@/store/setting/state'
import { fetchData } from './request'
import { getUserApiList } from '@/utils/data'
import { confirmDialog, openUrl, tipDialog } from '@/utils/tools'
import { AUDIO_URL_UNAVAILABLE, probeAudioUrl } from '@/core/music/urlCheck'

const parseFileSize = (sizeStr: string): number => {
  const match = sizeStr.match(/^([\d.]+)\s*(MB|KB)$/i)
  if (!match) return 0
  const num = parseFloat(match[1])
  const unit = match[2].toUpperCase()
  return unit === 'KB' ? num / 1024 : num
}

const getActualQualityBySize = (actualSizeMB: number, claimedQuality: string, musicInfo: LX.Music.MusicInfo): string => {
  const qualitySizes: Record<string, number> = {}

  if (musicInfo._types) {
    for (const [quality, info] of Object.entries(musicInfo._types)) {
      if (typeof info === 'object' && info.size) {
        qualitySizes[quality] = parseFileSize(info.size)
      }
    }
  }

  if (Object.keys(qualitySizes).length === 0 && musicInfo.meta?._qualitys) {
    for (const [quality, info] of Object.entries(musicInfo.meta._qualitys)) {
      if (typeof info === 'object' && info.size) {
        qualitySizes[quality] = parseFileSize(info.size)
      }
    }
  }

  if (Object.keys(qualitySizes).length === 0) return claimedQuality

  let closestQuality = claimedQuality
  let minDiff = Infinity

  for (const [quality, expectedSize] of Object.entries(qualitySizes)) {
    const diff = Math.abs(actualSizeMB - expectedSize)
    if (diff < minDiff) {
      minDiff = diff
      closestQuality = quality
    }
  }

  return closestQuality
}

export default async(_setting: LX.AppSetting) => {
  const userApiRequestMap = new Map<
  string,
  {
    resolve: (value: ResponseParams['result']) => void
    reject: (error: Error) => void
    // 普通 setTimeout 的句柄（Node 类型下是 Timeout；不再用 BackgroundTimer）
    timeout: ReturnType<typeof setTimeout>
  }
  >()
  const scriptRequestMap = new Map<string, { request: Promise<any>, abort: () => void }>()

  const cancelRequest = (requestKey: string, _message: string) => {
    const target = scriptRequestMap.get(requestKey)
    if (!target) return
    scriptRequestMap.delete(requestKey)
    target.abort()
  }
  const sendScriptRequest = (
    requestKey: string,
    url: string,
    options: RequestParams['options'],
  ) => {
    let req = fetchData(url, options)
    req.request
      .then((response) => {
        // console.log(response)
        sendAction('response', {
          error: null,
          requestKey,
          response,
        })
      })
      .catch((err) => {
        sendAction('response', {
          error: err.message,
          requestKey,
          response: null,
        })
      })
      .finally(() => {
        scriptRequestMap.delete(requestKey)
      })
    scriptRequestMap.set(requestKey, req)
  }
  const sendUserApiRequest = async(data: LX.UserApi.UserApiRequestParams) => {
    const handleApiUpdate = () => {
      const target = userApiRequestMap.get(data.requestKey)
      if (!target) return
      userApiRequestMap.delete(data.requestKey)
      clearTimeout(target.timeout)
      target.reject(new Error('request failed'))
    }
    const requestPromise = new Promise<ResponseParams['result']>((resolve, reject) => {
      userApiRequestMap.set(data.requestKey, {
        resolve,
        reject,
        // 普通 setTimeout：请求超时只是失败保护，不需要在 App 被挂起时唤醒；用
        // BackgroundTimer 会为整段 20s 申请后台任务断言（阻止挂起 = 净耗电）。
        timeout: setTimeout(() => {
          const target = userApiRequestMap.get(data.requestKey)
          if (!target) return
          userApiRequestMap.delete(data.requestKey)
          target.reject(new Error('request timeout'))
        }, 20_000),
      })
      sendAction('request', data)
    }).finally(() => {
      global.state_event.off('apiSourceUpdated', handleApiUpdate)
    })
    global.state_event.on('apiSourceUpdated', handleApiUpdate)
    return requestPromise
  }
  const handleUserApiResponse = ({ status, result, requestKey, errorMessage }: ResponseParams) => {
    const target = userApiRequestMap.get(requestKey)
    if (!target) return
    userApiRequestMap.delete(requestKey)
    clearTimeout(target.timeout)
    if (status) target.resolve(result)
    else target.reject(new Error(errorMessage ?? 'failed'))
  }
  const handleStateChange = ({ status, errorMessage, info }: InitParams) => {
    // console.log(status, message, info)
    setUserApiStatus(status, errorMessage)
    if (!info || info.id !== settingState.setting['common.apiSource']) return
    if (status) {
      if (info.sources) {
        let apis: any = {}
        let qualitys: LX.QualityList = {}
        for (const [source, { actions, type, qualitys: sourceQualitys }] of Object.entries(
          info.sources ?? {},
        )) {
          if (type != 'music') continue
          apis[source as LX.Source] = {}
          for (const action of actions) {
            switch (action) {
              case 'musicUrl':
                apis[source].getMusicUrl = (songInfo: LX.Music.MusicInfo, type: LX.Quality) => {
                  const requestKey = `request__${Math.random().toString().substring(2)}`
                  return {
                    canceleFn() {
                      // userApiRequestCancel(requestKey)
                    },
                    promise: sendUserApiRequest({
                      requestKey,
                      data: {
                        source,
                        action: 'musicUrl',
                        info: {
                          type,
                          musicInfo: songInfo,
                        },
                      },
                    })
                      .then(async(res) => {
                        const extraQuality = res.data.extra?.quality
                        let actualQuality = typeof extraQuality === 'object'
                          ? extraQuality.type || type
                          : (extraQuality || type)

                        const url = res.data.url
                        // 【可用性校验】脚本返回的地址必须先确认真的可达，否则不能交给播放器：
                        // 曾经只把 HEAD 当「推断音质」用，HEAD 失败后仍按扩展名兜底然后照常返回，
                        // 结果死链一路流到播放器，触发「获取中 → 缓冲中 → URL 过期」无限循环，
                        // 并被 saveMusicUrl 永久缓存（缓存无 TTL）。
                        // 这里标记 reachable，探测失败就在下方 throw，让上层走音质降级 / 换源兜底。
                        let reachable = false
                        if (url) {
                          const urlLower = url.toLowerCase()
                          const urlExtension = urlLower.split('.').pop() || ''

                          try {
                            // 用带超时的探测替代裸 fetch：对不可达主机发 HEAD 会一直挂到
                            // RN 的默认超时（60s），期间界面就卡在「歌曲链接获取中...」。
                            // probeAudioUrl 内部 4s 超时 + HEAD/Range 双探测，并顺带回传
                            // content-length / content-type 供音质推断。
                            const probe = await probeAudioUrl(url)
                            reachable = probe.ok
                            const contentLength = probe.contentLength ? String(probe.contentLength) : null
                            const contentType = probe.contentType

                            let inferredType = urlExtension
                            if (contentType.includes('audio/flac') || contentType.includes('application/octet-stream')) {
                              inferredType = 'flac'
                            } else if (contentType.includes('audio/mpeg') || contentType.includes('audio/mp3')) {
                              inferredType = 'mp3'
                            } else if (contentType.includes('audio/mp4') || contentType.includes('audio/m4a') || contentType.includes('audio/aac')) {
                              inferredType = 'm4a'
                            }

                            if (contentLength) {
                              const actualSizeMB = parseInt(contentLength) / (1024 * 1024)
                              actualQuality = getActualQualityBySize(actualSizeMB, actualQuality, songInfo)
                            } else if (inferredType === 'm4a' || inferredType === 'aac') {
                              actualQuality = '128k'
                            } else if (inferredType === 'mp3') {
                              actualQuality = '320k'
                            } else {
                              actualQuality = 'flac'
                            }
                          } catch {
                            if (urlExtension === 'm4a' || urlExtension === 'aac') {
                              actualQuality = '128k'
                            } else if (urlExtension === 'mp3') {
                              actualQuality = '320k'
                            } else {
                              actualQuality = 'flac'
                            }
                          }
                        }

                        if (!reachable) {
                          throw new Error(AUDIO_URL_UNAVAILABLE)
                        }

                        return { type: actualQuality, url: res.data.url }
                      })
                      .catch((err) => {
                        console.log(err.message)
                        throw err
                      }),
                  }
                }
                break
              case 'lyric':
                apis[source].getLyric = (songInfo: LX.Music.MusicInfo) => {
                  const requestKey = `request__${Math.random().toString().substring(2)}`
                  return {
                    canceleFn() {
                      // userApiRequestCancel(requestKey)
                    },
                    promise: sendUserApiRequest({
                      requestKey,
                      data: {
                        source,
                        action: 'lyric',
                        info: {
                          type,
                          musicInfo: songInfo,
                        },
                      },
                    })
                      .then((res) => {
                        // console.log(res)
                        return res.data
                      })
                      .catch(async(err) => {
                        console.log(err.message)
                        return Promise.reject(err)
                      }),
                  }
                }
                break
              case 'pic':
                apis[source].getPic = (songInfo: LX.Music.MusicInfo) => {
                  const requestKey = `request__${Math.random().toString().substring(2)}`
                  return {
                    canceleFn() {
                      // userApiRequestCancel(requestKey)
                    },
                    promise: sendUserApiRequest({
                      requestKey,
                      data: {
                        source,
                        action: 'pic',
                        info: {
                          type,
                          musicInfo: songInfo,
                        },
                      },
                    })
                      .then((res) => {
                        // console.log(res)
                        return res.data
                      })
                      .catch(async(err) => {
                        console.log(err.message)
                        return Promise.reject(err)
                      }),
                  }
                }
                break
              default:
                break
            }
          }
          qualitys[source as LX.Source] = sourceQualitys
        }
        global.lx.qualityList = qualitys
        global.lx.apis = apis
        global.state_event.apiSourceUpdated(settingState.setting['common.apiSource'])
      }
    } else {
      if (errorMessage) {
        void tipDialog({
          message: `${global.i18n.t('user_api__init_failed_alert', { name: info.name })}\n${errorMessage}`,
          // selection: true,
          btnText: global.i18n.t('ok'),
        })
      }
    }
    if (!global.lx.apiInitPromise[1]) global.lx.apiInitPromise[2](status)
  }
  const showUpdateAlert = ({ name, log, updateUrl }: UpdateInfoParams) => {
    if (!name && !log) return
    const message = `${global.i18n.t('user_api_update_alert', { name: name || '' })}\n${log || ''}`.trim()
    if (!message) return
    if (updateUrl) {
      void confirmDialog({
        message,
        confirmButtonText: global.i18n.t('user_api_update_alert_open_url'),
        cancelButtonText: global.i18n.t('close'),
      }).then((confirm) => {
        if (!confirm) return
        setTimeout(() => {
          void openUrl(updateUrl)
        }, 300)
      })
    } else {
      void tipDialog({
        message,
        btnText: global.i18n.t('ok'),
      })
    }
  }

  onScriptAction((event) => {
    // console.log('script actuon: ', event)
    switch (event.action) {
      case 'init':
        if ((event as unknown as { errorMessage?: string }).errorMessage) { event.data.errorMessage = (event as unknown as { errorMessage: string }).errorMessage }
        handleStateChange(event.data)
        break
      case 'response':
        handleUserApiResponse(event.data)
        break
      case 'request':
        sendScriptRequest(event.data.requestKey, event.data.url, event.data.options)
        break
      case 'cancelRequest':
        cancelRequest(event.data, 'request canceled')
        break
      case 'showUpdateAlert':
        showUpdateAlert(event.data)
        break
      case 'log':
        switch ((event as unknown as { type: keyof typeof log }).type) {
          case 'log':
          case 'info':
            log.info((event as unknown as { log: string }).log)
            break
          case 'error':
            log.error((event as unknown as { log: string }).log)
            break
          case 'warn':
            log.warn((event as unknown as { log: string }).log)
            break
          default:
            break
        }
        break
      default:
        break
    }
  })

  setUserApiList(await getUserApiList())
}
