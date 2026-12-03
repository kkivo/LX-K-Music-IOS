import { memo, useEffect } from 'react'
import { View } from 'react-native'
import CookieManager from '@react-native-cookies/cookies'
import { useI18n } from '@/lang'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle, toast } from '@/utils/tools'
import { checkWyCookie, tipWyCookieState } from '@/utils/wyCookie'
import wyUserApi from '@/utils/musicSdk/wy/user'
import { setWyVipType } from '@/store/user/action'
import InputItem, { type InputItemProps } from '../../components/InputItem'


const syncCookieToNative = async(cookie: string) => {
  const domain = 'https://music.163.com'
  try {
    await CookieManager.clearAll(true)

    if (cookie) {
      const cookiePairs = cookie.split(';').map(pair => pair.trim())
      for (const pair of cookiePairs) {
        const [name, ...valueParts] = pair.split('=')
        if (name && valueParts.length > 0) {
          await CookieManager.set(domain, {
            name: name.trim(),
            value: valueParts.join('=').trim(),
            domain: '.music.163.com',
            path: '/',
          })
        }
      }
    }
    console.log('Native cookie synchronized successfully.')
  } catch (error) {
    console.error('Failed to sync native cookie:', error)
    toast('Cookie 同步失败，部分请求可能异常', 'long')
  }
}

// 上一次已经向服务端确认过的 Cookie。同一份内容重复触发保存（失焦、键盘收起、
// 事件回写）时不再重复请求，避免无意义的网络调用与重复提示。
let lastVerifiedCookie = ''

export default memo(() => {
  const t = useI18n()
  const cookie = useSettingValue('common.wy_cookie')

  const setCookie = (val: string) => {
    const text = val.trim()
    // 先落设置再同步原生：同步 CookieManager 是异步的，万一失败（或页面被销毁），
    // 也不能把用户刚填的新 Cookie 丢掉。历史上这里只在 then 里写设置，
    // 一旦同步抛错，设置里留着的还是旧 Cookie —— 就是「新 Cookie 覆盖不了旧的」。
    updateSetting({ 'common.wy_cookie': val })
    void syncCookieToNative(val)

    if (!text) {
      // 清空 Cookie 等于退出登录，会员判断必须同步归零，否则官方源还会按会员身份取链。
      lastVerifiedCookie = ''
      setWyVipType(0)
      return
    }

    // 保存即体检：网易云的登录凭证只有 MUSIC_U，缺了它就是匿名会话 ——
    // 歌单能读、部分歌能放，但 VIP 歌曲一律取不到链接。以前这种情况毫无提示，
    // 用户只会在下载时看到「VIP 歌曲或无版权，无法通过 Cookie 获取」而一头雾水。
    // 只在「有内容且缺登录凭证」时提示，避免每次保存都弹。
    const state = checkWyCookie(text)
    if (!state.hasLogin || !state.hasCsrf) {
      tipWyCookieState(text, (msg) => { toast(msg, 'long') })
      // 没有登录凭证就没有会员身份可言，先归零，避免旧的 vipType 继续顶着。
      setWyVipType(0)
      return
    }

    if (text === lastVerifiedCookie) return
    lastVerifiedCookie = text
    // forceRefresh：换了一份 Cookie 就必须重新确认会员等级，缓存里那条属于上一份凭证。
    wyUserApi.getUid(text, 0, true, true)
      .then(() => {
        toast('网易云登录态已更新，会员判断已刷新')
      })
      .catch((err: Error) => {
        lastVerifiedCookie = ''
        toast(`Cookie 无效或已过期：${err.message}`, 'long')
      })
  }

  const handleChanged: InputItemProps['onChanged'] = (text, callback) => {
    callback(text)
    setCookie(text)
  }

  useEffect(() => {
    const handleCookieSet = (cookie: string) => {
      setCookie(cookie)
    };

    (global.app_event as any).on('wy-cookie-set', handleCookieSet)
    return () => {
      (global.app_event as any).off('wy-cookie-set', handleCookieSet)
    }
  }, [])

  return (
    <View style={styles.content}>
      <InputItem
        value={cookie}
        label={t('setting_basic_wy_cookie')}
        onChanged={handleChanged}
        placeholder={t('setting_basic_wy_cookie_placeholder')}
      />
    </View>
  )
})

const styles = createStyle({
  content: {
    // marginTop: 10,
  },
})
