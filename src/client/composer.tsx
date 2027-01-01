import * as React from 'react'
import { createPortal } from '@miorin/dsh-client-micro-ui/portal'
import type { Context } from '@deepseek-ai/cordis'
import type { LocaleNamespaceMap, PropsRuntime, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { VoiceGlossaryService } from '@miorin/dsh-voice-dictation'
import {
  createPassageRefinement,
  projectComposerDraft,
  type DictationAction,
} from '@miorin/dsh-voice-dictation/refinement'
import {
  createRefinementControls,
  refinementMessages,
  type RefinementPrimitives,
} from '@miorin/dsh-voice-dictation/refinement-react'
import { compileDraftIndex } from '../lib/acronyms.js'
import {
  glossaryRequest,
  sessionWorkspace,
  subscribeGlossary,
  verifyGlossary,
  type GlossaryScope,
} from '../lib/glossary-client.js'
import { suggestions } from '../lib/review.js'

const localeNs = 'dsh-draft-glossary'
const activitySlot = 'conversation.input.activity'

export type GlossaryUI = RefinementPrimitives & { Toast: typeof Toast }

export function createGlossaryService(
  ctx: Pick<Context, 'effect' | 'locale'>,
): VoiceGlossaryService {
  const scopes = new Map<string, GlossaryScope>()
  const inflight = new Map<string, AbortController>()
  const subscribers = new Set<() => void>()
  let disposed = false

  const notify = () => {
    for (const listener of [...subscribers]) listener()
  }

  const keyOf = (sessionId: string, workspaceId: string | null) =>
    JSON.stringify([sessionId, workspaceId])

  const loadScope = (sessionId: string, workspaceId: string | null) => {
    if (disposed) return
    const key = keyOf(sessionId, workspaceId)
    if (inflight.has(key)) return
    const controller = new AbortController()
    inflight.set(key, controller)
    void glossaryRequest({
      action: 'resolve',
      sessionId,
      workspaceId: sessionId ? workspaceId ?? undefined : workspaceId,
    }, controller.signal).then(result => {
      if (disposed || controller.signal.aborted) return
      if ((!sessionId || workspaceId) && result.workspaceId !== workspaceId) {
        scopes.delete(key)
      } else {
        const prev = scopes.get(key)
        if (!prev || prev.version !== result.version || prev.workspaceId !== result.workspaceId) {
          scopes.set(key, {
            sessionId,
            workspaceId: result.workspaceId,
            projection: workspaceId,
            version: result.version,
            index: compileDraftIndex(result.rules, result.baseEnabled),
          })
          notify()
        }
      }
    }, () => {
      if (!disposed && !controller.signal.aborted) {
        const had = scopes.delete(key)
        if (had) notify()
      }
    }).finally(() => {
      if (inflight.get(key) === controller) inflight.delete(key)
    })
  }

  const invalidate = () => {
    for (const controller of inflight.values()) controller.abort()
    inflight.clear()
    const keys = [...scopes.keys()]
    for (const key of keys) {
      const [sessionId, workspaceId] = JSON.parse(key) as [string, string | null]
      loadScope(sessionId, workspaceId)
    }
    notify()
  }

  ctx.effect(() => subscribeGlossary(invalidate), `${localeNs}: cache`)
  ctx.effect(() => ctx.locale.subscribe?.(notify) ?? (() => {}), `${localeNs}: locale`)
  ctx.effect(() => () => {
    disposed = true
    for (const controller of inflight.values()) controller.abort()
    inflight.clear()
    scopes.clear()
    subscribers.clear()
  }, `${localeNs}: service lifecycle`)

  return {
    subscribe(listener) {
      subscribers.add(listener)
      return () => { subscribers.delete(listener) }
    },
    match({ sessionId = '', workspaceId = null, text, protectedRanges }) {
      if (!text) return undefined
      const key = keyOf(sessionId, workspaceId)
      const scope = scopes.get(key)
      if (!scope) {
        loadScope(sessionId, workspaceId)
        return undefined
      }
      const matches = suggestions(scope.index, text, protectedRanges)
      if (!matches.length) return undefined
      const t = ctx.locale.bind(localeNs)
      return {
        version: scope.version,
        label: t('review'),
        errorNotice: t('error'),
        patches: matches.map(({ start, end, to, preselect, source, muteKey }) => ({
          start, end, to, preselect, source, ...(muteKey ? { muteKey } : {}),
        })),
        sourceTitle: source => source === 'base' || source === 'global' || source === 'workspace'
          ? `${t('review')} · ${t(source)}` : source,
        async verify(signal) {
          try {
            await verifyGlossary(scope, body => glossaryRequest(body, signal))
            return true
          } catch {
            if (!signal.aborted) {
              scopes.delete(key)
              loadScope(sessionId, workspaceId)
            }
            return false
          }
        },
      }
    },
  }
}

const editorNear = (anchor: Element | null) =>
  anchor?.closest('[data-composer-card]')?.querySelector<HTMLElement>('[data-composer-input]')

type ActivityProps = PropsRuntime<typeof activitySlot>

export function registerGlossaryActivity(
  ctx: Pick<Context, 'locale' | 'slots' | 'inject'>,
  ui: GlossaryUI,
  service: VoiceGlossaryService,
) {
  const { RefinementControls } = createRefinementControls(React, ui, createPortal)
  const subscribeLocale = (listener: () => void) => ctx.locale.subscribe?.(listener) ?? (() => {})
  const readLocale = () => ctx.locale.getSnapshot?.().active ?? ctx.locale.getLocale?.().active ?? 'en'

  function makeComponent(Native?: React.ComponentType<ActivityProps>) {
    function GlossaryActivity(props: ActivityProps) {
      const { sessionId, inputActions, useInput, useWorkspaces, locked, onActiveChange } = props
      const locale = React.useSyncExternalStore(subscribeLocale, readLocale, readLocale)
      const messages = refinementMessages(locale)
      const state = useInput(current => current)
      const workspaceId = useWorkspaces?.(current => sessionWorkspace(current, sessionId)) ?? null
      const anchor = React.useRef<HTMLSpanElement>(null)
      const [composing, setComposing] = React.useState(false)
      const [expanded, setExpanded] = React.useState(false)
      const [notice, setNotice] = React.useState<{ id: number; text: string }>()
      const [action, setAction] = React.useState<DictationAction>()
      const [glossaryVersion, bumpGlossary] = React.useState(0)
      const noticeSeq = React.useRef(0)
      const stateRef = React.useRef(state)
      const lockedRef = React.useRef(locked)
      stateRef.current = state
      lockedRef.current = locked
      const getEditor = React.useCallback(() => editorNear(anchor.current), [])
      const projected = React.useMemo(() => {
        const editor = anchor.current ? editorNear(anchor.current) : null
        return editor ? projectComposerDraft(editor, state) : undefined
      }, [state, composing])
      const readDraft = React.useCallback(() => {
        const editor = getEditor()
        return editor ? projectComposerDraft(editor, stateRef.current) : undefined
      }, [getEditor])
      const controller = React.useMemo(() => createPassageRefinement(
        () => ({
          readDraft,
          isLocked: () => Boolean(lockedRef.current),
          replace(text, range) {
            const current = readDraft()
            if (range.revision === undefined || current?.revision !== range.revision) return { kind: 'failed' }
            if (!inputActions.insertText(text, { start: range.start, end: range.end, draftRev: range.revision })) {
              return { kind: 'failed' }
            }
            return { kind: 'pending', pending: { fragment: text, afterRevision: range.revision } }
          },
          replaceEdits(edits, revision) {
            const current = readDraft()
            const draftRev = revision ?? inputActions.captureInsertion().draftRev
            if (!current || current.revision !== draftRev) return { kind: 'failed' }
            let nextRev = draftRev
            let totalDelta = 0
            for (let i = edits.length - 1; i >= 0; i--) {
              const edit = edits[i]
              if (!inputActions.insertText(edit.text, { start: edit.start, end: edit.end, draftRev: nextRev })) {
                return { kind: 'failed' }
              }
              totalDelta += edit.text.length - (edit.end - edit.start)
              nextRev = inputActions.captureInsertion().draftRev
            }
            let next = current.text
            for (let i = edits.length - 1; i >= 0; i--) {
              next = next.slice(0, edits[i].start) + edits[i].text + next.slice(edits[i].end)
            }
            const start = edits[0].start
            const end = edits[edits.length - 1].end
            return { kind: 'pending', pending: { fragment: next.slice(start, end + totalDelta), afterRevision: draftRev } }
          },
        }),
        setAction,
      ), [inputActions, readDraft])
      const hadOffer = React.useRef(false)
      React.useEffect(() => service.subscribe(() => bumpGlossary(n => n + 1)), [])
      React.useEffect(() => {
        const editor = getEditor()
        if (!editor) return
        const start = () => setComposing(true)
        const end = () => setComposing(false)
        editor.addEventListener('compositionstart', start)
        editor.addEventListener('compositionend', end)
        return () => {
          editor.removeEventListener('compositionstart', start)
          editor.removeEventListener('compositionend', end)
        }
      }, [getEditor])
      React.useLayoutEffect(() => () => controller.clear(), [controller])
      React.useLayoutEffect(() => {
        controller.sync()
        if (expanded || composing || locked) {
          hadOffer.current = false
          controller.proactive(undefined)
          return
        }
        const run = () => {
          const draft = readDraft()
          if (!draft?.text) {
            hadOffer.current = false
            controller.proactive(undefined)
            return
          }
          const match = service.match({
            sessionId: sessionId || undefined,
            workspaceId,
            text: draft.text,
            protectedRanges: draft.protectedRanges,
          })
          hadOffer.current = Boolean(match && match.patches.length > 0)
          controller.proactive(match, text => setNotice({ id: ++noticeSeq.current, text }))
        }
        if (hadOffer.current && state.draft.length <= 4096) {
          run()
          return
        }
        const timer = window.setTimeout(run, 160)
        return () => window.clearTimeout(timer)
      }, [controller, readDraft, sessionId, workspaceId, state, composing, locked, expanded, glossaryVersion])
      const active = React.useCallback((value: boolean) => {
        if (value) controller.suspend()
        setExpanded(value)
        onActiveChange(value)
      }, [controller, onActiveChange])
      return <>
        <span ref={anchor} hidden />
        {notice && <ui.Toast key={notice.id} text={notice.text} onDone={() => setNotice(undefined)} />}
        {!expanded && action && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginInlineEnd: Native ? 4 : 0 }}>
            <RefinementControls action={action} apply={() => void controller.apply()}
              applyGlossary={() => void controller.applyGlossary()} toggle={controller.toggle}
              review={controller.review} editor={getEditor} chips={projected?.chips}
              disabled={locked} messages={messages} />
          </span>
        )}
        {Native && <Native {...props} onActiveChange={active} />}
      </>
    }
    return function GlossarySlot(props: ActivityProps) {
      return <GlossaryActivity key={props.sessionId} {...props} />
    }
  }

  let component: React.ComponentType<ActivityProps> | undefined
  let wrapped: StoredEntry | undefined
  let standalone = false
  let release: (() => void) | undefined
  const failed = new WeakSet<StoredEntry>()

  ctx.slots.inject(activitySlot, () => {
    const slots = ctx.slots
    let nativeRefinementActive = false
    let reconciling = false
    let dirty = false
    function drop() {
      const prev = release
      release = undefined
      wrapped = undefined
      component = undefined
      standalone = false
      prev?.()
    }
    function reconcile() {
      if (reconciling) { dirty = true; return }
      reconciling = true
      try {
        do {
          dirty = false
          if (nativeRefinementActive) {
            drop()
            continue
          }
          const entries = slots.entriesOfSlot(activitySlot)
          const winner = entries[0]
          if (wrapped && winner?.component === component && slots.entries(activitySlot).includes(wrapped)) continue
          if (wrapped && winner === wrapped && slots.entries(activitySlot).some(e => e.component === component)) failed.add(wrapped)
          if (standalone && winner?.component === component && entries.length === 1) continue
          drop()
          const current = slots.entriesOfSlot(activitySlot)
          const nativeEntry = current[0]
          if (nativeEntry && !failed.has(nativeEntry) && nativeEntry.locale === 'voice-input' && !nativeEntry.store
            && !nativeEntry.children && typeof nativeEntry.component === 'function'
            && (nativeEntry.options.priority ?? 0) === 0
            && !slots.entries(activitySlot).some(e => e.options.priority === -1)) {
            wrapped = nativeEntry
            component = makeComponent(nativeEntry.component as React.ComponentType<ActivityProps>)
            release = slots.register({
              name: activitySlot,
              priority: -1,
              locale: nativeEntry.locale as keyof LocaleNamespaceMap,
              ...(nativeEntry.inject ? { inject: nativeEntry.inject as never } : {}),
            }, component)
          } else if (current.length === 0) {
            standalone = true
            component = makeComponent()
            release = slots.register({ name: activitySlot, priority: 10, locale: localeNs }, component)
          }
        } while (dirty)
      } finally {
        reconciling = false
      }
    }
    const unsubscribeSlot = slots.subscribe(activitySlot, reconcile)
    const disposeInject = ctx.inject(['miorinNativeRefinement'], () => {
      nativeRefinementActive = true
      reconcile()
      return () => {
        nativeRefinementActive = false
        reconcile()
      }
    })
    reconcile()
    return () => {
      unsubscribeSlot()
      disposeInject.dispose()
      drop()
    }
  })
}
