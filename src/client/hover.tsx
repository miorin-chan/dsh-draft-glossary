import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TermMatch } from '@miorin/text-morphisms/glossary'

interface Hovered { item: TermMatch, rect: DOMRect }

// Use the browser top layer so the composer's scroll port does not clip the
// suggestion. Nothing intercepts clicks, drags or keystrokes in the editor.
export function Hover({ editor, ranges, children }: {
  editor: HTMLElement, ranges: Map<TermMatch, Range>, children: (item: TermMatch) => ReactNode
}) {
  const [hit, show] = useState<Hovered>()
  const panel = useRef<HTMLDivElement>(null)
  const delay = useRef<number>(undefined)
  const cancel = () => window.clearTimeout(delay.current)
  const dismiss = () => { cancel(); show(undefined) }
  const leave = () => { cancel(); delay.current = window.setTimeout(dismiss, 200) }
  useEffect(() => {
    if (typeof HTMLElement.prototype.showPopover !== 'function') return
    function move(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || event.buttons) return
      cancel()
      const { clientX: x, clientY: y } = event
      delay.current = window.setTimeout(() => {
        for (const [item, range] of ranges) {
          const rect = Array.from(range.getClientRects()).find(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
          if (rect) { show({ item, rect }); return }
        }
        show(undefined)
      }, 300)
    }
    function onComposerScroll({ target }: Event) {
      if (target instanceof Node && (target.contains(editor) || editor.contains(target))) dismiss()
    }
    const events = new AbortController()
    const { signal } = events
    editor.addEventListener('pointermove', move, { signal })
    editor.addEventListener('pointerleave', leave, { signal })
    editor.addEventListener('pointerdown', dismiss, { signal })
    editor.addEventListener('keydown', dismiss, { signal })
    editor.addEventListener('input', dismiss, { signal })
    // The sticky composer sits inside the scrolling conversation. Capture only
    // within the card so we still see the scroll port wrapping the editor.
    const card = editor.closest('[data-composer-card]') ?? editor
    card.addEventListener('scroll', onComposerScroll, { signal, capture: true })
    window.addEventListener('resize', dismiss, { signal })
    window.addEventListener('scroll', dismiss, { signal })
    return () => { cancel(); events.abort() }
  }, [editor, ranges])
  useLayoutEffect(() => {
    const node = panel.current
    if (!node || !hit) return
    node.showPopover()
    const { width, height } = node.getBoundingClientRect()
    const { rect } = hit
    node.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`
    node.style.top = `${rect.top > height + 12 ? rect.top - height - 5 : rect.bottom + 5}px`
    return () => node.hidePopover()
  }, [hit])
  return hit && ranges.has(hit.item) ? <div ref={panel} className="dg-hover" popover="manual"
    onPointerEnter={cancel} onPointerLeave={leave} onKeyDown={e => { if (e.key === 'Escape') dismiss() }}>
    {children(hit.item)}
  </div> : null
}
