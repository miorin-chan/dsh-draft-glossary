import { INLINE_TERM_REVIEW_CSS } from '@miorin/text-morphisms/react'

export const styles = `
${INLINE_TERM_REVIEW_CSS}
.dg-trigger{background:none;color:var(--dsw-alias-state-business-primary);border:0;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;gap:3px;height:28px;padding:0 6px;font:inherit;font-size:12px;font-weight:550;cursor:pointer;font-variant-numeric:tabular-nums}
.dg-trigger:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
@media(hover:hover){.dg-trigger:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dg-trigger:active{background:var(--dsw-alias-interactive-bg-active)}
@media(max-width:900px){.dg-trigger span{display:none}}
.dg-hover{position:fixed;inset:auto;margin:0;border:0;border-radius:12px;padding:12px;max-width:min(360px,calc(100vw - 40px));font-size:13.5px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);overflow-wrap:anywhere;white-space:normal}
.dg-review{box-sizing:border-box;min-width:0;width:100%;color:var(--dsw-alias-label-primary);outline:none;overflow-wrap:anywhere}
.dg-review + [data-term-original]{display:none!important}
/* The composer can display only one in-place comparison at a time. */
[data-composer-card]:has([data-voice-review],[data-voice-action=busy]) .dg-trigger,
[data-composer-card]:has([data-composer-input][data-term-original]) :is(
  [data-voice-action=compare],[data-voice-action=selection],[data-voice-action=refine],
  [data-voice-action=failed],[data-voice-action=timeout]
){display:none}
.dg-trigger[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}
.dg-pair,.dg-actions{display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.dg-pair{justify-content:space-between;gap:6px 10px}
.dg-hover small{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dg-hover .dg-actions{margin-top:8px}
.dg-review .tm-terms {
  --tm-added: var(--dsw-alias-file-diff-added-marker, var(--dsw-alias-state-success-primary));
  --tm-added-bg: var(--dsw-alias-file-diff-added-bg, color-mix(in srgb, var(--tm-added) 12%, transparent));
  --tm-removed: var(--dsw-alias-file-diff-deleted-marker, var(--dsw-alias-state-error-primary));
  --tm-removed-bg: var(--dsw-alias-file-diff-deleted-bg, color-mix(in srgb, var(--tm-removed) 10%, transparent));
  --tm-muted: var(--dsw-alias-label-secondary);
  --tm-hover: var(--dsw-alias-interactive-bg-hover);
  --tm-accent: var(--dsw-alias-state-business-primary);
  --tm-max-height: min(30dvh, 12em);
}
.dg-review .tm-terms-text{text-wrap:wrap;padding:3px 4px;line-height:1.9}
.dg-review .tm-terms-bar{border-top:1px solid var(--dsw-alias-border-l1);margin-top:5px;padding-top:6px;gap:4px 8px}
.dg-review .dg-batch{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px;margin-inline-start:auto}
.dg-review .tm-terms-bar button{font-size:12px}
.dg-error{color:var(--dsw-alias-state-error-primary);margin-bottom:6px}
`

export const highlightRule = (name: string) =>
  `::highlight(${name}) { background-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent); }`
