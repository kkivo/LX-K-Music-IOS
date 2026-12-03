import RNFetchBlob from '@/utils/rnFetchBlob'
import { toMD5, toast, requestStoragePermission } from '@/utils/tools'
import { getMusicUrl, getMusicUrlWithQuality, getLyricInfo } from '@/core/music'
import { getFileExtension, getFileExtensionFromUrl } from '@/screens/Home/Views/Mylist/MusicList/download/utils'
import { mergeLyrics } from '@/screens/Home/Views/Mylist/MusicList/download/lrcTool'
import { writeFile, unlink, downloadFile, mkdir, moveFile, existsFile, stopDownload } from '@/utils/fs'
import { getDefaultDownloadPath } from '@/utils/downloadPath'
import { writeMetadata, writePic, writeLyric, isWriteSupported } from '@/utils/localMediaMetadata'
import settingState from '@/store/setting/state'
import downloadState from '@/store/download/state'
import downloadActions from '@/store/download/action'
import { filterFileName, sizeFormate } from '@/utils'
import { getPicUrl } from '@/core/music/online'
import DownloadTask = LX.Download.DownloadTask
import wySdk from '@/utils/musicSdk/wy'
import bilibiliSdk from '@/utils/musicSdk/bilibili'

const taskQueue: DownloadTask[] = []
let isProcessing = false
const DOWNLOAD_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/107.0.0.0 Mobile Safari/537.36',
}
const WY_MEDIA_HEADERS = {
  'User-Agent': '',
}
const getDownloadHeaders = (task: DownloadTask) => {
  return task.musicInfo.source === 'wy' ? WY_MEDIA_HEADERS : DOWNLOAD_HEADERS
}
/**
 * 正在跑的那个下载的句柄（jobId + 归属任务 id）。
 *
 * 历史坑（2026-10 审计）：这里原本是裸的下载句柄，`removeTask` 会直接把它清空、
 * 再把全局 `isProcessing` 置 false 并立刻启动下一个任务 —— 但被取消那次
 * `startDownload` 的 promise 还在跑，它随后仍会 `updateTask`、把临时文件
 * move 到最终路径、写元数据并标 completed，等于**删除的任务自己复活**，
 * 且与后一个任务共用同一个全局槽，可能取消错任务、互相覆盖最终文件。
 * 现在改成带归属的结构：只有「属于自己的」句柄才允许被取消/清空。
 */
let currentDownloadTask: { jobId: number, taskId: string } | null = null

/**
 * 任务世代（generation）：每次删除 / 重试自增。
 * 正在跑的 `startDownload` 只能提交「自己那一代」的结果；世代不匹配说明任务
 * 已被用户取消或重排，此后任何写状态、移动文件、写元数据的动作都必须放弃。
 * 这是**唯一**允许推进队列的地方仍在 `processQueue` 的 finally（见下）。
 */
const taskGenerations = new Map<string, number>()
const bumpTaskGeneration = (id: string) => {
  const next = (taskGenerations.get(id) ?? 0) + 1
  taskGenerations.set(id, next)
  return next
}
const getTaskGeneration = (id: string) => taskGenerations.get(id) ?? 0
const isTaskCancelled = (id: string, generation: number) => getTaskGeneration(id) !== generation

// 下载中的半成品统一写 `${最终路径}.download`（.download 结尾不会被本地扫描当音频）；
// 删除任务 / 重试时也要清这个临时文件。
const getDownloadTempPath = (filePath: string) => `${filePath}.download`

/**
 * 取链超时。
 *
 * 历史坑（用户反馈「批量下载到某一首就卡住，整个下载任务也卡住，而且取消不了」）：
 * 取链这一步（自定义音源脚本 / 平台接口）在网络异常时会**永不 resolve**，
 * 而 `processQueue` 用 `isProcessing` 做串行锁、只在 `startDownload` 的 finally
 * 里释放。取链挂住 → finally 永远不执行 → 整个队列死锁。
 * 更糟的是此时任务还没拿到 RNFS 的 jobId，`currentDownloadTask` 是 null，
 * `removeTask` 里的 `isRunning` 为 false，于是它调 `processQueue()` 也会被
 * `isProcessing === true` 直接挡回 —— 用户怎么点取消都救不回来，只能杀进程。
 * 所以取链必须有超时兜底。
 */
const URL_RESOLVE_TIMEOUT = 45_000

/**
 * 带超时 + 可取消的取链。
 *
 * 两种兜底：
 * 1. 超时（45s）→ reject，让 processQueue 的 catch 把任务标成 error 并推进队列；
 * 2. 取消（用户点了删除/取消）→ 每 500ms 轮询 `cancelled()`，立刻 reject，
 *    不必等满 45s 才轮到下一首（批量下载时这个差别很明显）。
 *
 * `promise.catch(() => {})` 是必须的：超时/取消后原 promise 迟到的 reject
 * 会变成 unhandled rejection 打红屏。
 */
