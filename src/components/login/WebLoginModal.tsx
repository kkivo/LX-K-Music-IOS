import { forwardRef, useImperativeHandle, useRef, useCallback, useEffect } from 'react'
import { View, StyleSheet, TouchableOpacity } from 'react-native'
import Modal, { type ModalType } from '@/components/common/Modal'
import WebView, { type WebViewNavigation } from 'react-native-webview'
import { useTheme } from '@/store/theme/hook'
import { useStatusbarHeight } from '@/store/common/hook'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { toast } from '@/utils/tools'
import { updateSetting } from '@/core/common'
import wyApi from '@/utils/musicSdk/wy/user'
import CookieManager from '@react-native-cookies/cookies'
import { designRadius, designSpacing, designTypography } from '@/theme/DesignTokens'


const LOGIN_URL = 'https://music.163.com/m/login'
const SUCCESS_URL_FLAG = 'music.163.com'
// 登录态判定：只有 MUSIC_U 才是网易云的登录凭证
const LOGIN_COOKIE_FLAGS = ['MUSIC_U=']
// CookieManager 取值作用域：登录成功后凭证会写在这些域下
const COOKIE_SCOPES = ['https://music.163.com', 'https://music.163.com/', 'https://.music.163.com']
// getAll 会返回整个 WKHTTPCookieStore，需按网易云 Cookie 名筛一遍，
// 避免把别的站点 Cookie 一起塞进请求头。
const WY_COOKIE_PREFIXES = ['MUSIC_U', 'MUSIC_A', 'MUSIC_R', '__csrf', 'NMTID', 'S_INFO', 'P_INFO', 'WNMCID', 'JSESSIONID', 'WEVNSM', '_ntes_', '_iuqxldmzr_']
const isWyCookieName = (name: string) => WY_COOKIE_PREFIXES.some(p => name.startsWith(p))

export interface WebLoginModalType {
  show: () => void
}

