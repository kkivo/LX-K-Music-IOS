import { useRef, useImperativeHandle, forwardRef, useState } from 'react'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import Text from '@/components/common/Text'
import { View } from 'react-native'
import Input, { type InputType } from '@/components/common/Input'
import { createStyle, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
// import SourceSelector, { type SourceSelectorProps, type SourceSelectorType } from '../SourceSelector'
import { type Source } from '@/store/songlist/state'
import { resolveSonglistInput, type ResolvedSonglist } from '@/core/songlistImport'

interface IdInputType {
  setText: (text: string) => void
  getText: () => string
  focus: () => void
}
const IdInput = forwardRef<IdInputType, {}>((props, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const [text, setText] = useState('')
  const inputRef = useRef<InputType>(null)

  useImperativeHandle(ref, () => ({
    getText() {
      return text.trim()
    },
    setText(text) {
      setText(text)
    },
    focus() {
      inputRef.current?.focus()
    },
  }))

  return (
    <Input
      ref={inputRef}
      placeholder={t('songlist_open_input_placeholder')}
      value={text}
      onChangeText={setText}
      style={{ ...styles.input, backgroundColor: theme['c-primary-input-background'] }}
    />
  )
})

export interface ModalProps {
  onOpenId: (resolved: ResolvedSonglist) => void
  // onSourceChange: SourceSelectorProps['onSourceChange']
}
export interface ModalType {
  show: (source: Source) => void
}

export default forwardRef<ModalType, ModalProps>(({ onOpenId }, ref) => {
  const alertRef = useRef<ConfirmAlertType>(null)
  const inputRef = useRef<IdInputType>(null)
  const [visible, setVisible] = useState(false)
  const [alertKey, setAlertKey] = useState(0)
  // 识别链接 + 试探第一页歌曲是个网络往返，期间禁用确认按钮，避免连点重复解析
  const [resolving, setResolving] = useState(false)
  const theme = useTheme()
  const t = useI18n()

  const handleShow = (_source: Source) => {
    setAlertKey(k => k + 1)
    requestAnimationFrame(() => {
      alertRef.current?.setVisible(true)
      setTimeout(() => {
        inputRef.current?.focus()
      }, 300)
    })
  }

  useImperativeHandle(ref, () => ({
    show(source) {
      if (!visible) setVisible(true)
      requestAnimationFrame(() => {
        handleShow(source)
      })
    },
  }))

  const handleConfirm = async() => {
    if (resolving) return
    let input = inputRef.current?.getText() ?? ''
    if (!input.length) return
    if (input.length > 500) input = input.substring(0, 500)

    setResolving(true)
    const resolved = await resolveSonglistInput(input)
    setResolving(false)
    if (!resolved) {
      // 音源选择器已移除，靠链接域名与首屏探测识别；识别不出来时留在弹窗里让用户重试
      toast(t('songlist_open_unrecognized'), 'long')
      return
    }
    alertRef.current?.setVisible(false)
    onOpenId(resolved)
  }

  return visible ? (
    <ConfirmAlert
      key={alertKey}
      ref={alertRef}
      onConfirm={handleConfirm}
      disabledConfirm={resolving}
      confirmText={resolving ? t('songlist_open_resolving') : undefined}
    >
      <View style={styles.content}>
        <View style={styles.col}>
          {/* <SourceSelector style={{ ...styles.selector, backgroundColor: theme['c-primary-input-background'] }} ref={sourceSelectorRef} onSourceChange={onSourceChange} /> */}
          <IdInput ref={inputRef} />
        </View>
        <Text style={styles.inputTipText} size={13} color={theme['c-600']}>
          {t('songlist_open_input_tip')}
        </Text>
      </View>
    </ConfirmAlert>
  ) : null
})

const styles = createStyle({
  content: {
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'column',
  },
  col: {
    flexDirection: 'row',
    height: 38,
  },
  // selector: {
  //   borderTopLeftRadius: 4,
  //   borderBottomLeftRadius: 4,
  // },
  input: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 290,
    // borderRadius: 4,
    // borderTopRightRadius: 4,
    // borderBottomRightRadius: 4,
    // paddingTop: 2,
    // paddingBottom: 2,
    height: '100%',
  },
  inputTipText: {
    marginTop: 15,
    // lineHeight: 18,
  },
})
