import { memo, useRef } from 'react'
import { View, TouchableOpacity } from 'react-native'
import Text from '@/components/common/Text'
import Badge, { type BadgeType } from '@/components/common/Badge'
import { Icon } from '@/components/common/Icon'
import { SvgIcon } from '@/components/common/SvgIcon'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import settingState from '@/store/setting/state'
import { scaleSizeH } from '@/utils/pixelRatio'
import { LIST_ITEM_HEIGHT } from '@/config/constant'
import { createStyle, toast, type RowInfo } from '@/utils/tools'
import { designRadius, designSpacing, designTypography } from '@/theme/DesignTokens'
import Image from '@/components/common/Image'
import PlayingIcon from '@/components/common/PlayingIcon'
import { useIsWyLiked, useIsTxLiked, useIsKgLiked } from '@/store/user/hook'
import useCoverUrl from '@/utils/hooks/useCoverUrl'
import { handleLikeMusic, handleTxLikeMusic, handleKgLikeMusic } from './listAction'

// 列表项封面：优先用自带 meta.picUrl；为空时按需动态获取（在线接口/本地内嵌/
// 网盘封面/qs 跨平台匹配），解决 cookie 歌单、WebDAV 同步、备份导入的歌单
// 「列表无封面但播放有封面」的问题（播放时 player 走同一 getPicPath 动态获取）。
// 结果带缓存与并发限制，见 core/music/coverUrl.ts。

export const ITEM_HEIGHT = scaleSizeH(LIST_ITEM_HEIGHT)

const useQualityTag = (musicInfo: LX.Music.MusicInfoOnline) => {
  const t = useI18n()
  let info: { type: BadgeType | null, text: string } = { type: null, text: '' }
  const qualitys = (musicInfo.meta as LX.Music.MusicInfoMeta_online)?._qualitys ?? {}
  const showHighest = settingState.setting['common.quality_show_highest']

  if (showHighest) {
    if (qualitys.master) {
      info.type = 'secondary'
      info.text = t('quality_lossless_master')
    } else if (qualitys.atmos_plus) {
      info.type = 'secondary'
      info.text = t('quality_lossless_atmos_plus')
    } else if (qualitys.atmos) {
      info.type = 'secondary'
      info.text = t('quality_lossless_atmos')
    } else if (qualitys.hires) {
      info.type = 'secondary'
      info.text = t('quality_lossless_24bit')
    } else if (qualitys.flac) {
      info.type = 'sq'
      info.text = t('quality_lossless')
    } else if (qualitys['320k']) {
      info.type = 'hq'
      info.text = t('quality_high_quality')
    }
  } else {
    if (qualitys.hires) {
      info.type = 'secondary'
      info.text = t('quality_lossless_24bit')
    } else if (qualitys.flac) {
      info.type = 'sq'
      info.text = t('quality_lossless')
    } else if (qualitys['320k']) {
      info.type = 'hq'
      info.text = t('quality_high_quality')
    }
  }

  return info
}