const Header = ({ onClose }: { onClose: () => void }) => {
  const theme = useTheme()
  const statusBarHeight = useStatusbarHeight()

  return (
    <View
      style={[
        styles.header,
        {
          height: 50 + statusBarHeight,
          paddingTop: statusBarHeight,
          backgroundColor: theme['c-content-background'],
          borderBottomColor: theme['c-border-background'],
        },
      ]}
    >
      <TouchableOpacity onPress={onClose} style={styles.backButton}>
        <Icon name="chevron-left" size={24} color={theme['c-font']} />
      </TouchableOpacity>
      <Text size={designTypography.title}>网易云音乐登录</Text>
      <View style={styles.backButton} />
    </View>
  )
}
export default forwardRef<WebLoginModalType, {}>((props, ref) => {
  const modalRef = useRef<ModalType>(null)
  const webViewRef = useRef<any>(null)
  const loggedInRef = useRef(false)
  const isCheckingRef = useRef(false)
  const pollingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // 记录上一次校验失败的 Cookie：同一个无效凭证不重复请求网易接口
  const lastFailedCookieRef = useRef('')
  const theme = useTheme()

  const stopPolling = useCallback(() => {
    if (pollingIntervalRef.current) {
      clearInterval(pollingIntervalRef.current)
      pollingIntervalRef.current = null
    }
  }, [])

  const handleClose = useCallback(() => {
    stopPolling()
    modalRef.current?.setVisible(false)
  }, [stopPolling])

  // 登录态判定：只有 MUSIC_U 才是网易云的登录凭证。
  // 旧实现把 __csrf / NMTID / S_INFO 也当成「已登录」判据，但网易云对**未登录**访问
  // 同样会下发这些匿名 Cookie —— 于是轮询每 1.5s 取一次都能通过校验，
  // 接着进 getUid 失败，再弹一次 toast；toast 每次都新建/销毁 RNN 浮层窗口，
  // 把 Modal 的 key window 抢走，表现就是「一直弹 Cookie 验证失败，页面点不动」。
  const isValidLoginCookie = (cookie: string) => {
    if (!cookie || cookie.length < 10) return false
    return LOGIN_COOKIE_FLAGS.some(flag => cookie.includes(flag))
  }

  const logCookiePreview = useCallback((cookie: string) => {
    const flags = LOGIN_COOKIE_FLAGS.filter(flag => cookie.includes(flag)).join(', ') || '无识别字段'
    console.log(`Web登录: Cookie 预览 length=${cookie.length}, flags=[${flags}]`)
  }, [])

  // 读取原生 Cookie 存储。MUSIC_U 是 HttpOnly Cookie，WebView 里的 document.cookie
  // 永远读不到它，所以判定登录状态必须走 CookieManager 的原生 cookie jar。
  const readNativeCookie = useCallback(async(): Promise<string> => {
    const map = new Map<string, string>()
    for (const scope of COOKIE_SCOPES) {
      try {
        const cookies = await CookieManager.get(scope, true)
        const list = Object.values(cookies) as Array<{ name: string, value: string }>
        for (const c of list) {
          if (!c?.name) continue
          map.set(c.name, c.value)
        }
      } catch (err) {
        console.log('Web登录: 读取原生 Cookie 失败', scope, (err as Error).message)
      }
    }
    // get(url) 内部用 [topLevelDomain containsString:cookie.domain] 过滤，
    // domain 带前导点（.music.163.com）的 Cookie 会被漏掉，这里再用 getAll 兜一层。
    try {
      const all = await CookieManager.getAll(true)
      const list = Object.values(all) as Array<{ name: string, value: string }>
      for (const c of list) {
        if (!c?.name || !isWyCookieName(c.name)) continue
        if (!map.has(c.name)) map.set(c.name, c.value)
      }
    } catch (err) {
      console.log('Web登录: 读取全部 Cookie 失败', (err as Error).message)
    }
    if (!map.size) return ''
    return Array.from(map.entries()).map(([name, value]) => `${name}=${value}`).join('; ')
  }, [])

  // 静默校验：轮询期间不弹任何 toast，避免浮层反复抢 key window 导致页面点不动。
  // 只有用户主动点「获取Cookie」时，才把失败原因告诉他。
  const handleMessage = useCallback(async(extraCookie: string, manual: boolean) => {
    if (loggedInRef.current || isCheckingRef.current) return

    // 优先用原生 cookie jar（能拿到 HttpOnly 的 MUSIC_U），再用 WebView 传来的补齐
    const nativeCookie = await readNativeCookie()
    let cookie = nativeCookie
    if (extraCookie) cookie = cookie ? `${cookie}; ${extraCookie}` : extraCookie
    if (!cookie) {
      if (manual) toast('尚未读取到任何 Cookie，请先在页面内完成登录', 'long')
      return
    }

    if (!isValidLoginCookie(cookie)) {
      // 还未登录（缺 MUSIC_U），安静等待用户操作，绝不打扰
      if (manual) {
        logCookiePreview(cookie)
        toast('尚未获取到登录凭证 MUSIC_U，请先完成手机号验证码登录', 'long')
      }
      return
    }

    // 同一份无效凭证不再重复请求（例如本地残留的过期 MUSIC_U）
    if (!manual && cookie === lastFailedCookieRef.current) return

    isCheckingRef.current = true
    try {
      logCookiePreview(cookie)
      // silent：getUid 内部原本每次重试都会 toast 一次（最多 4 次），
      // 叠加上 1.5s 轮询就是用户看到的「一直弹 Cookie 验证失败」。
      // forceRefresh：这是「重新登录」，必须绕开上一份 Cookie 留下的 vipType 缓存，
      // 否则刚登录完官方源里还是旧的会员判断（表现为「明明有 VIP 却取不到链接」）。
      await wyApi.getUid(cookie, 0, true, true)

      loggedInRef.current = true
      lastFailedCookieRef.current = ''
      // 直接写设置项，不再只靠事件：以前只有设置详情页里的 WyCookie 组件监听
      // 'wy-cookie-set'，一旦那个页面没挂载，新 Cookie 根本落不了盘，
      // 下次启动读到的还是旧 Cookie（看起来就是「新 Cookie 覆盖不了旧 Cookie」）。
      updateSetting({ 'common.wy_cookie': cookie })
      ;(global.app_event as any).emit('wy-cookie-set', cookie)
      toast('登录成功，已自动获取Cookie！')
      handleClose()
    } catch (error) {
      console.log('Web登录: Cookie验证失败:', (error as Error).message)
      lastFailedCookieRef.current = cookie
      if (manual) toast('Cookie 验证失败，请确认已完成登录后重试', 'long')
    } finally {
      isCheckingRef.current = false
    }
  }, [handleClose, logCookiePreview, readNativeCookie])

  // 轮询兜底：验证码登录多为页面内 AJAX，不触发 onNavigationStateChange。
  // 因为登录凭证 MUSIC_U 是 HttpOnly，注入 JS 读 document.cookie 拿不到它，
  // 这里直接轮询原生 Cookie 存储（静默、无副作用），用户输完验证码即可自动完成登录。
  const startPolling = useCallback(() => {
    stopPolling()
    pollingIntervalRef.current = setInterval(() => {
      if (loggedInRef.current || isCheckingRef.current) return
      void handleMessage('', false)
    }, 1500)
  }, [stopPolling, handleMessage])

  useImperativeHandle(ref, () => ({
    show() {
      loggedInRef.current = false
      isCheckingRef.current = false
      lastFailedCookieRef.current = ''
      modalRef.current?.setVisible(true)
      startPolling()
    },
  }))

  const handleNavigationStateChange = useCallback((navState: WebViewNavigation) => {
    const url = navState.url
    console.log('Web登录: 页面导航状态变化:', url)
    const isLoggedIn = url.includes(SUCCESS_URL_FLAG) && !url.includes('/login') && !url.includes('/m/login')
    if (!isLoggedIn) return
    // 登录成功后 Cookie 可能尚未同步到原生，首次取不到就延迟重试一次
    void handleMessage('', false)
    setTimeout(() => { void handleMessage('', false) }, 1000)
  }, [handleMessage])

  useEffect(() => {
    return () => { stopPolling() }
  }, [stopPolling])

  const injectedJavaScriptBeforeContentLoaded = `
    (function() {
      if (window.__lxNeteaseLoginTouchPatch) return true;
      window.__lxNeteaseLoginTouchPatch = true;

      var originalAddEventListener = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function(type, listener, options) {
        var isCapture = options === true || !!(options && options.capture);
        var isBodyTouchMove = type === 'touchmove' && isCapture && (this === document || this === document.body);
        if (isBodyTouchMove && typeof listener === 'function') {
          var wrappedListener = function(event) {
            var yidun = document.querySelector('.yidun');
            if (yidun && !yidun.contains(event.target)) return;
            return listener.call(this, event);
          };
          return originalAddEventListener.call(this, type, wrappedListener, options);
        }
        return originalAddEventListener.call(this, type, listener, options);
      };

      var touchStartX = 0;
      var touchStartY = 0;

      document.addEventListener('touchstart', function(event) {
        if (!event.touches || event.touches.length !== 1) return;
        touchStartX = event.touches[0].clientX;
        touchStartY = event.touches[0].clientY;
      }, true);

      document.addEventListener('touchend', function(event) {
        if (!event.changedTouches || event.changedTouches.length !== 1) return;
        var touch = event.changedTouches[0];
        if (Math.abs(touch.clientX - touchStartX) > 8 || Math.abs(touch.clientY - touchStartY) > 8) return;

        var target = event.target;
        if (!target || !target.closest) return;
        if (target.closest('a[href*="official-terms"]')) return;

        var clickable = target.closest('span,label');
        if (!clickable) return;

        var terms = clickable.parentElement;
        if (
          !terms ||
          !terms.textContent ||
          terms.textContent.indexOf('同意') === -1 ||
          !terms.querySelector('a[href*="official-terms"]')
        ) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        clickable.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          view: window,
        }));
      }, true);

      return true;
    })();
  `
  const injectedJavaScript = 'true;'

  const handleManualGetCookie = useCallback(() => {
    if (loggedInRef.current || isCheckingRef.current) return
    console.log('Web登录: 用户手动获取Cookie')
    void handleMessage('', true)
  }, [handleMessage])

  return (
    <Modal ref={modalRef} onHide={stopPolling} statusBarPadding={false} bgHide={false}>
      <View style={[styles.container, { backgroundColor: theme['c-content-background'] }]}>
        <Header onClose={handleClose} />
        <View style={styles.webViewContainer}>
          <WebView
            ref={webViewRef}
            source={{ uri: LOGIN_URL }}
            onMessage={(event) => { void handleMessage(event?.nativeEvent?.data ?? '', false) }}
            injectedJavaScriptBeforeContentLoaded={injectedJavaScriptBeforeContentLoaded}
            injectedJavaScript={injectedJavaScript}
            onNavigationStateChange={handleNavigationStateChange}
            userAgent="Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
            style={styles.webView}
          />
        </View>
        <View
          style={[
            styles.footer,
            { backgroundColor: theme['c-content-background'], borderTopColor: theme['c-border-background'] },
          ]}
        >
          <Text size={13} color={theme['c-font-label']}>若登录完成后未自动获取 Cookie，请点击下方按钮</Text>
          <TouchableOpacity
            onPress={handleManualGetCookie}
            style={[styles.getCookieBtn, { backgroundColor: theme['c-primary'] }]}
            activeOpacity={0.8}
          >
            <Text size={designTypography.body} color={theme['c-000']}>获取Cookie</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  )
})

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'column',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: designSpacing.xs,
    borderBottomWidth: 1,
  },
  backButton: {
    padding: designSpacing.xs,
    width: 40,
  },
  webViewContainer: {
    flex: 1,
  },
  webView: {
    flex: 1,
  },
  footer: {
    padding: designSpacing.md,
    gap: designSpacing.sm,
    borderTopWidth: 1,
  },
  getCookieBtn: {
    height: 44,
    borderRadius: designRadius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
