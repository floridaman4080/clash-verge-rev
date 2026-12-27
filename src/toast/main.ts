import { getCurrentWindow } from '@tauri-apps/api/window'

interface ProxyToastPayload {
  generation: number
  enabled: boolean
  title: string
  nodeLabel: string
  node: string | null
  theme: 'dark' | 'light'
  durationMs: number
}

declare global {
  interface Window {
    __PROXY_TOAST_INITIAL__?: ProxyToastPayload
    __showProxyToast?: (payload: ProxyToastPayload) => void
  }
}

const toastEl = document.getElementById('toast')
const titleEl = document.getElementById('toast-title')
const nodeRowEl = document.getElementById('toast-node-row')
const nodeEl = document.getElementById('toast-node')
const progressEl = document.getElementById('toast-progress')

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

const hideNow = () => {
  clearTimers()
  if (toastEl) {
    toastEl.classList.remove('visible')
    toastEl.classList.add('leaving')
  }
  void getCurrentWindow()
    .hide()
    .catch(() => {})
}

const renderToast = (payload: ProxyToastPayload) => {
  if (!toastEl || !titleEl || !nodeRowEl || !nodeEl || !progressEl) return

  clearTimers()

  toastEl.dataset.theme = payload.theme
  toastEl.dataset.enabled = String(payload.enabled)
  titleEl.textContent = payload.title

  const nodeName = payload.node?.trim()
  if (nodeName) {
    nodeEl.textContent = `${payload.nodeLabel}: ${nodeName}`
    nodeRowEl.hidden = false
  } else {
    nodeEl.textContent = ''
    nodeRowEl.hidden = true
  }

  progressEl.style.animation = 'none'
  void progressEl.offsetWidth
  progressEl.style.animation = `shrink ${payload.durationMs}ms linear forwards`

  toastEl.classList.remove('leaving')
  requestAnimationFrame(() => {
    toastEl.classList.add('visible')
  })

  fadeTimer = window.setTimeout(() => {
    toastEl.classList.remove('visible')
    toastEl.classList.add('leaving')
    hideTimer = window.setTimeout(() => {
      void getCurrentWindow()
        .hide()
        .catch(() => {})
    }, 220)
  }, payload.durationMs)
}

toastEl?.addEventListener('click', hideNow)

window.__showProxyToast = renderToast

if (window.__PROXY_TOAST_INITIAL__) {
  renderToast(window.__PROXY_TOAST_INITIAL__)
}
