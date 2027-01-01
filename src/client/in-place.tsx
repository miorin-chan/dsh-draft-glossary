import * as React from 'react'
import { createPortal } from '@miorin/dsh-client-micro-ui/portal'

interface Props {
  editor: HTMLElement
  trigger: React.RefObject<HTMLButtonElement | null>
  id: string
  label: string
  hint: string
  keyboard: boolean
  onClose(): void
  onReviewChange?(open: boolean): void
  children: React.ReactNode
}

/** A sibling in the same layout slot. Never put controls inside a host-owned editable tree. */
export function InPlaceReview({ editor, trigger, id, label, hint, keyboard, onClose, onReviewChange, children }: Props) {
  const [layer] = React.useState(() => editor.ownerDocument.createElement('div'))
  // A new callback from the surrounding form must not reset focus or remount the review.
  const change = React.useRef(onReviewChange)
  React.useLayoutEffect(() => { change.current = onReviewChange }, [onReviewChange])
  React.useLayoutEffect(() => {
    layer.setAttribute('aria-label', label)
    layer.setAttribute('aria-description', hint)
  }, [layer, label, hint])

  React.useLayoutEffect(() => {
    const doc = editor.ownerDocument
    const scroll = editor.closest('[data-input-scroll]') ?? editor
    const top = scroll.scrollTop
    const opener = trigger.current
    const style = doc.defaultView!.getComputedStyle(editor)
    layer.id = id
    layer.className = 'dg-review'
    layer.setAttribute('data-term-review', '')
    layer.setAttribute('role', 'group')
    layer.tabIndex = -1
    layer.style.fontSize = style.fontSize
    layer.style.fontFamily = style.fontFamily
    layer.style.padding = style.padding
    editor.before(layer)
    editor.setAttribute('data-term-original', '')
    scroll.scrollTop = 0
    layer.focus({ preventScroll: true })
    change.current?.(true)

    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    layer.addEventListener('keydown', escape)
    return () => {
      layer.removeEventListener('keydown', escape)
      const restore = layer.contains(doc.activeElement) || doc.activeElement === doc.body
      layer.remove()
      editor.removeAttribute('data-term-original')
      change.current?.(false)
      if (restore && editor.isConnected) {
        const target = keyboard && opener?.isConnected ? opener : editor
        target.focus({ preventScroll: true })
      }
      scroll.scrollTop = top
    }
  }, [editor, layer, id, trigger, keyboard, onClose])

  return createPortal(children, layer)
}