const withResolveTimeout = async<T>(
  promise: Promise<T>,
  label: string,
  cancelled: () => boolean,
): Promise<T> => {
  promise.catch(() => {})
  return await new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearInterval(ticker)
      clearTimeout(deadline)
      fn()
    }
    const ticker = setInterval(() => {
      if (cancelled()) {
        finish(() => { reject(new Error(`${label}：任务已取消`)) })
      }
    }, 500)
    const deadline = setTimeout(() => {
      finish(() => { reject(new Error(`${label}超时（${URL_RESOLVE_TIMEOUT / 1000}s 无响应）`)) })
    }, URL_RESOLVE_TIMEOUT)
    promise.then(
      value => { finish(() => { resolve(value) }) },
      error => { finish(() => { reject(error) }) },
    )
  })
}

/**
 * 传输空闲超时：服务端发完响应头就不再吐数据时，RNFS 的 promise 不会结算，
 * progress 回调也再无触发，从界面上看就是「进度条停住、任务永远在下载中」。
 * 超过这个时间没有任何新字节就判定卡死，主动 stopDownload 让它走失败流程。
 */
const TRANSFER_IDLE_TIMEOUT = 45_000
/** 传输总时长上限，防止极慢速连接长时间占住串行队列。 */
const TRANSFER_TOTAL_TIMEOUT = 30 * 60_000
/** 看门狗轮询间隔。 */
const TRANSFER_WATCHDOG_INTERVAL = 5_000

const processQueue = async() => {
  if (isProcessing || taskQueue.length === 0) return
  isProcessing = true

  const task = taskQueue.shift()
  if (!task) {
    isProcessing = false
    return
  }

  // 世代在「出队那一刻」固定：此后 removeTask/retryTask 自增即视为本次作废
  const generation = getTaskGeneration(task.id)
  try {
    await startDownload(task, generation)
  } catch (error: any) {
    // 已取消的任务不写错误态、不弹失败提示（它已从任务列表消失）
    if (isTaskCancelled(task.id, generation)) return
    downloadActions.updateTask(task.id, { status: 'error', errorMsg: error.message })
    // 失败也要有反馈：此前只有「正在下载」与「下载完成」两个提示，出错时界面静默，
    // 用户只能靠下载悬浮球上的状态点看出异常。
    toast(`${task.fileName} 下载失败: ${error.message}`, 'short')
  } finally {
    isProcessing = false
    processQueue()
  }
}

