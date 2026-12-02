// import { dateFormat } from '@/utils/common'
import { setListUpdateTime } from '@/utils/data'
import { overwriteListMusics, setFetchingListStatus } from './list'
import { getListDetailAll } from '@/core/songlist'
import { getListDetailAll as getBoardListAll } from '@/core/leaderboard'

const fetchList = async(id: string, source: LX.OnlineSource, sourceListId: string) => {
  setFetchingListStatus(id, true)

  let promise
  if (/^board__/.test(sourceListId)) {
    const id = sourceListId.replace(/^board__/, '')
    promise = id
      ? getBoardListAll(id, true)
      : Promise.reject(new Error('id not defined: ' + sourceListId))
  } else {
    // 收藏歌单时 sourceListId 统一存成 `${source}__${id}`（排行榜是 `board__${id}`），
    // 传给音源 SDK 之前必须把前缀剥掉，否则会把 `wy__18637193263` 当成歌单 id 去请求。
    // 老数据存的是纯 id，没有前缀时原样使用。
    const plainId = sourceListId.replace(/^(?:kw|kg|tx|wy|mg|git|bilibili|qs)__/, '')
    promise = getListDetailAll(source, plainId, true)
  }
  return promise.finally(() => {
    setFetchingListStatus(id, false)
  })
}

export default async(targetListInfo: LX.List.UserListInfo) => {
  // console.log(targetListInfo)
  if (!targetListInfo.source || !targetListInfo.sourceListId) return
  const list = await fetchList(
    targetListInfo.id,
    targetListInfo.source,
    targetListInfo.sourceListId,
  )
  // console.log(list)
  void overwriteListMusics(targetListInfo.id, list)
  const now = Date.now()
  void setListUpdateTime(targetListInfo.id, now)
  // TODO
  // setUpdateTime(targetListInfo.id, dateFormat(now))
}
