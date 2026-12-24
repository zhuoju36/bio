/**
 * 结构制图对话框样式。只用 `--bio-*` 设计 token；不定义主题、不写裸色值。
 *
 * 左侧设置/右侧整页 A3 预览；窄屏单列。预览里的 SVG 自带白底黑线，不受应用
 * 主题影响；外壳只负责留白与滚动。
 */
export const DRAWINGS_STYLES = `
.bio-drawings-dialog{display:flex;flex:1 1 auto;min-width:0;min-height:0;width:100%;color:var(--bio-text);font-size:var(--bio-font-sm);line-height:1.5}
.bio-drawings-layout{display:grid;grid-template-columns:minmax(280px,330px) minmax(0,1fr);gap:var(--bio-space-3);flex:1 1 auto;min-width:0;min-height:0;width:100%}
.bio-drawings-settings{display:flex;flex-direction:column;gap:var(--bio-space-3);min-width:0;min-height:0;overflow:auto;padding-right:var(--bio-space-1)}
.bio-drawings-section{display:flex;flex-direction:column;gap:var(--bio-space-2);min-width:0;padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);background:var(--bio-panel)}
.bio-drawings-section[hidden]{display:none}
.bio-drawings-section-title{margin:0;font-size:var(--bio-font-sm);font-weight:600;color:var(--bio-text)}
.bio-drawings-hint{margin:0;color:var(--bio-muted);font-size:var(--bio-font-xs);line-height:1.55}
.bio-drawings-groups{display:flex;flex-direction:column;gap:var(--bio-space-1);max-height:176px;overflow:auto;padding-right:2px}
.bio-drawings-group{display:flex;align-items:flex-start;gap:var(--bio-space-2);min-width:0;padding:var(--bio-space-1) var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);cursor:pointer}
.bio-drawings-group:hover{border-color:var(--bio-line-hover);background:var(--bio-row-hover)}
.bio-drawings-group.is-disabled{opacity:.55;cursor:not-allowed}
.bio-drawings-group input{flex:none;margin:2px 0 0}
.bio-drawings-group-body{display:flex;flex-direction:column;gap:1px;min-width:0}
.bio-drawings-group-name{font-size:var(--bio-font-sm);overflow-wrap:anywhere}
.bio-drawings-group-meta{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-drawings-group-warn{color:var(--bio-warn);font-size:var(--bio-font-xs)}
.bio-drawings-layer-list{display:flex;flex-direction:column-reverse;gap:var(--bio-space-1);min-width:0}
.bio-drawings-layer{display:flex;align-items:center;gap:var(--bio-space-2);min-width:0;padding:var(--bio-space-1) var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field)}
.bio-drawings-layer-code{flex:none;min-width:18px;text-align:center;font-weight:600}
.bio-drawings-layer-name{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;font-size:var(--bio-font-xs)}
.bio-drawings-layer-actions{display:flex;flex:none;gap:var(--bio-space-1)}
.bio-drawings-empty-selection{color:var(--bio-muted);font-size:var(--bio-font-xs);padding:var(--bio-space-2) 0}

.bio-drawings-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--bio-space-2);min-width:0}
.bio-drawings-row.is-three{grid-template-columns:repeat(3,minmax(0,1fr))}
.bio-drawings-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.bio-drawings-field > span{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-drawings-input,.bio-drawings-select{box-sizing:border-box;width:100%;height:var(--bio-control-md);min-width:0;padding:0 var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit}
.bio-drawings-input:focus,.bio-drawings-select:focus{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-drawings-inline{display:flex;align-items:center;flex-wrap:wrap;gap:var(--bio-space-2);min-width:0}
.bio-drawings-segmented{display:inline-flex;border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);overflow:hidden;max-width:100%}
.bio-drawings-segmented button{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:0;border-radius:0;background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer;white-space:nowrap}
.bio-drawings-segmented button + button{border-left:1px solid var(--bio-line)}
.bio-drawings-segmented button:hover:not(.is-active){background:var(--bio-hover)}
.bio-drawings-segmented button.is-active{background:var(--bio-sel);font-weight:600}
.bio-drawings-btn{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer;white-space:nowrap}
.bio-drawings-btn:hover:not(:disabled){border-color:var(--bio-line-hover);background:var(--bio-hover)}
.bio-drawings-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--bio-focus-ring-soft)}
.bio-drawings-btn:disabled{opacity:.5;cursor:not-allowed}
.bio-drawings-btn.is-compact{height:var(--bio-control-sm);padding:0 var(--bio-space-1);font-size:var(--bio-font-xs)}
.bio-drawings-btn.is-active{background:var(--bio-sel);border-color:var(--bio-accent-border);font-weight:600}

.bio-drawings-preview-pane{display:flex;flex-direction:column;min-width:0;min-height:0;border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);background:var(--bio-surface);overflow:hidden}
.bio-drawings-preview{display:flex;flex:1 1 auto;justify-content:center;align-items:center;min-width:0;min-height:0;overflow:auto;padding:var(--bio-space-3)}
.bio-drawings-preview svg{display:block;width:auto;height:auto;max-width:100%;max-height:100%}
.bio-drawings-preview-empty{display:flex;flex:1 1 auto;align-items:center;justify-content:center;min-height:220px;padding:var(--bio-space-5);color:var(--bio-muted);font-size:var(--bio-font-sm);text-align:center}
.bio-drawings-status{color:var(--bio-muted);font-size:var(--bio-font-xs);min-height:1.4em}
.bio-drawings-error{padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-warn-border);border-radius:var(--bio-radius-sm);background:var(--bio-error-bg);color:var(--bio-error-text);font-size:var(--bio-font-xs);white-space:pre-wrap;overflow-wrap:anywhere}
.bio-drawings-error[hidden],.bio-drawings-diagnostics[hidden]{display:none}
.bio-drawings-summary{padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-surface);font-size:var(--bio-font-xs);overflow-wrap:anywhere}
.bio-drawings-diagnostics{margin:0;padding:var(--bio-space-2) var(--bio-space-3) var(--bio-space-2) var(--bio-space-5);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-surface);font-size:var(--bio-font-xs);overflow-wrap:anywhere}
.bio-drawings-diagnostics li + li{margin-top:var(--bio-space-1)}
.bio-drawings-diagnostics li.is-warn{color:var(--bio-warn)}
.bio-drawings-diagnostics li.is-info{color:var(--bio-muted)}
.bio-drawings-loading{color:var(--bio-muted);font-size:var(--bio-font-xs)}
@media (max-width:820px){
  .bio-drawings-layout{grid-template-columns:minmax(0,1fr)}
  .bio-drawings-preview-pane{min-height:360px}
  .bio-drawings-groups{max-height:220px}
}
`
