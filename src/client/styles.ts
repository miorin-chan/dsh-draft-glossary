export const styles = `
.dg-trigger{background:none;color:var(--dsw-alias-state-business-primary);border:0;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;gap:3px;height:28px;padding:0 6px;font:inherit;font-size:12px;font-weight:550;cursor:pointer;font-variant-numeric:tabular-nums}
.dg-trigger:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
@media(hover:hover){.dg-trigger:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dg-trigger:active{background:var(--dsw-alias-interactive-bg-active)}
@media(max-width:900px){.dg-trigger span{display:none}}
.dg-hover{position:fixed;inset:auto;margin:0;border:0;border-radius:12px;padding:12px;max-width:min(360px,calc(100vw - 40px));font-size:13.5px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);overflow-wrap:anywhere;white-space:normal}
.dg-review[role=dialog]{width:min(540px,100%);max-height:100%;overflow-wrap:anywhere}
.dg-all,.dg-pair,.dg-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px}
.dg-all,.dg-pair{justify-content:space-between}
.dg-all{margin-bottom:10px}
.dg-review small,.dg-hover small,.dg-context{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dg-pair label{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.dg-actions{margin-top:8px;gap:4px}
.dg-list{max-height:min(520px,max(100px,100dvh - 320px));overflow:auto;overscroll-behavior:contain;padding:0 4px;margin:0 -4px}
.dg-row{padding:12px 0;border-top:.5px solid var(--dsw-alias-border-l1)}
.dg-context{margin-top:5px;white-space:pre-wrap}
.dg-context b{color:var(--dsw-alias-label-primary);font-weight:600}
.dg-error{color:var(--dsw-alias-state-error-primary);margin-bottom:8px}
`

export const highlightRule = (name: string) =>
  `::highlight(${name}) { background-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent); }`