export default memo(
  ({
    item,
    index,
    showSource,
    onPress,
    onLongPress,
    onShowMenu,
    selectedList,
    rowInfo,
    isShowAlbumName,
    playingId,
    isShowInterval,
    listId: _listId,
    showCover = true,
    hideMenu = false,
    downloadedIds,
    isOnline = true,
    selecting = false,
  }: {
    item: LX.Music.MusicInfoOnline
    index: number
    showSource?: boolean
    onPress: (item: LX.Music.MusicInfoOnline, index: number) => void
    onLongPress: (item: LX.Music.MusicInfoOnline, index: number) => void
    onShowMenu: (
      item: LX.Music.MusicInfoOnline,
      index: number,
      position: { x: number, y: number, w: number, h: number }
    ) => void
    selectedList: LX.Music.MusicInfoOnline[]
    rowInfo: RowInfo
    isShowAlbumName: boolean
    isShowInterval: boolean
    playingId?: string | null
    listId?: string
    showCover?: boolean
    hideMenu?: boolean
    /** 已下载歌曲 id 集合；缺省时视为全部未下载（旧调用点无需改动） */
    downloadedIds?: Set<string>
    /** 联网状态；false 时未下载的行置灰且不可点击（离线模式） */
    isOnline?: boolean
    /** 选择（筛选）态：行首显示圆形单选圈 */
    selecting?: boolean
  }) => {
    const theme = useTheme()
    const isPlaying = playingId === item.id
    const isSelected = selectedList.includes(item)
    const isDownloaded = downloadedIds?.has(item.id) === true
    // 离线模式：已下载照常可用，未下载置灰并拦掉播放（见 交互说明-v3 第五节）
    const isUnavailableOffline = !isOnline && !isDownloaded
    const coverUrl = useCoverUrl(item)
    const isWyLiked = useIsWyLiked(item.meta.songId)
    const txSongId = (item.meta as any).id
    const isNumericId = txSongId && /^\d+$/.test(String(txSongId))
    const txSongMid = isNumericId
      ? String(txSongId)
      : (item.meta as any).songmid || (item.meta as any).strMediaMid || (typeof item.id === 'string' && item.id.startsWith('tx_') ? item.id.slice(3) : item.id)
    const isTxLiked = useIsTxLiked(txSongMid)
    const isKgLiked = useIsKgLiked((item.meta as any).hash || item.meta.songId)

    const moreButtonRef = useRef<TouchableOpacity>(null)
    const handleShowMenu = () => {
      if (moreButtonRef.current?.measure) {
        moreButtonRef.current.measure((fx, fy, width, height, px, py) => {
          onShowMenu(item, index, {
            x: Math.ceil(px),
            y: Math.ceil(py),
            w: Math.ceil(width),
            h: Math.ceil(height),
          })
        })
      }
    }

    const showLikeButton = item.source === 'wy' || item.source === 'tx' || item.source === 'kg'
    const isLiked = item.source === 'wy' ? isWyLiked : item.source === 'tx' ? isTxLiked : item.source === 'kg' ? isKgLiked : false

    const handleLike = () => {
      if (item.source === 'wy') {
        handleLikeMusic(item)
      } else if (item.source === 'tx') {
        handleTxLikeMusic(item)
      } else if (item.source === 'kg') {
        handleKgLikeMusic(item)
      }
    }

    const tagInfo = useQualityTag(item)
    const historySource = (item as LX.Music.MusicInfoOnline & { playHistorySource?: LX.Player.PlayHistorySource }).playHistorySource
    const singer = `${item.singer}${isShowAlbumName && item.meta.albumName ? `·${item.meta.albumName}` : ''}`

    return (
      <View
        style={{
          ...styles.listItem,
          width: rowInfo.rowWidth,
          height: ITEM_HEIGHT,
          backgroundColor: isPlaying || isSelected ? theme['c-primary-background-hover'] : 'rgba(0,0,0,0)',
        }}
      >
        <TouchableOpacity
          style={styles.listItemLeft}
          onPress={() => {
            if (isUnavailableOffline) {
              toast(global.i18n.t('offline_music_unavailable'), 'short')
              return
            }
            onPress(item, index)
          }}
          onLongPress={() => {
            if (isUnavailableOffline) return
            onLongPress(item, index)
          }}
        >


          {selecting
            ? (
              <View style={styles.selectCircleWrap}>
                <View
                  style={{
                    ...styles.selectCircle,
                    borderColor: isSelected ? theme['c-primary'] : theme['c-font-label'],
                    backgroundColor: isSelected ? theme['c-primary'] : 'transparent',
                  }}
                >
                  {isSelected
                    ? <SvgIcon name="check" rawSize={11} color={theme['c-primary-light-1000']} />
                    : null}
                </View>
              </View>
              )
            : null}
          <View style={showCover ? styles.sn : styles.snIndex}>
            {showCover ? (
              <Image url={coverUrl} style={styles.albumArt} />
            ) : isPlaying ? (
              <PlayingIcon />
            ) : (
              <Text color={theme['c-font']} size={14} style={styles.indexText}>
                {index + 1}
              </Text>
            )}
          </View>
          <View style={styles.itemInfo}>
            <Text
              numberOfLines={1}
              size={designTypography.body}
              style={styles.songName}
              color={isPlaying ? theme['c-primary-font'] : theme['c-font']}
            >
              {item.name}
              {item.alias ? <Text color={theme['c-font-label']}> ({item.alias})</Text> : null}
            </Text>
            <View style={[styles.listItemSingle, isUnavailableOffline ? styles.dimmed : null]}>
              {/* 已下载标识固定排第一：用户扫列表时先看「本地有没有」，
                  再去看音源/音质标签，所以不能挂在 VIP 之后。 */}
              {isDownloaded
                ? (
                  <View style={{ ...styles.downloadedIcon, backgroundColor: theme['c-primary'] }}>
                    <SvgIcon name="check" rawSize={8} color={theme['c-primary-light-1000']} />
                  </View>
                  )
                : null}
              {showSource ? <Badge type="tertiary">{item.source.toUpperCase()}</Badge> : null}
              {tagInfo.type ? <Badge type={tagInfo.type}>{tagInfo.text}</Badge> : null}
              {item.meta.fee === 1 ? <Badge type="vip">VIP</Badge> : null}
              {item.source === 'wy' && item.meta.originCoverType === 2 ? <Badge type="normal">cover</Badge> : null}
              {historySource ? <Badge type="normal">{historySource}</Badge> : null}
              <Text
                style={styles.listItemSingleText}
                size={12}
                color={isPlaying ? theme['c-primary-alpha-200'] : theme['c-500']}
                numberOfLines={1}
              >
                {singer}
              </Text>
            </View>
          </View>
          {isShowInterval ? (
            <Text
              size={12}
              color={isPlaying ? theme['c-primary-alpha-200'] : theme['c-500']}
              numberOfLines={1}
            >
              {item.interval}
            </Text>
          ) : null}
        </TouchableOpacity>

        {showLikeButton ? (
          <TouchableOpacity
          onPress={handleLike}
          style={[styles.likeButton, isUnavailableOffline ? styles.dimmedAction : null]}
          disabled={isUnavailableOffline}
        >
            <Icon
              name={isLiked ? 'love-filled' : 'love'}
              size={17}
              color={isLiked ? theme['c-liked'] : theme['c-350']}
            />
          </TouchableOpacity>
        ) : null}

        {hideMenu ? null : (
          <TouchableOpacity
          onPress={handleShowMenu}
          ref={moreButtonRef}
          style={[styles.moreButton, isUnavailableOffline ? styles.dimmedAction : null]}
        >
            <Icon name="dots-vertical" style={{ color: theme['c-350'] }} size={17} />
          </TouchableOpacity>
        )}
      </View>
    )
  },
  (prevProps, nextProps) => {
    return !!(
      prevProps.item === nextProps.item &&
      prevProps.index === nextProps.index &&
      prevProps.showSource === nextProps.showSource &&
      prevProps.isShowAlbumName === nextProps.isShowAlbumName &&
      prevProps.isShowInterval === nextProps.isShowInterval &&
      prevProps.listId === nextProps.listId &&
      prevProps.playingId === nextProps.playingId &&
      prevProps.hideMenu === nextProps.hideMenu &&
      (prevProps.item as any).playHistorySource === (nextProps.item as any).playHistorySource &&
      nextProps.selectedList.includes(nextProps.item) ==
      prevProps.selectedList.includes(nextProps.item) &&
      prevProps.showCover === nextProps.showCover &&
      prevProps.downloadedIds === nextProps.downloadedIds &&
      prevProps.isOnline === nextProps.isOnline &&
      prevProps.selecting === nextProps.selecting
    )
  },
)

