import { useEffect, useState } from 'react'
import state, { type InitState } from './state'

/** 订阅当前联网状态；状态变化时组件会重渲染 */
export const useNetworkStatus = (): InitState => {
  const [status, setStatus] = useState<InitState>({ ...state })
  useEffect(() => {
    const handleUpdate = (newState: InitState) => {
      setStatus({ ...newState })
    }
    global.state_event.on('networkStatusUpdated', handleUpdate)
    return () => {
      global.state_event.off('networkStatusUpdated', handleUpdate)
    }
  }, [])
  return status
}

/** 只要布尔值时用它，避免整个对象进依赖数组 */
export const useIsOnline = (): boolean => useNetworkStatus().isOnline
