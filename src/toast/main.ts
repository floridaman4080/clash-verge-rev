import { getCurrentWindow } from '@tauri-apps/api/window'

interface ProxyToastPayload {
  generation: number
  enabled: boolean
  status: string
  node: string | null
  durationMs: number
}

declare global {
  interface Window {
    __PROXY_TOAST_INITIAL__?: ProxyToastPayload
    __showProxyToast?: (payload: ProxyToastPayload) => void
    __updateProxyToastNode?: (generation: number, node: string | null) => void
  }
}

const LEAVE_DURATION_MS = 180

const toastEl = document.getElementById('toast')
const nodeEl = document.getElementById('toast-node')
const statusEl = document.getElementById('toast-status')

let activeGeneration = 0
let isShown = false
let isHovered = false
let remainingMs = 0
let timerStartedAt = 0
let fadeTimer: number | null = null
let hideTimer: number | null = null

const clearTimers = () => {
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
  if (toastEl) {
    toastEl.classList.remove('entering', 'bumping', 'visible')
    toastEl.classList.add('leaving')
  }
  const delay = fast ? 120 : LEAVE_DURATION_MS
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
  clearTimers()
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

  toastEl.dataset.enabled = String(payload.enabled)
  statusEl.textContent = payload.status
  applyNode(payload.node)

  toastEl.classList.remove('leaving', 'entering', 'bumping', 'visible')
  void toastEl.offsetWidth
  toastEl.classList.add('visible', wasVisible ? 'bumping' : 'entering')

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
  dismissWithAnimation(true)
})

window.__showProxyToast = renderToast
window.__updateProxyToastNode = updateNode

if (window.__PROXY_TOAST_INITIAL__) {
  renderToast(window.__PROXY_TOAST_INITIAL__)
}
