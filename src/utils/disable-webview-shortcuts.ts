import getSystem from './get-system'

export const disableWebViewShortcuts = () => {
  const isWindows = getSystem() === 'windows'

  // Prevent standalone Alt (including Alt+<key> when RegisterHotKey intercepts the
  // second key) from entering WebView2/Win32's menu loop and stalling Tauri events:
  // https://github.com/tauri-apps/tauri/issues/13363
  const isWindowsAlt = (event: KeyboardEvent) =>
    isWindows && event.key === 'Alt'

  const handleKeydown = (event: KeyboardEvent) => {
    const disabledShortcuts =
      isWindowsAlt(event) ||
      ['F5', 'F7'].includes(event.key) ||
      (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) ||
      ((event.ctrlKey || event.metaKey) &&
        ['F', 'G', 'H', 'J', 'P', 'Q', 'R', 'U'].includes(
          event.key.toUpperCase(),
        ))

    if (disabledShortcuts) {
      event.preventDefault()
    }
  }

  const handleKeyup = (event: KeyboardEvent) => {
    if (isWindowsAlt(event)) {
      event.preventDefault()
    }
  }

  document.addEventListener('keydown', handleKeydown)
  if (isWindows) {
    document.addEventListener('keyup', handleKeyup)
  }

  return () => {
    document.removeEventListener('keydown', handleKeydown)
    if (isWindows) {
      document.removeEventListener('keyup', handleKeyup)
    }
  }
}
