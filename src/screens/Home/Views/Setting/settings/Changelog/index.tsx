import { memo, useEffect, useMemo, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { designSpacing } from '@/theme/DesignTokens'
import { getVersionInfo } from '@/utils/nativeModules/utils'
import {
  CHANGELOG,
  type ChangelogEntry,
  type ChangelogSectionType,
} from '@/config/changelog'

import Section from '../../components/Section'

/** 单组超过该条数时折叠，避免当前版本把一屏撑满 */
const COLLAPSE_THRESHOLD = 3

/**
 * 分组语义色。
 * 「新增」跟随主题主色（本项目的主题色就是品牌色）；
 * 「优化 / 修复 / 其他」使用固定色，否则在红 / 橙 / 紫 / 蓝等主题下
 * 三种状态会与主题色互相撞色，阅读时无法区分。
 */
const useSectionColors = () => {
  const theme = useTheme()
  return useMemo(() => ({
    new: theme['c-primary'],
    opt: '#4A9BD5',
    fix: '#E0913C',
    other: theme['c-font-label'],
  }), [theme])
}

const getSectionLabel = (type: ChangelogSectionType, t: ReturnType<typeof useI18n>) => {
  switch (type) {
    case 'new': return t('changelog_section_new')
    case 'opt': return t('changelog_section_opt')
    case 'fix': return t('changelog_section_fix')
    default: return t('changelog_section_other')
  }
}

const ChangelogSectionBlock = memo(({ type, items, color, t }: {
  type: ChangelogSectionType
  items: string[]
  color: string
  t: ReturnType<typeof useI18n>
}) => {
  const theme = useTheme()
  // 折叠状态按「分组」独立维护，不跨版本共享
  const [expanded, setExpanded] = useState(false)
  const collapsible = items.length > COLLAPSE_THRESHOLD
  const visibleItems = collapsible && !expanded ? items.slice(0, COLLAPSE_THRESHOLD) : items

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <View style={{ ...styles.dot, backgroundColor: color }} />
        <Text size={12} style={{ ...styles.sectionTitle, color: theme['c-font'] }}>
          {getSectionLabel(type, t)}
        </Text>
      </View>
      <View>
        {visibleItems.map((item, i) => (
          <View key={i} style={styles.itemRow}>
            <View style={{ ...styles.itemDot, backgroundColor: theme['c-font-label'] }} />
            <Text size={13} style={{ ...styles.itemText, color: theme['c-font'] }}>
              {item}
            </Text>
          </View>
        ))}
      </View>
      {collapsible ? (
        <TouchableOpacity
          style={styles.moreButton}
          onPress={() => { setExpanded(prev => !prev) }}
          activeOpacity={0.6}
        >
          <Text size={12} style={{ ...styles.moreText, color: theme['c-primary'] }}>
            {expanded
              ? t('changelog_collapse')
              : t('changelog_expand', { n: items.length })}
          </Text>
          <Icon
            name="chevron-right"
            size={11}
            color={theme['c-primary']}
            style={expanded ? styles.chevronUp : styles.chevronDown}
          />
        </TouchableOpacity>
      ) : null}
    </View>
  )
})
ChangelogSectionBlock.displayName = 'ChangelogSectionBlock'

const EntryCard = memo(({ entry, isCurrent, colors, t }: {
  entry: ChangelogEntry
  isCurrent: boolean
  colors: ReturnType<typeof useSectionColors>
  t: ReturnType<typeof useI18n>
}) => {
  const theme = useTheme()

  return (
    <View style={{
      ...styles.card,
      backgroundColor: theme['c-content-background'],
      borderColor: theme['c-border-background'],
    }}>
      <View style={styles.cardHeader}>
        <View style={styles.cardTitleRow}>
          <Text size={15} style={{ ...styles.date, color: theme['c-font'] }} numberOfLines={1}>
            {entry.date}
          </Text>
          <Text size={11} style={{ ...styles.version, color: theme['c-font-label'] }} numberOfLines={1}>
            {entry.version}
          </Text>
        </View>
        {isCurrent ? (
          <View style={{ ...styles.pill, backgroundColor: theme['c-primary-background'] }}>
            <Text size={10} style={{ ...styles.pillText, color: theme['c-primary-font'] }}>
              {t('changelog_current')}
            </Text>
          </View>
        ) : null}
      </View>
      {entry.sections.map((section, i) => (
        <ChangelogSectionBlock
          key={i}
          type={section.type}
          items={section.items}
          color={colors[section.type] ?? colors.other}
          t={t}
        />
      ))}
    </View>
  )
})
EntryCard.displayName = 'ChangelogEntryCard'

export default memo(() => {
  const theme = useTheme()
  const t = useI18n()
  const colors = useSectionColors()
  const [version, setVersion] = useState(() => {
    try {
      return process.versions?.app ?? ''
    } catch {
      return ''
    }
  })

  useEffect(() => {
    void getVersionInfo().then((v) => {
      if (v) setVersion(v)
    })
  }, [])

  // 「当前版本」用 index === 0 判定：本地调试包版本是 1.8.2，
  // CI 包是 202611050436 这类时间戳，字符串比较在两种包上结果不同。
  const entries = useMemo(() => CHANGELOG, [])

  return (
    <Section>
      {entries.length
        ? (
          <>
            <Text size={12} style={{ ...styles.hint, color: theme['c-font-label'] }}>
              {t('changelog_ordered_hint')}{version ? ` · ${t('changelog_current')} ${version}` : ''}
            </Text>
            {entries.map((entry, index) => (
              <EntryCard
                key={entry.version}
                entry={entry}
                isCurrent={index === 0}
                colors={colors}
                t={t}
              />
            ))}
          </>
          )
        : (
          <View style={styles.empty}>
            <View style={{ ...styles.emptyIcon, backgroundColor: theme['c-primary-background'] }}>
              <Icon name="leaderboard" size={30} color={theme['c-font-label']} />
            </View>
            <Text size={14} style={{ ...styles.emptyTitle, color: theme['c-font-label'] }}>
              {t('changelog_empty')}
            </Text>
            <Text size={12} style={{ ...styles.emptyDesc, color: theme['c-font-label'] }}>
              {t('changelog_empty_desc')}
            </Text>
          </View>
          )}
    </Section>
  )
})

const styles = createStyle({
  hint: {
    marginBottom: designSpacing.sm,
    lineHeight: 18,
  },
  card: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingTop: 13,
    paddingBottom: 14,
    marginBottom: 11,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexShrink: 1,
    gap: 7,
  },
  date: {
    fontWeight: '600',
  },
  version: {
    flexShrink: 1,
  },
  pill: {
    flexShrink: 0,
    marginLeft: 'auto',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  pillText: {
    fontWeight: '600',
  },
  section: {
    marginTop: 11,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  sectionTitle: {
    fontWeight: '600',
  },
  itemRow: {
    flexDirection: 'row',
    paddingLeft: 10,
    marginTop: 6,
  },
  itemDot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    marginTop: 9,
    marginRight: 6,
    opacity: 0.75,
  },
  itemText: {
    flexShrink: 1,
    lineHeight: 22,
  },
  moreButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 7,
  },
  moreText: {
    fontWeight: '500',
  },
  chevronDown: {
    transform: [{ rotate: '90deg' }],
  },
  chevronUp: {
    transform: [{ rotate: '-90deg' }],
  },
  empty: {
    alignItems: 'center',
    paddingTop: 80,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    marginTop: 12,
  },
  emptyDesc: {
    marginTop: 6,
    textAlign: 'center',
    lineHeight: 18,
  },
})
