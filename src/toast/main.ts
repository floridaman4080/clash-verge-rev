import { getCurrentWindow } from '@tauri-apps/api/window'

interface ProxyToastPayload {
  generation: number
  enabled: boolean
  title: string
  badge: string
  nodeLabel: string
  node: string | null
  theme: 'dark' | 'light'
  durationMs: number
}

declare global {
  interface Window {
    __PROXY_TOAST_INITIAL__?: ProxyToastPayload
    __showProxyToast?: (payload: ProxyToastPayload) => void
    __updateProxyToastNode?: (generation: number, node: string | null) => void
  }
}

const LEAVE_DURATION_MS = 175

const toastEl = document.getElementById('toast')
const titleEl = document.getElementById('toast-title')
const badgeEl = document.getElementById('toast-badge')
const nodeRowEl = document.getElementById('toast-node-row')
const nodeLabelEl = document.getElementById('toast-node-label')
const nodeEl = document.getElementById('toast-node')
const progressEl = document.getElementById('toast-progress')

let activeGeneration = 0
let activeNodeLabel = ''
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

const applyNode = (nodeLabel: string, node: string | null) => {
  if (!nodeRowEl || !nodeLabelEl || !nodeEl) return
  const nodeName = node?.trim()
  if (nodeName) {
    nodeLabelEl.textContent = nodeLabel
    nodeEl.textContent = nodeName
    nodeRowEl.hidden = false
  } else {
    nodeLabelEl.textContent = ''
    nodeEl.textContent = ''
    nodeRowEl.hidden = true
  }
}

const dismissWithAnimation = (fast = false) => {
  clearTimers()
  isShown = false
  if (toastEl) {
    toastEl.classList.remove('entering', 'bumping', 'visible', 'paused')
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
  if (!toastEl || !titleEl || !badgeEl || !progressEl) return

  const wasVisible = isShown
  activeGeneration = payload.generation
  activeNodeLabel = payload.nodeLabel
  isShown = true
  clearTimers()

  toastEl.dataset.theme = payload.theme
  toastEl.dataset.enabled = String(payload.enabled)
  titleEl.textContent = payload.title
  badgeEl.textContent = payload.badge
  applyNode(payload.nodeLabel, payload.node)

  progressEl.style.animation = 'none'
  void progressEl.offsetWidth
  progressEl.style.animation = `shrink ${payload.durationMs}ms linear forwards`

  toastEl.classList.remove('leaving', 'entering', 'bumping', 'visible')
  void toastEl.offsetWidth
  toastEl.classList.add('visible', wasVisible ? 'bumping' : 'entering')

  if (isHovered) {
    toastEl.classList.add('paused')
    remainingMs = payload.durationMs
  } else {
    toastEl.classList.remove('paused')
    scheduleAutoDismiss(payload.durationMs)
  }
}

const updateNode = (generation: number, node: string | null) => {
  if (generation !== activeGeneration) return
  applyNode(activeNodeLabel, node)
}

toastEl?.addEventListener('mouseenter', () => {
  if (!isShown || !toastEl) return
  isHovered = true
  toastEl.classList.add('paused')
  if (fadeTimer !== null) {
    const elapsed = performance.now() - timerStartedAt
    remainingMs = Math.max(300, remainingMs - elapsed)
    window.clearTimeout(fadeTimer)
    fadeTimer = null
  }
})

toastEl?.addEventListener('mouseleave', () => {
  isHovered = false
  if (!isShown || !toastEl) return
  toastEl.classList.remove('paused')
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
