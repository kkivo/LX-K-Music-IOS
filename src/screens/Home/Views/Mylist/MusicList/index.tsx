import { useCallback, useRef, useState } from 'react'

import { View, Keyboard } from 'react-native'
import Text from '@/components/common/Text'
import { designSpacing } from '@/theme/DesignTokens'
import { createStyle, toast } from '@/utils/tools'
import ListMusicMultiAdd, {
  type MusicMultiAddModalType as ListAddMultiType,
} from '@/components/MusicMultiAddModal'
import ListMusicAdd, {
  type MusicAddModalType as ListMusicAddType,
} from '@/components/MusicAddModal'
import { getListMusics } from '@/core/list'
import listState from '@/store/list/state'

import MetadataEditModal, {
  type MetadataEditType,
  type MetadataEditProps,
} from '@/components/MetadataEditModal'
import { batchDownload, downloadMusic } from '@/core/download'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import { useDownloadedIds } from '@/store/download/downloaded'
import { useIsOnline } from '@/store/network/hook'
import settingState from '@/store/setting/state'
import { handleShowAlbumDetail, handleShowArtistDetail } from '@/components/OnlineList/listAction.ts'
import { useSettingValue } from '@/store/setting/hook.ts'
import { setMusicSelecting, updateSetting } from '@/core/common.ts'
import commonState from '@/store/common/state'
import SimilarSongsModal, { type SimilarSongsModalType } from '@/components/selector/SimilarSongsModal'
import PageTopInset from '@/components/common/PageTopInset'
import MusicToggleModal, { type MusicToggleModalType } from './MusicToggleModal'
import MusicPositionModal, { type MusicPositionModalType } from './MusicPositionModal'
import ListSearchBar from './ListSearchBar'
import List, { type ListType } from './List'
import {
  handleDislikeMusic,
  handlePlay,
  handlePlayLater,
  handleRemove,
  handleUpdateMusicInfo,
  handleUpdateMusicPosition,
  handleClearMusicCache,
} from './listAction'
import ListMenu, { type ListMenuType, type Position, type SelectInfo } from './ListMenu'
import ActiveList, { type ActiveListType } from './ActiveList'
import { FilterTopBar, FilterBottomBar } from './FilterBar'

export interface MusicListProps {
  onBack?: () => void
  /** 指定要展示的列表 id。传入时优先于持久化的「上次选中列表」。 */
  listId?: string
}

