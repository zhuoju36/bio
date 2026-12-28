/**
 * 材料统计对话框样式。只用 `--bio-*` 设计 token；不定义主题、不写裸色值 / 魔法字号。
 */
export const MATERIAL_TAKEOFF_STYLES = `
.bio-material-takeoff-dialog{display:flex;flex-direction:column;gap:var(--bio-space-2);min-width:0;min-height:0;width:100%;color:var(--bio-text);font-size:var(--bio-font-sm);line-height:1.5}
.bio-material-takeoff-hint{margin:0;color:var(--bio-muted);font-size:var(--bio-font-xs);line-height:1.55;overflow-wrap:anywhere}
.bio-material-takeoff-toolbar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:var(--bio-space-2);min-width:0}
.bio-material-takeoff-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.bio-material-takeoff-field > span{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-material-takeoff-select{box-sizing:border-box;height:var(--bio-control-sm);min-width:132px;max-width:210px;padding:0 var(--bio-space-1);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit}
.bio-material-takeoff-select:focus{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-material-takeoff-segmented{display:inline-flex;border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);overflow:hidden;max-width:100%}
.bio-material-takeoff-segmented button{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:0;border-radius:0;background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer;white-space:nowrap}
.bio-material-takeoff-segmented button + button{border-left:1px solid var(--bio-line)}
.bio-material-takeoff-segmented button:hover:not(.is-active){background:var(--bio-hover)}
.bio-material-takeoff-segmented button.is-active{background:var(--bio-sel);font-weight:600}
.bio-material-takeoff-btn{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer;white-space:nowrap}
.bio-material-takeoff-btn:hover:not(:disabled){border-color:var(--bio-line-hover);background:var(--bio-hover)}
.bio-material-takeoff-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--bio-focus-ring-soft)}
.bio-material-takeoff-btn:disabled{opacity:.5;cursor:not-allowed}
.bio-material-takeoff-btn.is-primary{background:var(--bio-accent-bg);border-color:var(--bio-accent-border);color:var(--bio-accent-text);font-weight:600}
.bio-material-takeoff-status{color:var(--bio-muted);font-size:var(--bio-font-xs);min-height:1.4em}
.bio-material-takeoff-error{padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-warn-border);border-radius:var(--bio-radius-sm);background:var(--bio-error-bg);color:var(--bio-error-text);font-size:var(--bio-font-xs);white-space:pre-wrap;overflow-wrap:anywhere}
.bio-material-takeoff-error[hidden]{display:none}
.bio-material-takeoff-meta{display:flex;flex-direction:column;gap:2px;padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-surface);font-size:var(--bio-font-xs);overflow-wrap:anywhere}
.bio-material-takeoff-skipped{padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-surface);font-size:var(--bio-font-xs);overflow-wrap:anywhere}
.bio-material-takeoff-skipped-title{margin:0 0 var(--bio-space-1);color:var(--bio-text);font-size:var(--bio-font-xs);font-weight:600}
.bio-material-takeoff-skipped-list{margin:0;padding-left:var(--bio-space-4);max-height:132px;overflow:auto}
.bio-material-takeoff-skipped-list li + li{margin-top:var(--bio-space-1)}
.bio-material-takeoff-skipped-list li.is-warning{color:var(--bio-warn)}
.bio-material-takeoff-table-wrap{min-width:0;overflow:auto;border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);background:var(--bio-surface)}
.bio-material-takeoff-table{width:100%;border-collapse:collapse;font-size:var(--bio-font-xs)}
.bio-material-takeoff-table th,.bio-material-takeoff-table td{padding:var(--bio-space-1) var(--bio-space-2);border-bottom:1px solid var(--bio-line);text-align:left;white-space:nowrap;vertical-align:middle}
.bio-material-takeoff-table th{position:sticky;top:0;background:var(--bio-panel);color:var(--bio-muted);font-weight:600}
.bio-material-takeoff-table tr:last-child td{border-bottom:0}
.bio-material-takeoff-table tbody tr{cursor:pointer}
.bio-material-takeoff-table tbody tr:hover td{background:var(--bio-row-hover)}
.bio-material-takeoff-table tbody tr:focus-visible{outline:2px solid var(--bio-focus-ring-soft);outline-offset:-2px}
.bio-material-takeoff-table .is-numeric{text-align:right;font-variant-numeric:tabular-nums}
.bio-material-takeoff-table .is-wrap{white-space:normal;min-width:140px;overflow-wrap:anywhere}
.bio-material-takeoff-empty{padding:var(--bio-space-4) var(--bio-space-3);color:var(--bio-muted);font-size:var(--bio-font-xs);text-align:center}
`
