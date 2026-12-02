import { type NAV_ID_Type, type COMPONENT_IDS } from '@/config/constant'

export interface InitState {
  fontSize: number
  statusbarHeight: number
  // 顶部安全区高度（pt）：刘海 / 灵动岛 / iPad 状态栏区域。
  // 列表（ScrollView / FlatList）在 iOS 上会由 RN 自动叠加一份「安全区顶部插图」
  // （automaticallyAdjustContentInsets + RCTContentInsets），固定页头拿不到这份插图，
  // 必须自己补，否则大标题会贴住状态栏（详见 components/common/PageTopInset.tsx）。
  safeAreaTop: number
  // 底部安全区高度（pt）：Home 指示器 / iPad 底部区域。
  // 底部弹层与列表据此补 paddingBottom，避免最后一行被系统 UI 遮挡。
  safeAreaBottom: number
  componentIds: Array<{ name: COMPONENT_IDS, id: string }>
  navActiveId: NAV_ID_Type
  lastNavActiveId: NAV_ID_Type
  sourceNames: Record<LX.OnlineSource | 'all', string>
  bgPic: string | null
  /**
   * 歌曲列表是否处于「选择（筛选）态」。
   * 选择态是全屏交互（顶部全选条 + 底部批量操作条），底部悬浮的 Tab 栏与迷你
   * 播放器会同时让位，否则操作条会被压在 Tab 栏下面（网易云同款处理）。
   * 值变化只广播一次，切换时机仅在进入 / 退出选择态。
   */
  musicSelecting: boolean
}

const initData = {}

const state: InitState = {
  fontSize: global.lx.fontSize,
  statusbarHeight: 0,
  safeAreaTop: 0,
  safeAreaBottom: 0,
  componentIds: [],
  navActiveId: 'nav_discovery',
  lastNavActiveId: 'nav_discovery',
  sourceNames: initData as InitState['sourceNames'],
  bgPic: null,
  musicSelecting: false,
}

export default state