const startDownload = async(task: DownloadTask, generation: number) => {
  /** 每个 await 之后都要问一次：任务是否已被删除/重试（世代已变） */
  const cancelled = () => isTaskCancelled(task.id, generation)
  if (cancelled()) return

  downloadActions.updateTask(task.id, { status: 'downloading' })

  // 立刻给出「已开始下载」反馈：等 URL 解析（可能要几秒）后再提示，
  // 用户会以为点击没有生效（播放详情页点下载尤其明显）。
  if (!task.isForceCookie) {
    toast(`${task.fileName} 开始下载...`, 'short')
  }

  // 空串表示「还没拿到地址」：所有分支都写完之后才可能仍为空（此时已 return）
  let url = ''
  // 实际拿到的音质（可能因歌曲不支持请求档位而降级）：写入任务，供「本地与下载」列表显示
  let actualQuality: LX.Quality | undefined
  let headers: any = getDownloadHeaders(task)
  // 【关键】所有入口共用同一条取链链路。
  // 以前批量下载会给网易云歌曲带上 isForceCookie 标记，startDownload 里对应分支
  // 直接用 wySdk.cookie.getMusicUrl 取链：没有自定义音源回退、没有音质降级、
  // 没有缓存失效重取，一旦接口回「VIP 歌曲或无版权」就整首失败。
  // 用户看到的现象就是「一键下载报 VIP 无法下载，但同一首歌单曲下载能成功」。
  // 现在 isForceCookie 只用于「旧版本已持久化在队列里的任务」兼容，
  // 失败后同样落回标准链路；新任务（含一键下载全部）一律 isForceCookie=false，
  // 与单曲下载走完全相同的 resolveMusicUrl。
  let cookieFailureReason = ''
  if (task.isForceCookie && task.musicInfo.source === 'wy') {
    const highQualityLevels: LX.Quality[] = ['flac', 'hires', 'master', 'atmos', 'atmos_plus']
    console.log(`[Download] 旧任务带 isForceCookie，先尝试 Cookie 取链: ${task.musicInfo.name}`)
    try {
      const result: any = await withResolveTimeout(
        (wySdk.cookie.getMusicUrl(task.musicInfo, task.quality) as any).promise as Promise<any>,
        'Cookie 取链',
        cancelled,
      )
      if (!result.url) throw new Error('Cookie 未能获取到URL')
      if (result.level === 'exhigh' && highQualityLevels.includes(task.quality)) {
        throw new Error(`请求的音质 ${task.quality} 不可用`)
      }
      url = result.url
    } catch (error: any) {
      cookieFailureReason = error?.message ?? 'Cookie 取链失败'
      console.log(`[Download] Cookie 取链失败，回退标准链路: ${cookieFailureReason}`)
    }
  }

  if (!url) {
    if (task.musicInfo.source === 'bilibili') {
      console.log('[Download] 处理 bilibili 源')
      try {
        const result: any = await withResolveTimeout(
          (bilibiliSdk.getMusicUrl(task.musicInfo, task.quality) as any).promise as Promise<any>,
          'bilibili 取链',
          cancelled,
        )
        url = result.url
        if (result.headers) {
          headers = result.headers
          console.log('[Download] 使用 bilibili 自定义 headers')
        }
      } catch (error: any) {
        // 用户主动取消导致的 reject 不弹提示（任务已从列表消失，弹了很突兀）
        if (!cancelled()) toast(`${task.musicInfo.name} 下载失败: ${error.message}`, 'short')
        removeTask(task.id)
        return
      }
    } else if (task.musicInfo.source === 'local') {
      // 本地 / 网盘音频（webdav 也是 source=local）：不存在「请求音质降级」，沿用原链路
      url = await withResolveTimeout(
        getMusicUrl({ musicInfo: task.musicInfo, quality: task.quality, isRefresh: true }),
        '本地取链',
        cancelled,
      )
    } else {
      // 在线源标准链路：缓存校验 → Cookie/SDK 择优 → 自定义音源 → 逐档降音质
      try {
        const resolved = await withResolveTimeout(
          getMusicUrlWithQuality({
            musicInfo: task.musicInfo as LX.Music.MusicInfoOnline,
            quality: task.quality,
            isRefresh: true,
          }),
          '取链',
          cancelled,
        )
        url = resolved.url
        actualQuality = resolved.quality
      } catch (error: any) {
        // 标准链路也失败时才判定整首失败；提示里带上 Cookie 失败原因便于排查
        // 用户主动取消除外：任务已删除，再弹「下载失败」会让人以为出错了
        if (!cancelled()) {
          const reason = cookieFailureReason ? `${error.message}（Cookie: ${cookieFailureReason}）` : error.message
          toast(`${task.musicInfo.name} 下载失败: ${reason}`, 'long')
        }
        removeTask(task.id)
        return
      }
    }
  }

  if (cancelled()) return
  if (actualQuality && actualQuality !== task.quality) {
    // 记录降级结果（hires → flac 之类），列表按实际音质展示
    downloadActions.updateTask(task.id, { actualQuality })
  }

  const isBilibiliSource = task.musicInfo.source === 'bilibili'
  let finalFilePath = task.filePath

  const urlExtension = getFileExtensionFromUrl(url)
  const taskExt = task.filePath.substring(task.filePath.lastIndexOf('.') + 1).toLowerCase()

  // 非 B 站源：URL 扩展名与任务扩展名不一致时，最终路径改用真实扩展名
  if (!isBilibiliSource && urlExtension && urlExtension !== taskExt) {
    const downloadDir = settingState.setting['download.path'] || getDefaultDownloadPath()
    finalFilePath = `${downloadDir}/${task.fileName}.${urlExtension}`
    console.log(`[Download] URL 扩展名(${urlExtension})与任务扩展名(${taskExt})不一致，最终路径: ${finalFilePath}`)
  }
  // 下载全程只写临时文件：失败/被停止不会在最终路径留下半截文件
  const downloadFilePath = getDownloadTempPath(task.filePath)

  await requestStoragePermission()
  if (cancelled()) return
  let lastWritten = 0
  let lastTime = Date.now()
  let downloadedFilePath: string
  const effectiveDownloadDir = settingState.setting['download.path'] || getDefaultDownloadPath()
  let downloadCompleted = false
  // 看门狗句柄（提到 try 外，catch/finally 都要能清掉，否则任务结束后定时器还在跑）
  let watchdog: ReturnType<typeof setInterval> | null = null
  try {
    await mkdir(effectiveDownloadDir)

    // 传输看门狗：每 5s 检查一次「最后一次收到字节」的时间。
    // 服务端发完响应头就断流时 RNFS 既不回调 progress、也不结算 promise，
    // 任务会永远停在『下载中』并占住串行队列（用户反馈的「卡住」）。
    // 这里不做断点续传，超时就按失败处理：临时文件在 catch 里清掉，
    // 用户可以点重试重新开始。
    const transferStartedAt = Date.now()
    let lastActivityAt = Date.now()
    let watchdogFired: string | null = null
    watchdog = setInterval(() => {
      if (watchdogFired) return
      const now = Date.now()
      if (now - lastActivityAt > TRANSFER_IDLE_TIMEOUT) {
        watchdogFired = `传输停滞（${TRANSFER_IDLE_TIMEOUT / 1000}s 无数据）`
      } else if (now - transferStartedAt > TRANSFER_TOTAL_TIMEOUT) {
        watchdogFired = `下载超时（超过 ${TRANSFER_TOTAL_TIMEOUT / 60_000} 分钟）`
      }
      if (watchdogFired) {
        console.warn(`[Download] ${watchdogFired}，中止任务: ${task.fileName}`)
        // 通知原生停止；它的 promise 随后会 reject/结算，交给既有 catch 收尾
        if (currentDownloadTask?.taskId === task.id) stopDownload(currentDownloadTask.jobId)
      }
    }, TRANSFER_WATCHDOG_INTERVAL)

    const downloadTask = downloadFile(url, downloadFilePath, {
      headers,
      progress: (res) => {
        // 已取消的任务不再推进度：它已从列表移除，继续 updateTask 只会制造幽灵事件
        if (cancelled()) return
        // 有字节进来就刷新看门狗
        lastActivityAt = Date.now()
        const now = Date.now()
        const written = res.bytesWritten
        const total = res.contentLength
        const deltaTime = now - lastTime
        if (deltaTime === 0) return

        const deltaBytes = written - lastWritten
        const speed = deltaBytes / (deltaTime / 1000)

        lastWritten = written
        lastTime = now
        const percent = total > 0 ? written / total : 0
        downloadActions.updateTask(task.id, {
          progress: {
            ...task.progress,
            percent,
            downloaded: written,
            total,
            speed: `${sizeFormate(speed)}/s`,
          },
        })
      },
    })

    // 只有自己这一代才能占用全局槽：后启动的任务不能覆盖前一个的句柄
    if (!cancelled()) currentDownloadTask = { jobId: downloadTask.jobId, taskId: task.id }
    // 不能直接 `await downloadTask.promise`。
    //
    // 历史坑（用户反馈「卡住的下载任务取消不掉」）：RNFS 的 stopDownload 只有在
    // 「拿不到 resumeData」时才调用 errorCallback；一旦系统给了 resumeData，它走的是
    // resumableCallback，**既不 resolve 也不 reject** —— 这个 promise 会永远悬着。
    // 而 `processQueue` 的串行锁只在 startDownload 的 finally 里释放，
    // 于是「点了取消 → 原生停了 → JS 侧永远等不到结果 → 整个队列卡死」。
    // 这里自己轮询兜底：看门狗判定停滞、或任务被取消，都主动结束等待。
    const result = await new Promise<any>((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearInterval(waiter)
        fn()
      }
      const waiter = setInterval(() => {
        if (watchdogFired) {
          finish(() => { reject(new Error(watchdogFired!)) })
        } else if (cancelled()) {
          finish(() => { reject(new Error('下载已取消')) })
        }
      }, 500)
      downloadTask.promise.then(
        value => { finish(() => { resolve(value) }) },
        error => { finish(() => { reject(error) }) },
      )
    })
    // HTTP 错误响应（404/403/验证页/错误 JSON）也会「下载成功」并落盘。
    // 与 utils/rnFetchBlob.ts 的兼容层保持同一语义：非 2xx 一律当失败，
    // 不能把错误页改名成 .mp3/.flac 写进音乐库（播到才暴露，且已污染文件）。
    const statusCode = (result as { statusCode?: number } | undefined)?.statusCode
    if (typeof statusCode === 'number' && (statusCode < 200 || statusCode >= 300)) {
      throw new Error(`HTTP ${statusCode}`)
    }
    // 取消发生在下载途中：临时文件由 removeTask 清理，这里不能继续移动到最终路径
    if (cancelled()) return
    downloadCompleted = true
    downloadedFilePath = downloadFilePath
    console.log('下载完成:', downloadedFilePath)

    // 完成后再切到最终路径：目标已存在（重复下载）先挪成 .bak，移动失败回滚，绝不丢旧文件
    const backupPath = finalFilePath + '.bak'
    const hadExistingFile = await existsFile(finalFilePath)
    if (hadExistingFile) await moveFile(finalFilePath, backupPath)
    try {
      await moveFile(downloadedFilePath, finalFilePath)
      downloadedFilePath = finalFilePath
      console.log(`[Download] 重命名为最终路径: ${downloadedFilePath}`)
    } catch (moveError) {
      if (hadExistingFile) {
        await moveFile(backupPath, finalFilePath).catch((rollbackError) => {
          console.error('[Download] 回滚旧文件失败:', rollbackError)
        })
      }
      throw moveError
    }
    if (hadExistingFile) await unlink(backupPath)

    // 文件已落到最终路径之后被取消：任务已从列表移除，但文件是这次下载的真实产物，
    // 不能留下来变成无人管理的孤儿文件（旧实现会把它当「已完成」留在磁盘上）。
    if (cancelled()) {
      await unlink(finalFilePath).catch((cleanupError) => {
        console.warn('[Download] 取消后清理已落盘文件失败:', cleanupError)
      })
      return
    }

    if (!isBilibiliSource) {
      await handleMetadata(task, downloadedFilePath)
    } else {
      console.log('[Download] Bilibili 源跳过元数据处理')
      downloadActions.updateTask(task.id, { metadataStatus: { cover: 'success', lyric: 'success', tags: 'success' } })
    }
    try {
      await RNFetchBlob.fs.scanFile([{ path: downloadedFilePath }])
      console.log(`[Download Manager] Media scan requested for: ${downloadedFilePath}`)
    } catch (scanError) {
      console.error(`[Download Manager] Failed to request media scan for ${downloadedFilePath}:`, scanError)
    }
    if (cancelled()) return
    downloadActions.updateTask(task.id, { status: 'completed', progress: { ...task.progress, percent: 1 }, filePath: downloadedFilePath })

    // 下载完成后缓存歌词（内存缓存 + 同名 .lrc），保证离线也能显示歌词
    void cacheLyricForOffline(task, downloadedFilePath)

    if (!task.isForceCookie) {
      toast(`${task.fileName} 下载完成!`, 'short')
    }
  } catch (err) {
    // 已取消：临时文件由 removeTask 负责清理，这里不重复删、也不把错误抛给队列
    if (cancelled()) return
    if (!downloadCompleted) {
      // 半截临时文件：清理失败只记日志，不掩盖原始错误
      await unlink(downloadFilePath).catch((cleanupError) => {
        console.warn('[Download] 清理临时文件失败:', cleanupError)
      })
    }
    throw err
  } finally {
    // 看门狗必须在这里清掉：否则任务结束后它还在跑，可能误 stop 下一个任务的 jobId
    if (watchdog) clearInterval(watchdog)
    // 只清自己的槽：被取消后槽位可能已被下一个任务占用，不能把别人的句柄抹掉
    if (currentDownloadTask?.taskId === task.id) currentDownloadTask = null
  }
}

