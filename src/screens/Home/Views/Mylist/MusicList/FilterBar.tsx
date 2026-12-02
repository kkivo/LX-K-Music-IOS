import { memo, useCallback } from 'react'
import { TouchableOpacity, View } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { SvgIcon } from '@/components/common/SvgIcon'
import { useTheme } from '@/store/theme/hook'
import { useSafeAreaBottom } from '@/store/common/hook'
import { createStyle } from '@/utils/tools'
import { BorderWidths } from '@/theme'
import { designSpacing } from '@/theme/DesignTokens'
import { useI18n } from '@/lang'

/**
 * 筛选态的上下两条操作栏。
 *
 * 为什么不再复用 MultipleModeBar：
 *   MultipleModeBar 是 position:'absolute' + 全屏的浮层（长按进多选用），
 *   filter 态直接套上去会贴在屏幕最顶和最底——实测「全选」压住状态栏、
 *   「删除」被底部 Tab 栏盖掉（截图 /tmp/lxrun/shots3/h1-filter.png）。
 *   所以筛选态改成常规布局流：顶条插在页头下方，底条插在列表下方，
 *   列表用 paddingBottom 让出高度；同时筛选态会隐藏 Tab 栏与迷你播放器
 *   （common/musicSelecting），底条自己加安全区即可。
 *
 * 与网易云的形态保持一致：顶部「○ 全选 —— 完成」，底部
 * 「收藏到歌单 / 下载 n / 删除」；未选中时底部整条禁用置灰。
 */

const BOTTOM_BAR_HEIGHT = 56

export interface FilterTopBarProps {
  isSelectAll: boolean
  onToggleSelectAll: () => void
  onDone: () => void
}

export const FilterTopBar = memo(({ isSelectAll, onToggleSelectAll, onDone }: FilterTopBarProps) => {
  const theme = useTheme()
  const t = useI18n()

  return (
    <View style={{ ...styles.topBar, borderBottomColor: theme['c-border-background'] }}>
      <TouchableOpacity style={styles.selectAll} onPress={onToggleSelectAll} activeOpacity={0.6}>
        <View
          style={{
            ...styles.checkCircle,
            borderColor: isSelectAll ? theme['c-primary'] : theme['c-font-label'],
            backgroundColor: isSelectAll ? theme['c-primary'] : 'transparent',
          }}
        >
          {isSelectAll
            ? <SvgIcon name="check" rawSize={11} color={theme['c-primary-light-1000']} />
            : null}
        </View>
        <Text size={14} color={theme['c-font']}>
          {t(isSelectAll ? 'list_select_unall' : 'list_select_all')}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.done} onPress={onDone} activeOpacity={0.6}>
        <Text size={14} color={theme['c-primary-font']} style={styles.doneText}>
          {t('list_filter_done')}
        </Text>
      </TouchableOpacity>
    </View>
  )
})

export interface FilterBottomBarProps {
  selectedCount: number
  showDelete?: boolean
  onCollect: () => void
  onDownload: () => void
  onDelete: () => void
}

export const FilterBottomBar = memo(({
  selectedCount,
  showDelete = true,
  onCollect,
  onDownload,
  onDelete,
}: FilterBottomBarProps) => {
  const theme = useTheme()
  const safeAreaBottom = useSafeAreaBottom()
  const t = useI18n()
  const disabled = selectedCount < 1

  const handleCollect = useCallback(() => {
    if (disabled) return
    onCollect()
  }, [disabled, onCollect])
  const handleDownload = useCallback(() => {
    if (disabled) return
    onDownload()
  }, [disabled, onDownload])
  const handleDelete = useCallback(() => {
    if (disabled) return
    onDelete()
  }, [disabled, onDelete])

  return (
    <View
      style={{
        ...styles.bottomBar,
        // height 必须把安全区算进去：RN 的 padding 是在 height 内部分配的，
        // 写死 height:56 + paddingBottom:34 会让内容区只剩 22pt，
        // 21pt 的图标加 11pt 文字自然溢出（实测底条文字被裁掉/压到边缘）。
        height: BOTTOM_BAR_HEIGHT + safeAreaBottom,
        paddingBottom: safeAreaBottom,
        borderTopColor: theme['c-border-background'],
        backgroundColor: theme['c-content-background'],
      }}
    >
      <TouchableOpacity
        style={{ ...styles.actItem, opacity: disabled ? 0.3 : 1 }}
        disabled={disabled}
        onPress={handleCollect}
        activeOpacity={0.6}
      >
        <Icon name="add_folder" size={21} color={theme['c-font']} />
        <Text style={styles.actText} size={11} color={theme['c-font']}>
          {t('list_filter_collect')}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={{ ...styles.actItem, opacity: disabled ? 0.3 : 1 }}
        disabled={disabled}
        onPress={handleDownload}
        activeOpacity={0.6}
      >
        <Icon name="download-2" size={21} color={theme['c-font']} />
        <Text style={styles.actText} size={11} color={theme['c-font']}>
          {disabled ? t('download') : t('list_filter_download', { n: selectedCount })}
        </Text>
      </TouchableOpacity>
      {showDelete
        ? (
          <TouchableOpacity
            style={{ ...styles.actItem, opacity: disabled ? 0.3 : 1 }}
            disabled={disabled}
            onPress={handleDelete}
            activeOpacity={0.6}
          >
            <Icon name="remove" size={21} color={theme['c-font']} />
            <Text style={styles.actText} size={11} color={theme['c-font']}>
              {t('list_filter_delete')}
            </Text>
          </TouchableOpacity>
          )
        : null}
    </View>
  )
})

const styles = createStyle({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 46,
    borderBottomWidth: BorderWidths.normal,
  },
  selectAll: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    paddingLeft: designSpacing.md,
    height: '100%',
  },
  checkCircle: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 1.5,
    marginRight: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  done: {
    paddingHorizontal: designSpacing.md,
    height: '100%',
    justifyContent: 'center',
  },
  doneText: {
    fontWeight: '600',
  },
  bottomBar: {
    flexDirection: 'row',
    borderTopWidth: BorderWidths.normal,
  },
  actItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actText: {
    marginTop: 2,
  },
})
