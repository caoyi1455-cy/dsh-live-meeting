/**
 * 高质感桌面端设计系统样式注入（对照 Nano Banana 视觉稿精修）。
 * 浅色模式精确还原通透冷灰画布 + 纯白浮卡 + 冰蓝渐变主角框 + 柔和翠绿答案态；
 * 深色模式自动适配 DSH 主题变量与 prefers-color-scheme。
 */

const STYLE_ELEMENT_ID = 'dsh-meeting-notes-styles'

const CSS_TEXT = `
.dmn-root {
  --dmn-canvas: #F3F5F9;
  --dmn-topbar-bg: #FFFFFF;
  --dmn-meta-bg: #F8FAFC;
  --dmn-panel-bg: #FFFFFF;
  --dmn-surface: #FFFFFF;
  --dmn-surface-subtle: #F8FAFC;
  --dmn-surface-track: #EEF2F6;
  --dmn-text-1: #0F172A;
  --dmn-text-2: #475569;
  --dmn-text-3: #94A3B8;
  --dmn-border: rgba(15, 23, 42, 0.08);
  --dmn-border-strong: rgba(15, 23, 42, 0.13);
  --dmn-accent: #2563EB;
  --dmn-indigo: #4F46E5;
  --dmn-indigo-soft: rgba(79, 70, 229, 0.09);
  --dmn-green: #10B981;
  --dmn-green-bg: #ECFDF5;
  --dmn-green-border: #A7F3D0;
  --dmn-green-text: #065F46;
  --dmn-red: #EF4444;
  --dmn-red-soft: #FEF2F2;
  --dmn-red-border: #FECACA;
  --dmn-hero-grad: linear-gradient(135deg, #EEF4FF 0%, #E7F0FF 55%, #F6F9FF 100%);
  --dmn-hero-border: rgba(37, 99, 235, 0.22);
  --dmn-shadow-panel: 0 1px 2px rgba(15, 23, 42, 0.04), 0 6px 20px rgba(15, 23, 42, 0.035);
  --dmn-shadow-card: 0 1px 2px rgba(15, 23, 42, 0.035), 0 2px 8px rgba(15, 23, 42, 0.025);
  --dmn-shadow-dock: 0 1px 3px rgba(15, 23, 42, 0.06), 0 2px 10px rgba(15, 23, 42, 0.04);

  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif);
  color: var(--dmn-text-1);
  background: var(--dmn-canvas);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
  -webkit-font-smoothing: antialiased;
}

@media (prefers-color-scheme: dark) {
  .dmn-root {
    --dmn-canvas: var(--dsw-alias-bg-base, #111318);
    --dmn-topbar-bg: #171A21;
    --dmn-meta-bg: #14171D;
    --dmn-panel-bg: #181B22;
    --dmn-surface: #1E222B;
    --dmn-surface-subtle: #1A1E26;
    --dmn-surface-track: #252A35;
    --dmn-text-1: var(--dsw-alias-label-primary, #F1F5F9);
    --dmn-text-2: var(--dsw-alias-label-secondary, #CBD5E1);
    --dmn-text-3: var(--dsw-alias-label-tertiary, #64748B);
    --dmn-border: rgba(255, 255, 255, 0.08);
    --dmn-border-strong: rgba(255, 255, 255, 0.14);
    --dmn-green-bg: rgba(16, 185, 129, 0.12);
    --dmn-green-border: rgba(16, 185, 129, 0.35);
    --dmn-green-text: #A7F3D0;
    --dmn-red-soft: rgba(239, 68, 68, 0.14);
    --dmn-red-border: rgba(239, 68, 68, 0.35);
    --dmn-hero-grad: linear-gradient(135deg, rgba(37, 99, 235, 0.18) 0%, rgba(79, 70, 229, 0.12) 100%);
    --dmn-hero-border: rgba(96, 165, 250, 0.3);
    --dmn-shadow-panel: 0 2px 10px rgba(0, 0, 0, 0.28);
    --dmn-shadow-card: 0 1px 4px rgba(0, 0, 0, 0.22);
    --dmn-shadow-dock: 0 2px 8px rgba(0, 0, 0, 0.32);
  }
}

.dmn-root *, .dmn-root *::before, .dmn-root *::after {
  box-sizing: border-box;
}

/* Custom subtle scrollbars */
.dmn-root ::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.dmn-root ::-webkit-scrollbar-track {
  background: transparent;
}
.dmn-root ::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.35);
  border-radius: 999px;
}
.dmn-root ::-webkit-scrollbar-thumb:hover {
  background: rgba(100, 116, 139, 0.55);
}

/* Left collapsible meeting history drawer */
.dmn-sidebar {
  width: 216px;
  min-width: 200px;
  max-width: 236px;
  border-right: 1px solid var(--dmn-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--dmn-topbar-bg);
  flex-shrink: 0;
  transition: width 0.18s ease, min-width 0.18s ease;
}
.dmn-sidebar.collapsed {
  width: 0;
  min-width: 0;
  border-right: none;
  overflow: hidden;
}
.dmn-sidebar-head {
  padding: 12px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-bottom: 1px solid var(--dmn-border);
}
.dmn-sidebar-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dmn-sidebar-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--dmn-text-1);
}
.dmn-meeting-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dmn-meeting-item {
  padding: 9px 10px;
  border-radius: 9px;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.12s ease, border-color 0.12s ease;
  position: relative;
}
.dmn-meeting-item:hover {
  background: var(--dmn-surface-subtle);
}
.dmn-meeting-item.active {
  background: rgba(37, 99, 235, 0.08);
  border-color: rgba(37, 99, 235, 0.22);
}
.dmn-meeting-item-title {
  font-weight: 500;
  font-size: 12.5px;
  color: var(--dmn-text-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-right: 20px;
}
.dmn-meeting-item-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--dmn-text-3);
  font-variant-numeric: tabular-nums;
}
.dmn-meeting-item-del {
  position: absolute;
  top: 8px;
  right: 6px;
  opacity: 0;
  border: none;
  background: transparent;
  color: var(--dmn-text-3);
  cursor: pointer;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 12px;
}
.dmn-meeting-item:hover .dmn-meeting-item-del {
  opacity: 1;
}
.dmn-meeting-item-del:hover {
  color: var(--dmn-red);
  background: var(--dmn-red-soft);
}

/* Main workspace shell */
.dmn-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Double-layer sleek top header */
.dmn-topbar {
  background: var(--dmn-topbar-bg);
  border-bottom: 1px solid var(--dmn-border);
  flex-shrink: 0;
}
.dmn-topbar-main {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  min-height: 52px;
}
.dmn-topbar-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 16px;
  background: var(--dmn-meta-bg);
  border-top: 1px solid var(--dmn-border);
}
.dmn-title-input {
  flex: 1;
  min-width: 150px;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--dmn-text-1);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 4px 8px;
  outline: none;
}
.dmn-title-input:hover {
  background: var(--dmn-surface-subtle);
}
.dmn-title-input:focus {
  border-color: rgba(37, 99, 235, 0.4);
  background: var(--dmn-surface);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1);
}

/* Unified pill recording dock */
.dmn-rec-dock {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px 4px 12px;
  border-radius: 999px;
  background: var(--dmn-surface);
  border: 1px solid var(--dmn-border-strong);
  box-shadow: var(--dmn-shadow-dock);
  flex-shrink: 0;
}
.dmn-rec-dock.recording {
  border-color: rgba(239, 68, 68, 0.28);
}
.dmn-rec-dock.paused {
  border-color: rgba(245, 158, 11, 0.35);
}
.dmn-rec-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--dmn-text-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dmn-rec-state.recording {
  color: var(--dmn-red);
}
.dmn-rec-state.paused {
  color: #D97706;
}
.dmn-rec-timer {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--dmn-text-1);
  font-variant-numeric: tabular-nums;
}
.dmn-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.dmn-rec-state.recording .dmn-dot,
.dmn-kb-status-dot.listening {
  animation: dmnPulse 1.35s ease-in-out infinite;
}
@keyframes dmnPulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.8); }
}

.dmn-wave {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 18px;
  padding: 0 3px;
}
.dmn-wave-bar {
  width: 2px;
  border-radius: 2px;
  background: var(--dmn-text-3);
  transition: height 0.08s ease;
}
.dmn-wave.recording .dmn-wave-bar {
  background: var(--dmn-red);
  opacity: 0.85;
}

/* Buttons & inputs */
.dmn-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 8px;
  border: 1px solid var(--dmn-border-strong);
  background: var(--dmn-surface);
  color: var(--dmn-text-1);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease;
}
.dmn-btn:hover:not(:disabled) {
  background: var(--dmn-surface-subtle);
  border-color: rgba(15, 23, 42, 0.2);
}
.dmn-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.dmn-btn-primary {
  background: var(--dmn-accent);
  border-color: transparent;
  color: #FFFFFF;
  box-shadow: 0 1px 2px rgba(37, 99, 235, 0.25);
}
.dmn-btn-primary:hover:not(:disabled) {
  background: #1D4ED8;
  border-color: transparent;
}
.dmn-btn-record {
  background: var(--dmn-red);
  border-color: transparent;
  color: #FFFFFF;
  border-radius: 999px;
  padding: 5px 13px;
  box-shadow: 0 1px 3px rgba(239, 68, 68, 0.3);
}
.dmn-btn-record:hover:not(:disabled) {
  background: #DC2626;
  border-color: transparent;
}
.dmn-btn-stop-soft {
  background: var(--dmn-red-soft);
  border-color: var(--dmn-red-border);
  color: #DC2626;
  border-radius: 999px;
  padding: 4px 11px;
  font-weight: 600;
  box-shadow: none;
}
.dmn-btn-stop-soft:hover:not(:disabled) {
  background: #FEE2E2;
  border-color: #FCA5A5;
}
.dmn-btn-pause-soft {
  background: #FFFBEB;
  border-color: #FCD34D;
  color: #B45309;
  border-radius: 999px;
  padding: 4px 11px;
  font-weight: 600;
  box-shadow: none;
}
.dmn-btn-pause-soft:hover:not(:disabled) {
  background: #FEF3C7;
  border-color: #F59E0B;
}
@media (prefers-color-scheme: dark) {
  .dmn-btn-pause-soft {
    background: rgba(245, 158, 11, 0.16);
    border-color: rgba(245, 158, 11, 0.42);
    color: #FCD34D;
  }
  .dmn-btn-pause-soft:hover:not(:disabled) {
    background: rgba(245, 158, 11, 0.24);
  }
  .dmn-rec-state.paused {
    color: #FBBF24;
  }
}
.dmn-btn-pill {
  border-radius: 999px;
  padding: 4px 11px;
}
.dmn-btn-ghost {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  color: var(--dmn-text-2);
  padding: 4px 8px;
}
.dmn-btn-ghost:hover:not(:disabled) {
  background: var(--dmn-surface-subtle);
  border-color: transparent;
  color: var(--dmn-text-1);
}
.dmn-btn-sm {
  padding: 3px 9px;
  font-size: 11.5px;
  border-radius: 7px;
}
.dmn-btn-icon {
  padding: 5px 7px;
}
.dmn-btn-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--dmn-surface-track);
  color: var(--dmn-text-2);
}

/* Micro-pill selectors in top meta bar */
.dmn-pill-select {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 8px;
  border: 1px solid var(--dmn-border);
  background: var(--dmn-surface);
  color: var(--dmn-text-2);
  font-size: 11.5px;
  transition: border-color 0.12s ease;
}
.dmn-pill-select:hover {
  border-color: var(--dmn-border-strong);
}
.dmn-pill-select select {
  border: none;
  background: transparent;
  color: var(--dmn-text-1);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  outline: none;
  cursor: pointer;
  max-width: 220px;
}

.dmn-select, .dmn-input, .dmn-textarea {
  font-family: inherit;
  font-size: 12px;
  color: var(--dmn-text-1);
  background: var(--dmn-surface);
  border: 1px solid var(--dmn-border-strong);
  border-radius: 8px;
  padding: 5px 9px;
  outline: none;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.dmn-select:focus, .dmn-input:focus, .dmn-textarea:focus {
  border-color: rgba(37, 99, 235, 0.55);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1);
}
.dmn-search-wrap {
  position: relative;
  flex: 1;
  min-width: 110px;
  display: flex;
  align-items: center;
}
.dmn-search-icon {
  position: absolute;
  left: 9px;
  color: var(--dmn-text-3);
  pointer-events: none;
  display: inline-flex;
}
.dmn-search-input {
  width: 100%;
  padding-left: 28px !important;
  border-radius: 8px !important;
  background: var(--dmn-surface-subtle) !important;
  border-color: var(--dmn-border) !important;
}

.dmn-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  background: var(--dmn-surface-track);
  color: var(--dmn-text-2);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Toast banner */
.dmn-banner {
  padding: 7px 16px;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--dmn-border);
}
.dmn-banner.error {
  background: var(--dmn-red-soft);
  color: #DC2626;
}
.dmn-banner.info {
  background: rgba(37, 99, 235, 0.08);
  color: var(--dmn-accent);
}

/* Three-column floating card workspace with draggable splitters */
.dmn-body {
  --dmn-c1: 30fr;
  --dmn-c2: 40fr;
  --dmn-c3: 30fr;
  flex: 1;
  min-height: 0;
  padding: 12px;
  gap: 0;
  display: grid;
  grid-template-columns: minmax(220px, var(--dmn-c1)) 12px minmax(260px, var(--dmn-c2)) 12px minmax(220px, var(--dmn-c3));
  background: var(--dmn-canvas);
}
.dmn-splitter {
  width: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  user-select: none;
  touch-action: none;
  position: relative;
}
.dmn-splitter-bar {
  width: 3px;
  height: 34px;
  border-radius: 999px;
  background: transparent;
  transition: background 0.14s ease, height 0.14s ease;
}
.dmn-splitter:hover .dmn-splitter-bar {
  background: rgba(37, 99, 235, 0.35);
  height: 46px;
}
.dmn-splitter.dragging .dmn-splitter-bar {
  background: var(--dmn-indigo);
  height: 54px;
}
@media (max-width: 1120px) {
  .dmn-body {
    grid-template-columns: minmax(240px, 1fr) minmax(310px, 1.2fr);
    grid-template-rows: minmax(260px, 1fr) minmax(210px, 0.85fr);
    gap: 10px;
  }
  .dmn-splitter {
    display: none;
  }
  .dmn-pane-right {
    grid-column: 1 / -1;
  }
}
@media (max-width: 780px) {
  .dmn-body {
    grid-template-columns: 1fr;
    grid-template-rows: 1fr 1.3fr 1fr;
    padding: 8px;
    gap: 8px;
  }
  .dmn-splitter {
    display: none;
  }
}

.dmn-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border-radius: 14px;
  background: var(--dmn-panel-bg);
  border: 1px solid var(--dmn-border);
  box-shadow: var(--dmn-shadow-panel);
  overflow: hidden;
}
.dmn-pane-assistant {
  border: 1px solid var(--dmn-hero-border);
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.06), 0 10px 28px rgba(37, 99, 235, 0.055);
}
.dmn-pane-head {
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--dmn-border);
  display: flex;
  flex-direction: column;
  gap: 9px;
  flex-shrink: 0;
}
.dmn-pane-head-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dmn-pane-title {
  font-weight: 700;
  font-size: 14.5px;
  letter-spacing: -0.01em;
  color: var(--dmn-text-1);
}
.dmn-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 11px 12px;
}
.dmn-empty {
  padding: 28px 18px;
  text-align: center;
  color: var(--dmn-text-3);
  font-size: 12.5px;
  line-height: 1.75;
}

/* Transcript timeline cards */
.dmn-seg {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--dmn-surface);
  border: 1px solid var(--dmn-border);
  box-shadow: var(--dmn-shadow-card);
  margin-bottom: 8px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease, transform 0.14s ease;
}
.dmn-seg:hover {
  border-color: var(--dmn-border-strong);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.06);
}
.dmn-seg.starred {
  border-color: rgba(245, 158, 11, 0.48);
  background: rgba(245, 158, 11, 0.055);
}
.dmn-seg-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 5px;
  font-size: 11px;
  color: var(--dmn-text-3);
}
.dmn-seg-time {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
  font-size: 11px;
  font-weight: 500;
  color: var(--dmn-text-2);
  font-variant-numeric: tabular-nums;
}
.dmn-seg-speaker {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  background: var(--dmn-surface-track);
  color: var(--dmn-text-2);
  cursor: pointer;
}
.dmn-seg-speaker:hover {
  background: rgba(37, 99, 235, 0.12);
  color: var(--dmn-accent);
}
.dmn-seg-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.dmn-seg:hover .dmn-seg-actions, .dmn-seg.starred .dmn-seg-actions {
  opacity: 1;
}
.dmn-seg-text {
  font-size: 13px;
  line-height: 1.6;
  color: var(--dmn-text-1);
  white-space: pre-wrap;
  word-break: break-word;
  cursor: text;
}
.dmn-seg-footer {
  padding: 8px 14px;
  border-top: 1px solid var(--dmn-border);
  background: var(--dmn-meta-bg);
  font-size: 11.5px;
  color: var(--dmn-text-3);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}
.dmn-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dmn-green);
  display: inline-block;
  margin-right: 6px;
}
.dmn-star-pill {
  border-radius: 8px;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 600;
  border: 1px solid var(--dmn-border);
  background: var(--dmn-surface-subtle);
  color: var(--dmn-text-2);
  cursor: pointer;
  white-space: nowrap;
}
.dmn-star-pill.active {
  background: #FEF3C7;
  border-color: #FCD34D;
  color: #B45309;
}

/* Right pane Apple-style segmented tabs */
.dmn-seg-tabs-wrap {
  padding: 0 14px 10px;
  border-bottom: 1px solid var(--dmn-border);
  flex-shrink: 0;
}
.dmn-seg-tabs {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--dmn-surface-track);
}
.dmn-seg-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 5px 6px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--dmn-text-2);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}
.dmn-seg-tab:hover {
  color: var(--dmn-text-1);
}
.dmn-seg-tab.active {
  background: var(--dmn-surface);
  color: var(--dmn-text-1);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

/* Summary / Notes / Ask cards */
.dmn-pane-toolbar {
  padding: 7px 12px;
  border-bottom: 1px solid var(--dmn-border);
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.dmn-card {
  padding: 13px 14px;
  border-radius: 11px;
  border: 1px solid var(--dmn-border);
  background: var(--dmn-surface);
  box-shadow: var(--dmn-shadow-card);
  margin-bottom: 10px;
}
.dmn-card-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--dmn-text-1);
  margin-bottom: 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dmn-topic {
  padding: 7px 0;
  border-top: 1px solid var(--dmn-border);
}
.dmn-topic:first-of-type {
  border-top: none;
  padding-top: 0;
}
.dmn-topic-head {
  font-weight: 600;
  font-size: 12.5px;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--dmn-text-1);
}
.dmn-topic-detail {
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--dmn-text-2);
  white-space: pre-wrap;
}
.dmn-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  color: var(--dmn-text-2);
}
.dmn-action-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12.5px;
  color: var(--dmn-text-1);
}
.dmn-action-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  line-height: 1.5;
}
.dmn-action-check {
  width: 14px;
  height: 14px;
  margin-top: 2px;
  border-radius: 4px;
  border: 1.5px solid var(--dmn-border-strong);
  flex-shrink: 0;
}
.dmn-pre {
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.65;
  margin: 0;
  color: var(--dmn-text-1);
}

/* Ask chips & bubbles */
.dmn-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 11px;
}
.dmn-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--dmn-border-strong);
  background: var(--dmn-surface);
  color: var(--dmn-text-2);
  font-size: 11.5px;
  cursor: pointer;
}
.dmn-chip:hover {
  border-color: rgba(37, 99, 235, 0.45);
  color: var(--dmn-accent);
  background: rgba(37, 99, 235, 0.04);
}
.dmn-qa-q {
  font-weight: 600;
  font-size: 12.5px;
  margin-bottom: 6px;
  color: var(--dmn-text-1);
}
.dmn-qa-a {
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  color: var(--dmn-text-2);
}

/* Meeting Assistant hero header (ice-blue gradient) */
.dmn-hero-head {
  padding: 12px 14px 10px;
  background: var(--dmn-hero-grad);
  border-bottom: 1px solid rgba(37, 99, 235, 0.14);
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.dmn-hero-id {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.dmn-hero-icon {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #4F46E5 0%, #3B82F6 100%);
  color: #FFFFFF;
  box-shadow: 0 3px 10px rgba(79, 70, 229, 0.28);
  flex-shrink: 0;
}
.dmn-hero-title {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--dmn-text-1);
  line-height: 1.25;
}
.dmn-hero-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}
.dmn-hero-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.dmn-hero-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(37, 99, 235, 0.16);
  background: rgba(255, 255, 255, 0.9);
  color: #1E293B;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  transition: background 0.12s ease, border-color 0.12s ease;
}
@media (prefers-color-scheme: dark) {
  .dmn-hero-btn {
    background: rgba(30, 34, 43, 0.9);
    color: #E2E8F0;
    border-color: rgba(148, 163, 184, 0.22);
  }
}
.dmn-hero-btn:hover:not(:disabled) {
  background: #FFFFFF;
  border-color: rgba(37, 99, 235, 0.35);
}
.dmn-hero-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Pure CSS iOS toggle switch */
.dmn-toggle-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--dmn-text-2);
  cursor: pointer;
  user-select: none;
}
.dmn-toggle-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}
.dmn-toggle-track {
  position: relative;
  width: 30px;
  height: 17px;
  border-radius: 999px;
  background: #CBD5E1;
  transition: background 0.18s ease;
  flex-shrink: 0;
}
.dmn-toggle-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #FFFFFF;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform 0.18s ease;
}
.dmn-toggle-input:checked + .dmn-toggle-track {
  background: var(--dmn-accent);
}
.dmn-toggle-input:checked + .dmn-toggle-track .dmn-toggle-knob {
  transform: translateX(13px);
}
.dmn-kb-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--dmn-text-2);
}
.dmn-kb-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #94A3B8;
}
.dmn-kb-status.listening {
  color: #059669;
}
.dmn-kb-status-dot.listening {
  background: var(--dmn-green);
}
.dmn-kb-status.checking {
  color: var(--dmn-accent);
}
.dmn-kb-status-dot.checking {
  background: var(--dmn-accent);
}

/* Colored file-type pill strip */
.dmn-kb-section {
  padding: 8px 13px;
  border-bottom: 1px solid var(--dmn-border);
  background: var(--dmn-surface);
  flex-shrink: 0;
}
.dmn-kb-section-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 7px;
}
.dmn-kb-section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--dmn-text-2);
}
.dmn-kb-pill-row {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
  align-items: center;
  overflow-x: auto;
  padding-bottom: 2px;
}
.dmn-file-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 190px;
  padding: 3px 9px 3px 6px;
  border-radius: 7px;
  font-size: 11.5px;
  font-weight: 500;
  background: var(--dmn-surface-subtle);
  border: 1px solid var(--dmn-border);
  color: var(--dmn-text-1);
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.dmn-file-pill:hover {
  border-color: var(--dmn-border-strong);
  background: var(--dmn-surface);
}
.dmn-file-pill-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.dmn-ext-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 4px;
  border-radius: 4px;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  flex-shrink: 0;
}
.dmn-ext-tag.pdf { background: #FEE2E2; color: #DC2626; }
.dmn-ext-tag.xlsx, .dmn-ext-tag.xls, .dmn-ext-tag.csv { background: #DCFCE7; color: #15803D; }
.dmn-ext-tag.docx, .dmn-ext-tag.doc { background: #DBEAFE; color: #1D4ED8; }
.dmn-ext-tag.pptx, .dmn-ext-tag.ppt { background: #FFEDD5; color: #C2410C; }
.dmn-ext-tag.other { background: #E2E8F0; color: #475569; }
.dmn-ext-tag.remote { background: #E0F2FE; color: #0369A1; }

.dmn-remote-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid rgba(2, 132, 199, 0.28);
  background: rgba(14, 165, 233, 0.09);
  color: #0369A1;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dmn-remote-pill:hover {
  background: rgba(14, 165, 233, 0.16);
  border-color: rgba(2, 132, 199, 0.45);
}
.dmn-remote-pill.off {
  background: var(--dmn-surface-subtle);
  border-color: var(--dmn-border);
  color: var(--dmn-text-3);
}
.dmn-remote-pill.setup {
  background: var(--dmn-surface);
  border-color: var(--dmn-border-strong);
  color: var(--dmn-text-2);
}
.dmn-remote-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #0EA5E9;
  flex-shrink: 0;
}
.dmn-remote-pill.off .dmn-remote-dot {
  background: #94A3B8;
}

.dmn-dropzone {
  border: 1.5px dashed rgba(37, 99, 235, 0.32);
  border-radius: 10px;
  padding: 12px;
  text-align: center;
  font-size: 12px;
  color: var(--dmn-text-2);
  background: rgba(37, 99, 235, 0.025);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
  margin-bottom: 8px;
}
.dmn-dropzone:hover, .dmn-dropzone.dragging {
  border-color: var(--dmn-accent);
  background: rgba(37, 99, 235, 0.07);
  color: var(--dmn-accent);
}
.dmn-kb-doc-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 150px;
  overflow-y: auto;
}
.dmn-kb-doc {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--dmn-border);
  background: var(--dmn-surface-subtle);
}
.dmn-kb-doc-body {
  flex: 1;
  min-width: 0;
}
.dmn-kb-doc-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dmn-text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dmn-kb-doc-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 2px;
  font-size: 11px;
  color: var(--dmn-text-3);
}
.dmn-kb-warn {
  margin-top: 3px;
  font-size: 11px;
  color: #B45309;
  background: rgba(245, 158, 11, 0.14);
  border-radius: 5px;
  padding: 2px 6px;
}

.dmn-pack-drawer {
  padding: 10px 13px;
  border-bottom: 1px solid var(--dmn-border);
  background: var(--dmn-meta-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.dmn-pack-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--dmn-border);
  background: var(--dmn-surface);
}

/* Meeting Assistant Q -> A cards */
.dmn-assist-card {
  padding: 12px 13px;
  border-radius: 12px;
  border: 1px solid var(--dmn-border);
  background: var(--dmn-surface);
  box-shadow: var(--dmn-shadow-card);
  margin-bottom: 10px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.dmn-assist-card:hover {
  border-color: var(--dmn-border-strong);
  box-shadow: 0 3px 12px rgba(15, 23, 42, 0.055);
}
.dmn-assist-card.searching {
  border-color: rgba(79, 70, 229, 0.3);
  background: linear-gradient(180deg, rgba(79, 70, 229, 0.03) 0%, var(--dmn-surface) 60%);
}
.dmn-assist-card.not-found {
  background: var(--dmn-surface);
}
.dmn-assist-head {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
  font-size: 11px;
  color: var(--dmn-text-3);
  font-variant-numeric: tabular-nums;
}
.dmn-assist-card-del {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--dmn-text-3);
  cursor: pointer;
  padding: 1px 5px;
  border-radius: 5px;
  opacity: 0;
  transition: opacity 0.12s ease, background 0.12s ease;
}
.dmn-assist-card:hover .dmn-assist-card-del {
  opacity: 1;
}
.dmn-assist-card-del:hover {
  color: var(--dmn-red);
  background: var(--dmn-red-soft);
}
.dmn-qa-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-bottom: 8px;
}
.dmn-qa-row:last-of-type {
  margin-bottom: 0;
}
.dmn-qa-badge-q, .dmn-qa-badge-a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 700;
  flex-shrink: 0;
  margin-top: 1px;
}
.dmn-qa-badge-q {
  background: var(--dmn-indigo);
  color: #FFFFFF;
}
.dmn-qa-badge-a {
  background: var(--dmn-green);
  color: #FFFFFF;
}
.dmn-qa-badge-a.muted {
  background: #94A3B8;
  color: #FFFFFF;
}
.dmn-assist-q {
  flex: 1;
  min-width: 0;
  font-weight: 700;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dmn-text-1);
}
.dmn-assist-a {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  line-height: 1.62;
  color: var(--dmn-green-text);
  white-space: pre-wrap;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--dmn-green-bg);
  border: 1px solid var(--dmn-green-border);
}
.dmn-assist-a.searching {
  color: var(--dmn-text-1);
  background: var(--dmn-surface-subtle);
  border-color: rgba(79, 70, 229, 0.22);
}
.dmn-assist-a.not-found {
  flex: 0 1 auto;
  display: inline-flex;
  align-items: center;
  color: var(--dmn-text-2);
  font-size: 12px;
  font-weight: 500;
  padding: 4px 11px;
  border-radius: 999px;
  background: var(--dmn-surface-track);
  border: 1px dashed var(--dmn-border-strong);
}
.dmn-streaming-cursor {
  display: inline-block;
  width: 6px;
  height: 14px;
  margin-left: 3px;
  vertical-align: -2px;
  border-radius: 1px;
  background: var(--dmn-accent);
  animation: dmnPulse 0.8s ease-in-out infinite;
}

/* Integrated citation + copy/pin footer bar */
.dmn-cite-bar {
  margin-top: 9px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--dmn-surface-subtle);
  border: 1px solid var(--dmn-border);
}
.dmn-cite-top {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.dmn-cite-links {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dmn-cite-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  text-align: left;
  padding: 1px 0;
  border: none;
  background: transparent;
  color: var(--dmn-text-1);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.dmn-cite-btn:hover {
  color: var(--dmn-accent);
}
.dmn-cite-excerpt {
  margin-top: 4px;
  padding: 5px 8px;
  border-radius: 5px;
  font-size: 11.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  color: var(--dmn-text-2);
  border-left: 2px solid rgba(79, 70, 229, 0.35);
  background: rgba(15, 23, 42, 0.02);
}
.dmn-cite-ops {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: 11.5px;
}
.dmn-inline-op {
  border: none;
  background: transparent;
  color: var(--dmn-text-2);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  padding: 1px 3px;
  border-radius: 4px;
}
.dmn-inline-op:hover:not(:disabled) {
  color: var(--dmn-accent);
  background: rgba(37, 99, 235, 0.08);
}
.dmn-inline-op:disabled {
  color: var(--dmn-green);
  cursor: default;
}
.dmn-op-sep {
  width: 1px;
  height: 11px;
  background: var(--dmn-border-strong);
}

/* Floating rounded bottom composer (with paper-plane button) */
.dmn-float-composer {
  padding: 9px 12px 11px;
  background: var(--dmn-panel-bg);
  flex-shrink: 0;
}
.dmn-float-box {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 12px;
  border-radius: 12px;
  background: var(--dmn-surface);
  border: 1px solid var(--dmn-border-strong);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.05);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.dmn-float-box:focus-within {
  border-color: rgba(37, 99, 235, 0.55);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.11);
}
.dmn-float-box textarea {
  flex: 1;
  border: none;
  background: transparent;
  outline: none;
  resize: none;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dmn-text-1);
  min-height: 24px;
  max-height: 80px;
  padding: 2px 0;
}
.dmn-send-btn {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: none;
  background: var(--dmn-accent);
  color: #FFFFFF;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.3);
  transition: background 0.12s ease, opacity 0.12s ease;
}
.dmn-send-btn:hover:not(:disabled) {
  background: #1D4ED8;
}
.dmn-send-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.dmn-composer {
  padding: 10px 12px;
  border-top: 1px solid var(--dmn-border);
  display: flex;
  gap: 8px;
  align-items: flex-end;
  flex-shrink: 0;
  background: var(--dmn-panel-bg);
}
.dmn-composer textarea {
  flex: 1;
  resize: none;
  min-height: 36px;
  max-height: 100px;
}

/* Export dropdown */
.dmn-dropdown-wrap {
  position: relative;
}
.dmn-dropdown {
  position: absolute;
  right: 0;
  top: calc(100% + 5px);
  z-index: 40;
  min-width: 185px;
  padding: 5px;
  border-radius: 10px;
  border: 1px solid var(--dmn-border-strong);
  background: var(--dmn-surface);
  box-shadow: 0 10px 30px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dmn-dropdown-item {
  border: none;
  background: transparent;
  color: var(--dmn-text-1);
  text-align: left;
  padding: 7px 10px;
  border-radius: 7px;
  font-size: 12px;
  cursor: pointer;
}
.dmn-dropdown-item:hover:not(:disabled) {
  background: var(--dmn-surface-subtle);
}
.dmn-dropdown-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Multi-source remote KB settings item & web fallback visual distinction */
.dmn-rkb-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid rgba(2, 132, 199, 0.22);
  background: var(--dmn-surface-subtle);
}
.dmn-rkb-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dmn-web-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgba(2, 132, 199, 0.3);
  background: #F0F9FF;
  color: #0369A1;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
}
.dmn-web-pill:hover {
  background: #E0F2FE;
}
.dmn-web-pill.off {
  background: var(--dmn-surface-track);
  border-color: var(--dmn-border);
  color: var(--dmn-text-3);
}
.dmn-web-pill.setup {
  border-style: dashed;
  background: transparent;
  color: var(--dmn-text-2);
  border-color: var(--dmn-border-strong);
}
.dmn-assist-card.web-answered {
  border-color: #BAE6FD;
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.04) 0%, var(--dmn-surface) 46%);
}
.dmn-web-fallback-banner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #0369A1;
  background: #E0F2FE;
  border: 1px solid #BAE6FD;
}
.dmn-qa-badge-a.web {
  background: #0284C7;
  color: #FFFFFF;
}
.dmn-assist-a.web {
  color: #0C4A6E;
  background: #F0F9FF;
  border-color: #BAE6FD;
}
.dmn-ext-tag.web {
  background: #0284C7;
  color: #FFFFFF;
}
.dmn-cite-link {
  color: #0369A1;
  text-decoration: none;
  word-break: break-word;
}
.dmn-cite-link:hover {
  text-decoration: underline;
}
.dmn-assist-card.llm-answered {
  border-color: rgba(99, 102, 241, 0.34);
  background: linear-gradient(180deg, rgba(99, 102, 241, 0.045) 0%, var(--dmn-surface) 48%);
}
.dmn-llm-fallback-banner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #4338CA;
  background: #EEF2FF;
  border: 1px solid #C7D2FE;
}
.dmn-qa-badge-a.llm {
  background: #4F46E5;
  color: #FFFFFF;
  font-size: 10px;
}
.dmn-assist-a.llm {
  color: #312E81;
  background: #F5F3FF;
  border-color: #DDD6FE;
}
@media (prefers-color-scheme: dark) {
  .dmn-web-pill {
    background: rgba(2, 132, 199, 0.16);
    border-color: rgba(56, 189, 248, 0.35);
    color: #7DD3FC;
  }
  .dmn-assist-card.web-answered {
    border-color: rgba(56, 189, 248, 0.35);
    background: linear-gradient(180deg, rgba(14, 165, 233, 0.08) 0%, var(--dmn-surface) 50%);
  }
  .dmn-web-fallback-banner {
    background: rgba(2, 132, 199, 0.18);
    border-color: rgba(56, 189, 248, 0.35);
    color: #7DD3FC;
  }
  .dmn-assist-a.web {
    background: rgba(2, 132, 199, 0.12);
    border-color: rgba(56, 189, 248, 0.32);
    color: #E0F2FE;
  }
  .dmn-cite-link {
    color: #7DD3FC;
  }
  .dmn-assist-card.llm-answered {
    border-color: rgba(129, 140, 248, 0.38);
    background: linear-gradient(180deg, rgba(99, 102, 241, 0.1) 0%, var(--dmn-surface) 50%);
  }
  .dmn-llm-fallback-banner {
    background: rgba(99, 102, 241, 0.2);
    border-color: rgba(129, 140, 248, 0.38);
    color: #C7D2FE;
  }
  .dmn-assist-a.llm {
    background: rgba(99, 102, 241, 0.12);
    border-color: rgba(129, 140, 248, 0.32);
    color: #E0E7FF;
  }
}
`

export function ensureStylesInjected() {
  if (typeof document === 'undefined') return
  const existing = document.getElementById(STYLE_ELEMENT_ID)
  if (existing) {
    if (existing.textContent !== CSS_TEXT) existing.textContent = CSS_TEXT
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = CSS_TEXT
  document.head.appendChild(style)
}
