import { useEffect, useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import state from '@/store/theme/state'
import { markToastHostMounted, markToastHostUnmounted } from '@/utils/toastHost'
import { shadow } from '@/utils/shadow'

// 非阻塞 Toast 浮层（替代 iOS 的 Alert.alert）。
// 通过 RNN showOverlay 呈现，overlay.interceptTouchOutside=false 只保证浮层窗口本身穿透，
// 但浮层的根视图若铺满全屏且可响应触摸，仍会把落在它身上的触摸全部吃掉 —— 表现为
// 「提示出来之后界面点不动」。所以根视图必须 pointerEvents="none"（见 sim-toast-nonblocking）。
//
// 这块浮层是**常驻**的：由 utils/tools.ts 的 toast() 只创建一次，后续提示走
// Navigation.updateProps 改文案，靠 tick 自增重启计时。窗口不再反复建销，
// 避免 RNNOverlayManager.detachOverlayWindow 里的 previousWindow makeKeyWindow
// 反复打断用户操作。
//
// 注意：Toast 由 Navigation.showOverlay 渲染，位于应用 <ThemeProvider> 之外，
// 若用 useTheme()（useContext）取到的是 createContext 在模块加载时捕获的初始默认主题，
// 不会随用户在设置中切换的主题（尤其是暗色）更新，导致 Toast 背景错位（表现为“主题问题”）。
// 因此这里直接读取模块级 state.theme——setTheme 会重写它，始终反映当前真实主题。
const Toast = ({ message = '', duration = 2000, position = 'bottom', tick = 0 }) => {
  const theme = state.theme
  const [visible, setVisible] = useState(true)

  useEffect(() => {
    markToastHostMounted()
    return () => {
      markToastHostUnmounted()
    }
  }, [])

  // 计时归零：文案变化或 tick 变化都重新计时，保证连发提示时每次都完整显示。
  useEffect(() => {
    setVisible(true)
    const timer = setTimeout(() => {
      setVisible(false)
    }, duration)
    return () => clearTimeout(timer)
  }, [duration, message, tick])

  const rootStyle = [styles.root]
  if (position === 'top') rootStyle.push(styles.rootTop)
  else if (position === 'center') rootStyle.push(styles.rootCenter)

  if (!visible) return <View style={styles.root} pointerEvents="none" />

  return (
    <View style={rootStyle} pointerEvents="none">
      <View style={{ ...styles.toast, backgroundColor: theme['c-primary'] }}>
        <Text style={styles.text} numberOfLines={4}>
          {message}
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingBottom: 80,
  },
  rootTop: {
    justifyContent: 'flex-start',
    paddingBottom: 0,
    paddingTop: 80,
  },
  rootCenter: {
    justifyContent: 'center',
    paddingBottom: 0,
  },
  toast: {
    // iOS 浮层阴影（仅 iPhone/iPad）
    ...shadow(2),
    maxWidth: '85%',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    color: 'white',
    fontSize: 14,
    textAlign: 'center',
  },
})

Toast.options = {
  layout: {
    componentBackgroundColor: 'transparent',
  },
  overlay: {
    // 关键：不拦截底层触摸，避免破坏性交互状态
    interceptTouchOutside: false,
  },
}

export default Toast
