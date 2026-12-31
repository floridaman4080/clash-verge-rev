import { getCurrentWindow } from '@tauri-apps/api/window'

import { openMainWindow } from '@/services/toast-cmds'

interface ProxyToastColors {
  enabledPrimary: string
  enabledSecondary: string
  disabledPrimary: string
  background: string
}

interface ProxyToastPayload {
  generation: number
  enabled: boolean
  status: string
  node: string | null
  durationMs: number
  colors: ProxyToastColors
}

declare global {
  interface Window {
    __PROXY_TOAST_INITIAL__?: ProxyToastPayload
    __showProxyToast?: (payload: ProxyToastPayload) => void
    __updateProxyToastNode?: (generation: number, node: string | null) => void
  }
}

const toastEl = document.getElementById('toast')
const nodeEl = document.getElementById('toast-node')
const statusEl = document.getElementById('toast-status')
const haloStop0 = document.getElementById('halo-stop-0')
const haloStop1 = document.getElementById('halo-stop-1')
const egressStop0 = document.getElementById('egress-stop-0')
const egressStop1 = document.getElementById('egress-stop-1')
const egressStop2 = document.getElementById('egress-stop-2')
const detachedCircle = document.querySelector<SVGCircleElement>(
  '.hub-detached circle',
)

let activeGeneration = 0
let isShown = false
let isHovered = false
let remainingMs = 0
let timerStartedAt = 0
let leaveDurationMs = 190
let morphTimer: number | null = null
let fadeTimer: number | null = null
let hideTimer: number | null = null

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const parseHexRgb = (
  hex: string,
  fallback: [number, number, number],
): [number, number, number] => {
  const clean = hex.trim().replace(/^#/, '')
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return fallback
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ]
}

const mixRgb = (
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
]

const rgbTuple = (rgb: [number, number, number]) =>
  `${rgb[0]}, ${rgb[1]}, ${rgb[2]}`

const rgbHex = (rgb: [number, number, number]) =>
  `#${rgb.map((v) => clamp(v, 0, 255).toString(16).padStart(2, '0')).join('')}`

const applyColors = (colors: ProxyToastColors) => {
  if (!toastEl) return
  const onPrimary = parseHexRgb(colors.enabledPrimary, [255, 85, 0])
  const onSecondary = parseHexRgb(colors.enabledSecondary, [24, 96, 184])
  const offPrimary = parseHexRgb(colors.disabledPrimary, [255, 255, 255])
  const bgBase = parseHexRgb(colors.background, [5, 6, 8])

  const primaryDeep = mixRgb(onPrimary, [0, 0, 0], 0.22)
  const primaryHot = mixRgb(onPrimary, [255, 224, 150], 0.32)
  const primarySoft = mixRgb(onPrimary, [255, 255, 255], 0.5)
  const secondaryBright = mixRgb(onSecondary, [255, 255, 255], 0.36)

  const onPrimaryHex = rgbHex(onPrimary)
  const primaryHotHex = rgbHex(mixRgb(onPrimary, [255, 255, 255], 0.16))
  const secondaryBrightHex = rgbHex(secondaryBright)
  const bgHex = rgbHex(bgBase)

  toastEl.style.setProperty('--bg-base', bgHex)
  toastEl.style.setProperty('--on-primary', onPrimaryHex)
  toastEl.style.setProperty('--on-primary-rgb', rgbTuple(onPrimary))
  toastEl.style.setProperty('--on-primary-deep-rgb', rgbTuple(primaryDeep))
  toastEl.style.setProperty('--on-primary-hot-rgb', rgbTuple(primaryHot))
  toastEl.style.setProperty('--on-primary-soft-rgb', rgbTuple(primarySoft))
  toastEl.style.setProperty('--on-secondary', rgbHex(onSecondary))
  toastEl.style.setProperty('--on-secondary-rgb', rgbTuple(onSecondary))
  toastEl.style.setProperty(
    '--on-secondary-bright-rgb',
    rgbTuple(secondaryBright),
  )
  toastEl.style.setProperty('--off-primary-rgb', rgbTuple(offPrimary))

  haloStop0?.setAttribute('stop-color', primaryHotHex)
  haloStop1?.setAttribute('stop-color', primaryHotHex)
  egressStop0?.setAttribute('stop-color', primaryHotHex)
  egressStop1?.setAttribute('stop-color', secondaryBrightHex)
  egressStop2?.setAttribute('stop-color', secondaryBrightHex)
  detachedCircle?.setAttribute('fill', bgHex)
}

