/**
 * 多高层客户端共享样式。只用 `--bio-*` 设计 token，不写裸色值/魔法字号。
 */
export const MULTISTORY_STYLES = `
.bio-multistory-dialog{display:flex;flex-direction:column;gap:var(--bio-space-2);min-width:0;min-height:0;width:100%;color:var(--bio-text);font-size:var(--bio-font-sm);line-height:1.5}
.bio-multistory-hint{margin:0;color:var(--bio-muted);font-size:var(--bio-font-xs);line-height:1.55}
.bio-multistory-error{padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-warn-border);border-radius:var(--bio-radius-sm);background:var(--bio-error-bg);color:var(--bio-error-text);font-size:var(--bio-font-xs);white-space:pre-wrap;overflow-wrap:anywhere}
.bio-multistory-error[hidden]{display:none}
.bio-multistory-status{color:var(--bio-muted);font-size:var(--bio-font-xs);min-height:1.4em}
.bio-multistory-table-wrap{min-width:0;overflow:auto;border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);background:var(--bio-surface)}
.bio-multistory-table{width:100%;border-collapse:collapse;font-size:var(--bio-font-xs)}
.bio-multistory-table th,.bio-multistory-table td{padding:var(--bio-space-1) var(--bio-space-2);border-bottom:1px solid var(--bio-line);text-align:left;white-space:nowrap;vertical-align:middle}
.bio-multistory-table th{position:sticky;top:0;background:var(--bio-panel);color:var(--bio-muted);font-weight:600}
.bio-multistory-table tr:last-child td{border-bottom:0}
.bio-multistory-table .is-numeric{text-align:right;font-variant-numeric:tabular-nums}
.bio-multistory-table .is-wrap{white-space:normal;min-width:160px;overflow-wrap:anywhere}
.bio-multistory-input,.bio-multistory-select{box-sizing:border-box;width:100%;height:var(--bio-control-sm);min-width:0;padding:0 var(--bio-space-1);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit}
.bio-multistory-input.is-narrow{width:88px}
.bio-multistory-input.is-medium{width:130px}
.bio-multistory-input:focus,.bio-multistory-select:focus{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-multistory-btn{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer;white-space:nowrap}
.bio-multistory-btn:hover:not(:disabled){border-color:var(--bio-line-hover);background:var(--bio-hover)}
.bio-multistory-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--bio-focus-ring-soft)}
.bio-multistory-btn:disabled{opacity:.5;cursor:not-allowed}
.bio-multistory-btn.is-small{padding:0 var(--bio-space-2);font-size:var(--bio-font-xs)}
.bio-multistory-btn.is-primary{background:var(--bio-accent-bg);border-color:var(--bio-accent-border);color:var(--bio-accent-text);font-weight:600}
.bio-multistory-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:var(--bio-space-2);min-width:0}
.bio-multistory-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.bio-multistory-field > span{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-multistory-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:var(--bio-space-2);min-width:0}
.bio-multistory-footer{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:var(--bio-space-2)}
`
