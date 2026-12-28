import {
  Box,
  Button,
  Chip,
  List,
  ListItem,
  ListItemText,
  Slider,
  Stack,
  styled,
  TextField,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog, DialogRef } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import { previewProxyToast } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { useSettingDialog } from '../settings-search-context'

interface ProxyToastDraft {
  duration_ms: number
  margin_right: number
  margin_bottom: number
  enabled_primary_color: string
  enabled_secondary_color: string
  disabled_primary_color: string
  background_color: string
}

const DEFAULT_TOAST_SETTING: ProxyToastDraft = {
  duration_ms: 2200,
  margin_right: 12,
  margin_bottom: 14,
  enabled_primary_color: '#ff5500',
  enabled_secondary_color: '#1860b8',
  disabled_primary_color: '#ffffff',
  background_color: '#050608',
}

const COLOR_PRESETS = [
  {
    key: 'settings.components.verge.proxyToast.presets.flameCobalt',
    enabled_primary_color: '#ff5500',
    enabled_secondary_color: '#1860b8',
    disabled_primary_color: '#ffffff',
    background_color: '#050608',
  },
  {
    key: 'settings.components.verge.proxyToast.presets.emeraldCyan',
    enabled_primary_color: '#10b981',
    enabled_secondary_color: '#0e7490',
    disabled_primary_color: '#ffffff',
    background_color: '#050809',
  },
  {
    key: 'settings.components.verge.proxyToast.presets.violetRose',
    enabled_primary_color: '#ec4899',
    enabled_secondary_color: '#6d28d9',
    disabled_primary_color: '#ffffff',
    background_color: '#07050a',
  },
  {
    key: 'settings.components.verge.proxyToast.presets.amberIndigo',
    enabled_primary_color: '#f59e0b',
    enabled_secondary_color: '#3730a3',
    disabled_primary_color: '#ffffff',
    background_color: '#060609',
  },
] as const

const normalizeHex = (value: string, fallback: string) => {
  const trimmed = value.trim()
  const raw = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw
      .split('')
      .map((c) => c + c)
      .join('')
      .toLowerCase()}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return `#${raw.toLowerCase()}`
  }
  return fallback
}

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const buildDraft = (
  source?: Partial<Record<keyof ProxyToastDraft, number | string | null>>,
): ProxyToastDraft => ({
  duration_ms: clampNumber(
    Number(source?.duration_ms ?? DEFAULT_TOAST_SETTING.duration_ms),
    600,
    10000,
  ),
  margin_right: clampNumber(
    Number(source?.margin_right ?? DEFAULT_TOAST_SETTING.margin_right),
    0,
    1200,
  ),
  margin_bottom: clampNumber(
    Number(source?.margin_bottom ?? DEFAULT_TOAST_SETTING.margin_bottom),
    0,
    1200,
  ),
  enabled_primary_color:
    typeof source?.enabled_primary_color === 'string' &&
    source.enabled_primary_color.trim()
      ? source.enabled_primary_color
      : DEFAULT_TOAST_SETTING.enabled_primary_color,
  enabled_secondary_color:
    typeof source?.enabled_secondary_color === 'string' &&
    source.enabled_secondary_color.trim()
      ? source.enabled_secondary_color
      : DEFAULT_TOAST_SETTING.enabled_secondary_color,
  disabled_primary_color:
    typeof source?.disabled_primary_color === 'string' &&
    source.disabled_primary_color.trim()
      ? source.disabled_primary_color
      : DEFAULT_TOAST_SETTING.disabled_primary_color,
  background_color:
    typeof source?.background_color === 'string' &&
    source.background_color.trim()
      ? source.background_color
      : DEFAULT_TOAST_SETTING.background_color,
})

const sanitizeForSave = (draft: ProxyToastDraft): ProxyToastDraft => ({
  duration_ms: clampNumber(Math.round(draft.duration_ms), 600, 10000),
  margin_right: clampNumber(Math.round(draft.margin_right), 0, 1200),
  margin_bottom: clampNumber(Math.round(draft.margin_bottom), 0, 1200),
  enabled_primary_color: normalizeHex(
    draft.enabled_primary_color,
    DEFAULT_TOAST_SETTING.enabled_primary_color,
  ),
  enabled_secondary_color: normalizeHex(
    draft.enabled_secondary_color,
    DEFAULT_TOAST_SETTING.enabled_secondary_color,
  ),
  disabled_primary_color: normalizeHex(
    draft.disabled_primary_color,
    DEFAULT_TOAST_SETTING.disabled_primary_color,
  ),
  background_color: normalizeHex(
    draft.background_color,
    DEFAULT_TOAST_SETTING.background_color,
  ),
})