// 下载完成后缓存歌词：仅当用户明确勾选「下载歌词文件」时才写出同名 .lrc；
// 「写入内嵌歌词」已由 handleMetadata 把歌词嵌入音频文件内部，不再额外生成 .lrc。
const cacheLyricForOffline = async(task: DownloadTask, filePath: string) => {
  try {
    if (!settingState.setting['download.writeLyric']) return
    const lyrics = await getLyricInfo({ musicInfo: task.musicInfo as LX.Music.MusicInfoOnline })
    const merged = mergeLyrics(lyrics.lyric, lyrics.tlyric, lyrics.rlyric)
    if (merged) {
      const lrcPath = `${filePath.substring(0, filePath.lastIndexOf('.'))}.lrc`
      try {
        if (!(await RNFetchBlob.fs.exists(lrcPath))) {
          await writeFile(lrcPath, merged)
        }
      } catch (e: any) {
        console.warn('[Download] 写入离线歌词文件失败:', e?.message || e)
      }
    }
    console.log(`[Download] 离线歌词已缓存: ${task.fileName}`)
  } catch (e: any) {
    console.warn('[Download] 离线歌词缓存失败（不影响歌曲）:', e?.message || e)
  }
}

const handleMetadata = async(task: DownloadTask, filePath: string) => {
  // 按原生写入能力判断（iOS 的 LocalMediaMetadata 内联模块同样支持标签/封面/内嵌歌词写入），
  // 不再按平台一刀切跳过；能力不可用时整段跳过，避免误报与假成功
  // （与 MusicList/listAction.ts 的下载写入守卫保持一致）。
  if (!isWriteSupported()) return
  console.log('开始处理元数据:', filePath)

  const fileExt = filePath.substring(filePath.lastIndexOf('.') + 1).toLowerCase()
  console.log(`[Metadata] 文件格式: ${fileExt}`)

  if (settingState.setting['download.writeMetadata']) {
    try {
      const title = settingState.setting['download.writeAlias'] && task.musicInfo.alias
        ? `${task.musicInfo.name} (${task.musicInfo.alias})`
        : task.musicInfo.name

      await writeMetadata(filePath, {
        name: title,
        singer: task.musicInfo.singer,
        albumName: task.musicInfo.meta.albumName,
      }, true)
      downloadActions.updateTask(task.id, { metadataStatus: { ...task.metadataStatus, tags: 'success' } })
    } catch (e: any) {
      console.error('[Metadata] 标签信息写入失败:', e?.message || e)
      toast('标签信息写入失败', 'short')
      downloadActions.updateTask(task.id, { metadataStatus: { ...task.metadataStatus, tags: 'fail' } })
    }
  }

  const downloadDir = settingState.setting['download.path'] || getDefaultDownloadPath()
  if (settingState.setting['download.writePicture']) {
    try {
      const picUrl = await getPicUrl({ musicInfo: task.musicInfo as LX.Music.MusicInfoOnline } as any)
      const extension = getFileExtensionFromUrl(picUrl) || 'jpg'
      const picPath = `${downloadDir}/temp.${extension}`
      console.log(`[Metadata] 下载封面: ${picUrl} -> ${picPath}`)
      const { promise } = downloadFile(picUrl, picPath)
      await promise
      console.log('[Metadata] 封面下载完成，开始写入到音频文件')
      await writePic(filePath, picPath)
      await unlink(picPath)
      console.log('[Metadata] 封面写入完成')
      downloadActions.updateTask(task.id, { metadataStatus: { ...task.metadataStatus, cover: 'success' } })
    } catch (e: any) {
      console.error('[Metadata] 封面写入失败:', e?.message || e)
      toast('封面写入失败', 'short')
      downloadActions.updateTask(task.id, { metadataStatus: { ...task.metadataStatus, cover: 'fail' } })
    }
  }

  if (settingState.setting['download.writeLyric'] || settingState.setting['download.writeEmbedLyric']) {
    try {
      const lyrics = await getLyricInfo({ musicInfo: task.musicInfo as LX.Music.MusicInfoOnline })
      const baseFilePath = filePath.substring(0, filePath.lastIndexOf('.'))
      const romaLyric = settingState.setting['download.writeRomaLyric'] ? lyrics.rlyric : null

      if (settingState.setting['download.writeEmbedLyric']) {
        const embedLyricContent = mergeLyrics(lyrics.lyric, lyrics.tlyric, romaLyric)
        if (embedLyricContent) {
          console.log('[Metadata] 写入嵌入歌词')
          await writeLyric(filePath, embedLyricContent)
        }
      }
      if (settingState.setting['download.writeLyric']) {
        const finalLyricContent = mergeLyrics(lyrics.lyric, lyrics.tlyric, romaLyric)
        if (finalLyricContent) {
          const lrcPath = `${baseFilePath}.lrc`
          console.log(`[Metadata] 写入歌词文件: ${lrcPath}`)
          await writeFile(lrcPath, finalLyricContent)
        }
      }
      downloadActions.updateTask(task.id, { metadataStatus: { ...task.metadataStatus, lyric: 'success' } })
    } catch (e: any) {
      console.error('[Metadata] 歌词写入失败:', e?.message || e)
      toast('歌词写入失败', 'short')
      downloadActions.updateTask(task.id, { metadataStatus: { ...task.metadataStatus, lyric: 'fail' } })
    }
  }
}