export default ({ onBack, listId }: MusicListProps) => {
  const activeListRef = useRef<ActiveListType>(null)
  const listRef = useRef<ListType>(null)
  const listMusicAddRef = useRef<ListMusicAddType>(null)
  const listMusicMultiAddRef = useRef<ListAddMultiType>(null)
  const musicPositionModalRef = useRef<MusicPositionModalType>(null)

  const downloadAllAlertRef = useRef<ConfirmAlertType>(null)
  const [downloadAllVisible, setDownloadAllVisible] = useState(false)
  // 「筛选」入口与长按是同一个多选态的两个入口，这里只额外记住它是由筛选进入的，
  // 以便渲染带批量操作条的筛选工具栏。
  // 选择（筛选）态：长按与导航栏「筛选」进入的是同一个状态
  const [isSelecting, setIsSelecting] = useState(false)
  const [selectedCount, setSelectedCount] = useState(0)
  const [isAllSelected, setIsAllSelected] = useState(false)
  const downloadingAllRef = useRef(false)
  const downloadedIds = useDownloadedIds()
  const isOnline = useIsOnline()

  const metadataEditTypeRef = useRef<MetadataEditType>(null)
  const listMenuRef = useRef<ListMenuType>(null)
  const musicToggleModalRef = useRef<MusicToggleModalType>(null)
  const similarSongsModalRef = useRef<SimilarSongsModalType>(null)
  const isShowMultipleModeBar = useRef(false)
  const selectedInfoRef = useRef<SelectInfo>()

  const showCover = useSettingValue('list.isShowCover')
  const handleToggleView = useCallback(() => {
    updateSetting({ 'list.isShowCover': !showCover })
  }, [showCover])

  // ---- 就地搜索（我的收藏 / 自建列表） ----------------------------------
  // 搜索不再是「另一个界面」：输入条只是页头下方的一行（见 ListSearchBar），
  // 关键字交给 List 就地过滤**同一个列表**，结果行就是列表行本身。
  // 旧实现（藏页头 + 弹浮层结果 + 点结果跳列表）被用户评价「太割裂」，已整体移除。
  const [isSearching, setIsSearching] = useState(false)
  const [searchKeyword, setSearchKeyword] = useState('')
  const isSearchingRef = useRef(false)
  isSearchingRef.current = isSearching

  const handleExitSearch = useCallback(() => {
    // 先收键盘再卸载输入条：输入框消失后键盘若还在，会挡住列表一大截
    Keyboard.dismiss()
    isSearchingRef.current = false
    setIsSearching(false)
    setSearchKeyword('')
  }, [])
  const handleToggleSearch = useCallback(() => {
    if (isSearchingRef.current) {
      handleExitSearch()
      return
    }
    isSearchingRef.current = true
    setIsSearching(true)
  }, [handleExitSearch])
  const handleSearchKeyword = useCallback((keyword: string) => {
    setSearchKeyword(keyword)
  }, [])

  const hancelMultiSelect = useCallback(() => {
    // 多选会隐藏页头（搜索条也在页头区），正搜索时一并退出并还原整表，
    // 避免留下「只有半截列表、又找不到搜索入口」的状态。
    if (isSearchingRef.current) handleExitSearch()
    isShowMultipleModeBar.current = true
    listRef.current?.setIsMultiSelectMode(true)
    // 选择态是全屏交互，底部悬浮的 Tab 栏与迷你播放器必须让位，
    // 否则「收藏到歌单 / 下载 / 删除」会被压在 Tab 栏下面（实测见 FilterBar 注释）
    setMusicSelecting(true)
  }, [handleExitSearch])
  const hancelExitSelect = useCallback(() => {
    listRef.current?.setIsMultiSelectMode(false)
    isShowMultipleModeBar.current = false
    setIsSelecting(false)
    setSelectedCount(0)
    setIsAllSelected(false)
    setMusicSelecting(false)
  }, [])

  // 导航栏「筛选」：与长按进入的是同一套多选态，只是标记来源用于渲染批量操作条
  // 删除只对本地列表生效（试听列表 / 我的收藏 / 自建列表）。在线歌单的条目
  // 属于远端数据，removeListMusics 走 list_music_remove 只会改本地缓存，
  // 下次同步又回来 —— 所以直接隐藏「删除」，底部变两项均分（见交互说明-v3）。
  const supportDelete = listState.activeListId
    ? !['kw', 'wy', 'tx', 'kg', 'mg', 'git'].some((s) => listState.activeListId.startsWith(`${s}__`))
    : false

  const handleToggleFilter = useCallback(() => {
    if (isShowMultipleModeBar.current) {
      hancelExitSelect()
      return
    }
    setIsSelecting(true)
    hancelMultiSelect()
  }, [hancelExitSelect, hancelMultiSelect])

  // ---- 下载全部 ---------------------------------------------------------
  // 先弹二次确认（不预先请求接口），确认后才取列表并入队。
  // 入队本身走 batchDownload：它内部有 1s 间隔节流与「任务已存在」跳过，
  // 所以这里只需要拦住连点，不需要自己再节流。
  const handleDownloadAllPress = useCallback(() => {
    if (!settingState.setting['download.enable']) {
      toast('下载功能未开启（设置 → 下载设置里打开）', 'short')
      return
    }
    if (downloadingAllRef.current) return
    setDownloadAllVisible(true)
    requestAnimationFrame(() => {
      downloadAllAlertRef.current?.setVisible(true)
    })
  }, [])

  const handleDownloadAllConfirm = useCallback(() => {
    downloadAllAlertRef.current?.setVisible(false)
    if (downloadingAllRef.current) return
    downloadingAllRef.current = true
    void getListMusics(listState.activeListId)
      .then((list) => {
        // 已完成的跳过：否则 addTask 会对每首已下载的歌弹一次「任务已存在」
        const pending = list.filter((m) => !downloadedIds.has(m.id))
        if (!pending.length) {
          toast('本歌单已全部下载', 'short')
          return
        }
        void batchDownload(pending)
      })
      .catch(() => {
        toast('歌单加载失败，请返回重试', 'short')
      })
      .finally(() => {
        downloadingAllRef.current = false
      })
  }, [downloadedIds])

  const hancelScrollToTop = useCallback(() => {
    listRef.current?.scrollToTop()
  }, [])
  const handleShowArtist = useCallback((info: SelectInfo) => {
    if (info.musicInfo.source !== 'local') {
      void handleShowArtistDetail(commonState.componentIds[commonState.componentIds.length - 1]?.id, info.musicInfo)
    }
  }, [])

  const handleShowAlbum = useCallback((info: SelectInfo) => {
    if (info.musicInfo.source !== 'local') {
      handleShowAlbumDetail(commonState.componentIds[commonState.componentIds.length - 1]?.id, info.musicInfo)
    }
  }, [])

  const showMenu = useCallback(
    (musicInfo: LX.Music.MusicInfo, index: number, position: Position) => {
      listMenuRef.current?.show(
        {
          musicInfo,
          index,
          listId: listState.activeListId,
          single: false,
          selectedList: listRef.current!.getSelectedList(),
        },
        position,
      )
    },
    [],
  )

  const handleAddMusic = useCallback((info: SelectInfo) => {
    if (info.selectedList.length) {
      listMusicMultiAddRef.current?.show({
        selectedList: info.selectedList,
        listId: info.listId,
        isMove: false,
      })
    } else {
      listMusicAddRef.current?.show({
        musicInfo: info.musicInfo,
        listId: info.listId,
        isMove: false,
      })
    }
  }, [])
  const handleMoveMusic = useCallback((info: SelectInfo) => {
    if (info.selectedList.length) {
      listMusicMultiAddRef.current?.show({
        selectedList: info.selectedList,
        listId: info.listId,
        isMove: true,
      })
    } else {
      listMusicAddRef.current?.show({
        musicInfo: info.musicInfo,
        listId: info.listId,
        isMove: true,
      })
    }
  }, [])
  const handleEditMetadata = useCallback((info: SelectInfo) => {
    if (info.musicInfo.source != 'local') return
    selectedInfoRef.current = info
    metadataEditTypeRef.current?.show(info.musicInfo.meta.filePath)
  }, [])
  const handleUpdateMetadata = useCallback<MetadataEditProps['onUpdate']>((info) => {
    if (!selectedInfoRef.current || selectedInfoRef.current.musicInfo.source != 'local') return
    handleUpdateMusicInfo(selectedInfoRef.current.listId, selectedInfoRef.current.musicInfo, info)
  }, [])

  return (
    <View style={styles.container}>
      <View style={{ flex: 1 }}>
        {/* 固定页头：页头（PageTopInset + ActiveList）不再作为列表的 ListHeaderComponent
            塞进滚动内容里。此前「冷启动后第一次点开试听列表 / 我的收藏」会整页上飘、标题被
            顶到刘海后面（返回再进就正常）——页头在可滚动内容里时，首帧布局/原生安全区插图
            落定产生的偏移会把页头一起推上去。独立出来后页头位置只由页面顶部决定，
            与列表滚动彻底解耦。
            注意 withSafeAreaTop：页头独立在列表之外后，拿不到 RN 自动给列表叠加的
            安全区顶部插图（原先进列表内容里时是系统让的位），必须自己补，否则大标题会
            比「推荐」页标题高一个安全区（iPhone 59~62pt）贴住状态栏。 */}
        <View>
          <PageTopInset withSafeAreaTop />
          <ActiveList
            ref={activeListRef}
            onShowSearchBar={handleToggleSearch}
            onScrollToTop={hancelScrollToTop}
            showCover={showCover}
            onToggleView={handleToggleView}
            onBack={onBack}
            onDownloadAll={handleDownloadAllPress}
            onFilter={handleToggleFilter}
            filtering={isSelecting}
            downloadAllEnabled={isOnline && !!settingState.setting['download.enable']}
          />
        </View>
        {/* 筛选态顶条：常规布局流，插在页头下方（不用全屏浮层，否则会压状态栏） */}
        {isSelecting
          ? (
            <FilterTopBar
              isSelectAll={isAllSelected}
              onToggleSelectAll={() => { listRef.current?.selectAll(!isAllSelected) }}
              onDone={hancelExitSelect}
            />
            )
          : null}
        {/* 离线提示细条：断网时固定在页头下方（交互说明-v3 第五节 5） */}
        {isOnline ? null : (
          <View style={styles.offlineBar}>
            <Text style={styles.offlineText} size={11}>
              {'当前离线 · 仅可播放已下载歌曲'}
            </Text>
          </View>
        )}
        {/* 搜索条：页头下方的一行，普通布局流（不覆盖页头、不弹浮层） */}
        {isSearching ? (
          <ListSearchBar onSearch={handleSearchKeyword} onExitSearch={handleExitSearch} />
        ) : null}
        <List
          ref={listRef}
          listId={listId}
          filterKeyword={isSearching ? searchKeyword : ''}
          onShowMenu={showMenu}
          onMuiltSelectMode={hancelMultiSelect}
          onSelectAll={setIsAllSelected}
          onSelectedCountChange={setSelectedCount}
          showCover={showCover}
        />
        {/* 筛选态底条：常规布局流（列表已在 List 内让出 paddingBottom），
            该项放在 <View style={{flex:1}}> 内、List 之后 */}
        {isSelecting
          ? (
            <FilterBottomBar
              selectedCount={selectedCount}
              showDelete={supportDelete}
              onCollect={() => {
                const selected = listRef.current?.getSelectedList() ?? []
                if (!selected.length) return
                listMusicMultiAddRef.current?.show({
                  selectedList: [...selected],
                  listId: listState.activeListId,
                  isMove: false,
                })
              }}
              onDownload={() => {
                const selected = listRef.current?.getSelectedList() ?? []
                if (!selected.length) return
                if (!settingState.setting['download.enable']) {
                  toast('下载功能未开启（设置 → 下载设置里打开）', 'short')
                  return
                }
                void batchDownload([...selected])
                hancelExitSelect()
              }}
              onDelete={() => {
                const selected = listRef.current?.getSelectedList() ?? []
                if (!selected.length) return
                handleRemove(listState.activeListId, selected[0], [...selected], hancelExitSelect)
              }}
            />
            )
          : null}
      </View>
      <ListMusicAdd ref={listMusicAddRef} onAdded={hancelExitSelect} />
      <ListMusicMultiAdd ref={listMusicMultiAddRef} onAdded={hancelExitSelect} />
      <MusicPositionModal
        ref={musicPositionModalRef}
        onUpdatePosition={(info, postion) => {
          handleUpdateMusicPosition(
            postion,
            info.listId,
            info.musicInfo,
            info.selectedList,
            hancelExitSelect,
          )
        }}
      />
      <ListMenu
        ref={listMenuRef}
        onPlay={(info) => {
          handlePlay(info.listId, info.index)
        }}
        onPlayLater={(info) => {
          hancelExitSelect()
          handlePlayLater(info.listId, info.musicInfo, info.selectedList, hancelExitSelect)
        }}
        onRemove={(info) => {
          hancelExitSelect()
          handleRemove(info.listId, info.musicInfo, info.selectedList, hancelExitSelect)
        }}
        onDislikeMusic={(info) => {
          void handleDislikeMusic(info.musicInfo)
        }}
        onDownload={(info) => { downloadMusic(info.musicInfo) }}
        onAdd={handleAddMusic}
        onMove={handleMoveMusic}
        onEditMetadata={handleEditMetadata}
        onChangePosition={(info) => musicPositionModalRef.current?.show(info)}
        onToggleSource={(info) => musicToggleModalRef.current?.show(info)}
        onArtistDetail={handleShowArtist}
        onAlbumDetail={handleShowAlbum}
        onSimilarSongs={(info) => {
          similarSongsModalRef.current?.show(info.musicInfo)
        }}
        onClearCache={(info) => {
          void handleClearMusicCache(info.musicInfo)
        }}
      />
      <MetadataEditModal ref={metadataEditTypeRef} onUpdate={handleUpdateMetadata} />
      <MusicToggleModal ref={musicToggleModalRef} />
      <SimilarSongsModal ref={similarSongsModalRef} />
      {downloadAllVisible ? (
        <ConfirmAlert
          ref={downloadAllAlertRef}
          text="确认要下载歌单内全部歌曲吗"
          cancelText="取消"
          confirmText="下载全部"
          onHide={() => { setDownloadAllVisible(false) }}
          onCancel={() => { setDownloadAllVisible(false) }}
          onConfirm={handleDownloadAllConfirm}
        />
      ) : null}
    </View>
  )
}

const styles = createStyle({
  container: {
    flex: 1,
    flexDirection: 'column',
  },
  offlineBar: {
    height: 26,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: designSpacing.md,
  },
  offlineText: {
    color: '#9B9B9B',
  },
})