type ColorFieldKey =
  | 'enabled_primary_color'
  | 'enabled_secondary_color'
  | 'disabled_primary_color'
  | 'background_color'

const COLOR_FIELDS: ReadonlyArray<{
  key: ColorFieldKey
  labelKey:
    | 'settings.components.verge.proxyToast.fields.enabledPrimaryColor'
    | 'settings.components.verge.proxyToast.fields.enabledSecondaryColor'
    | 'settings.components.verge.proxyToast.fields.disabledPrimaryColor'
    | 'settings.components.verge.proxyToast.fields.backgroundColor'
}> = [
  {
    key: 'enabled_primary_color',
    labelKey: 'settings.components.verge.proxyToast.fields.enabledPrimaryColor',
  },
  {
    key: 'enabled_secondary_color',
    labelKey:
      'settings.components.verge.proxyToast.fields.enabledSecondaryColor',
  },
  {
    key: 'disabled_primary_color',
    labelKey:
      'settings.components.verge.proxyToast.fields.disabledPrimaryColor',
  },
  {
    key: 'background_color',
    labelKey: 'settings.components.verge.proxyToast.fields.backgroundColor',
  },
]

export function ProxyToastViewer(props: { ref?: React.Ref<DialogRef> }) {
  const { ref } = props
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()

  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<ProxyToastDraft>(() =>
    buildDraft(verge?.proxy_toast_setting ?? undefined),
  )

  useSettingDialog(ref, 'proxy-toast-viewer', open, () => ({
    open: () => {
      setDraft(buildDraft(verge?.proxy_toast_setting ?? undefined))
      setOpen(true)
    },
    close: () => setOpen(false),
  }))

  const morphMs = clampNumber(Math.round(draft.duration_ms * 0.36), 240, 1400)

  const onSave = useLockFn(async () => {
    try {
      await patchVerge({ proxy_toast_setting: sanitizeForSave(draft) })
      setOpen(false)
    } catch (err) {
      showNotice.error(err)
    }
  })

  const onPreview = async (enabled: boolean) => {
    try {
      await previewProxyToast(enabled, sanitizeForSave(draft))
    } catch (err) {
      showNotice.error(err)
    }
  }

  return (
    <BaseDialog
      open={open}
      title={t('settings.components.verge.proxyToast.title')}
      okBtn={t('shared.actions.save')}
      cancelBtn={t('shared.actions.cancel')}
      contentSx={{ width: 440, maxHeight: 560, overflow: 'auto', pb: 1 }}
      onClose={() => setOpen(false)}
      onCancel={() => setOpen(false)}
      onOk={onSave}
    >
      <span data-settings-dialog="proxy-toast-viewer" />
      <List sx={{ pt: 0 }}>
        <Item
          sx={{ flexDirection: 'column', alignItems: 'stretch', gap: 0.5 }}
          data-setting-target="settings.components.verge.proxyToast.fields.duration"
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <ListItemText
              primary={t(
                'settings.components.verge.proxyToast.fields.duration',
              )}
              secondary={t(
                'settings.components.verge.proxyToast.fields.durationHint',
                { ms: morphMs },
              )}
            />
            <Typography
              variant="body2"
              sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
            >
              {(draft.duration_ms / 1000).toFixed(1)}s ({draft.duration_ms}ms)
            </Typography>
          </Box>
          <Slider
            size="small"
            min={600}
            max={10000}
            step={100}
            value={draft.duration_ms}
            onChange={(_, value) => {
              if (typeof value === 'number') {
                setDraft((prev) => ({ ...prev, duration_ms: value }))
              }
            }}
          />
        </Item>

        <Item data-setting-target="settings.components.verge.proxyToast.fields.marginRight">
          <ListItemText
            primary={t(
              'settings.components.verge.proxyToast.fields.marginRight',
            )}
          />
          <TextField
            size="small"
            type="number"
            slotProps={{ htmlInput: { min: 0, max: 1200, step: 2 } }}
            sx={{ width: 120 }}
            value={draft.margin_right}
            onChange={(e) => {
              const num = Number(e.target.value)
              setDraft((prev) => ({
                ...prev,
                margin_right: Number.isFinite(num) ? num : 0,
              }))
            }}
          />
        </Item>

        <Item data-setting-target="settings.components.verge.proxyToast.fields.marginBottom">
          <ListItemText
            primary={t(
              'settings.components.verge.proxyToast.fields.marginBottom',
            )}
          />
          <TextField
            size="small"
            type="number"
            slotProps={{ htmlInput: { min: 0, max: 1200, step: 2 } }}
            sx={{ width: 120 }}
            value={draft.margin_bottom}
            onChange={(e) => {
              const num = Number(e.target.value)
              setDraft((prev) => ({
                ...prev,
                margin_bottom: Number.isFinite(num) ? num : 0,
              }))
            }}
          />
        </Item>

        <Item
          sx={{ flexDirection: 'column', alignItems: 'stretch', gap: 1, pt: 1 }}
          data-setting-target="settings.components.verge.proxyToast.fields.presets"
        >
          <ListItemText
            primary={t('settings.components.verge.proxyToast.fields.presets')}
            sx={{ my: 0 }}
          />
          <Stack
            direction="row"
            spacing={0.75}
            useFlexGap
            sx={{ flexWrap: 'wrap' }}
          >
            {COLOR_PRESETS.map((preset) => (
              <Chip
                key={preset.key}
                size="small"
                variant="outlined"
                label={t(preset.key)}
                icon={
                  <Box
                    sx={{
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      ml: 0.75,
                      background: `linear-gradient(135deg, ${preset.enabled_primary_color} 0%, ${preset.enabled_secondary_color} 100%)`,
                    }}
                  />
                }
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    enabled_primary_color: preset.enabled_primary_color,
                    enabled_secondary_color: preset.enabled_secondary_color,
                    disabled_primary_color: preset.disabled_primary_color,
                    background_color: preset.background_color,
                  }))
                }
              />
            ))}
          </Stack>
        </Item>

        {COLOR_FIELDS.map(({ key, labelKey }) => {
          const validColor = normalizeHex(
            draft[key],
            DEFAULT_TOAST_SETTING[key],
          )
          return (
            <Item key={key} data-setting-target={labelKey}>
              <ListItemText primary={t(labelKey)} />
              <ColorSwatch
                type="color"
                value={validColor}
                onChange={(e) => {
                  const next = e.target.value
                  setDraft((prev) => ({ ...prev, [key]: next }))
                }}
              />
              <TextField
                size="small"
                autoComplete="off"
                sx={{ width: 120 }}
                value={draft[key]}
                placeholder={DEFAULT_TOAST_SETTING[key]}
                onChange={(e) => {
                  const next = e.target.value
                  setDraft((prev) => ({ ...prev, [key]: next }))
                }}
                onKeyDown={(e) => e.key === 'Enter' && onSave()}
              />
            </Item>
          )
        })}

        <Item sx={{ pt: 1.5, justifyContent: 'space-between', gap: 1 }}>
          <Stack direction="row" spacing={1}>
            <Button
              size="small"
              variant="outlined"
              onClick={() => void onPreview(true)}
            >
              {t('settings.components.verge.proxyToast.actions.previewEnable')}
            </Button>
            <Button
              size="small"
              variant="outlined"
              onClick={() => void onPreview(false)}
            >
              {t('settings.components.verge.proxyToast.actions.previewDisable')}
            </Button>
          </Stack>
          <Button
            size="small"
            color="inherit"
            onClick={() => setDraft({ ...DEFAULT_TOAST_SETTING })}
          >
            {t('settings.components.verge.proxyToast.actions.resetDefault')}
          </Button>
        </Item>
      </List>
    </BaseDialog>
  )
}

const Item = styled(ListItem)(() => ({
  padding: '5px 2px',
}))

const ColorSwatch = styled('input')(() => ({
  width: 28,
  height: 28,
  padding: 0,
  marginRight: 8,
  border: '1px solid rgba(128, 128, 128, 0.35)',
  borderRadius: '50%',
  background: 'transparent',
  cursor: 'pointer',
  overflow: 'hidden',
  '&::-webkit-color-swatch-wrapper': {
    padding: 0,
  },
  '&::-webkit-color-swatch': {
    border: 'none',
    borderRadius: '50%',
  },
}))
