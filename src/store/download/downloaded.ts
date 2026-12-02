import { useMemo } from 'react'

import { useDownloadTasks } from './hook'
type DownloadTask = LX.Download.DownloadTask

/**
 * 「已下载」判定。
 *
 * 口径说明（不要放宽）：
 * 只认 `status === 'completed'` 的任务。队列里 waiting / downloading 的条目**不算**已下载，
 * 否则列表会出现「打了勾但点开还要联网」的错误暗示 —— 这正是离线模式下最伤人的体验。
 *
 * 为什么按 `musicInfo.id` 而不是 `task.id` 匹配：
 * task.id 是 `toMD5(`${musicInfo.id}-${quality}`)`，同一首歌下载了两个音质会有两个 task；
 * 列表行只关心「这首歌本地有没有」，与音质无关，所以收集 musicInfo.id 集合。
 * 注意 `contentHash` 相同的跨源同曲**不合并**：本地文件是按源单独存的，
 * 合并会让另一源的条目误显示已下载。
 */
export const collectDownloadedIds = (tasks: DownloadTask[]): Set<string> => {
  const ids = new Set<string>()
  for (const task of tasks) {
    if (task.status !== 'completed') continue
    // 文件被用户在「文件」App 里删掉后，任务记录仍在（下载页会标红），
    // 但这里没有 fs 访问，保持「记录存在即视为已下载」的乐观口径。
    ids.add(task.musicInfo.id)
  }
  return ids
}

/** 订阅下载队列变化，返回已下载歌曲 id 集合（任务状态一变就会重算） */
export const useDownloadedIds = (): Set<string> => {
  const tasks = useDownloadTasks()
  return useMemo(() => collectDownloadedIds(tasks), [tasks])
}

/** 单曲是否已下载（给播放页按钮这类单点场景用，避免拉全表） */
export const useIsDownloaded = (musicInfoId?: string | null): boolean => {
  const tasks = useDownloadTasks()
  return useMemo(() => {
    if (!musicInfoId) return false
    return tasks.some(task => task.status === 'completed' && task.musicInfo.id === musicInfoId)
  }, [tasks, musicInfoId])
}
