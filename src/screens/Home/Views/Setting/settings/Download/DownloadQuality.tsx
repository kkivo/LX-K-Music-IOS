import { memo, useMemo } from 'react'
import { StyleSheet, View } from 'react-native'

import SubTitle from '../../components/SubTitle'
import CheckBox from '@/components/common/CheckBox'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import { toast } from '@/utils/tools'
import { TRY_QUALITYS_LIST } from '@/core/music/utils'

const useActive = (id: LX.Quality) => {
  const q = useSettingValue('download.quality')
  const isActive = useMemo(() => q == id, [q, id])
  return isActive
}

const Item = ({ id, name }: { id: LX.Quality, name: string }) => {
  const isActive = useActive(id)
  return (
    <CheckBox
      marginRight={8}
      block
      check={isActive}
      label={name}
      onChange={() => {
        updateSetting({ 'download.quality': id })
        // 只在这里弹：不能改成监听 setting 变化，否则 WebDAV 同步、备份恢复、
        // 导入配置都会在用户没操作的情况下误弹一次。
        toast(global.i18n.t('download_quality_tip', { quality: global.i18n.t(id) }), 'short')
      }}
      need
    />
  )
}

export default memo(() => {
  const t = useI18n()
  const qualityList = useMemo(() => {
    return [...TRY_QUALITYS_LIST, '128k'].reverse() as LX.Quality[]
  }, [])

  return (
    <SubTitle title={t('setting_download_quality')}>
      <View style={styles.list}>
        {qualityList.map((q) => (
          <Item name={t(q)} id={q} key={q} />
        ))}
      </View>
    </SubTitle>
  )
})

const styles = StyleSheet.create({
  list: {
    flexDirection: 'column',
    flexWrap: 'wrap',
  },
})