export const retryMetadata = async(taskId: string) => {
  const task = downloadState.tasks.find(t => t.id === taskId)
  if (!task?.filePath) {
    toast('任务或文件不存在，无法重试')
    return
  }

  // 写入能力不可用时跳过（同 handleMetadata，按原生模块可用性而非平台判断）
  if (!isWriteSupported()) {
    toast('当前平台不支持写入元数据')
    return
  }

  console.log(`[Retry Metadata] 开始重试元数据写入，文件: ${task.filePath}`)
  toast('正在尝试重新获取元信息...')
  const filePath = task.filePath
  const metadataStatus = { ...task.metadataStatus }

  const fileExt = filePath.substring(filePath.lastIndexOf('.') + 1).toLowerCase()
  console.log(`[Retry Metadata] 文件格式: ${fileExt}`)

  if (metadataStatus.tags === 'fail' && settingState.setting['download.writeMetadata']) {
    try {
      const title = settingState.setting['download.writeAlias'] && task.musicInfo.alias
        ? `${task.musicInfo.name} (${task.musicInfo.alias})`
        : task.musicInfo.name

      console.log(`[Retry Metadata] 写入标签: title=${title}, singer=${task.musicInfo.singer}`)
      await writeMetadata(filePath, {
        name: title,
        singer: task.musicInfo.singer,
        albumName: task.musicInfo.meta.albumName,
      }, true)
      metadataStatus.tags = 'success'
      console.log('[Retry Metadata] 标签写入成功')
    } catch (e: any) {
      console.error(`[Retry Metadata] Write Tags Error for ${task.musicInfo.name}:`, e?.message || e)
      metadataStatus.tags = 'fail'
    }
  }

  if (metadataStatus.cover === 'fail' && settingState.setting['download.writePicture']) {
    try {
      const picUrl = await getPicUrl({ musicInfo: task.musicInfo as LX.Music.MusicInfoOnline } as any)
      const extension = getFileExtensionFromUrl(picUrl) || 'jpg'
      const picPath = `${RNFetchBlob.fs.dirs.CacheDir}/lx_temp_pic_${task.id}.${extension}`

      console.log(`[Retry Metadata] 下载封面: ${picUrl} -> ${picPath}`)
      const { promise } = downloadFile(picUrl, picPath)
      await promise
      console.log('[Retry Metadata] 封面下载完成，开始写入')
      await writePic(filePath, picPath)
      await unlink(picPath)
      metadataStatus.cover = 'success'
      console.log('[Retry Metadata] 封面写入成功')
    } catch (e: any) {
      console.error(`[Retry Metadata] Write Cover Error for ${task.musicInfo.name}:`, e?.message || e)
      metadataStatus.cover = 'fail'
    }
  }

  if (metadataStatus.lyric === 'fail' && (settingState.setting['download.writeLyric'] || settingState.setting['download.writeEmbedLyric'])) {
    try {
      const lyrics = await getLyricInfo({ musicInfo: task.musicInfo as LX.Music.MusicInfoOnline })
      const baseFilePath = filePath.substring(0, filePath.lastIndexOf('.'))
      const romaLyric = settingState.setting['download.writeRomaLyric'] ? lyrics.rlyric : null

      if (settingState.setting['download.writeEmbedLyric']) {
        const embedLyricContent = mergeLyrics(lyrics.lyric, lyrics.tlyric, romaLyric)
        if (embedLyricContent) {
          console.log('[Retry Metadata] 写入嵌入歌词')
          await writeLyric(filePath, embedLyricContent)
        }
      }
      if (settingState.setting['download.writeLyric']) {
        const finalLyricContent = mergeLyrics(lyrics.lyric, lyrics.tlyric, romaLyric)
        if (finalLyricContent) {
          const lrcPath = `${baseFilePath}.lrc`
          console.log(`[Retry Metadata] 写入歌词文件: ${lrcPath}`)
          await writeFile(lrcPath, finalLyricContent)
        }
      }
      metadataStatus.lyric = 'success'
      console.log('[Retry Metadata] 歌词写入成功')
    } catch (e: any) {
      console.error(`[Retry Metadata] Write Lyric Error for ${task.musicInfo.name}:`, e?.message || e)
      metadataStatus.lyric = 'fail'
    }
  }

  downloadActions.updateTask(task.id, { metadataStatus })

  if (Object.values(metadataStatus).every(s => s !== 'fail')) {
    toast('元信息已全部修复成功！')
  } else {
    toast('部分元信息修复失败，请检查日志', 'long')
  }
}