const styles = createStyle({
  dimmed: {
    opacity: 0.42,
  },
  dimmedAction: {
    opacity: 0.28,
  },
  selectCircleWrap: {
    width: 33,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCircle: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  downloadedIcon: {
    width: 12,
    height: 12,
    borderRadius: 6,
    marginRight: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listItem: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    // 左右各留 16pt：封面盒（宽 70、内容居中溢出约 8pt）叠加后，封面实际落在距屏幕
    // 边缘 24pt，与页头大标题（paddingHorizontal: lg=24）对齐；右侧 more 按钮
    // （marginRight xs=8）同样收在 24pt。列表整体不再贴边；iPad 横屏双列时
    // 两列间距对称（16+8 ｜ 8+16）。
    paddingLeft: designSpacing.md,
    paddingRight: designSpacing.md,
    alignItems: 'center',
  },
  listItemLeft: {
    flex: 1,
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  sn: {
    width: 70,
    justifyContent: 'center',
    alignItems: 'center',
    paddingLeft: designSpacing.sm,
    paddingRight: designSpacing.sm,
  },
  snIndex: {
    width: 40,
    justifyContent: 'center',
    alignItems: 'center',
    paddingLeft: 5,
    paddingRight: 5,
  },
  albumArt: {
    width: 54,
    height: 54,
    borderRadius: designRadius.md,
  },
  itemInfo: {
    flexGrow: 1,
    flexShrink: 1,
    paddingLeft: designSpacing.xs,
    paddingRight: designSpacing.xs,
  },
  songName: {
    fontWeight: '600',
  },
  indexText: {
    fontWeight: '700',
  },
  listItemSingle: {
    paddingTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
  },
  listItemTimeLabel: {
    marginRight: 5,
    fontWeight: '400',
  },
  listItemSingleText: {
    flexGrow: 0,
    flexShrink: 1,
    fontWeight: '300',
  },
  listItemBadge: {
    paddingLeft: 5,
    paddingTop: 2,
    alignSelf: 'flex-start',
  },
  listItemRight: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    justifyContent: 'center',
  },
  likeButton: {
    width: 40,
    height: 40,
    marginHorizontal: designSpacing.xs,
    borderRadius: 999,
    justifyContent: 'center',
    alignItems: 'center',
  },
  moreButton: {
    width: 40,
    height: 40,
    marginRight: designSpacing.xs,
    borderRadius: 999,
    justifyContent: 'center',
    alignItems: 'center',
  },
})
