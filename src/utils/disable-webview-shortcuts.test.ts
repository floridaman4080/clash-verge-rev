import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { disableWebViewShortcuts } from './disable-webview-shortcuts'

const getSystem = vi.hoisted(() => vi.fn<() => string>(() => 'windows'))

vi.mock('./get-system', () => ({ default: getSystem }))

type KeyListener = (event: KeyboardEvent) => void

const createMockDocument = () => {
  const listeners = new Map<string, Set<KeyListener>>()

  const addEventListener = vi.fn((type: string, listener: KeyListener) => {
    let set = listeners.get(type)
    if (!set) {
      set = new Set()
      listeners.set(type, set)
    }
    set.add(listener)
  })

  const removeEventListener = vi.fn((type: string, listener: KeyListener) => {
    listeners.get(type)?.delete(listener)
  })

  const dispatch = (
    type: 'keydown' | 'keyup',
    init: Partial<KeyboardEvent>,
  ) => {
    const preventDefault = vi.fn()
    const event = {
      key: '',
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault,
      ...init,
    } as unknown as KeyboardEvent

    for (const listener of listeners.get(type) ?? []) {
      listener(event)
    }
    return preventDefault
  }

  return { addEventListener, removeEventListener, dispatch }
}

describe('disableWebViewShortcuts', () => {
  let mockDocument: ReturnType<typeof createMockDocument>

  beforeEach(() => {
    mockDocument = createMockDocument()
    vi.stubGlobal('document', mockDocument)
    getSystem.mockReturnValue('windows')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  test('prevents default on Alt keydown and keyup on Windows', () => {
    const cleanup = disableWebViewShortcuts()

    expect(
      mockDocument.dispatch('keydown', { key: 'Alt', altKey: true }),
    ).toHaveBeenCalledTimes(1)
    expect(
      mockDocument.dispatch('keyup', { key: 'Alt', altKey: false }),
    ).toHaveBeenCalledTimes(1)
    expect(
      mockDocument.dispatch('keydown', { key: 'AltGraph', altKey: false }),
    ).not.toHaveBeenCalled()

    cleanup()

    expect(
      mockDocument.dispatch('keydown', { key: 'Alt', altKey: true }),
    ).not.toHaveBeenCalled()
    expect(
      mockDocument.dispatch('keyup', { key: 'Alt', altKey: false }),
    ).not.toHaveBeenCalled()
  })

  test('leaves standalone Alt untouched off Windows while keeping other shortcuts blocked', () => {
    getSystem.mockReturnValue('macos')
    const cleanup = disableWebViewShortcuts()

    expect(
      mockDocument.dispatch('keydown', { key: 'Alt', altKey: true }),
    ).not.toHaveBeenCalled()
    expect(
      mockDocument.dispatch('keyup', { key: 'Alt', altKey: false }),
    ).not.toHaveBeenCalled()
    expect(
      mockDocument.dispatch('keydown', { key: 'F5' }),
    ).toHaveBeenCalledTimes(1)
    expect(
      mockDocument.dispatch('keydown', { key: 'ArrowLeft', altKey: true }),
    ).toHaveBeenCalledTimes(1)
    expect(
      mockDocument.dispatch('keydown', { key: 'r', metaKey: true }),
    ).toHaveBeenCalledTimes(1)

    cleanup()
  })
})
