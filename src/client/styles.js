/**
 * Idempotent style injector using DeepSeek Harness design system tokens
 * (`--dsw-alias-*`) with clean fallbacks for both light and dark themes.
 */

const STYLE_ELEMENT_ID = 'dsh-meeting-notes-styles'

const CSS_TEXT = `
.dmn-root {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-base, #ffffff);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
}
.dmn-root *, .dmn-root *::before, .dmn-root *::after {
  box-sizing: border-box;
}

/* Left meeting history drawer */
.dmn-sidebar {
  width: 248px;
  min-width: 220px;
  max-width: 280px;
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.18));
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 96%, var(--dsw-alias-label-primary, #000) 4%);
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
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.15));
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
  color: var(--dsw-alias-label-primary, inherit);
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
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.12s ease, border-color 0.12s ease;
  position: relative;
}
.dmn-meeting-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.09));
}
.dmn-meeting-item.active {
  background: var(--dsw-alias-interactive-bg-hover, rgba(37,99,235,0.1));
  border-color: var(--dsw-alias-border-l2, rgba(37,99,235,0.28));
}
.dmn-meeting-item-title {
  font-weight: 500;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-right: 22px;
}
.dmn-meeting-item-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #6e7781);
}
.dmn-meeting-item-del {
  position: absolute;
  top: 8px;
  right: 6px;
  opacity: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #6e7781);
  cursor: pointer;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 12px;
}
.dmn-meeting-item:hover .dmn-meeting-item-del {
  opacity: 1;
}
.dmn-meeting-item-del:hover {
  color: var(--dsw-alias-state-error-primary, #dc2626);
  background: rgba(220,38,38,0.1);
}

/* Main workspace */
.dmn-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Top control bar */
.dmn-topbar {
  padding: 10px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.18));
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.dmn-topbar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dmn-title-input {
  flex: 1;
  min-width: 160px;
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  padding: 4px 8px;
  outline: none;
}
.dmn-title-input:hover {
  border-color: var(--dsw-alias-border-l1, rgba(127,127,127,0.22));
}
.dmn-title-input:focus {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  background: var(--dsw-specific-input-major, transparent);
}

/* Buttons & inputs */
.dmn-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25));
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
}
.dmn-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.1));
}
.dmn-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.dmn-btn-primary {
  background: var(--dsw-alias-button-primary-fill, #2563eb);
  border-color: transparent;
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
}
.dmn-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, #1d4ed8);
}
.dmn-btn-record {
  background: #dc2626;
  border-color: transparent;
  color: #ffffff;
}
.dmn-btn-record:hover:not(:disabled) {
  background: #b91c1c;
}
.dmn-btn-sm {
  padding: 3px 8px;
  font-size: 11.5px;
  border-radius: 6px;
}
.dmn-btn-icon {
  padding: 5px 7px;
}

.dmn-select, .dmn-input, .dmn-textarea {
  font-family: inherit;
  font-size: 12px;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-specific-input-major, transparent);
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25));
  border-radius: 7px;
  padding: 5px 8px;
  outline: none;
}
.dmn-select:focus, .dmn-input:focus, .dmn-textarea:focus {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
}

/* Status pill & waveform */
.dmn-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.2));
  color: var(--dsw-alias-label-secondary, #57606a);
}
.dmn-status-pill.recording {
  border-color: rgba(220,38,38,0.35);
  background: rgba(220,38,38,0.1);
  color: #ef4444;
}
.dmn-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
.dmn-status-pill.recording .dmn-dot {
  animation: dmnPulse 1.2s ease-in-out infinite;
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
  padding: 0 4px;
}
.dmn-wave-bar {
  width: 2.5px;
  border-radius: 2px;
  background: var(--dsw-alias-state-business-primary, #2563eb);
  transition: height 0.08s ease;
}
.dmn-wave.recording .dmn-wave-bar {
  background: #ef4444;
}

.dmn-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.1));
  color: var(--dsw-alias-label-secondary, #57606a);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Error / toast banner */
.dmn-banner {
  padding: 7px 14px;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.15));
}
.dmn-banner.error {
  background: rgba(220,38,38,0.09);
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.dmn-banner.info {
  background: rgba(37,99,235,0.08);
  color: var(--dsw-alias-state-business-primary, #2563eb);
}

/* Two-column split body */
.dmn-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(300px, 1.15fr) minmax(300px, 1fr);
}
@media (max-width: 900px) {
  .dmn-body {
    grid-template-columns: 1fr;
    grid-template-rows: 1fr 1fr;
  }
}

/* Transcript pane */
.dmn-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.dmn-pane-left {
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.18));
}
.dmn-pane-head {
  padding: 9px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14));
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.dmn-pane-title {
  font-weight: 600;
  font-size: 13px;
}
.dmn-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
}

.dmn-empty {
  padding: 28px 18px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary, #6e7781);
  font-size: 12.5px;
  line-height: 1.7;
}

/* Segment card */
.dmn-seg {
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid transparent;
  margin-bottom: 6px;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dmn-seg:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.06));
  border-color: var(--dsw-alias-border-l1, rgba(127,127,127,0.14));
}
.dmn-seg.starred {
  border-color: rgba(245,158,11,0.45);
  background: rgba(245,158,11,0.07);
}
.dmn-seg-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #6e7781);
}
.dmn-seg-time {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.1));
}
.dmn-seg-speaker {
  font-weight: 600;
  color: var(--dsw-alias-state-business-primary, #2563eb);
  cursor: pointer;
}
.dmn-seg-actions {
  margin-left: auto;
  display: inline-flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.dmn-seg:hover .dmn-seg-actions, .dmn-seg.starred .dmn-seg-actions {
  opacity: 1;
}
.dmn-seg-text {
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--dsw-alias-label-primary, inherit);
  white-space: pre-wrap;
  word-break: break-word;
  cursor: text;
}
.dmn-seg-footer {
  padding: 6px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.14));
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary, #6e7781);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

/* Right AI tabs */
.dmn-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.16));
  flex-shrink: 0;
}
.dmn-tab {
  padding: 6px 11px 8px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #57606a);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.dmn-tab:hover {
  color: var(--dsw-alias-label-primary, inherit);
}
.dmn-tab.active {
  color: var(--dsw-alias-state-business-primary, #2563eb);
  border-bottom-color: var(--dsw-alias-state-business-primary, #2563eb);
}

/* Summary cards */
.dmn-card {
  padding: 11px 13px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.18));
  margin-bottom: 10px;
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 98%, var(--dsw-alias-label-primary, #000) 2%);
}
.dmn-card-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary, #57606a);
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dmn-topic {
  padding: 6px 0;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.12));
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
}
.dmn-topic-detail {
  margin-top: 2px;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary, #57606a);
  white-space: pre-wrap;
}
.dmn-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12.5px;
}
.dmn-pre {
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.65;
  margin: 0;
}

/* Ask chips & Q&A bubbles */
.dmn-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}
.dmn-chip {
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.22));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #57606a);
  font-size: 11.5px;
  cursor: pointer;
}
.dmn-chip:hover {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.dmn-qa-q {
  font-weight: 600;
  font-size: 12.5px;
  margin-bottom: 6px;
}
.dmn-qa-a {
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  color: var(--dsw-alias-label-primary, inherit);
}

.dmn-composer {
  padding: 10px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.16));
  display: flex;
  gap: 8px;
  align-items: flex-end;
  flex-shrink: 0;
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
  top: calc(100% + 4px);
  z-index: 30;
  min-width: 180px;
  padding: 4px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25));
  background: var(--dsw-alias-bg-base, #ffffff);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dmn-dropdown-item {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  text-align: left;
  padding: 7px 10px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
}
.dmn-dropdown-item:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.1));
}
.dmn-dropdown-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
`

export function ensureStylesInjected() {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ELEMENT_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = CSS_TEXT
  document.head.appendChild(style)
}
