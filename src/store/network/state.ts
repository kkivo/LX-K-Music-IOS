export interface InitState {
  /**
   * 当前是否联网。
   *
   * 判定口径（不要改成「有没有网络接口」）：这里代表的是「能不能连到外网服务」，
   * 因为本 App 的所有歌单/搜索/播放地址都来自远端接口。项目没有引入
   * @react-native-community/netinfo（package.json 里没有，iOS 也没装 Reachability），
   * 所以用「轻量 HTTP 探测 + 失败退避重试」来近似，见 core/init/network.ts。
   *
   * 初值取 true：冷启动时还没探测完，界面按联网渲染更安全 ——
   * 若初值为 false，用户会在头一两秒看到整张歌单被置灰（假离线）。
   */
  isOnline: boolean
  /** 最近一次探测结果的时间戳（ms），0 表示还没探测过 */
  lastCheckedAt: number
}

const state: InitState = {
  isOnline: true,
  lastCheckedAt: 0,
}

export default state
