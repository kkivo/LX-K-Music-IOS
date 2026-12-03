// Toast 常驻浮层的存活标记。
//
// 背景：iOS 上 toast 走 RNN 的 showOverlay。旧实现每次提示都
// dismissOverlay(旧窗口) + showOverlay(新窗口)，批量下载逐首报错时（1s 一条）
// 会不停创建/销毁 UIWindow；RNNOverlayManager.detachOverlayWindow 里还会执行
// [overlayWindow.previousWindow makeKeyWindow]，窗口反复切换会打断用户的点击，
// 表现为「一直有提示，界面操作不了」。
//
// 现在浮层全局只创建一次，后续提示改走 Navigation.updateProps 热更新文案。
// 但 RNN 的 Store.updateProps 在组件实例不存在时既不生效也不报错（静默 no-op），
// 所以需要一个准确的存活信号来决定「复用」还是「重建」：
// Toast 组件挂载/卸载时翻转这个标记，tools.toast 读取它判断即可，
// 不依赖任何超时探测，也就不会出现「提示再也弹不出来」的历史问题。
let hostAlive = false

export const markToastHostMounted = () => {
  hostAlive = true
}

export const markToastHostUnmounted = () => {
  hostAlive = false
}

export const isToastHostAlive = () => hostAlive