export const retryTask = (taskId: string) => {
  const task = downloadState.tasks.find(t => t.id === taskId)
  if (!task) return

  if (task.status === 'error' || !task.filePath) {
    toast('正在重新下载...')
    removeTask(task.id)
    setTimeout(() => {
      addTask(task.musicInfo, task.quality)
    }, 200)
  } else if (Object.values(task.metadataStatus ?? {}).includes('fail')) {
    void retryMetadata(task.id)
  }
}

export const resumeTask = async(taskId: string) => {
  const task = downloadState.tasks.find(t => t.id === taskId)
  if (!task) return
  if (task.status !== 'paused') return

  if (taskQueue.some(t => t.id === task.id)) {
    return
  }

  try {
    // 同 removeTask：只清本次半成品，不动最终路径（那里可能是用户已有的文件）
    await unlink(getDownloadTempPath(task.filePath))
  } catch (error) {
    // Ignore cleanup failures so we can still restart the download.
  }
  // 重排视为新世代：上一代若还在收尾，不得再写状态或移动文件
  bumpTaskGeneration(task.id)

  downloadActions.updateTask(task.id, {
    status: 'waiting',
    errorMsg: '',
    progress: { percent: 0, speed: '', downloaded: 0, total: 0 },
    metadataStatus: { cover: 'pending', lyric: 'pending', tags: 'pending' },
  })
  taskQueue.push(task)
  processQueue()
}

