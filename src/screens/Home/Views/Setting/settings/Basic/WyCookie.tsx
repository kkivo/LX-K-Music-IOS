import { memo, useEffect } from 'react'
import { View } from 'react-native'
import CookieManager from '@react-native-cookies/cookies'
import { useI18n } from '@/lang'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle, toast } from '@/utils/tools'
import { checkWyCookie, tipWyCookieState } from '@/utils/wyCookie'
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

export default memo(() => {
  const t = useI18n()
  const cookie = useSettingValue('common.wy_cookie')

  const setCookie = (val: string) => {
    void syncCookieToNative(val).then(() => {
      updateSetting({ 'common.wy_cookie': val })
      // 保存即体检：网易云的登录凭证只有 MUSIC_U，缺了它就是匿名会话 ——
      // 歌单能读、部分歌能放，但 VIP 歌曲一律取不到链接。以前这种情况毫无提示，
      // 用户只会在下载时看到「VIP 歌曲或无版权，无法通过 Cookie 获取」而一头雾水。
      // 只在「有内容且缺登录凭证」时提示，避免每次保存都弹。
      if (!val.trim()) return
      const state = checkWyCookie(val)
      if (!state.hasLogin || !state.hasCsrf) {
        tipWyCookieState(val, (msg) => { toast(msg, 'long') })
      }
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