const applyTimings = (durationMs: number) => {
  if (!toastEl) return { morphDelayMs: 90 }
  const safeDuration = clamp(durationMs, 600, 10000)
  const enterMs = clamp(Math.round(safeDuration * 0.11), 130, 300)
  const morphDelayMs = clamp(Math.round(safeDuration * 0.055), 55, 160)
  const morphMs = clamp(Math.round(safeDuration * 0.36), 240, 1400)
  const morphFastMs = Math.round(morphMs * 0.72)
  const morphStaggerMs = Math.round(morphMs * 0.14)
  const curveMs = Math.round(morphMs * 0.86)
  leaveDurationMs = clamp(Math.round(safeDuration * 0.09), 130, 260)

  toastEl.style.setProperty('--enter-ms', `${enterMs}ms`)
  toastEl.style.setProperty('--leave-ms', `${leaveDurationMs}ms`)
  toastEl.style.setProperty('--morph-ms', `${morphMs}ms`)
  toastEl.style.setProperty('--morph-fast-ms', `${morphFastMs}ms`)
  toastEl.style.setProperty('--morph-stagger-ms', `${morphStaggerMs}ms`)
  toastEl.style.setProperty('--curve-ms', `${curveMs}ms`)

  return { morphDelayMs }
}

const clearTimers = () => {
  if (morphTimer !== null) {
    window.clearTimeout(morphTimer)
    morphTimer = null
  }
  if (fadeTimer !== null) {
    window.clearTimeout(fadeTimer)
    fadeTimer = null
  }
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer)
    hideTimer = null
  }
}

const applyNode = (node: string | null) => {
  if (!nodeEl) return
  const nodeName = node?.trim()
  if (nodeName) {
    nodeEl.textContent = nodeName
    nodeEl.hidden = false
  } else {
    nodeEl.textContent = ''
    nodeEl.hidden = true
  }
}

const dismissWithAnimation = (fast = false) => {
  clearTimers()
  isShown = false
  isHovered = false
  if (toastEl) {
    toastEl.classList.remove('entering', 'bumping', 'visible')
    toastEl.classList.add('leaving')
  }
  const delay = fast ? 120 : leaveDurationMs + 10
  hideTimer = window.setTimeout(() => {
    if (toastEl) {
      toastEl.classList.remove('leaving')
    }
    void getCurrentWindow()
      .hide()
      .catch(() => {})
  }, delay)
}

const scheduleAutoDismiss = (delayMs: number) => {
  if (fadeTimer !== null) {
    window.clearTimeout(fadeTimer)
    fadeTimer = null
  }
  remainingMs = Math.max(0, delayMs)
  timerStartedAt = performance.now()
  fadeTimer = window.setTimeout(() => {
    dismissWithAnimation(false)
  }, remainingMs)
}

const renderToast = (payload: ProxyToastPayload) => {
  if (!toastEl || !statusEl) return

  const wasVisible = isShown
  activeGeneration = payload.generation
  isShown = true
  clearTimers()

  applyColors(payload.colors)
  const { morphDelayMs } = applyTimings(payload.durationMs)
  statusEl.textContent = payload.status
  applyNode(payload.node)

  const targetPhase = payload.enabled ? 'on' : 'off'
  const startPhase = payload.enabled ? 'off' : 'on'

  toastEl.classList.remove('leaving', 'entering', 'bumping', 'visible')

  if (!wasVisible) {
    toastEl.classList.add('instant')
    toastEl.dataset.phase = startPhase
    void toastEl.offsetWidth
    toastEl.classList.remove('instant')
    toastEl.classList.add('visible', 'entering')

    morphTimer = window.setTimeout(() => {
      morphTimer = null
      toastEl.dataset.phase = targetPhase
    }, morphDelayMs)
  } else {
    void toastEl.offsetWidth
    toastEl.classList.add('visible', 'bumping')
    if (toastEl.dataset.phase === targetPhase) {
      toastEl.classList.add('instant')
      toastEl.dataset.phase = startPhase
      void toastEl.offsetWidth
      toastEl.classList.remove('instant')
      morphTimer = window.setTimeout(() => {
        morphTimer = null
        toastEl.dataset.phase = targetPhase
      }, 32)
    } else {
      toastEl.dataset.phase = targetPhase
    }
  }

  if (isHovered) {
    remainingMs = payload.durationMs
  } else {
    scheduleAutoDismiss(payload.durationMs)
  }
}

const updateNode = (generation: number, node: string | null) => {
  if (generation !== activeGeneration) return
  applyNode(node)
}

toastEl?.addEventListener('mouseenter', () => {
  if (!isShown) return
  isHovered = true
  if (fadeTimer !== null) {
    const elapsed = performance.now() - timerStartedAt
    remainingMs = Math.max(300, remainingMs - elapsed)
    window.clearTimeout(fadeTimer)
    fadeTimer = null
  }
})

toastEl?.addEventListener('mouseleave', () => {
  isHovered = false
  if (!isShown) return
  scheduleAutoDismiss(remainingMs > 0 ? remainingMs : 600)
})

toastEl?.addEventListener('click', () => {
  if (!isShown) return
  void openMainWindow().catch(() => {})
  dismissWithAnimation(true)
})

window.__showProxyToast = renderToast
window.__updateProxyToastNode = updateNode

if (window.__PROXY_TOAST_INITIAL__) {
  renderToast(window.__PROXY_TOAST_INITIAL__)
}