export const addTask = (
  musicInfo: LX.Music.MusicInfo,
  quality: LX.Quality,
  isForceCookie: boolean = false,
  /** 批量入队时静默（批量流程自己会弹汇总提示，避免几十条刷屏） */
  silent: boolean = false,
) => {
  let extension = getFileExtension(quality)
  if (musicInfo.source === 'bilibili') {
    extension = 'mp3'
  }

  let finalSingerString = musicInfo.singer
  if (musicInfo.artists && musicInfo.artists.length > 6) {
    finalSingerString = musicInfo.artists.slice(0, 6).map(artist => artist.name).join('、') + '...'
  }
  let fileName = settingState.setting['download.fileName']
    .replace('歌名', musicInfo.name)
    .replace('歌手', finalSingerString)
  fileName = filterFileName(fileName)
  const downloadDir = settingState.setting['download.path'] || getDefaultDownloadPath()
  const filePath = `${downloadDir}/${fileName}.${extension}`

  const task: DownloadTask = {
    id: toMD5(`${musicInfo.id}-${quality}`),
    musicInfo,
    quality,
    status: 'waiting',
    filePath,
    fileName,
    progress: { percent: 0, speed: '', downloaded: 0, total: 0 },
    metadataStatus: { cover: 'pending', lyric: 'pending', tags: 'pending' },
    createdAt: Date.now(),
    isForceCookie,
  }

  if (downloadState.tasks.some(t => t.id === task.id)) {
    toast('任务已存在')
    return
  }

  downloadActions.addTask(task)
  taskQueue.push(task)
  processQueue()
  // 统一在这里给反馈：任何入口（播放页按钮 / 封面长按 / 歌曲菜单 / 批量）点了都有提示。
  // 延迟 350ms 是为了等 RN Modal（iOS 独立原生窗口、层级高于 RNN Toast overlay）退场，
  // 否则播放页里的提示会被菜单盖住，看起来「点了没反应」。
  if (!silent) {
    setTimeout(() => {
      toast(
        global.i18n.t('download_added_tip', { name: musicInfo.name, quality: global.i18n.t(quality) }),
        'short',
      )
    }, 350)
  }
}

