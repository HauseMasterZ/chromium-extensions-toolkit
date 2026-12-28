(() => {
  'use strict';

  if (window.__ctoolkitAgentMailPopup) {
    return;
  }

  const HOST_ID = 'ctoolkit-agent-mail-host';
  const IS_STANDALONE = document.documentElement?.getAttribute('data-ctoolkit-standalone-popup') === 'true';

  const SANITIZER_ELEMENTS = [
    'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code', 'col',
    'colgroup', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em', 'figcaption',
    'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins',
    'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'small', 'span', 'strong', 'sub',
    'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul'
  ];

  const SANITIZER_ATTRIBUTES = [
    'alt', 'colspan', 'dir', 'height', 'href', 'rowspan', 'src', 'title', 'width'
  ];

  const STYLES = `
    :host {
      all: initial;
      color-scheme: dark;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-weight: 400;
      font-style: normal;
      color: #f7f7fa;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
    }
    .card, .card * {
      box-sizing: border-box;
      font-family: inherit;
    }
    .card {
      --bg-color: #070709;
      --surface-color: #0e0e12;
      --surface-hover: #262630;
      --surface-elevated: #18181f;
      --border-color: #5d5d6b;
      --border-subtle: #2f2f39;
      --text-main: #f7f7fa;
      --text-strong: #ececf2;
      --text-secondary: #bcbcc8;
      --text-placeholder: #9d9dab;
      --accent-color: #994679;
      --accent-hover: #a64d84;
      --accent-text: #e09ec6;
      --toggle-bg: #3f3f4a;
      --danger-color: #f87171;
      --danger-text: #fecaca;
      --danger-bg: rgba(239, 68, 68, 0.22);
      --ok-color: #6ee79c;
      --warn-color: #fcd34d;
      --input-bg: #1b1b22;
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;

      display: flex;
      flex-direction: column;
      position: relative;
      width: 702px;
      height: min(913px, calc(100vh - 36px));
      max-width: calc(100vw - 36px);
      max-height: calc(100vh - 36px);
      color-scheme: dark;
      background-color: var(--bg-color);
      color: var(--text-main);
      border: 1px solid var(--border-color);
      border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.78), 0 2px 8px rgba(0, 0, 0, 0.5);
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 400;
      line-height: 1.48;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
      overflow: hidden;
      outline: none;
    }
    .card ::selection {
      background-color: rgba(166, 77, 132, 0.55);
      color: #ffffff;
    }
    .card * {
      scrollbar-color: var(--border-color) var(--surface-color);
      scrollbar-width: thin;
    }
    .card:focus {
      outline: none;
    }
    .card.standalone {
      width: 100vw;
      height: 100vh;
      max-width: 100vw;
      max-height: 100vh;
      border: 0;
      border-radius: 0;
      box-shadow: none;
    }
    .card button,
    .card input,
    .card textarea,
    .card select {
      font-family: inherit;
      font-size: inherit;
    }
    .card code,
    .card pre {
      font-family: var(--font-mono);
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 10px 10px 14px;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-color);
      flex-shrink: 0;
    }
    .header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }
    .header-title {
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: var(--text-main);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .header-title.copyable {
      cursor: pointer;
    }
    .header-title.copyable:hover {
      color: var(--accent-text);
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .icon-btn {
      appearance: none;
      background: transparent;
      border: 1px solid transparent;
      color: var(--text-secondary);
      border-radius: 5px;
      padding: 5px 9px;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.2;
      cursor: pointer;
      white-space: nowrap;
    }
    .icon-btn:hover:not(:disabled) {
      color: var(--text-main);
      background-color: var(--surface-hover);
      border-color: var(--border-color);
    }
    .icon-btn:focus-visible,
    .nav-tab:focus-visible,
    .btn:focus-visible,
    .chip:focus-visible,
    .field:focus-visible {
      outline: 2px solid var(--accent-text);
      outline-offset: 1px;
    }
    .icon-btn:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .icon-btn.close-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      padding: 0;
      margin-left: 3px;
      border-radius: 7px;
      background-color: var(--surface-elevated);
      border: 1px solid var(--border-color);
      color: var(--text-strong);
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.12s ease;
    }
    .icon-btn.close-btn svg {
      width: 15px;
      height: 15px;
      display: block;
      pointer-events: none;
    }
    .icon-btn.close-btn:hover:not(:disabled) {
      color: #ffffff;
      background-color: rgba(239, 68, 68, 0.28);
      border-color: rgba(248, 113, 113, 0.8);
    }
    .icon-btn.close-btn:active:not(:disabled) {
      transform: scale(0.95);
      background-color: rgba(239, 68, 68, 0.38);
    }
    .icon-btn.close-btn:focus-visible {
      outline: 2px solid var(--accent-text);
      outline-offset: 1px;
    }
    .banner {
      display: none;
      padding: 7px 12px;
      font-size: 12.5px;
      line-height: 1.4;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-elevated);
      color: var(--text-strong);
      word-break: break-word;
      flex-shrink: 0;
    }
    .banner.visible {
      display: block;
    }
    .banner.error {
      color: #fecaca;
      background-color: rgba(239, 68, 68, 0.14);
      border-bottom-color: rgba(248, 113, 113, 0.5);
    }
    .banner.ok {
      color: #86efac;
      background-color: rgba(74, 222, 128, 0.12);
      border-bottom-color: rgba(110, 231, 156, 0.45);
    }
    .toast {
      position: absolute;
      top: 12px;
      left: 50%;
      transform: translate(-50%, -8px);
      z-index: 20;
      max-width: calc(100% - 28px);
      padding: 6px 14px;
      border-radius: 999px;
      border: 1px solid rgba(110, 231, 156, 0.55);
      background-color: rgba(20, 24, 22, 0.96);
      color: #dcfce7;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.3;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.65);
      opacity: 0;
      visibility: hidden;
      transition: opacity 0.28s ease, transform 0.28s ease, visibility 0.28s ease;
    }
    .toast.visible {
      opacity: 1;
      transform: translate(-50%, 0);
      visibility: visible;
    }
    .toast.error {
      border-color: rgba(248, 113, 113, 0.65);
      background-color: rgba(32, 18, 18, 0.96);
      color: #fecaca;
    }
    .nav-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 10px;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-color);
      flex-shrink: 0;
      overflow-x: auto;
    }
    .nav-tab {
      appearance: none;
      background: transparent;
      border: 0;
      color: var(--text-secondary);
      font-size: 12.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      padding: 8px 11px;
      cursor: pointer;
      white-space: nowrap;
      border-bottom: 2px solid transparent;
      transition: color 0.15s, border-color 0.15s, background-color 0.15s;
    }
    .nav-tab:hover:not(:disabled) {
      color: var(--text-main);
      background-color: rgba(255, 255, 255, 0.04);
    }
    .nav-tab.active {
      color: var(--text-main);
      background-color: rgba(153, 70, 121, 0.14);
      border-bottom-color: var(--accent-text);
    }
    .nav-tab:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .nav-count {
      color: var(--text-secondary);
      font-weight: 500;
      margin-left: 4px;
    }
    .content {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .view {
      display: none;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .view.active {
      display: flex;
    }
    .mailbox-split {
      display: flex;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .mailbox-pane-left {
      flex: 0 0 43%;
      min-width: 210px;
      max-width: 318px;
      border-right: 1px solid var(--border-color);
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }
    .mailbox-pane-left .list {
      overflow-y: auto;
      min-height: 0;
    }
    .mailbox-pane-right {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
      background-color: var(--bg-color);
    }
    .reader-pane {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .list-item.selected {
      background-color: #211720;
      border-left: 3px solid var(--accent-text);
      padding-left: 9px;
    }
    .btn {
      appearance: none;
      background-color: var(--surface-elevated);
      border: 1px solid var(--border-color);
      color: var(--text-main);
      border-radius: 5px;
      padding: 5px 10px;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.25;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.15s, border-color 0.15s;
    }
    .btn:hover:not(:disabled) {
      background-color: var(--surface-hover);
      border-color: #777787;
    }
    .btn:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .btn.primary {
      background-color: var(--accent-color);
      border-color: var(--accent-text);
      color: #ffffff;
    }
    .btn.primary:hover:not(:disabled) {
      background-color: var(--accent-hover);
      border-color: #f0b9da;
    }
    .btn.danger {
      color: var(--danger-text);
      border-color: rgba(248, 113, 113, 0.55);
    }
    .btn.danger:hover:not(:disabled) {
      background-color: rgba(239, 68, 68, 0.16);
      border-color: var(--danger-color);
    }
    .btn.danger.armed {
      background-color: var(--danger-bg);
      border-color: var(--danger-color);
      color: #ffffff;
    }
    .btn.active {
      border-color: var(--accent-text);
      color: #ffffff;
      background-color: rgba(153, 70, 121, 0.3);
    }
    .btn.sm {
      padding: 3px 8px;
      font-size: 12px;
    }
    .field {
      width: 100%;
      background-color: var(--input-bg);
      border: 1px solid var(--border-color);
      border-radius: 5px;
      color: var(--text-main);
      padding: 6px 9px;
      font-size: 13px;
      line-height: 1.45;
      outline: none;
    }
    .field:focus {
      border-color: var(--accent-text);
    }
    .field::placeholder {
      color: var(--text-placeholder);
      opacity: 1;
    }
    textarea.field {
      resize: vertical;
      min-height: 112px;
      line-height: 1.5;
    }
    .panel {
      padding: 9px 11px;
      border-bottom: 1px solid var(--border-subtle);
      background-color: var(--surface-color);
      display: flex;
      flex-direction: column;
      gap: 7px;
      flex-shrink: 0;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .row-wrap {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
    }
    .muted {
      color: var(--text-secondary);
      font-size: 12.5px;
      line-height: 1.45;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--border-color);
      background-color: var(--surface-elevated);
      color: var(--text-strong);
      text-transform: uppercase;
      letter-spacing: 0.25px;
      white-space: nowrap;
    }
    .badge.ok {
      color: var(--ok-color);
      border-color: rgba(110, 231, 156, 0.55);
      background-color: rgba(74, 222, 128, 0.08);
    }
    .badge.warn {
      color: var(--warn-color);
      border-color: rgba(252, 211, 77, 0.55);
      background-color: rgba(251, 191, 36, 0.08);
    }
    .badge.error {
      color: var(--danger-text);
      border-color: rgba(248, 113, 113, 0.6);
      background-color: rgba(239, 68, 68, 0.1);
    }
    .create-options {
      display: none;
      flex-direction: column;
      gap: 6px;
      padding-top: 3px;
    }
    .create-options.open {
      display: flex;
    }
    .list {
      display: flex;
      flex-direction: column;
      flex: 1;
      overflow-y: auto;
      min-height: 0;
    }
    .list-item {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 9px 12px;
      border-bottom: 1px solid var(--border-subtle);
      cursor: pointer;
      transition: background-color 0.12s;
    }
    .list-item:hover {
      background-color: var(--surface-hover);
    }
    .list-item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .list-item-primary {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--text-main);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .list-item-subject {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-strong);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .list-item-preview {
      font-size: 12.5px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .list-item-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .list-item-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .schedule-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 3px;
      padding-top: 6px;
      border-top: 1px solid var(--border-subtle);
    }
    .chip {
      appearance: none;
      background-color: var(--surface-elevated);
      border: 1px solid var(--border-color);
      color: var(--text-secondary);
      border-radius: 999px;
      padding: 3px 9px;
      font-size: 11.5px;
      font-weight: 600;
      line-height: 1.25;
      cursor: pointer;
    }
    .chip:hover {
      color: var(--text-main);
      background-color: var(--surface-hover);
    }
    .chip.active {
      color: #ffffff;
      border-color: var(--accent-text);
      background-color: rgba(153, 70, 121, 0.34);
    }
    .empty-state {
      padding: 24px 14px;
      text-align: center;
      color: var(--text-secondary);
      font-size: 13.5px;
      line-height: 1.5;
    }
    .reader-meta {
      padding: 10px 12px;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-color);
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex-shrink: 0;
    }
    .reader-subject {
      font-size: 15px;
      font-weight: 700;
      line-height: 1.35;
      color: var(--text-main);
      overflow-wrap: break-word;
    }
    .reader-line {
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--text-secondary);
      overflow-wrap: break-word;
    }
    .reader-line strong {
      color: var(--text-strong);
      font-weight: 600;
    }
    .reader-body-wrap {
      flex: 1;
      overflow-y: auto;
      padding: 12px 14px;
      background-color: var(--bg-color);
      overflow-wrap: break-word;
    }
    .reader-body-text {
      white-space: pre-wrap;
      font-size: 14px;
      line-height: 1.58;
      color: var(--text-strong);
    }
    .reader-body-html {
      font-size: 14px;
      line-height: 1.58;
      color: var(--text-strong);
      max-width: 100%;
      overflow-x: auto;
    }
    .reader-body-html a {
      color: var(--accent-text);
      text-decoration: underline;
    }
    .reader-body-html img {
      max-width: 100%;
      height: auto;
      border-radius: 4px;
    }
    .reader-body-html table {
      border-collapse: collapse;
      max-width: 100%;
    }
    .reader-body-html th,
    .reader-body-html td {
      border: 1px solid var(--border-color);
      padding: 4px 7px;
    }
    .reader-body-html blockquote {
      margin: 6px 0;
      padding-left: 10px;
      border-left: 2px solid var(--border-color);
      color: var(--text-secondary);
    }
    .reader-body-html pre,
    .reader-body-html code {
      background-color: var(--surface-elevated);
      color: var(--text-main);
      border-radius: 4px;
      padding: 1px 5px;
      font-family: var(--font-mono);
      font-size: 12.5px;
    }
    .reader-body-html pre {
      padding: 8px 10px;
      overflow-x: auto;
    }
    .attachments {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-elevated);
      flex-shrink: 0;
    }
    .attachment-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: 1px solid var(--border-color);
      background-color: var(--surface-color);
      color: var(--text-strong);
      border-radius: 4px;
      padding: 3px 7px;
      font-size: 12px;
    }
    .setup-box {
      padding: 14px 12px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .perm-list {
      font-size: 12px;
      color: var(--text-secondary);
      background-color: var(--surface-color);
      border: 1px solid var(--border-color);
      border-radius: 6px;
      padding: 9px 10px;
      line-height: 1.55;
    }
    .perm-list strong {
      color: var(--text-main);
    }
    .perm-list code {
      color: var(--text-main);
      background-color: var(--surface-elevated);
      padding: 1px 4px;
      border-radius: 3px;
      font-family: var(--font-mono);
      font-weight: 500;
      font-size: 11.5px;
    }
    .compose-form {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
    }
    .checkbox-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12.5px;
      color: var(--text-strong);
      cursor: pointer;
    }
    .key-pool-list {
      display: flex;
      flex-direction: column;
      gap: 7px;
      max-height: 360px;
      overflow-y: auto;
    }
    .key-pool-item {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 9px 10px;
      border: 1px solid var(--border-color);
      border-radius: 6px;
      background-color: var(--surface-elevated);
    }
    .key-pool-item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .key-pool-name {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text-main);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .key-pool-suffix {
      font-size: 12px;
      color: var(--text-secondary);
      font-weight: 400;
      margin-left: 5px;
    }
    .key-pool-meta {
      font-size: 12px;
      line-height: 1.4;
      color: var(--text-secondary);
      overflow-wrap: break-word;
    }
    .key-select {
      width: auto;
      max-width: 185px;
      min-width: 115px;
      flex-shrink: 0;
      padding: 6px 8px;
      cursor: pointer;
    }
    .account-group {
      display: flex;
      flex-direction: column;
      border-bottom: 1px solid var(--border-color);
    }
    .account-group-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 7px 12px;
      background-color: var(--surface-elevated);
      border-bottom: 1px solid var(--border-subtle);
      position: sticky;
      top: 0;
      z-index: 1;
    }
    .account-group-title {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 12.5px;
      font-weight: 700;
      color: var(--text-main);
    }
    .account-group-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .account-group-note {
      padding: 9px 12px;
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--text-secondary);
      background-color: var(--bg-color);
      border-bottom: 1px solid var(--border-subtle);
    }
    .account-group-note.error {
      color: var(--danger-text);
      background-color: rgba(239, 68, 68, 0.1);
    }
    .domain-setting-box {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding-top: 10px;
      margin-top: 2px;
      border-top: 1px solid var(--border-color);
    }
    .domain-input-wrap {
      display: flex;
      align-items: center;
      flex: 1;
      min-width: 0;
      background-color: var(--input-bg);
      border: 1px solid var(--border-color);
      border-radius: 5px;
      padding: 0 0 0 9px;
    }
    .domain-input-wrap:focus-within {
      border-color: var(--accent-text);
    }
    .domain-prefix {
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 600;
      user-select: none;
    }
    .domain-input-wrap .field.domain-field {
      border: 0;
      background: transparent;
      padding-left: 3px;
    }
    .domain-input-wrap.is-full-email {
      padding-left: 0;
    }
    .domain-input-wrap.is-full-email .domain-prefix {
      display: none;
    }
    .domain-input-wrap.is-full-email .field.domain-field {
      padding-left: 9px;
    }
    .combos-box {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      flex: 1;
      min-height: 0;
    }
    .combo-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      overflow-y: auto;
      min-height: 0;
      flex: 1;
      padding-right: 2px;
    }
    .combo-item {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 11px;
      border: 1px solid var(--border-color);
      border-radius: 6px;
      background-color: var(--surface-elevated);
    }
    .combo-item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }
    .combo-origin {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text-main);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .combo-time {
      font-size: 11.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .combo-fields {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 7px 9px;
      border-radius: 5px;
      background-color: var(--surface-color);
      border: 1px solid var(--border-subtle);
    }
    .combo-field-row {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
      font-size: 12.5px;
      line-height: 1.4;
    }
    .combo-field-label {
      width: 62px;
      flex-shrink: 0;
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .combo-field-val {
      min-width: 0;
      flex: 1;
      color: var(--text-main);
      font-family: var(--font-mono);
      font-size: 12.5px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      user-select: all;
    }
    .combo-field-val.masked {
      user-select: none;
      letter-spacing: 1px;
      color: var(--text-secondary);
    }
    .combo-field-val.url-val {
      font-family: var(--font-sans);
      color: var(--accent-text);
      font-size: 12px;
    }
    .combo-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .combo-edit-form {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-top: 2px;
    }
    .combo-edit-label {
      display: flex;
      flex-direction: column;
      gap: 3px;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-secondary);
    }
  `;

  const TEMPLATE = `
    <style>${STYLES}</style>
    <div class="card${IS_STANDALONE ? ' standalone' : ''}" role="dialog" aria-label="AgentMail" tabindex="-1">
      <div class="toast" id="ephemeralToast" role="status" aria-live="polite" aria-atomic="true"></div>
      <header class="header">
        <div class="header-left">
          <button type="button" class="icon-btn" id="btnBack" style="display:none" title="Back">&larr;</button>
          <span class="header-title" id="headerTitle">AgentMail</span>
        </div>
        <div class="header-actions">
          <button type="button" class="icon-btn" id="btnRefresh" title="Refresh">Refresh</button>
          <button type="button" class="icon-btn close-btn" id="close-btn" aria-label="Close AgentMail" title="Close (Esc)">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5"/>
            </svg>
          </button>
        </div>
      </header>

      <nav class="nav-bar" id="navBar" aria-label="AgentMail Navigation">
        <button type="button" class="nav-tab" id="navInboxes">Inboxes</button>
        <button type="button" class="nav-tab" id="navMailbox" style="display:none">Mailbox</button>
        <button type="button" class="nav-tab" id="navCompose" style="display:none">Compose</button>
        <button type="button" class="nav-tab" id="navSetup">API Keys</button>
        <button type="button" class="nav-tab" id="navCombos">Login</button>
      </nav>

      <div class="banner" id="statusBanner"></div>

      <main class="content">
        <section class="view" id="viewSetup">
          <div class="setup-box">
            <div class="row" style="justify-content: space-between;">
              <span style="font-weight: 700;">AgentMail API Key Pool (US)</span>
              <span class="badge warn" id="keyBadge">Not configured</span>
            </div>
            <div class="muted" id="keySummaryText">Stored locally in Chrome extension storage. Paste one key or comma/space-separated keys.</div>
            <div class="row">
              <input type="password" class="field" id="inputApiKey" placeholder="am_... (single or comma/space-separated)" autocomplete="off" spellcheck="false">
              <button type="button" class="btn primary" id="btnSaveKey">Add</button>
            </div>
            <div class="row" style="justify-content: space-between;">
              <div class="row">
                <button type="button" class="btn sm" id="btnFetchKeyNames" style="display:none" title="Fetch API key usernames via GET /v0/auth/me and /v0/api-keys">Fetch Names</button>
                <button type="button" class="btn danger sm" id="btnClearKey" style="display:none">Clear All</button>
              </div>
              <span class="muted">Full-access or granular keys accepted.</span>
            </div>
            <div class="key-pool-list" id="keyPoolList"></div>
            <div class="perm-list">
              <div><strong>Core permissions:</strong> <code>inbox_read</code>, <code>inbox_create</code>, <code>inbox_delete</code>, <code>message_read</code>, <code>message_delete</code></div>
              <div><strong>Optional permissions:</strong> <code>api_key_read</code> (fetch key username), <code>inbox_update</code> (pause/resume/schedule), <code>message_send</code> (send/reply), <code>label_spam_read</code>, <code>label_trash_read</code>, <code>label_blocked_read</code>, <code>label_unauthenticated_read</code></div>
            </div>
            <div class="domain-setting-box">
              <div class="row" style="justify-content: space-between;">
                <span style="font-weight: 700;">Signup Alias Domain</span>
                <span class="badge" id="signupDomainBadge">Default</span>
              </div>
              <div class="muted">Domain, full email, or regex alias for Generate Signup Credentials. Blank unsets.</div>
              <div class="row">
                <div class="domain-input-wrap">
                  <span class="domain-prefix">@</span>
                  <input type="text" class="field domain-field" id="inputSignupDomain" placeholder="work.example.com or user+.*@example.com" autocomplete="off" spellcheck="false">
                </div>
                <button type="button" class="btn primary" id="btnSaveDomain">Save</button>
              </div>
            </div>
          </div>
        </section>

        <section class="view" id="viewCombos">
          <div class="combos-box">
            <div class="combo-list" id="comboList"></div>
          </div>
        </section>

        <section class="view" id="viewInboxes">
          <div class="panel">
            <div class="row">
              <select class="field key-select" id="selectCreateKey" title="Target API key account" style="display:none"></select>
              <input type="text" class="field" id="inputNewUsername" placeholder="Username (blank = random)" autocomplete="off" spellcheck="false">
              <button type="button" class="btn sm" id="btnToggleCreateOpts" title="Display name and pause schedule">+</button>
              <button type="button" class="btn primary" id="btnCreateInbox">New</button>
            </div>
            <div class="create-options" id="createOptionsPanel">
              <input type="text" class="field" id="inputNewDisplayName" placeholder="Display name (optional)" autocomplete="off">
              <div class="row">
                <span class="muted" style="white-space:nowrap;">Pause at:</span>
                <input type="datetime-local" class="field" id="inputNewPauseAt">
              </div>
            </div>
          </div>
          <div class="list" id="inboxList"></div>
        </section>

        <section class="view" id="viewMailbox">
          <div class="mailbox-split">
            <div class="mailbox-pane-left">
              <div class="panel">
                <div class="row">
                  <input type="text" class="field" id="inputSearchQuery" placeholder="Search mail (Enter)" autocomplete="off">
                  <button type="button" class="btn sm" id="btnClearSearch" style="display:none">Clr</button>
                </div>
                <div class="row-wrap">
                  <button type="button" class="chip active" id="filterSpam" data-filter="includeSpam">Spam</button>
                  <button type="button" class="chip active" id="filterTrash" data-filter="includeTrash">Trash</button>
                  <button type="button" class="chip active" id="filterBlocked" data-filter="includeBlocked">Blocked</button>
                  <button type="button" class="chip active" id="filterUnauth" data-filter="includeUnauthenticated">Unauth</button>
                </div>
                <div class="muted" id="mailboxCount">Received: 0</div>
              </div>
              <div class="list" id="messageList"></div>
            </div>
            <div class="mailbox-pane-right">
              <div class="empty-state" id="readerEmpty" style="margin:auto;">Select a message to read.</div>
              <div class="reader-pane" id="readerPane" style="display:none">
                <div class="reader-meta" id="readerMeta">
                  <div class="reader-subject" id="readerSubject"></div>
                  <div class="reader-line" id="readerFrom"></div>
                  <div class="reader-line" id="readerTo"></div>
                  <div class="reader-line" id="readerCc" style="display:none"></div>
                  <div class="reader-line" id="readerDate"></div>
                  <div class="row-wrap" id="readerAuthRow" style="display:none; margin-top:2px;"></div>
                  <div class="row-wrap" style="margin-top:4px;">
                    <button type="button" class="btn primary sm" id="btnReplyMessage">Reply</button>
                    <button type="button" class="btn sm" id="btnToggleBodyMode" style="display:none">Text</button>
                    <button type="button" class="btn sm" id="btnCopyBody">Copy</button>
                    <button type="button" class="btn danger sm" id="btnDeleteMessage">Delete</button>
                    <button type="button" class="btn danger sm" id="btnDeleteThread" style="display:none">Delete Thread</button>
                  </div>
                </div>
                <div class="attachments" id="readerAttachments" style="display:none"></div>
                <div class="reader-body-wrap" id="readerBodyWrap"></div>
              </div>
            </div>
          </div>
        </section>

        <section class="view" id="viewCompose">
          <div class="compose-form">
            <div class="muted" id="composeHeaderNote"></div>
            <input type="text" class="field" id="inputComposeTo" placeholder="To (comma-separated emails)" autocomplete="off">
            <input type="text" class="field" id="inputComposeCc" placeholder="CC (optional)" autocomplete="off">
            <input type="text" class="field" id="inputComposeBcc" placeholder="BCC (optional)" autocomplete="off">
            <input type="text" class="field" id="inputComposeSubject" placeholder="Subject" autocomplete="off">
            <label class="checkbox-label" id="wrapReplyAll" style="display:none">
              <input type="checkbox" id="inputReplyAll">
              <span>Reply all</span>
            </label>
            <textarea class="field" id="inputComposeBody" placeholder="Message body (plain text)"></textarea>
            <div class="row" style="justify-content: flex-end;">
              <button type="button" class="btn primary" id="btnSendCompose">Send</button>
              <button type="button" class="btn" id="btnCancelCompose">Cancel</button>
            </div>
          </div>
        </section>
      </main>
    </div>
  `;

  const TOAST_TIMEOUT_MS = 3000;
  let currentHost = null;
  let currentShadow = null;
  let escapeBackHandler = null;
  let toastTimer = null;
  let storageChangeHandler = null;

  const state = {
    view: 'setup',
    keyConfigured: false,
    keyPool: [],
    keyGroups: [],
    keyErrors: [],
    selectedCreateKeyId: '',
    combos: [],
    editingComboId: '',
    revealedComboIds: new Set(),
    inboxes: [],
    deletingInboxIds: new Set(),
    expandedScheduleInboxId: '',
    activeInbox: null,
    messages: [],
    searchQuery: '',
    filters: {
      includeSpam: true,
      includeTrash: true,
      includeBlocked: true,
      includeUnauthenticated: true
    },
    activeMessage: null,
    bodyMode: 'html',
    composeMode: 'send',
    armedConfirmKey: '',
    armedConfirmButton: null,
    armedConfirmLabel: ''
  };

  function getInboxCompositeKey(inbox) {
    const id = inbox?.inbox_id || inbox?.email || '';
    const keyId = inbox?.keyId || '';
    return `${keyId}::${id}`;
  }

  function sendMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'Extension communication failed.' });
            return;
          }
          resolve(resp || { ok: false, error: 'Empty response.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'Extension communication failed.' });
      }
    });
  }

  function removePopup() {
    clearArmedConfirm();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (escapeBackHandler) {
      document.removeEventListener('keydown', escapeBackHandler, true);
      escapeBackHandler = null;
    }
    if (storageChangeHandler && typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.removeListener(storageChangeHandler);
      storageChangeHandler = null;
    }
    if (currentHost && currentHost.isConnected) {
      currentHost.remove();
    }
    const orphan = document.getElementById(HOST_ID);
    if (orphan) orphan.remove();
    currentHost = null;
    currentShadow = null;
  }

  function clearArmedConfirm() {
    if (state.armedConfirmButton) {
      state.armedConfirmButton.classList.remove('armed');
      state.armedConfirmButton.textContent = state.armedConfirmLabel;
    }
    state.armedConfirmKey = '';
    state.armedConfirmButton = null;
    state.armedConfirmLabel = '';
  }

  function checkTwoClickConfirm(key, button, defaultLabel) {
    if (state.armedConfirmKey === key) {
      clearArmedConfirm();
      return true;
    }
    clearArmedConfirm();
    state.armedConfirmKey = key;
    state.armedConfirmButton = button;
    state.armedConfirmLabel = defaultLabel;
    button.classList.add('armed');
    button.textContent = 'Confirm?';
    return false;
  }

  function formatApiError(res) {
    const parts = [];
    if (res?.error) parts.push(res.error);
    if (res?.code && !String(res.error || '').includes(res.code)) parts.push(`(${res.code})`);
    if (res?.fix) parts.push(`Fix: ${res.fix}`);
    return parts.join(' ') || 'Request failed.';
  }

  function formatTimestamp(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function toDatetimeLocalValue(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function getInboxStatusInfo(inbox) {
    const compKey = getInboxCompositeKey(inbox);
    if (state.deletingInboxIds.has(compKey)) {
      return { label: 'deleting', kind: 'warn', isPaused: false };
    }
    const status = String(inbox?.status || '').toLowerCase();
    if (status === 'paused' || status === 'deactivated') {
      return { label: status, kind: 'warn', isPaused: true };
    }
    if (status === 'inactive') {
      return { label: 'inactive', kind: '', isPaused: false };
    }
    return { label: 'active', kind: 'ok', isPaused: false };
  }

  function getEls(shadow) {
    return {
      btnBack: shadow.getElementById('btnBack'),
      headerTitle: shadow.getElementById('headerTitle'),
      btnRefresh: shadow.getElementById('btnRefresh'),
      closeBtn: shadow.getElementById('close-btn'),
      navInboxes: shadow.getElementById('navInboxes'),
      navMailbox: shadow.getElementById('navMailbox'),
      navCompose: shadow.getElementById('navCompose'),
      navSetup: shadow.getElementById('navSetup'),
      navCombos: shadow.getElementById('navCombos'),
      statusBanner: shadow.getElementById('statusBanner'),
      ephemeralToast: shadow.getElementById('ephemeralToast'),

      viewSetup: shadow.getElementById('viewSetup'),
      viewCombos: shadow.getElementById('viewCombos'),
      viewInboxes: shadow.getElementById('viewInboxes'),
      viewMailbox: shadow.getElementById('viewMailbox'),
      viewCompose: shadow.getElementById('viewCompose'),
      readerEmpty: shadow.getElementById('readerEmpty'),
      readerPane: shadow.getElementById('readerPane'),

      comboList: shadow.getElementById('comboList'),

      keyBadge: shadow.getElementById('keyBadge'),
      keySummaryText: shadow.getElementById('keySummaryText'),
      inputApiKey: shadow.getElementById('inputApiKey'),
      btnSaveKey: shadow.getElementById('btnSaveKey'),
      btnFetchKeyNames: shadow.getElementById('btnFetchKeyNames'),
      btnClearKey: shadow.getElementById('btnClearKey'),
      keyPoolList: shadow.getElementById('keyPoolList'),
      signupDomainBadge: shadow.getElementById('signupDomainBadge'),
      inputSignupDomain: shadow.getElementById('inputSignupDomain'),
      btnSaveDomain: shadow.getElementById('btnSaveDomain'),

      selectCreateKey: shadow.getElementById('selectCreateKey'),
      inputNewUsername: shadow.getElementById('inputNewUsername'),
      btnToggleCreateOpts: shadow.getElementById('btnToggleCreateOpts'),
      btnCreateInbox: shadow.getElementById('btnCreateInbox'),
      createOptionsPanel: shadow.getElementById('createOptionsPanel'),
      inputNewDisplayName: shadow.getElementById('inputNewDisplayName'),
      inputNewPauseAt: shadow.getElementById('inputNewPauseAt'),
      inboxList: shadow.getElementById('inboxList'),

      inputSearchQuery: shadow.getElementById('inputSearchQuery'),
      btnClearSearch: shadow.getElementById('btnClearSearch'),
      mailboxCount: shadow.getElementById('mailboxCount'),
      messageList: shadow.getElementById('messageList'),

      readerSubject: shadow.getElementById('readerSubject'),
      readerFrom: shadow.getElementById('readerFrom'),
      readerTo: shadow.getElementById('readerTo'),
      readerCc: shadow.getElementById('readerCc'),
      readerDate: shadow.getElementById('readerDate'),
      readerAuthRow: shadow.getElementById('readerAuthRow'),
      btnReplyMessage: shadow.getElementById('btnReplyMessage'),
      btnToggleBodyMode: shadow.getElementById('btnToggleBodyMode'),
      btnCopyBody: shadow.getElementById('btnCopyBody'),
      btnDeleteMessage: shadow.getElementById('btnDeleteMessage'),
      btnDeleteThread: shadow.getElementById('btnDeleteThread'),
      readerAttachments: shadow.getElementById('readerAttachments'),
      readerBodyWrap: shadow.getElementById('readerBodyWrap'),

      composeHeaderNote: shadow.getElementById('composeHeaderNote'),
      inputComposeTo: shadow.getElementById('inputComposeTo'),
      inputComposeCc: shadow.getElementById('inputComposeCc'),
      inputComposeBcc: shadow.getElementById('inputComposeBcc'),
      inputComposeSubject: shadow.getElementById('inputComposeSubject'),
      wrapReplyAll: shadow.getElementById('wrapReplyAll'),
      inputReplyAll: shadow.getElementById('inputReplyAll'),
      inputComposeBody: shadow.getElementById('inputComposeBody'),
      btnCancelCompose: shadow.getElementById('btnCancelCompose'),
      btnSendCompose: shadow.getElementById('btnSendCompose')
    };
  }

  function ensureMounted() {
    if (currentHost && currentHost.isConnected && currentShadow) {
      return currentShadow;
    }
    removePopup();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = IS_STANDALONE
      ? 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: auto; font-family: Arial, sans-serif;'
      : 'all: initial; position: fixed; top: 18px; right: 18px; z-index: 2147483647; pointer-events: auto; font-family: Arial, sans-serif;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = TEMPLATE;

    // Prevent host webpage shortcuts from intercepting typing inside the popup
    const card = shadow.querySelector('.card');
    const focusCardViewport = () => {
      try {
        card.focus({ preventScroll: true });
      } catch {
        try { card.focus(); } catch {}
      }
    };
    const isPopupFocused = () => {
      if (!currentHost || !currentHost.isConnected || !currentShadow) return false;
      if (IS_STANDALONE) {
        return document.hasFocus();
      }
      const active = document.activeElement;
      if (!active) return false;
      return active === currentHost || currentHost.contains(active) || Boolean(currentShadow.activeElement);
    };
    card.addEventListener('pointerdown', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const hitInteractive = path.some((node) => (
        node && node.tagName && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(node.tagName)
      ));
      if (!hitInteractive) {
        focusCardViewport();
      }
    });
    for (const evtName of ['keydown', 'keyup', 'keypress']) {
      card.addEventListener(evtName, (e) => {
        e.stopPropagation();
      });
    }

    const el = getEls(shadow);

    const showBanner = (text, kind = '') => {
      if (!text) {
        el.statusBanner.textContent = '';
        el.statusBanner.className = 'banner';
        return;
      }
      el.statusBanner.textContent = text;
      el.statusBanner.className = `banner visible${kind ? ` ${kind}` : ''}`;
    };

    const showToast = (text, kind = '') => {
      if (!el.ephemeralToast) return;
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      if (!text) {
        el.ephemeralToast.className = 'toast';
        return;
      }
      el.ephemeralToast.textContent = text;
      el.ephemeralToast.className = `toast visible${kind ? ` ${kind}` : ''}`;
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (el.ephemeralToast) {
          el.ephemeralToast.className = `toast${kind ? ` ${kind}` : ''}`;
        }
      }, TOAST_TIMEOUT_MS);
    };

    const copyText = async (text, label = 'Copied') => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showToast(label, '');
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.cssText = 'position:fixed;left:-9999px;opacity:0;';
          (document.body || document.documentElement).appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          showToast(label, '');
        } catch {
          showToast('Failed to copy', 'error');
        }
      }
    };

    const syncNav = () => {
      const hideGlobalTabs = state.view === 'mailbox' || state.view === 'compose';
      const inboxCount = Array.isArray(state.inboxes) ? state.inboxes.length : 0;
      el.navInboxes.style.display = hideGlobalTabs ? 'none' : 'inline-block';
      el.navSetup.style.display = hideGlobalTabs ? 'none' : 'inline-block';
      el.navCombos.style.display = hideGlobalTabs ? 'none' : 'inline-block';
      el.navInboxes.textContent = inboxCount > 0 ? `Inboxes (${inboxCount})` : 'Inboxes';
      el.navInboxes.disabled = !state.keyConfigured;
      el.navInboxes.classList.toggle('active', state.view === 'inboxes');

      const keyCount = Array.isArray(state.keyPool) ? state.keyPool.length : 0;
      el.navSetup.textContent = keyCount > 0 ? `API Keys (${keyCount})` : 'API Keys';

      el.navCombos.textContent = 'Login';

      const totalCount = Array.isArray(state.messages) ? state.messages.length : 0;
      const receivedCount = Array.isArray(state.messages)
        ? state.messages.filter((m) => {
            const labels = Array.isArray(m?.labels) ? m.labels.map((l) => String(l).toLowerCase()) : [];
            return !labels.includes('sent');
          }).length
        : 0;

      const hasInbox = Boolean(state.activeInbox);
      el.navMailbox.style.display = hasInbox ? 'inline-block' : 'none';
      el.navCompose.style.display = hasInbox ? 'inline-block' : 'none';
      if (hasInbox) {
        const addr = state.activeInbox.email || state.activeInbox.inbox_id || 'Mailbox';
        const shortLabel = addr.includes('@') ? addr.split('@')[0] : addr;
        el.navMailbox.textContent = `${shortLabel} (${receivedCount})`;
        el.navMailbox.title = state.activeInbox.keyUsername
          ? `${addr} (${state.activeInbox.keyUsername})`
          : addr;
      }
      if (el.mailboxCount) {
        if (state.searchQuery) {
          el.mailboxCount.textContent = `Matching: ${totalCount}`;
        } else if (receivedCount !== totalCount) {
          el.mailboxCount.textContent = `Received: ${receivedCount} (${totalCount} total)`;
        } else {
          el.mailboxCount.textContent = `Received: ${receivedCount}`;
        }
      }
      el.navMailbox.classList.toggle('active', state.view === 'mailbox');
      el.navCompose.classList.toggle('active', state.view === 'compose');
      el.navSetup.classList.toggle('active', state.view === 'setup');
      el.navCombos.classList.toggle('active', state.view === 'combos');
    };

    const setView = (viewName) => {
      clearArmedConfirm();
      if (viewName !== 'combos') {
        state.editingComboId = '';
      }
      state.view = viewName;

      el.viewSetup.classList.toggle('active', viewName === 'setup');
      el.viewCombos.classList.toggle('active', viewName === 'combos');
      el.viewInboxes.classList.toggle('active', viewName === 'inboxes');
      el.viewMailbox.classList.toggle('active', viewName === 'mailbox');
      el.viewCompose.classList.toggle('active', viewName === 'compose');

      const showBack = viewName !== 'inboxes' && !(viewName === 'setup' && !state.keyConfigured);
      el.btnBack.style.display = showBack ? 'inline-block' : 'none';
      el.btnRefresh.style.display = 'inline-block';

      if (viewName === 'setup') {
        el.headerTitle.textContent = 'AgentMail Keys';
        el.headerTitle.classList.remove('copyable');
        el.headerTitle.title = '';
        el.btnRefresh.title = 'Refresh API key pool and usernames';
      } else if (viewName === 'combos') {
        el.headerTitle.textContent = 'Login';
        el.headerTitle.classList.remove('copyable');
        el.headerTitle.title = '';
        el.btnRefresh.title = 'Refresh saved logins';
      } else if (viewName === 'inboxes') {
        el.headerTitle.textContent = 'AgentMail';
        el.headerTitle.classList.remove('copyable');
        el.headerTitle.title = '';
        el.btnRefresh.title = 'Refresh inboxes';
      } else if (viewName === 'mailbox' || viewName === 'compose') {
        const addr = state.activeInbox?.email || state.activeInbox?.inbox_id || 'Mailbox';
        el.headerTitle.textContent = addr;
        el.headerTitle.classList.add('copyable');
        el.headerTitle.title = state.activeInbox?.keyUsername
          ? `Click to copy (${state.activeInbox.keyUsername})`
          : 'Click to copy inbox address';
        el.btnRefresh.title = viewName === 'compose'
          ? (state.composeMode === 'reply' ? 'Refresh reply context' : 'Refresh active mailbox')
          : 'Refresh mailbox messages';
      }
      syncNav();
    };

    const renderCreateKeySelect = () => {
      el.selectCreateKey.textContent = '';
      const keys = Array.isArray(state.keyPool) ? state.keyPool : [];
      if (keys.length <= 1) {
        el.selectCreateKey.style.display = 'none';
        state.selectedCreateKeyId = keys[0]?.id || '';
        return;
      }

      const validSelection = keys.some((k) => k.id === state.selectedCreateKeyId);
      if (!validSelection) {
        const firstValid = keys.find((k) => !k.invalid) || keys[0];
        state.selectedCreateKeyId = firstValid?.id || '';
      }

      for (const k of keys) {
        const opt = document.createElement('option');
        opt.value = k.id;
        const label = k.username || (k.suffix ? `key-...${k.suffix}` : `Key #${k.index}`);
        opt.textContent = k.suffix ? `${label} (...${k.suffix})` : label;
        opt.selected = k.id === state.selectedCreateKeyId;
        el.selectCreateKey.appendChild(opt);
      }
      el.selectCreateKey.style.display = 'block';
    };

    const renderKeyPool = () => {
      el.keyPoolList.textContent = '';
      const keys = Array.isArray(state.keyPool) ? state.keyPool : [];
      if (keys.length === 0) {
        return;
      }

      for (const k of keys) {
        const item = document.createElement('div');
        item.className = 'key-pool-item';

        const top = document.createElement('div');
        top.className = 'key-pool-item-top';

        const nameWrap = document.createElement('div');
        nameWrap.className = 'row';
        nameWrap.style.minWidth = '0';

        const nameEl = document.createElement('span');
        nameEl.className = 'key-pool-name';
        nameEl.textContent = `#${k.index} ${k.username || (k.suffix ? `key-...${k.suffix}` : 'AgentMail Key')}`;
        nameEl.title = nameEl.textContent;
        nameWrap.appendChild(nameEl);

        if (k.suffix) {
          const sfxEl = document.createElement('span');
          sfxEl.className = 'key-pool-suffix';
          sfxEl.textContent = `...${k.suffix}`;
          nameWrap.appendChild(sfxEl);
        }

        const badge = document.createElement('span');
        badge.className = `badge ${k.stateKind || 'ok'}`;
        badge.textContent = k.invalid ? 'Invalid' : 'Ready';
        nameWrap.appendChild(badge);

        const actions = document.createElement('div');
        actions.className = 'list-item-actions';

        const fetchBtn = document.createElement('button');
        fetchBtn.type = 'button';
        fetchBtn.className = 'btn sm';
        fetchBtn.textContent = 'Fetch';
        fetchBtn.title = 'Fetch API key username via GET /v0/auth/me and /v0/api-keys';
        fetchBtn.addEventListener('click', async () => {
          fetchBtn.disabled = true;
          showBanner(`Fetching username for key #${k.index}...`, '');
          const res = await sendMessage({ action: 'agent_mail_fetch_key_identities', keyId: k.id });
          fetchBtn.disabled = false;
          if (!res.ok) {
            showBanner(formatApiError(res), 'error');
            return;
          }
          applyKeySummary(res);
          showBanner(`Username updated for key #${k.index}.`, 'ok');
        });

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn danger sm';
        removeBtn.textContent = 'Remove';
        removeBtn.addEventListener('click', async () => {
          if (!checkTwoClickConfirm(`rm-key:${k.id}`, removeBtn, 'Remove')) return;
          removeBtn.disabled = true;
          const res = await sendMessage({ action: 'agent_mail_remove_key', keyId: k.id });
          removeBtn.disabled = false;
          if (!res.ok) {
            showBanner(formatApiError(res), 'error');
            return;
          }
          state.inboxes = state.inboxes.filter((ib) => ib.keyId !== k.id);
          state.keyGroups = state.keyGroups.filter((g) => g.keyId !== k.id);
          if (state.activeInbox?.keyId === k.id) {
            state.activeInbox = null;
            state.activeMessage = null;
            state.messages = [];
          }
          applyKeySummary(res);
          showBanner(`Removed key #${k.index}.`, 'ok');
          if (!state.keyConfigured) {
            setView('setup');
          } else {
            renderInboxes();
          }
        });

        actions.append(fetchBtn, removeBtn);
        top.append(nameWrap, actions);
        item.appendChild(top);

        const metaParts = [];
        if (k.scopeType) metaParts.push(`Scope: ${k.scopeType}`);
        if (k.organizationId) metaParts.push(`Org: ${k.organizationId}`);
        if (k.identityError) metaParts.push(`Name fallback: ${k.identityError}`);
        if (k.invalid && k.lastError) metaParts.push(`Error: ${k.lastError}`);
        if (metaParts.length > 0) {
          const metaEl = document.createElement('div');
          metaEl.className = 'key-pool-meta';
          metaEl.textContent = metaParts.join(' | ');
          item.appendChild(metaEl);
        }

        el.keyPoolList.appendChild(item);
      }
    };

    const applyKeySummary = (res) => {
      const keys = Array.isArray(res?.keys) ? res.keys : [];
      state.keyPool = keys;
      state.keyConfigured = Boolean(res?.configured) || keys.length > 0;
      const activeCount = typeof res?.activeCount === 'number'
        ? res.activeCount
        : keys.filter((k) => !k.invalid).length;

      renderCreateKeySelect();
      renderKeyPool();
      syncNav();

      if (!state.keyConfigured) {
        el.keyBadge.textContent = 'Not configured';
        el.keyBadge.className = 'badge warn';
        el.keySummaryText.textContent = 'Stored locally in Chrome extension storage. Paste one key or comma/space-separated keys.';
        el.btnFetchKeyNames.style.display = 'none';
        el.btnClearKey.style.display = 'none';
        return;
      }

      const totalCount = keys.length || Number(res?.totalCount) || 1;
      el.keyBadge.textContent = activeCount === 0
        ? 'Invalid'
        : `${activeCount}/${totalCount} key${totalCount === 1 ? '' : 's'}`;
      el.keyBadge.className = `badge ${res?.stateKind || (activeCount === 0 ? 'error' : 'ok')}`;
      el.keySummaryText.textContent = activeCount === 0
        ? (res?.lastError || 'All stored keys were rejected by AgentMail.')
        : `${totalCount} key${totalCount === 1 ? '' : 's'} saved locally. Usernames are fetched via GET on demand.`;
      el.btnFetchKeyNames.style.display = 'inline-block';
      el.btnClearKey.style.display = 'inline-block';
    };

    const renderCombos = () => {
      if (!el.comboList) return;
      el.comboList.textContent = '';
      const combos = Array.isArray(state.combos) ? state.combos : [];
      syncNav();

      if (combos.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No saved logins yet. Press your generate-signup shortcut on a signup page to save and autofill one.';
        el.comboList.appendChild(empty);
        return;
      }

      for (const combo of combos) {
        const item = document.createElement('div');
        item.className = 'combo-item';

        const top = document.createElement('div');
        top.className = 'combo-item-top';

        const originEl = document.createElement('span');
        originEl.className = 'combo-origin';
        originEl.textContent = combo.origin || combo.url || 'Unknown origin';
        originEl.title = combo.url || combo.origin || '';

        const timeEl = document.createElement('span');
        timeEl.className = 'combo-time';
        const createdText = formatTimestamp(combo.createdAt);
        const wasEdited = Boolean(combo.updatedAt && combo.createdAt && combo.updatedAt !== combo.createdAt);
        timeEl.textContent = wasEdited ? `${createdText} (edited)` : createdText;
        timeEl.title = wasEdited
          ? `Created: ${combo.createdAt}\nUpdated: ${combo.updatedAt}`
          : (combo.createdAt || '');

        top.append(originEl, timeEl);
        item.appendChild(top);

        if (state.editingComboId === combo.id) {
          const form = document.createElement('form');
          form.className = 'combo-edit-form';
          form.noValidate = true;

          const makeField = (labelText, value, placeholder) => {
            const label = document.createElement('label');
            label.className = 'combo-edit-label';
            const span = document.createElement('span');
            span.textContent = labelText;
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'field';
            input.value = value || '';
            input.placeholder = placeholder;
            input.autocomplete = 'off';
            input.spellcheck = false;
            label.append(span, input);
            return { label, input };
          };

          const emailField = makeField('Email', combo.email, 'user@example.com');
          const passField = makeField('Password', combo.password, 'Password');
          const urlField = makeField('Target URL / Origin', combo.url || combo.origin, 'https://example.com/signup');

          const actions = document.createElement('div');
          actions.className = 'combo-actions';

          const saveBtn = document.createElement('button');
          saveBtn.type = 'submit';
          saveBtn.className = 'btn primary sm';
          saveBtn.textContent = 'Save';

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn sm';
          cancelBtn.textContent = 'Cancel';
          cancelBtn.addEventListener('click', () => {
            state.editingComboId = '';
            renderCombos();
          });

          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const nextEmail = emailField.input.value.trim();
            const nextPassword = passField.input.value;
            const nextUrl = urlField.input.value.trim();
            if (!nextEmail || !nextPassword) {
              showToast('Email and password are required', 'error');
              return;
            }
            saveBtn.disabled = true;
            const res = await sendMessage({
              action: 'signup_combos_update',
              id: combo.id,
              email: nextEmail,
              password: nextPassword,
              url: nextUrl
            });
            saveBtn.disabled = false;
            if (!res.ok) {
              showToast(res.error || 'Failed to update login', 'error');
              return;
            }
            state.combos = Array.isArray(res.combos) ? res.combos : state.combos;
            state.editingComboId = '';
            renderCombos();
            showToast('Login updated', '');
          });

          actions.append(saveBtn, cancelBtn);
          form.append(emailField.label, passField.label, urlField.label, actions);
          item.appendChild(form);
        } else {
          const fields = document.createElement('div');
          fields.className = 'combo-fields';

          const isRevealed = state.revealedComboIds.has(combo.id);

          const makeRow = (labelText, valueText, extraClass = '', titleText = '') => {
            const row = document.createElement('div');
            row.className = 'combo-field-row';
            const lbl = document.createElement('span');
            lbl.className = 'combo-field-label';
            lbl.textContent = labelText;
            const val = document.createElement('span');
            val.className = `combo-field-val${extraClass ? ` ${extraClass}` : ''}`;
            val.textContent = valueText || '-';
            if (titleText) val.title = titleText;
            row.append(lbl, val);
            return row;
          };

          const maskedPass = combo.password ? '\u2022'.repeat(Math.min(combo.password.length, 18)) : '';
          fields.append(
            makeRow('Email', combo.email, '', combo.email || ''),
            makeRow('Password', isRevealed ? combo.password : maskedPass, isRevealed ? '' : 'masked', isRevealed ? combo.password : 'Password hidden'),
            makeRow('URL', combo.url || combo.origin, 'url-val', combo.url || combo.origin || '')
          );
          item.appendChild(fields);

          const actions = document.createElement('div');
          actions.className = 'combo-actions';

          const copyEmailBtn = document.createElement('button');
          copyEmailBtn.type = 'button';
          copyEmailBtn.className = 'btn sm';
          copyEmailBtn.textContent = 'Copy Email';
          copyEmailBtn.addEventListener('click', () => copyText(combo.email, 'Email copied'));

          const copyPassBtn = document.createElement('button');
          copyPassBtn.type = 'button';
          copyPassBtn.className = 'btn sm';
          copyPassBtn.textContent = 'Copy Password';
          copyPassBtn.addEventListener('click', () => copyText(combo.password, 'Password copied'));

          const toggleRevealBtn = document.createElement('button');
          toggleRevealBtn.type = 'button';
          toggleRevealBtn.className = 'btn sm';
          toggleRevealBtn.textContent = isRevealed ? 'Hide' : 'Show';
          toggleRevealBtn.addEventListener('click', () => {
            if (state.revealedComboIds.has(combo.id)) {
              state.revealedComboIds.delete(combo.id);
            } else {
              state.revealedComboIds.add(combo.id);
            }
            renderCombos();
          });

          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'btn sm';
          editBtn.textContent = 'Edit';
          editBtn.addEventListener('click', () => {
            clearArmedConfirm();
            state.editingComboId = combo.id;
            renderCombos();
          });

          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'btn danger sm';
          deleteBtn.textContent = 'Delete';
          deleteBtn.addEventListener('click', async () => {
            if (!checkTwoClickConfirm(`del-combo:${combo.id}`, deleteBtn, 'Delete')) return;
            deleteBtn.disabled = true;
            const res = await sendMessage({ action: 'signup_combos_delete', id: combo.id });
            deleteBtn.disabled = false;
            if (!res.ok) {
              showToast(res.error || 'Failed to delete login', 'error');
              return;
            }
            state.revealedComboIds.delete(combo.id);
            state.combos = Array.isArray(res.combos) ? res.combos : state.combos.filter((c) => c.id !== combo.id);
            renderCombos();
            showToast('Login deleted', '');
          });

          actions.append(copyEmailBtn, copyPassBtn, toggleRevealBtn, editBtn, deleteBtn);
          item.appendChild(actions);
        }

        el.comboList.appendChild(item);
      }
    };

    const loadCombos = async () => {
      const res = await sendMessage({ action: 'signup_combos_list' });
      if (res && res.ok && Array.isArray(res.combos)) {
        state.combos = res.combos;
        renderCombos();
      } else if (res && !res.ok && state.view === 'combos') {
        showBanner(res.error || 'Failed to load saved logins.', 'error');
      }
    };

    const renderSanitizedHtml = (container, rawHtml, fallbackText) => {
      container.textContent = '';
      const htmlDiv = document.createElement('div');
      htmlDiv.className = 'reader-body-html';

      if (typeof htmlDiv.setHTML === 'function') {
        htmlDiv.setHTML(rawHtml, {
          sanitizer: {
            elements: SANITIZER_ELEMENTS,
            attributes: SANITIZER_ATTRIBUTES
          }
        });
        for (const anchor of htmlDiv.querySelectorAll('a[href]')) {
          const href = anchor.getAttribute('href') || '';
          let safe = false;
          try {
            const parsed = new URL(href);
            safe = parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
          } catch {
            safe = false;
          }
          if (safe) {
            anchor.setAttribute('target', '_blank');
            anchor.setAttribute('rel', 'noopener noreferrer');
          } else {
            anchor.removeAttribute('href');
          }
        }
        for (const img of htmlDiv.querySelectorAll('img[src]')) {
          const src = img.getAttribute('src') || '';
          if (!/^https:\/\//i.test(src) && !/^data:image\//i.test(src)) {
            img.removeAttribute('src');
          }
        }
        container.appendChild(htmlDiv);
        return;
      }

      const textDiv = document.createElement('div');
      textDiv.className = 'reader-body-text';
      textDiv.textContent = fallbackText || 'HTML sanitization API unavailable in this browser version.';
      container.appendChild(textDiv);
    };

    const renderMessageBody = () => {
      const msg = state.activeMessage;
      if (!msg) return;
      el.readerBodyWrap.textContent = '';

      const htmlContent = msg.html || msg.extracted_html || '';
      const textContent = msg.text || msg.extracted_text || msg.preview || '';

      if (htmlContent && textContent) {
        el.btnToggleBodyMode.style.display = 'inline-block';
        el.btnToggleBodyMode.textContent = state.bodyMode === 'html' ? 'Text' : 'HTML';
      } else {
        el.btnToggleBodyMode.style.display = 'none';
      }

      if (state.bodyMode === 'html' && htmlContent) {
        renderSanitizedHtml(el.readerBodyWrap, htmlContent, textContent);
        return;
      }

      const textDiv = document.createElement('div');
      textDiv.className = 'reader-body-text';
      textDiv.textContent = textContent || '(empty message body)';
      el.readerBodyWrap.appendChild(textDiv);
    };

    const renderReader = () => {
      const msg = state.activeMessage;
      if (!msg) {
        el.readerEmpty.style.display = 'block';
        el.readerPane.style.display = 'none';
        return;
      }

      el.readerEmpty.style.display = 'none';
      el.readerPane.style.display = 'flex';

      el.readerSubject.textContent = msg.subject || '(no subject)';
      el.readerFrom.textContent = '';
      const fromStrong = document.createElement('strong');
      fromStrong.textContent = 'From: ';
      el.readerFrom.append(fromStrong, document.createTextNode(msg.from || ''));

      el.readerTo.textContent = '';
      const toStrong = document.createElement('strong');
      toStrong.textContent = 'To: ';
      el.readerTo.append(toStrong, document.createTextNode(Array.isArray(msg.to) ? msg.to.join(', ') : (msg.to || '')));

      if (Array.isArray(msg.cc) && msg.cc.length > 0) {
        el.readerCc.style.display = 'block';
        el.readerCc.textContent = '';
        const ccStrong = document.createElement('strong');
        ccStrong.textContent = 'CC: ';
        el.readerCc.append(ccStrong, document.createTextNode(msg.cc.join(', ')));
      } else {
        el.readerCc.style.display = 'none';
      }

      el.readerDate.textContent = formatTimestamp(msg.timestamp || msg.created_at);

      el.readerAuthRow.textContent = '';
      const auth = msg.authentication_results;
      if (auth && typeof auth === 'object') {
        const checks = ['spf', 'dkim', 'dmarc'].filter((k) => typeof auth[k] === 'string' && auth[k]);
        if (checks.length > 0) {
          el.readerAuthRow.style.display = 'flex';
          for (const k of checks) {
            const val = String(auth[k]).toLowerCase();
            const b = document.createElement('span');
            b.className = `badge${val === 'pass' ? ' ok' : (val === 'fail' ? ' error' : ' warn')}`;
            b.textContent = `${k}: ${val}`;
            el.readerAuthRow.appendChild(b);
          }
        } else {
          el.readerAuthRow.style.display = 'none';
        }
      } else {
        el.readerAuthRow.style.display = 'none';
      }

      el.btnDeleteThread.style.display = msg.thread_id ? 'inline-block' : 'none';

      el.readerAttachments.textContent = '';
      const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
      if (attachments.length > 0) {
        el.readerAttachments.style.display = 'flex';
        const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
        const keyId = state.activeInbox?.keyId || '';
        for (const att of attachments) {
          const chip = document.createElement('div');
          chip.className = 'attachment-chip';

          const nameSpan = document.createElement('span');
          nameSpan.textContent = `${att.filename || att.attachment_id} (${formatBytes(att.size)})`;

          const dlBtn = document.createElement('button');
          dlBtn.type = 'button';
          dlBtn.className = 'btn sm';
          dlBtn.textContent = 'Download';
          dlBtn.addEventListener('click', async () => {
            dlBtn.disabled = true;
            const res = await sendMessage({
              action: 'agent_mail_download_attachment',
              inboxId,
              keyId,
              messageId: msg.message_id,
              attachmentId: att.attachment_id,
              mode: 'file'
            });
            dlBtn.disabled = false;
            if (!res.ok) {
              showBanner(formatApiError(res), 'error');
              return;
            }
            showBanner(`Downloading ${res.filename || 'attachment'}...`, 'ok');
          });

          const txtBtn = document.createElement('button');
          txtBtn.type = 'button';
          txtBtn.className = 'btn sm';
          txtBtn.textContent = 'Text';
          txtBtn.title = 'Open extracted plain text (if available)';
          txtBtn.addEventListener('click', async () => {
            txtBtn.disabled = true;
            const res = await sendMessage({
              action: 'agent_mail_download_attachment',
              inboxId,
              keyId,
              messageId: msg.message_id,
              attachmentId: att.attachment_id,
              mode: 'text'
            });
            txtBtn.disabled = false;
            if (!res.ok) {
              showBanner(formatApiError(res), 'error');
              return;
            }
            showBanner('Opened extracted attachment text.', 'ok');
          });

          chip.append(nameSpan, dlBtn, txtBtn);
          el.readerAttachments.appendChild(chip);
        }
      } else {
        el.readerAttachments.style.display = 'none';
      }

      renderMessageBody();
    };

    const loadMessages = async (options = {}) => {
      const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
      const keyId = state.activeInbox?.keyId || '';
      if (!inboxId) return;
      const preserveBanner = Boolean(options?.preserveBanner);

      if (!preserveBanner) {
        showBanner(state.searchQuery ? 'Searching messages...' : 'Loading messages...', '');
      }
      const res = state.searchQuery
        ? await sendMessage({ action: 'agent_mail_search_messages', inboxId, keyId, query: state.searchQuery })
        : await sendMessage({ action: 'agent_mail_list_messages', inboxId, keyId, filters: state.filters });

      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      state.messages = Array.isArray(res.messages) ? res.messages : [];
      if (!preserveBanner) {
        showBanner('', '');
      }
      renderMessages();
      syncNav();
    };

    const openMessage = async (messageId) => {
      const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
      const keyId = state.activeInbox?.keyId || '';
      if (!inboxId || !messageId) return;

      showBanner('Loading message...', '');
      const res = await sendMessage({ action: 'agent_mail_get_message', inboxId, keyId, messageId });
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      state.activeMessage = res.message;
      state.bodyMode = (res.message?.html || res.message?.extracted_html) ? 'html' : 'text';
      showBanner('', '');
      renderMessages();
      renderReader();
    };

    const loadInboxes = async (options = {}) => {
      const preserveBanner = Boolean(options?.preserveBanner);
      if (!preserveBanner) {
        showBanner('Loading inboxes...', '');
      }
      const res = await sendMessage({ action: 'agent_mail_list_inboxes' });
      if (res.pool) {
        applyKeySummary(res.pool);
      }
      state.keyGroups = Array.isArray(res.keyGroups) ? res.keyGroups : [];
      state.keyErrors = Array.isArray(res.keyErrors) ? res.keyErrors : [];
      if (!res.ok) {
        state.inboxes = [];
        renderInboxes();
        syncNav();
        showBanner(formatApiError(res), 'error');
        if (res.status === 401 && !res.pool) {
          const statusRes = await sendMessage({ action: 'agent_mail_get_key_status' });
          applyKeySummary(statusRes);
        }
        return;
      }
      state.inboxes = Array.isArray(res.inboxes) ? res.inboxes : [];
      if (!preserveBanner) {
        if (state.keyErrors.length > 0) {
          const errSummary = state.keyErrors.map((e) => `${e.username}: ${e.error}`).join(' | ');
          showBanner(`Loaded with key error(s): ${errSummary}`, 'error');
        } else {
          showBanner('', '');
        }
      }
      renderInboxes();
      syncNav();
    };

    const renderInboxItem = (inbox) => {
      const inboxId = inbox.inbox_id || inbox.email || '';
      const keyId = inbox.keyId || '';
      const compKey = getInboxCompositeKey(inbox);
      const emailAddr = inbox.email || inboxId;
      const statusInfo = getInboxStatusInfo(inbox);
      const isDeleting = state.deletingInboxIds.has(compKey);

      const item = document.createElement('div');
      item.className = 'list-item';

      const top = document.createElement('div');
      top.className = 'list-item-top';

      const primary = document.createElement('span');
      primary.className = 'list-item-primary';
      primary.textContent = emailAddr;
      primary.title = emailAddr;

      const actions = document.createElement('div');
      actions.className = 'list-item-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn sm';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        copyText(emailAddr, 'Copied');
      });

      const pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.className = 'btn sm';
      pauseBtn.disabled = isDeleting;
      pauseBtn.textContent = statusInfo.isPaused ? 'Resume' : 'Pause';
      pauseBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        pauseBtn.disabled = true;
        const nextStatus = statusInfo.isPaused ? 'active' : 'paused';
        const res = await sendMessage({
          action: 'agent_mail_update_inbox',
          inboxId,
          keyId,
          patch: { status: nextStatus }
        });
        pauseBtn.disabled = false;
        if (!res.ok) {
          showBanner(formatApiError(res), 'error');
          return;
        }
        showBanner(`Inbox ${nextStatus === 'paused' ? 'paused' : 'resumed'}.`, 'ok');
        await loadInboxes();
      });

      const schedBtn = document.createElement('button');
      schedBtn.type = 'button';
      schedBtn.className = `btn sm${state.expandedScheduleInboxId === compKey ? ' active' : ''}`;
      schedBtn.disabled = isDeleting;
      schedBtn.textContent = 'Sched';
      schedBtn.title = 'Schedule or cancel pause_at';
      schedBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.expandedScheduleInboxId = state.expandedScheduleInboxId === compKey ? '' : compKey;
        renderInboxes();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger sm';
      delBtn.disabled = isDeleting;
      delBtn.textContent = isDeleting ? 'Deleting...' : 'Delete';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!checkTwoClickConfirm(`del-inbox:${compKey}`, delBtn, 'Delete')) return;
        state.deletingInboxIds.add(compKey);
        renderInboxes();
        showBanner(`Deleting ${emailAddr}...`, '');
        const res = await sendMessage({ action: 'agent_mail_delete_inbox', inboxId, keyId });
        state.deletingInboxIds.delete(compKey);
        if (!res.ok) {
          showBanner(formatApiError(res), 'error');
          renderInboxes();
          return;
        }
        if (res.deleted) {
          state.inboxes = state.inboxes.filter((ib) => getInboxCompositeKey(ib) !== compKey);
          state.keyGroups = state.keyGroups.map((g) => (
            g.keyId === keyId
              ? { ...g, inboxes: (Array.isArray(g.inboxes) ? g.inboxes : []).filter((ib) => getInboxCompositeKey(ib) !== compKey) }
              : g
          ));
          if (state.activeInbox && getInboxCompositeKey(state.activeInbox) === compKey) {
            state.activeInbox = null;
            state.activeMessage = null;
            state.messages = [];
          }
          showBanner(`Deleted ${emailAddr}.`, 'ok');
          renderInboxes();
          syncNav();
        } else {
          showBanner('Deletion still in progress after 5s. Refresh to confirm.', '');
          renderInboxes();
        }
      });

      actions.append(copyBtn, pauseBtn, schedBtn, delBtn);
      top.append(primary, actions);

      const meta = document.createElement('div');
      meta.className = 'list-item-meta';

      const metaLeft = document.createElement('div');
      metaLeft.className = 'row-wrap';

      const badge = document.createElement('span');
      badge.className = `badge${statusInfo.kind ? ` ${statusInfo.kind}` : ''}`;
      badge.textContent = statusInfo.label;
      metaLeft.appendChild(badge);

      if (inbox.display_name) {
        const dn = document.createElement('span');
        dn.textContent = inbox.display_name;
        metaLeft.appendChild(dn);
      }

      const scheduledTime = inbox.pause_at || inbox.deactivate_at || '';
      if (scheduledTime) {
        const schedInfo = document.createElement('span');
        schedInfo.textContent = `Pause: ${formatTimestamp(scheduledTime)}`;
        metaLeft.appendChild(schedInfo);
      }

      const created = document.createElement('span');
      created.textContent = formatTimestamp(inbox.created_at);
      meta.append(metaLeft, created);

      item.append(top, meta);

      if (state.expandedScheduleInboxId === compKey) {
        const schedRow = document.createElement('div');
        schedRow.className = 'schedule-row';
        schedRow.addEventListener('click', (e) => e.stopPropagation());

        const schedInput = document.createElement('input');
        schedInput.type = 'datetime-local';
        schedInput.className = 'field';
        schedInput.value = toDatetimeLocalValue(scheduledTime);

        const applySchedBtn = document.createElement('button');
        applySchedBtn.type = 'button';
        applySchedBtn.className = 'btn primary sm';
        applySchedBtn.textContent = 'Set';
        applySchedBtn.addEventListener('click', async () => {
          if (!schedInput.value) {
            showBanner('Select a future date/time or click Clear.', 'error');
            return;
          }
          applySchedBtn.disabled = true;
          const res = await sendMessage({
            action: 'agent_mail_update_inbox',
            inboxId,
            keyId,
            patch: { pauseAt: schedInput.value }
          });
          applySchedBtn.disabled = false;
          if (!res.ok) {
            showBanner(formatApiError(res), 'error');
            return;
          }
          state.expandedScheduleInboxId = '';
          showBanner('Scheduled pause_at updated.', 'ok');
          await loadInboxes();
        });

        const clearSchedBtn = document.createElement('button');
        clearSchedBtn.type = 'button';
        clearSchedBtn.className = 'btn sm';
        clearSchedBtn.textContent = 'Clear';
        clearSchedBtn.addEventListener('click', async () => {
          clearSchedBtn.disabled = true;
          const res = await sendMessage({
            action: 'agent_mail_update_inbox',
            inboxId,
            keyId,
            patch: { pauseAt: null }
          });
          clearSchedBtn.disabled = false;
          if (!res.ok) {
            showBanner(formatApiError(res), 'error');
            return;
          }
          state.expandedScheduleInboxId = '';
          showBanner('Scheduled pause_at cleared.', 'ok');
          await loadInboxes();
        });

        schedRow.append(schedInput, applySchedBtn, clearSchedBtn);
        item.appendChild(schedRow);
      }

      item.addEventListener('click', async () => {
        if (isDeleting) return;
        state.activeInbox = inbox;
        state.activeMessage = null;
        state.messages = [];
        state.searchQuery = '';
        el.inputSearchQuery.value = '';
        el.btnClearSearch.style.display = 'none';
        renderReader();
        setView('mailbox');
        renderMessages();
        await copyText(emailAddr, 'Copied');
        await loadMessages({ preserveBanner: true });
      });

      return item;
    };

    const renderInboxes = () => {
      el.inboxList.textContent = '';
      const groups = Array.isArray(state.keyGroups) && state.keyGroups.length > 0
        ? state.keyGroups
        : (state.inboxes.length > 0 ? [{ keyId: '', username: 'Default', suffix: '', ok: true, inboxes: state.inboxes }] : []);

      if (groups.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No inboxes yet. Create one above.';
        el.inboxList.appendChild(empty);
        return;
      }

      for (const group of groups) {
        const groupEl = document.createElement('div');
        groupEl.className = 'account-group';

        const header = document.createElement('div');
        header.className = 'account-group-header';

        const title = document.createElement('div');
        title.className = 'account-group-title';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'account-group-name';
        nameSpan.textContent = group.username || (group.suffix ? `key-...${group.suffix}` : 'API Key');
        nameSpan.title = group.organizationId
          ? `${nameSpan.textContent} (org: ${group.organizationId})`
          : nameSpan.textContent;
        title.appendChild(nameSpan);

        if (group.suffix) {
          const sfx = document.createElement('span');
          sfx.className = 'muted';
          sfx.style.fontWeight = '400';
          sfx.textContent = `...${group.suffix}`;
          title.appendChild(sfx);
        }

        if (group.scopeType && group.scopeType !== 'organization') {
          const scopeBadge = document.createElement('span');
          scopeBadge.className = 'badge';
          scopeBadge.textContent = group.scopeType;
          title.appendChild(scopeBadge);
        }

        const right = document.createElement('div');
        right.className = 'list-item-actions';

        const groupInboxes = Array.isArray(group.inboxes) ? group.inboxes : [];
        const countBadge = document.createElement('span');
        countBadge.className = `badge${group.ok === false || group.invalid ? ' error' : ''}`;
        countBadge.textContent = group.ok === false || group.invalid
          ? 'Error'
          : `${groupInboxes.length} inbox${groupInboxes.length === 1 ? '' : 'es'}`;
        right.appendChild(countBadge);

        if (group.keyId) {
          const fetchBtn = document.createElement('button');
          fetchBtn.type = 'button';
          fetchBtn.className = 'btn sm';
          fetchBtn.textContent = 'Fetch';
          fetchBtn.title = 'Fetch API key username via GET /v0/auth/me and /v0/api-keys';
          fetchBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            fetchBtn.disabled = true;
            const res = await sendMessage({ action: 'agent_mail_fetch_key_identities', keyId: group.keyId });
            fetchBtn.disabled = false;
            if (!res.ok) {
              showBanner(formatApiError(res), 'error');
              return;
            }
            applyKeySummary(res);
            showBanner('API key username refreshed.', 'ok');
            await loadInboxes({ preserveBanner: true });
          });
          right.appendChild(fetchBtn);
        }

        header.append(title, right);
        groupEl.appendChild(header);

        if (group.ok === false) {
          const errNote = document.createElement('div');
          errNote.className = 'account-group-note error';
          errNote.textContent = group.error || 'Failed to load inboxes for this API key.';
          groupEl.appendChild(errNote);
        } else if (groupInboxes.length === 0) {
          const emptyNote = document.createElement('div');
          emptyNote.className = 'account-group-note';
          emptyNote.textContent = 'No inboxes under this API key.';
          groupEl.appendChild(emptyNote);
        } else {
          for (const inbox of groupInboxes) {
            groupEl.appendChild(renderInboxItem(inbox));
          }
        }

        el.inboxList.appendChild(groupEl);
      }
    };

    const renderMessages = () => {
      el.messageList.textContent = '';
      if (!Array.isArray(state.messages) || state.messages.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = state.searchQuery ? 'No messages match your search.' : 'No messages in this mailbox.';
        el.messageList.appendChild(empty);
        return;
      }

      for (const msg of state.messages) {
        const msgId = msg.message_id || '';
        const threadId = msg.thread_id || '';
        const item = document.createElement('div');
        item.className = `list-item${state.activeMessage?.message_id === msgId ? ' selected' : ''}`;

        const top = document.createElement('div');
        top.className = 'list-item-top';

        const sender = document.createElement('span');
        sender.className = 'list-item-primary';
        sender.textContent = msg.from || '(unknown sender)';

        const actions = document.createElement('div');
        actions.className = 'list-item-actions';

        const timeEl = document.createElement('span');
        timeEl.className = 'muted';
        timeEl.style.fontSize = '11.5px';
        timeEl.style.whiteSpace = 'nowrap';
        timeEl.textContent = formatTimestamp(msg.timestamp || msg.created_at);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn danger sm';
        delBtn.textContent = 'Del';
        delBtn.title = 'Delete message';
        delBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!checkTwoClickConfirm(`del-msg:${msgId}`, delBtn, 'Del')) return;
          delBtn.disabled = true;
          const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
          const keyId = state.activeInbox?.keyId || '';
          const res = await sendMessage({ action: 'agent_mail_delete_message', inboxId, keyId, messageId: msgId });
          delBtn.disabled = false;
          if (!res.ok) {
            showBanner(formatApiError(res), 'error');
            return;
          }
          state.messages = state.messages.filter((m) => m.message_id !== msgId);
          if (state.activeMessage?.message_id === msgId) {
            state.activeMessage = null;
            renderReader();
          }
          showBanner('Message deleted.', 'ok');
          renderMessages();
          syncNav();
        });

        actions.append(timeEl, delBtn);
        top.append(sender, actions);

        const subject = document.createElement('div');
        subject.className = 'list-item-subject';
        subject.textContent = msg.subject || '(no subject)';

        const preview = document.createElement('div');
        preview.className = 'list-item-preview';
        preview.textContent = msg.preview || '';

        const meta = document.createElement('div');
        meta.className = 'list-item-meta';

        const tags = document.createElement('div');
        tags.className = 'row-wrap';
        const labels = Array.isArray(msg.labels) ? msg.labels : [];
        for (const lbl of labels) {
          const b = document.createElement('span');
          const lower = String(lbl).toLowerCase();
          b.className = `badge${['spam', 'blocked', 'unauthenticated'].includes(lower) ? ' error' : ''}`;
          b.textContent = lbl;
          tags.appendChild(b);
        }
        if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
          const att = document.createElement('span');
          att.className = 'badge';
          att.textContent = `${msg.attachments.length} file${msg.attachments.length === 1 ? '' : 's'}`;
          tags.appendChild(att);
        }

        meta.appendChild(tags);

        if (threadId) {
          const delThrBtn = document.createElement('button');
          delThrBtn.type = 'button';
          delThrBtn.className = 'btn danger sm';
          delThrBtn.textContent = 'Del Thread';
          delThrBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (!checkTwoClickConfirm(`del-thr:${threadId}`, delThrBtn, 'Del Thread')) return;
            delThrBtn.disabled = true;
            const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
            const keyId = state.activeInbox?.keyId || '';
            const res = await sendMessage({ action: 'agent_mail_delete_thread', inboxId, keyId, threadId });
            delThrBtn.disabled = false;
            if (!res.ok) {
              showBanner(formatApiError(res), 'error');
              return;
            }
            state.messages = state.messages.filter((m) => m.thread_id !== threadId);
            if (state.activeMessage?.thread_id === threadId) {
              state.activeMessage = null;
              renderReader();
            }
            showBanner('Thread deleted.', 'ok');
            renderMessages();
            syncNav();
          });
          meta.appendChild(delThrBtn);
        }

        item.append(top, subject, preview, meta);
        item.addEventListener('click', () => openMessage(msgId));
        el.messageList.appendChild(item);
      }
    };

    const openCompose = (mode) => {
      state.composeMode = mode;
      el.inputComposeCc.value = '';
      el.inputComposeBcc.value = '';
      el.inputComposeBody.value = '';
      el.inputReplyAll.checked = false;

      if (mode === 'reply' && state.activeMessage) {
        el.composeHeaderNote.textContent = `Replying to: ${state.activeMessage.subject || '(no subject)'}`;
        el.inputComposeTo.value = '';
        el.inputComposeTo.placeholder = 'Override To (optional, defaults to sender)';
        el.inputComposeSubject.style.display = 'none';
        el.wrapReplyAll.style.display = 'inline-flex';
      } else {
        el.composeHeaderNote.textContent = `From: ${state.activeInbox?.email || state.activeInbox?.inbox_id || ''}`;
        el.inputComposeTo.value = '';
        el.inputComposeTo.placeholder = 'To (comma-separated emails)';
        el.inputComposeSubject.value = '';
        el.inputComposeSubject.style.display = 'block';
        el.wrapReplyAll.style.display = 'none';
      }
      showBanner('', '');
      setView('compose');
    };

    // Close popup on Escape only when the AgentMail viewport is in focus.
    // Inside mailbox/compose, Escape steps back one view first before closing from inboxes/setup.
    el.closeBtn.addEventListener('click', removePopup);

    escapeBackHandler = (e) => {
      if (!currentHost || !currentHost.isConnected) return;
      if (e.key !== 'Escape' || e.isComposing) return;
      if (!isPopupFocused()) return;
      e.preventDefault();
      e.stopPropagation();
      if (state.view === 'combos' && state.editingComboId) {
        state.editingComboId = '';
        renderCombos();
        return;
      }
      if (state.view === 'compose') {
        showBanner('', '');
        setView('mailbox');
        return;
      }
      if (state.view === 'mailbox') {
        el.btnBack.click();
        return;
      }
      removePopup();
    };
    document.addEventListener('keydown', escapeBackHandler, true);

    el.navInboxes.addEventListener('click', () => {
      if (!state.keyConfigured) return;
      showBanner('', '');
      setView('inboxes');
    });

    el.navMailbox.addEventListener('click', () => {
      if (!state.activeInbox) return;
      showBanner('', '');
      setView('mailbox');
    });

    el.navCompose.addEventListener('click', () => {
      if (!state.activeInbox) return;
      openCompose('send');
    });

    el.navSetup.addEventListener('click', async () => {
      showBanner('', '');
      const statusRes = await sendMessage({ action: 'agent_mail_get_key_status' });
      applyKeySummary(statusRes);
      setView('setup');
    });

    el.navCombos.addEventListener('click', async () => {
      showBanner('', '');
      setView('combos');
      await loadCombos();
    });

    el.btnBack.addEventListener('click', () => {
      showBanner('', '');
      if (state.view === 'compose') {
        setView('mailbox');
      } else if (state.view === 'mailbox') {
        state.activeInbox = null;
        state.activeMessage = null;
        setView('inboxes');
      } else if (state.view === 'combos') {
        setView(state.keyConfigured ? 'inboxes' : 'setup');
      } else if (state.view === 'setup' && state.keyConfigured) {
        setView('inboxes');
      }
    });

    el.headerTitle.addEventListener('click', () => {
      if ((state.view === 'mailbox' || state.view === 'compose') && state.activeInbox) {
        const addr = state.activeInbox.email || state.activeInbox.inbox_id || '';
        copyText(addr, 'Copied');
      }
    });

    el.btnRefresh.addEventListener('click', async () => {
      if (el.btnRefresh.disabled) return;
      el.btnRefresh.disabled = true;
      try {
        if (state.view === 'setup') {
          showBanner('Refreshing API key pool...', '');
          const res = state.keyPool.length > 0
            ? await sendMessage({ action: 'agent_mail_fetch_key_identities' })
            : await sendMessage({ action: 'agent_mail_get_key_status' });
          if (!res.ok) {
            showBanner(formatApiError(res), 'error');
            return;
          }
          applyKeySummary(res);
          await loadSignupDomain();
          showBanner('API key pool refreshed.', 'ok');
        } else if (state.view === 'combos') {
          showBanner('Refreshing saved logins...', '');
          await loadCombos();
          showBanner('Saved logins refreshed.', 'ok');
        } else if (state.view === 'inboxes') {
          await loadInboxes();
        } else if (state.view === 'mailbox') {
          await loadMessages();
          if (state.activeMessage?.message_id) {
            await openMessage(state.activeMessage.message_id);
          }
        } else if (state.view === 'compose' && state.activeInbox) {
          const inboxId = state.activeInbox.inbox_id || state.activeInbox.email || '';
          const keyId = state.activeInbox.keyId || '';
          if (state.composeMode === 'reply' && state.activeMessage?.message_id && inboxId) {
            showBanner('Refreshing reply context...', '');
            const msgRes = await sendMessage({
              action: 'agent_mail_get_message',
              inboxId,
              keyId,
              messageId: state.activeMessage.message_id
            });
            if (!msgRes.ok) {
              showBanner(formatApiError(msgRes), 'error');
              return;
            }
            state.activeMessage = msgRes.message;
            el.composeHeaderNote.textContent = `Replying to: ${state.activeMessage.subject || '(no subject)'}`;
            await loadMessages({ preserveBanner: true });
            showBanner('Reply context refreshed.', 'ok');
          } else {
            showBanner('Refreshing active mailbox...', '');
            await loadMessages({ preserveBanner: true });
            showBanner('Active mailbox refreshed.', 'ok');
          }
        }
      } finally {
        el.btnRefresh.disabled = false;
      }
    });

    el.btnSaveKey.addEventListener('click', async () => {
      const rawKeys = el.inputApiKey.value.trim();
      if (!rawKeys) {
        showBanner('Enter one or more AgentMail API keys.', 'error');
        return;
      }
      el.btnSaveKey.disabled = true;
      showBanner('Validating API key(s) and fetching usernames...', '');
      const res = await sendMessage({ action: 'agent_mail_add_keys', apiKeys: rawKeys });
      el.btnSaveKey.disabled = false;
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      el.inputApiKey.value = '';
      applyKeySummary(res);
      const added = Number(res.addedCount) || 0;
      const updated = Number(res.updatedCount) || 0;
      const failed = Array.isArray(res.failedKeys) ? res.failedKeys.length : 0;
      const parts = [];
      if (added > 0) parts.push(`Added ${added} key${added === 1 ? '' : 's'}`);
      if (updated > 0) parts.push(`refreshed ${updated}`);
      if (failed > 0) parts.push(`${failed} rejected`);
      showBanner(parts.length > 0 ? `${parts.join(', ')}.` : 'API key pool updated.', failed > 0 ? 'error' : 'ok');
      setView('inboxes');
      await loadInboxes({ preserveBanner: failed > 0 });
    });

    el.inputApiKey.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.btnSaveKey.click();
      }
    });

    const syncSignupDomainPrefix = () => {
      const wrap = el.inputSignupDomain?.closest('.domain-input-wrap');
      if (!wrap || !el.inputSignupDomain) return;
      const val = el.inputSignupDomain.value.trim();
      const isFullEmail = val.includes('@') && !/^@+[^@]*$/.test(val);
      wrap.classList.toggle('is-full-email', isFullEmail);
    };

    const applySignupDomain = (res) => {
      if (!res || !res.ok) return;
      const domain = typeof res.domain === 'string' ? res.domain : '';
      const defaultDomain = typeof res.defaultDomain === 'string' ? res.defaultDomain : '';
      const isDefault = Boolean(res.isDefault || !domain || (defaultDomain && domain === defaultDomain));
      if (el.inputSignupDomain) {
        el.inputSignupDomain.placeholder = defaultDomain || 'work.example.com or user+.*@example.com';
        el.inputSignupDomain.value = isDefault && !defaultDomain ? '' : (isDefault ? '' : domain);
        syncSignupDomainPrefix();
      }
      if (el.signupDomainBadge) {
        if (!domain) {
          el.signupDomainBadge.textContent = 'Unset';
          el.signupDomainBadge.className = 'badge';
        } else if (res.mode === 'pattern' || res.hasWildcard) {
          el.signupDomainBadge.textContent = 'Pattern';
          el.signupDomainBadge.className = 'badge ok';
        } else {
          el.signupDomainBadge.textContent = isDefault ? 'Default' : 'Custom';
          el.signupDomainBadge.className = `badge${isDefault ? '' : ' ok'}`;
        }
      }
    };

    el.inputSignupDomain?.addEventListener('input', syncSignupDomainPrefix);

    const loadSignupDomain = async () => {
      const res = await sendMessage({ action: 'signup_email_domain_get' });
      applySignupDomain(res);
    };

    el.btnSaveDomain?.addEventListener('click', async () => {
      if (!el.inputSignupDomain || !el.btnSaveDomain) return;
      el.btnSaveDomain.disabled = true;
      const res = await sendMessage({
        action: 'signup_email_domain_set',
        domain: el.inputSignupDomain.value
      });
      el.btnSaveDomain.disabled = false;
      if (!res.ok) {
        showToast(res.error || 'Invalid domain', 'error');
        return;
      }
      applySignupDomain(res);
      showToast(!res.domain ? 'Domain cleared' : (res.isDefault ? 'Domain reset to default' : 'Domain saved'), '');
    });

    el.inputSignupDomain?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.btnSaveDomain?.click();
      }
    });

    el.btnFetchKeyNames.addEventListener('click', async () => {
      el.btnFetchKeyNames.disabled = true;
      showBanner('Fetching API key usernames...', '');
      const res = await sendMessage({ action: 'agent_mail_fetch_key_identities' });
      el.btnFetchKeyNames.disabled = false;
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      applyKeySummary(res);
      showBanner('API key usernames refreshed.', 'ok');
    });

    el.btnClearKey.addEventListener('click', async () => {
      if (!checkTwoClickConfirm('clear-key', el.btnClearKey, 'Clear All')) return;
      el.btnClearKey.disabled = true;
      const res = await sendMessage({ action: 'agent_mail_clear_keys' });
      el.btnClearKey.disabled = false;
      applyKeySummary(res);
      state.inboxes = [];
      state.keyGroups = [];
      state.keyErrors = [];
      state.messages = [];
      state.activeInbox = null;
      state.activeMessage = null;
      showBanner('All local API keys cleared.', 'ok');
      setView('setup');
    });

    el.selectCreateKey.addEventListener('change', () => {
      state.selectedCreateKeyId = el.selectCreateKey.value || '';
    });

    el.btnToggleCreateOpts.addEventListener('click', () => {
      el.createOptionsPanel.classList.toggle('open');
    });

    el.btnCreateInbox.addEventListener('click', async () => {
      el.btnCreateInbox.disabled = true;
      showBanner('Creating inbox...', '');
      const targetKeyId = el.selectCreateKey.value || state.selectedCreateKeyId || '';
      const res = await sendMessage({
        action: 'agent_mail_create_inbox',
        options: {
          keyId: targetKeyId,
          username: el.inputNewUsername.value.trim(),
          displayName: el.inputNewDisplayName.value.trim(),
          pauseAt: el.inputNewPauseAt.value.trim()
        }
      });
      el.btnCreateInbox.disabled = false;
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      el.inputNewUsername.value = '';
      el.inputNewDisplayName.value = '';
      el.inputNewPauseAt.value = '';
      el.createOptionsPanel.classList.remove('open');
      showBanner(`Created ${res.inbox?.email || res.inbox?.inbox_id || 'inbox'}.`, 'ok');
      await loadInboxes();
    });

    el.inputNewUsername.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.btnCreateInbox.click();
      }
    });

    el.inputSearchQuery.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        state.searchQuery = el.inputSearchQuery.value.trim();
        el.btnClearSearch.style.display = state.searchQuery ? 'inline-block' : 'none';
        await loadMessages();
      }
    });

    el.btnClearSearch.addEventListener('click', async () => {
      el.inputSearchQuery.value = '';
      state.searchQuery = '';
      el.btnClearSearch.style.display = 'none';
      await loadMessages();
    });

    for (const chip of shadow.querySelectorAll('.chip[data-filter]')) {
      const initKey = chip.dataset.filter;
      if (initKey) {
        chip.classList.toggle('active', Boolean(state.filters[initKey]));
      }
      chip.addEventListener('click', async () => {
        const key = chip.dataset.filter;
        if (!key) return;
        state.filters[key] = !state.filters[key];
        chip.classList.toggle('active', state.filters[key]);
        if (!state.searchQuery) {
          await loadMessages();
        }
      });
    }

    el.btnReplyMessage.addEventListener('click', () => {
      if (state.activeMessage) openCompose('reply');
    });

    el.btnToggleBodyMode.addEventListener('click', () => {
      state.bodyMode = state.bodyMode === 'html' ? 'text' : 'html';
      renderMessageBody();
    });

    el.btnCopyBody.addEventListener('click', () => {
      const msg = state.activeMessage;
      if (!msg) return;
      const text = msg.text || msg.extracted_text || msg.preview || '';
      copyText(text, 'Message body copied.');
    });

    el.btnDeleteMessage.addEventListener('click', async () => {
      const msg = state.activeMessage;
      const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
      const keyId = state.activeInbox?.keyId || '';
      if (!msg || !inboxId) return;
      if (!checkTwoClickConfirm(`reader-del-msg:${msg.message_id}`, el.btnDeleteMessage, 'Delete')) return;

      el.btnDeleteMessage.disabled = true;
      const res = await sendMessage({
        action: 'agent_mail_delete_message',
        inboxId,
        keyId,
        messageId: msg.message_id
      });
      el.btnDeleteMessage.disabled = false;
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      state.messages = state.messages.filter((m) => m.message_id !== msg.message_id);
      state.activeMessage = null;
      showBanner('Message deleted.', 'ok');
      renderMessages();
      renderReader();
      syncNav();
    });

    el.btnDeleteThread.addEventListener('click', async () => {
      const msg = state.activeMessage;
      const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
      const keyId = state.activeInbox?.keyId || '';
      if (!msg?.thread_id || !inboxId) return;
      if (!checkTwoClickConfirm(`reader-del-thr:${msg.thread_id}`, el.btnDeleteThread, 'Delete Thread')) return;

      el.btnDeleteThread.disabled = true;
      const res = await sendMessage({
        action: 'agent_mail_delete_thread',
        inboxId,
        keyId,
        threadId: msg.thread_id
      });
      el.btnDeleteThread.disabled = false;
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      state.messages = state.messages.filter((m) => m.thread_id !== msg.thread_id);
      state.activeMessage = null;
      showBanner('Thread deleted.', 'ok');
      renderMessages();
      renderReader();
      syncNav();
    });

    el.btnCancelCompose.addEventListener('click', () => {
      showBanner('', '');
      setView('mailbox');
    });

    el.btnSendCompose.addEventListener('click', async () => {
      const inboxId = state.activeInbox?.inbox_id || state.activeInbox?.email || '';
      const keyId = state.activeInbox?.keyId || '';
      if (!inboxId) return;
      el.btnSendCompose.disabled = true;
      showBanner('Sending...', '');

      const res = state.composeMode === 'reply' && state.activeMessage
        ? await sendMessage({
            action: 'agent_mail_reply_message',
            inboxId,
            keyId,
            messageId: state.activeMessage.message_id,
            payload: {
              to: el.inputComposeTo.value.trim(),
              cc: el.inputComposeCc.value.trim(),
              bcc: el.inputComposeBcc.value.trim(),
              replyAll: el.inputReplyAll.checked,
              text: el.inputComposeBody.value
            }
          })
        : await sendMessage({
            action: 'agent_mail_send_message',
            inboxId,
            keyId,
            payload: {
              to: el.inputComposeTo.value.trim(),
              cc: el.inputComposeCc.value.trim(),
              bcc: el.inputComposeBcc.value.trim(),
              subject: el.inputComposeSubject.value.trim(),
              text: el.inputComposeBody.value
            }
          });

      el.btnSendCompose.disabled = false;
      if (!res.ok) {
        showBanner(formatApiError(res), 'error');
        return;
      }
      showBanner(state.composeMode === 'reply' ? 'Reply sent.' : 'Email sent.', 'ok');
      setView('mailbox');
      await loadMessages();
    });

    // Disarm two-click confirmation when clicking elsewhere inside the card (never closes popup)
    shadow.addEventListener('click', (e) => {
      if (state.armedConfirmButton && e.target !== state.armedConfirmButton) {
        clearArmedConfirm();
      }
    }, true);

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      storageChangeHandler = (changes, areaName) => {
        if (areaName !== 'local' || !changes || !('signupCombos' in changes)) return;
        const nextVal = changes.signupCombos?.newValue;
        state.combos = Array.isArray(nextVal) ? nextVal : [];
        if (state.editingComboId) {
          syncNav();
          return;
        }
        renderCombos();
      };
      chrome.storage.onChanged.addListener(storageChangeHandler);
    }

    (document.body || document.documentElement).appendChild(host);
    currentHost = host;
    currentShadow = shadow;

    shadow._agentMail = { applyKeySummary, loadSignupDomain, loadCombos, setView, loadInboxes, focusCardViewport };
    return shadow;
  }

  async function open() {
    const alreadyOpen = Boolean(currentHost && currentHost.isConnected && currentShadow);
    const shadow = ensureMounted();
    shadow._agentMail.focusCardViewport();
    if (alreadyOpen) {
      return;
    }
    const [statusRes] = await Promise.all([
      sendMessage({ action: 'agent_mail_get_key_status' }),
      shadow._agentMail.loadSignupDomain(),
      shadow._agentMail.loadCombos()
    ]);
    shadow._agentMail.applyKeySummary(statusRes);
    if (!state.keyConfigured) {
      shadow._agentMail.setView('setup');
      return;
    }
    shadow._agentMail.setView('inboxes');
    await shadow._agentMail.loadInboxes();
  }

  window.__ctoolkitAgentMailPopup = {
    open,
    close: removePopup,
    isOpen: () => Boolean(currentHost && currentHost.isConnected)
  };

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && !window.__ctoolkitAgentMailListenerAttached) {
    window.__ctoolkitAgentMailListenerAttached = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === 'agent_mail_popup_show') {
        open();
        if (typeof sendResponse === 'function') {
          sendResponse({ shown: true });
        }
      }
      return false;
    });
  }
})();
