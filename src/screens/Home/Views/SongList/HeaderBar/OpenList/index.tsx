import { useRef, forwardRef, useImperativeHandle, useEffect } from 'react'
import Button from '@/components/common/Button'
import { useTheme } from '@/store/theme/hook'
import Modal, { type ModalType } from './Modal'
import { type ResolvedSonglist } from '@/core/songlistImport'
import { type ListInfoItem, type Source } from '@/store/songlist/state'
import { createStyle } from '@/utils/tools'
import { SvgIcon } from '@/components/common/Icon'
import { designRadius, designSpacing } from '@/theme/DesignTokens'

// export interface OpenListProps {
//   onTagChange: (name: string, id: string) => void
// }

interface OpenListProps {
  onOpenDetail: (item: ListInfoItem) => void
}
export interface OpenListType {
  setInfo: (source: Source) => void
}


export default forwardRef<OpenListType, OpenListProps>(({ onOpenDetail }, ref) => {
  const theme = useTheme()
  const modalRef = useRef<ModalType>(null)
  const songlistInfoRef = useRef<{ source: Source }>({ source: 'kw' })

  useImperativeHandle(ref, () => ({
    setInfo(source) {
      songlistInfoRef.current.source = source
    },
  }))

  useEffect(() => {
    const handleOpenModal = (source: Source) => {
      songlistInfoRef.current.source = source
      modalRef.current?.show(source)
    }
    (global.app_event as any).on('_openSonglistModal', handleOpenModal)
    return () => {
      (global.app_event as any).off('_openSonglistModal', handleOpenModal)
    }
  }, [])

  const handleOpenSonglist = (resolved: ResolvedSonglist) => {
    // 音源由 Modal 里的自动识别给出（原来这里是 songlistInfoRef.current.source，
    // 默认 'kw' 且没有 UI 能改，导致 QQ / 网易的歌单被拿去酷我查 → 列表永远为空）
    onOpenDetail({
      play_count: undefined,
      id: resolved.id,
      author: '',
      name: resolved.name,
      img: undefined,
      desc: undefined,
      source: resolved.source,
      total: resolved.total || undefined,
    })
  }

  // const handleSourceChange: ModalProps['onSourceChange'] = (source) => {
  //   songlistInfoRef.current.source = source
  // }

  return (
    <>
      <Button
        style={{ ...styles.button, backgroundColor: theme['c-button-background'] }}
        onPress={() => modalRef.current?.show(songlistInfoRef.current.source)}
      >
        <SvgIcon name="plus" size={20} color={theme['c-primary']} />
      </Button>
      <Modal ref={modalRef} onOpenId={handleOpenSonglist} />
    </>
  )
})

const styles = createStyle({
  button: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: designSpacing.sm,
    borderRadius: designRadius.pill,
  },
})