export const removeTask = (id: string) => {
  const taskToRemove = downloadState.tasks.find(t => t.id === id)
  // 作废这一代：正在跑的 startDownload 在每个 await 之后都会检查，不再写状态/移文件
  bumpTaskGeneration(id)
  const isRunning = currentDownloadTask?.taskId === id
  if (isRunning && currentDownloadTask) {
    stopDownload(currentDownloadTask.jobId)
    currentDownloadTask = null
  }
  if (taskToRemove?.filePath && taskToRemove.status !== 'completed') {
    // 只清本次任务的半成品。
    //
    // 历史坑（2026-10 审计）：旧实现连**最终路径**一起删 —— 用户重复下载同一首歌时
    // 旧文件本来就在那儿，取消一次就把用户原有的音频删了（数据丢失）。最终路径的
    // 归属规则是：只有真正把临时文件 move 过去之后，任务才「拥有」它；
    // 取消发生在 move 之前时，那个文件不是本次任务的产物，绝不能动。
    void unlink(getDownloadTempPath(taskToRemove.filePath)).catch(() => {})
    console.log(`[Download Manager] Canceled and deleted partial file: ${getDownloadTempPath(taskToRemove.filePath)}`)
  }
  const taskIndex = taskQueue.findIndex(t => t.id === id)
  if (taskIndex > -1) taskQueue.splice(taskIndex, 1)
  downloadActions.removeTask(id)
  // 队列推进只能由 startDownload 的 finally 完成：在下载途中把 isProcessing 置 false
  // 会让下一个任务与仍在收尾的上一个任务并行，两者共用最终路径与元数据写入。
  if (!isRunning) processQueue()
}


/**
 * Batch download tasks - add download tasks with interval
 * @param musicInfos Selected song list
 */
export const batchDownload = async(musicInfos: LX.Music.MusicInfo[]) => {
  const cookie = settingState.setting['common.wy_cookie']
  const hasWyMusic = musicInfos.some(m => m.source === 'wy')

  if (hasWyMusic && !cookie) {
    toast('未配置网易云 Cookie，网易云音源将使用普通音质下载')
  }

  const quality = settingState.setting['download.quality']
  let wyCount = 0
  let otherCount = 0

  for (const musicInfo of musicInfos) {
    if (musicInfo.source === 'wy') wyCount++; else otherCount++
  }

  const tips = []
  if (wyCount > 0) tips.push(`${wyCount}首网易云${cookie ? '(Cookie)' : '(普通)'}`)
  if (otherCount > 0) tips.push(`${otherCount}首其他音源`)
  // 音质提示：一键下载全部/多选下载都不再弹音质选择框，音质取「下载设置」里的值，
  // 所以必须在汇总提示里明确写出这次用的是哪个音质，否则用户不知道自己要等到什么规格。
  // 音质名走现成的 i18n key（128k→128K / 320k→320K / flac→FLAC / flac24bit→24bit FLAC）。
  toast(`准备添加 ${musicInfos.length} 首歌曲到下载队列 (${tips.join(', ')}) · 音质：${global.i18n.t(quality)}`)

  // 【重要】这里不再给网易云歌曲注入 isForceCookie。
  // 老实现写的是 addTask(musicInfo, quality, musicInfo.source === 'wy' && !!cookie, true)，
  // 于是批量下载的 wy 歌曲走 startDownload 的 Cookie 专用分支（无自定义源回退、
  // 无音质降级、无缓存重取），而单曲下载走标准 resolveMusicUrl，两者行为不一致 ——
  // 表现就是一键下载报「VIP 歌曲或无版权，无法通过 Cookie 获取」，同一首歌单曲下载却能成功。
  // 现在统一走标准链路：Cookie → 内置 SDK → 自定义音源 → 逐档降音质，与单曲完全一致。
  for (const musicInfo of musicInfos) {
    addTask(musicInfo, quality, false, true)
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}

/**
 * 「立即下载」入口：按指定音质入队并立刻给出反馈（播放详情页 / 歌曲菜单共用）。
 * 此前播放详情页封面长按「下载歌曲」是直接 addTask，点下去没有任何提示，
 * 用户只能等下载完成后在悬浮球上看到状态变化。
 */
export const downloadMusicWithQuality = (musicInfo: LX.Music.MusicInfo, quality: LX.Quality) => {
  // 提示已下沉到 addTask（所有入口统一），这里不再重复弹
  addTask(musicInfo, quality)
}

/**
 * 直接按下载设置中的音质下载单曲，并提示所添加的音质（不再弹确认框）
 */
export const downloadMusic = (musicInfo: LX.Music.MusicInfo) => {
  // 之前这里是静默 return：下载开关关掉时点下载既没下载也没提示（用户反馈「点了没反应」）
  if (!settingState.setting['download.enable']) {
    toast('下载功能未开启（设置 → 下载设置里打开）', 'short')
    return
  }
  downloadMusicWithQuality(musicInfo, settingState.setting['download.quality'] as LX.Quality)
}
