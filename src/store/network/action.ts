import state from './state'

export default {
  setOnline(isOnline: boolean) {
    if (state.isOnline === isOnline) {
      // 状态没变也要更新探测时间，但不必广播 —— 否则每次心跳都会让整页重渲染
      state.lastCheckedAt = Date.now()
      return
    }
    state.isOnline = isOnline
    state.lastCheckedAt = Date.now()
    global.state_event.networkStatusUpdated({ ...state })
  },
}
