(() => {
  'use strict';

  if (window.__ctoolkitLookupHistoryPopup) {
    return;
  }

  const HOST_ID = 'ctoolkit-lookup-history-host';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const IS_STANDALONE = document.documentElement?.getAttribute('data-ctoolkit-standalone-popup') === 'true';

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
    dialog.lh-dialog, dialog.lh-dialog *, dialog.lh-dialog *::before, dialog.lh-dialog *::after {
      box-sizing: border-box;
      font-family: inherit;
    }
    [hidden] {
      display: none !important;
    }
    dialog.lh-dialog {
      --bg-color: #070709;
      --surface-color: #0e0e12;
      --surface-hover: #262630;
      --surface-elevated: #14141a;
      --border-color: #5d5d6b;
      --border-subtle: #2f2f39;
      --text-main: #f7f7fa;
      --text-strong: #ececf2;
      --text-secondary: #bcbcc8;
      --text-placeholder: #9d9dab;
      --accent-color: #994679;
      --accent-hover: #a64d84;
      --accent-text: #e09ec6;
      --danger-color: #f87171;
      --danger-text: #fecaca;
      --danger-bg: rgba(239, 68, 68, 0.22);
      --ok-color: #6ee79c;
      --warn-color: #fcd34d;
      --input-bg: #1b1b22;
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;

      position: relative;
      padding: 0;
      margin: 0;
      width: 860px;
      height: min(720px, calc(100vh - 36px));
      max-width: calc(100vw - 36px);
      max-height: calc(100vh - 36px);
      color-scheme: dark;
      background-color: var(--bg-color);
      color: var(--text-main);
      border: 1px solid var(--border-color);
      border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.78), 0 2px 8px rgba(0, 0, 0, 0.5);
      font-family: var(--font-sans);
      font-size: 13.5px;
      line-height: 1.48;
      overflow: hidden;
      overscroll-behavior: contain;
      outline: none;
    }
    dialog.lh-dialog[open] {
      display: flex;
      flex-direction: column;
    }
    dialog.lh-dialog.standalone {
      position: fixed;
      inset: 0;
      margin: 0;
      width: 100vw;
      height: 100vh;
      max-width: 100vw;
      max-height: 100vh;
      border: 0;
      border-radius: 0;
      box-shadow: none;
    }
    dialog.lh-dialog ::selection {
      background-color: rgba(166, 77, 132, 0.55);
      color: #ffffff;
    }
    dialog.lh-dialog * {
      scrollbar-color: var(--border-color) var(--surface-color);
      scrollbar-width: thin;
    }
    dialog.lh-dialog button,
    dialog.lh-dialog input {
      font-family: inherit;
      font-size: inherit;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px 10px 16px;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-color);
      flex-shrink: 0;
    }
    .header-left {
      display: flex;
      align-items: baseline;
      gap: 10px;
      min-width: 0;
      flex: 1;
    }
    .header-title {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: var(--text-main);
      white-space: nowrap;
    }
    .count-badge {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 1px solid var(--border-subtle);
      background-color: var(--surface-elevated);
      color: var(--text-strong);
      font-size: 12px;
      font-weight: 500;
      padding: 5px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
    }
    .btn:hover:not(:disabled) {
      background-color: var(--surface-hover);
      border-color: var(--border-color);
      color: #ffffff;
    }
    .btn:focus-visible,
    .icon-btn:focus-visible,
    .filter-pill:focus-visible,
    .search-input:focus-visible,
    .list-item:focus-visible,
    summary:focus-visible {
      outline: 2px solid var(--accent-hover);
      outline-offset: 1px;
    }
    .btn:disabled {
      opacity: 0.48;
      cursor: default;
    }
    .btn.primary {
      background-color: var(--accent-color);
      border-color: var(--accent-hover);
      color: #ffffff;
    }
    .btn.primary:hover:not(:disabled) {
      background-color: var(--accent-hover);
    }
    .btn.danger {
      color: var(--danger-text);
      border-color: rgba(248, 113, 113, 0.36);
      background-color: rgba(239, 68, 68, 0.1);
    }
    .btn.danger:hover:not(:disabled) {
      background-color: var(--danger-bg);
      border-color: var(--danger-color);
    }
    .btn.armed {
      background-color: #b91c1c;
      border-color: #ef4444;
      color: #ffffff;
    }
    .icon-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      cursor: pointer;
    }
    .icon-btn:hover:not(:disabled) {
      color: #ffffff;
      background-color: var(--surface-hover);
      border-color: var(--border-subtle);
    }
    .icon-btn.close:hover:not(:disabled) {
      background-color: var(--danger-bg);
      border-color: rgba(248, 113, 113, 0.5);
      color: #ffffff;
    }
    .toolbar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 9px 14px;
      border-bottom: 1px solid var(--border-subtle);
      background-color: var(--bg-color);
      flex-shrink: 0;
    }
    .search-input {
      flex: 1;
      min-width: 0;
      background-color: var(--input-bg);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      padding: 6px 10px;
      color: var(--text-main);
      font-size: 12.5px;
    }
    .search-input::placeholder {
      color: var(--text-placeholder);
    }
    .search-input:focus {
      border-color: var(--accent-hover);
      outline: none;
    }
    .filter-pills {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .filter-pill {
      appearance: none;
      border: 1px solid var(--border-subtle);
      background: transparent;
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 500;
      padding: 4px 10px;
      border-radius: 999px;
      cursor: pointer;
    }
    .filter-pill:hover {
      color: var(--text-main);
      border-color: var(--border-color);
    }
    .filter-pill.active {
      background-color: rgba(153, 70, 121, 0.28);
      border-color: var(--accent-hover);
      color: #ffffff;
    }
    .status-bar {
      padding: 6px 14px;
      font-size: 12px;
      color: var(--text-secondary);
      background-color: var(--surface-color);
      border-bottom: 1px solid var(--border-subtle);
      flex-shrink: 0;
    }
    .status-bar.ok {
      color: var(--ok-color);
    }
    .status-bar.err {
      color: var(--danger-text);
      background-color: rgba(239, 68, 68, 0.1);
    }
    .workspace {
      display: flex;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .list-pane {
      width: 292px;
      flex-shrink: 0;
      border-right: 1px solid var(--border-subtle);
      background-color: var(--surface-color);
      overflow-y: auto;
      display: flex;
      flex-direction: column;
    }
    .list-item {
      appearance: none;
      width: 100%;
      text-align: left;
      background: transparent;
      border: 0;
      border-bottom: 1px solid rgba(47, 47, 57, 0.65);
      padding: 10px 13px;
      cursor: pointer;
      color: var(--text-main);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .list-item:hover {
      background-color: rgba(255, 255, 255, 0.04);
    }
    .list-item.selected {
      background-color: rgba(153, 70, 121, 0.2);
      border-left: 3px solid var(--accent-hover);
      padding-left: 10px;
    }
    .item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .item-phone {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-main);
      font-variant-numeric: tabular-nums;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .item-headline {
      font-size: 12px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .item-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px 8px;
      font-size: 10.5px;
      color: var(--text-placeholder);
      font-variant-numeric: tabular-nums;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 999px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .status-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .status-pill.success {
      color: var(--ok-color);
      background-color: rgba(110, 231, 156, 0.12);
    }
    .status-pill.success .status-dot {
      background-color: var(--ok-color);
    }
    .status-pill.no_match {
      color: var(--warn-color);
      background-color: rgba(252, 211, 77, 0.12);
    }
    .status-pill.no_match .status-dot {
      background-color: var(--warn-color);
    }
    .source-tag {
      font-size: 10px;
      color: var(--accent-text);
      background-color: rgba(153, 70, 121, 0.2);
      border: 1px solid rgba(166, 77, 132, 0.35);
      border-radius: 4px;
      padding: 0 5px;
    }
    .detail-pane {
      flex: 1;
      min-width: 0;
      overflow-y: auto;
      padding: 16px 18px;
      background-color: var(--bg-color);
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 28px 20px;
      color: var(--text-secondary);
      font-size: 12.5px;
      height: 100%;
      gap: 6px;
    }
    .empty-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--text-strong);
    }
    .detail-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .detail-title-group {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .detail-phone-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .detail-phone {
      font-size: 18px;
      font-weight: 700;
      color: var(--text-main);
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
    }
    .detail-e164 {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--text-placeholder);
      font-variant-numeric: tabular-nums;
    }
    .detail-actions {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }
    .detail-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
      padding: 9px 12px;
      background-color: var(--surface-color);
      border: 1px solid var(--border-subtle);
      border-radius: 7px;
      font-size: 11.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .detail-body-card {
      background-color: var(--surface-color);
      border: 1px solid var(--border-subtle);
      border-radius: 7px;
      padding: 12px 14px;
    }
    .section-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-placeholder);
      margin-bottom: 7px;
    }
    .detail-text {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--text-main);
      font-size: 13px;
      line-height: 1.55;
      user-select: text;
    }
    .detail-text.no-match {
      color: var(--warn-color);
    }
    details.raw-details {
      background-color: var(--surface-color);
      border: 1px solid var(--border-subtle);
      border-radius: 7px;
      overflow: hidden;
    }
    details.raw-details > summary {
      cursor: pointer;
      padding: 9px 12px;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-strong);
      user-select: none;
      list-style-position: inside;
      background-color: var(--surface-elevated);
    }
    details.raw-details > summary:hover {
      background-color: var(--surface-hover);
    }
    .raw-content {
      border-top: 1px solid var(--border-subtle);
      padding: 10px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .raw-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .raw-pre {
      margin: 0;
      padding: 10px 12px;
      background-color: var(--bg-color);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      color: #d4d4dc;
      max-height: 320px;
      overflow: auto;
      white-space: pre;
      user-select: text;
    }
    @media (max-width: 680px) {
      .workspace {
        flex-direction: column;
      }
      .list-pane {
        width: 100%;
        max-height: 40%;
        border-right: 0;
        border-bottom: 1px solid var(--border-subtle);
      }
    }
  `;

  let currentHost = null;
  let currentShadow = null;
  let currentDialog = null;
  let dom = null;
  let summaries = [];
  let selectedE164 = '';
  let selectedEntry = null;
  let activeFilter = 'all';
  let searchQuery = '';
  let revalidatingE164 = '';
  let statusMessage = '';
  let statusKind = '';
  let storageChangeHandler = null;
  let keydownHandler = null;
  let detailRequestSeq = 0;

  function createSvgIcon(paths, size = 16) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  function formatTimestamp(tsMs) {
    const n = Number(tsMs) || 0;
    if (!n) return 'Unknown time';
    try {
      return new Intl.DateTimeFormat(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(n));
    } catch {
      return new Date(n).toISOString();
    }
  }

  function sendMessageAsync(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime?.sendMessage?.(message, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'Extension message failed.' });
            return;
          }
          resolve(res || { ok: false, error: 'Empty response.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'Extension message failed.' });
      }
    });
  }

  function copyText(text, onDone) {
    const value = String(text || '');
    if (!value) return;
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.cssText = 'position:fixed;left:-9999px;opacity:0;';
        (document.body || document.documentElement).appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      } catch {}
      if (onDone) onDone();
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).then(() => {
        if (onDone) onDone();
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  function setStatus(message, kind = '') {
    statusMessage = message;
    statusKind = kind;
    if (!dom?.statusBar) return;
    if (!message) {
      dom.statusBar.hidden = true;
      dom.statusBar.textContent = '';
      dom.statusBar.className = 'status-bar';
      return;
    }
    dom.statusBar.hidden = false;
    dom.statusBar.textContent = message;
    dom.statusBar.className = kind ? `status-bar ${kind}` : 'status-bar';
  }

  function disarmButton(btn) {
    if (!btn) return false;
    if (!btn.classList.contains('armed')) return false;
    btn.classList.remove('armed');
    if (btn.dataset.defaultLabel) {
      btn.textContent = btn.dataset.defaultLabel;
    }
    return true;
  }

  function disarmAllButtons() {
    if (!currentShadow) return false;
    let disarmed = false;
    const armed = currentShadow.querySelectorAll('.armed');
    for (const btn of armed) {
      if (disarmButton(btn)) disarmed = true;
    }
    return disarmed;
  }

  function getFilteredSummaries() {
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return summaries.filter((item) => {
      if (activeFilter === 'success' && item.status !== 'success') return false;
      if (activeFilter === 'no_match' && item.status !== 'no_match') return false;
      if (!q) return true;
      const haystack = [
        item.e164,
        item.displayPhone,
        item.headline,
        ...(Array.isArray(item.sources) ? item.sources : [])
      ].join(' ').toLowerCase();
      if (haystack.includes(q)) return true;
      if (qDigits && String(item.e164 || '').replace(/\D/g, '').includes(qDigits)) return true;
      return false;
    });
  }

  function buildStatusPill(status) {
    const isMatch = status === 'success';
    const pill = document.createElement('span');
    pill.className = `status-pill ${isMatch ? 'success' : 'no_match'}`;
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = isMatch ? 'Matched' : 'No match';
    pill.append(dot, text);
    return pill;
  }

  function renderCount() {
    if (!dom?.countBadge) return;
    dom.countBadge.textContent = `${summaries.length} saved`;
    if (dom.clearAllBtn) {
      dom.clearAllBtn.disabled = summaries.length === 0;
    }
  }

  function renderList() {
    if (!dom?.listPane) return;
    dom.listPane.textContent = '';
    const filtered = getFilteredSummaries();
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const title = document.createElement('div');
      title.className = 'empty-title';
      title.textContent = summaries.length === 0 ? 'No saved lookups' : 'No matching lookups';
      const hint = document.createElement('div');
      hint.textContent = summaries.length === 0
        ? 'Run a caller lookup using t <number> in the omnibox. Results are saved strictly locally.'
        : 'Adjust your search query or status filter.';
      empty.append(title, hint);
      dom.listPane.appendChild(empty);
      return;
    }

    for (const item of filtered) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `list-item${item.e164 === selectedE164 ? ' selected' : ''}`;
      row.dataset.e164 = item.e164;

      const top = document.createElement('div');
      top.className = 'item-top';
      const phone = document.createElement('span');
      phone.className = 'item-phone';
      phone.textContent = item.displayPhone || item.e164;
      top.append(phone, buildStatusPill(item.status));

      const headline = document.createElement('div');
      headline.className = 'item-headline';
      headline.textContent = item.headline || (item.status === 'no_match' ? 'No match' : 'Matched');

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const ts = document.createElement('span');
      ts.textContent = formatTimestamp(item.updatedAt || item.createdAt);
      meta.appendChild(ts);

      if (Number(item.revalidatedCount) > 0) {
        const rev = document.createElement('span');
        rev.textContent = `rev x${Number(item.revalidatedCount)}`;
        meta.appendChild(rev);
      }
      if (Array.isArray(item.sources)) {
        for (const src of item.sources) {
          const tag = document.createElement('span');
          tag.className = 'source-tag';
          tag.textContent = src;
          meta.appendChild(tag);
        }
      }

      row.append(top, headline, meta);
      row.addEventListener('click', () => {
        if (selectedE164 === item.e164 && selectedEntry?.e164 === item.e164) return;
        disarmAllButtons();
        selectEntry(item.e164);
      });
      dom.listPane.appendChild(row);
    }
  }

  function renderDetail() {
    if (!dom?.detailPane) return;
    dom.detailPane.textContent = '';

    if (!selectedE164) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const title = document.createElement('div');
      title.className = 'empty-title';
      title.textContent = summaries.length === 0 ? 'History is empty' : 'Select a lookup';
      const hint = document.createElement('div');
      hint.textContent = summaries.length === 0
        ? 'Completed caller lookups and full raw JSON responses will appear here.'
        : 'Choose a number from the left list to inspect parsed results and raw provider payloads.';
      empty.append(title, hint);
      dom.detailPane.appendChild(empty);
      return;
    }

    if (!selectedEntry || selectedEntry.e164 !== selectedE164) {
      const loading = document.createElement('div');
      loading.className = 'empty-state';
      loading.textContent = 'Loading saved entry...';
      dom.detailPane.appendChild(loading);
      return;
    }

    const entry = selectedEntry;
    const isNoMatch = entry.status === 'no_match';

    const header = document.createElement('div');
    header.className = 'detail-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'detail-title-group';
    const phoneRow = document.createElement('div');
    phoneRow.className = 'detail-phone-row';
    const phoneEl = document.createElement('span');
    phoneEl.className = 'detail-phone';
    phoneEl.textContent = entry.displayPhone || entry.e164;
    phoneRow.append(phoneEl, buildStatusPill(entry.status));

    const e164El = document.createElement('span');
    e164El.className = 'detail-e164';
    e164El.textContent = entry.e164;
    titleGroup.append(phoneRow, e164El);

    const actions = document.createElement('div');
    actions.className = 'detail-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn';
    copyBtn.textContent = 'Copy';
    const bodyText = isNoMatch
      ? (entry.errorText || (Array.isArray(entry.missReasons) ? entry.missReasons.join('\n') : 'No match found.'))
      : (entry.text || (Array.isArray(entry.sections) ? entry.sections.join('\n\n') : ''));
    copyBtn.addEventListener('click', () => {
      const payload = [entry.displayPhone || entry.e164, bodyText].filter(Boolean).join('\n');
      copyText(payload, () => {
        copyBtn.textContent = 'Copied';
        setStatus(`Copied ${entry.displayPhone || entry.e164}.`, 'ok');
      });
    });

    const isRevalidating = revalidatingE164 === entry.e164;
    const revalidateBtn = document.createElement('button');
    revalidateBtn.type = 'button';
    revalidateBtn.className = 'btn primary';
    revalidateBtn.disabled = Boolean(revalidatingE164);
    revalidateBtn.textContent = isRevalidating ? 'Revalidating...' : 'Revalidate';
    revalidateBtn.addEventListener('click', async () => {
      if (revalidatingE164) return;
      disarmAllButtons();
      revalidatingE164 = entry.e164;
      setStatus(`Revalidating ${entry.displayPhone || entry.e164} live...`, '');
      renderDetail();
      const res = await sendMessageAsync({
        action: 'phone_lookup_history_revalidate',
        e164: entry.e164
      });
      revalidatingE164 = '';
      if (res?.ok) {
        if (res.entry?.e164) {
          selectedEntry = res.entry;
        }
        await refreshList(false);
        setStatus(
          res.historySaveError
            ? `Revalidated, but storage save failed: ${res.historySaveError}`
            : `Revalidated ${entry.displayPhone || entry.e164}.`,
          res.historySaveError ? 'err' : 'ok'
        );
      } else {
        setStatus(
          `Revalidate failed (previous cache preserved): ${res?.error || res?.status || 'Unknown error'}`,
          'err'
        );
      }
      renderDetail();
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn danger';
    deleteBtn.dataset.defaultLabel = 'Delete';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!deleteBtn.classList.contains('armed')) {
        disarmAllButtons();
        deleteBtn.classList.add('armed');
        deleteBtn.textContent = 'Confirm Delete';
        return;
      }
      deleteBtn.disabled = true;
      const targetPhone = entry.displayPhone || entry.e164;
      const targetE164 = entry.e164;
      const res = await sendMessageAsync({
        action: 'phone_lookup_history_delete',
        e164: targetE164
      });
      if (!res?.ok) {
        deleteBtn.disabled = false;
        disarmButton(deleteBtn);
        setStatus(res?.error || 'Failed to delete entry.', 'err');
        return;
      }
      summaries = Array.isArray(res.entries) ? res.entries : [];
      if (selectedE164 === targetE164) {
        const filtered = getFilteredSummaries();
        selectedE164 = filtered[0]?.e164 || '';
        selectedEntry = null;
        if (selectedE164) {
          await selectEntry(selectedE164);
        }
      }
      renderCount();
      renderList();
      renderDetail();
      setStatus(`Deleted ${targetPhone}.`, 'ok');
    });

    actions.append(copyBtn, revalidateBtn, deleteBtn);
    header.append(titleGroup, actions);

    const metaBox = document.createElement('div');
    metaBox.className = 'detail-meta';
    const metaParts = [
      `Saved: ${formatTimestamp(entry.createdAt || entry.updatedAt)}`,
      `Updated: ${formatTimestamp(entry.updatedAt || entry.createdAt)}`,
      entry.sources?.length ? `Sources: ${entry.sources.join(' + ')}` : '',
      entry.lastMeta ? `Last run: ${entry.lastMeta}` : '',
      Number(entry.revalidatedCount) > 0 ? `Revalidated: x${Number(entry.revalidatedCount)}` : ''
    ].filter(Boolean);
    for (const part of metaParts) {
      const span = document.createElement('span');
      span.textContent = part;
      metaBox.appendChild(span);
    }

    const bodyCard = document.createElement('div');
    bodyCard.className = 'detail-body-card';
    const bodyLabel = document.createElement('div');
    bodyLabel.className = 'section-label';
    bodyLabel.textContent = isNoMatch ? 'Lookup Miss Details' : 'Parsed Result';
    const bodyPre = document.createElement('div');
    bodyPre.className = `detail-text${isNoMatch ? ' no-match' : ''}`;
    bodyPre.textContent = bodyText || (isNoMatch ? 'No match found.' : 'No parsed details stored.');
    bodyCard.append(bodyLabel, bodyPre);

    const rawResponses = (entry.rawResponses && typeof entry.rawResponses === 'object') ? entry.rawResponses : {};
    const rawKeys = Object.keys(rawResponses);
    const rawDetails = document.createElement('details');
    rawDetails.className = 'raw-details';
    const rawSummary = document.createElement('summary');
    rawSummary.textContent = `Raw JSON responses (${rawKeys.length} ${rawKeys.length === 1 ? 'provider' : 'providers'})`;
    rawDetails.appendChild(rawSummary);

    const rawContent = document.createElement('div');
    rawContent.className = 'raw-content';
    const rawToolbar = document.createElement('div');
    rawToolbar.className = 'raw-toolbar';
    const rawKeysLabel = document.createElement('span');
    rawKeysLabel.textContent = rawKeys.length ? rawKeys.join(', ') : 'No raw payloads captured';
    const jsonString = JSON.stringify(rawResponses, null, 2);
    const copyJsonBtn = document.createElement('button');
    copyJsonBtn.type = 'button';
    copyJsonBtn.className = 'btn';
    copyJsonBtn.disabled = rawKeys.length === 0;
    copyJsonBtn.textContent = 'Copy JSON';
    copyJsonBtn.addEventListener('click', () => {
      copyText(jsonString, () => {
        copyJsonBtn.textContent = 'Copied';
        setStatus('Copied raw JSON payload.', 'ok');
      });
    });
    rawToolbar.append(rawKeysLabel, copyJsonBtn);

    const rawPre = document.createElement('pre');
    rawPre.className = 'raw-pre';
    rawPre.textContent = jsonString;
    rawContent.append(rawToolbar, rawPre);
    rawDetails.appendChild(rawContent);

    dom.detailPane.append(header, metaBox, bodyCard, rawDetails);
  }

  async function selectEntry(e164) {
    selectedE164 = e164 || '';
    selectedEntry = null;
    renderList();
    renderDetail();
    if (!selectedE164) return;
    const seq = ++detailRequestSeq;
    const res = await sendMessageAsync({
      action: 'phone_lookup_history_get',
      e164: selectedE164
    });
    if (seq !== detailRequestSeq || selectedE164 !== e164) return;
    if (res?.ok && res.entry) {
      selectedEntry = res.entry;
    } else {
      selectedEntry = null;
      setStatus(res?.error || 'Could not load saved entry.', 'err');
    }
    renderDetail();
  }

  async function refreshList(preserveStatus = true) {
    if (!preserveStatus) setStatus('');
    const res = await sendMessageAsync({ action: 'phone_lookup_history_list' });
    if (!res?.ok) {
      setStatus(res?.error || 'Failed to load lookup history.', 'err');
      return;
    }
    summaries = Array.isArray(res.entries) ? res.entries : [];
    const filtered = getFilteredSummaries();
    if (selectedE164 && !summaries.some((e) => e.e164 === selectedE164)) {
      selectedE164 = '';
      selectedEntry = null;
    }
    if (!selectedE164 && filtered.length > 0) {
      selectedE164 = filtered[0].e164;
    }
    renderCount();
    renderList();
    if (selectedE164) {
      await selectEntry(selectedE164);
    } else {
      renderDetail();
    }
  }

  function removePopup() {
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
    if (storageChangeHandler && typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.removeListener(storageChangeHandler);
      storageChangeHandler = null;
    }
    if (currentDialog && currentDialog.open && typeof currentDialog.close === 'function') {
      try {
        currentDialog.close();
      } catch {}
    }
    if (currentHost && currentHost.isConnected) {
      currentHost.remove();
    }
    const orphan = document.getElementById(HOST_ID);
    if (orphan) orphan.remove();
    currentHost = null;
    currentShadow = null;
    currentDialog = null;
    dom = null;
    revalidatingE164 = '';
    statusMessage = '';
    statusKind = '';
  }

  function ensureMounted() {
    if (currentHost && currentHost.isConnected && currentDialog && dom) {
      return currentDialog;
    }

    removePopup();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = IS_STANDALONE
      ? 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: auto; font-family: Arial, sans-serif;'
      : 'all: initial; position: fixed; top: 18px; right: 18px; z-index: 2147483647; pointer-events: auto; font-family: Arial, sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = STYLES;
    shadow.appendChild(styleEl);

    const dialog = document.createElement('dialog');
    dialog.className = `lh-dialog${IS_STANDALONE ? ' standalone' : ''}`;
    dialog.setAttribute('aria-labelledby', 'lh-title');
    dialog.setAttribute('tabindex', '-1');

    const header = document.createElement('div');
    header.className = 'header';
    const headerLeft = document.createElement('div');
    headerLeft.className = 'header-left';
    const title = document.createElement('h2');
    title.id = 'lh-title';
    title.className = 'header-title';
    title.textContent = 'Caller Lookups';
    const countBadge = document.createElement('span');
    countBadge.className = 'count-badge';
    countBadge.textContent = '0 saved';
    headerLeft.append(title, countBadge);

    const headerActions = document.createElement('div');
    headerActions.className = 'header-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'icon-btn';
    refreshBtn.title = 'Refresh history';
    refreshBtn.setAttribute('aria-label', 'Refresh history');
    refreshBtn.appendChild(createSvgIcon([
      'M21 12a9 9 0 1 1-2.64-6.36',
      'M21 3v6h-6'
    ], 15));

    const clearAllBtn = document.createElement('button');
    clearAllBtn.type = 'button';
    clearAllBtn.className = 'btn danger';
    clearAllBtn.dataset.defaultLabel = 'Clear All';
    clearAllBtn.textContent = 'Clear All';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn close';
    closeBtn.title = 'Close (Esc)';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.appendChild(createSvgIcon([
      'M18 6 6 18',
      'M6 6 18 18'
    ], 16));

    headerActions.append(refreshBtn, clearAllBtn, closeBtn);
    header.append(headerLeft, headerActions);

    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'search-input';
    searchInput.placeholder = 'Search number, name, or source...';
    searchInput.autocomplete = 'off';
    searchInput.spellcheck = false;
    searchInput.setAttribute('aria-label', 'Search saved caller lookups');

    const filterPills = document.createElement('div');
    filterPills.className = 'filter-pills';
    const pillSpecs = [
      { id: 'all', label: 'All' },
      { id: 'success', label: 'Matched' },
      { id: 'no_match', label: 'No match' }
    ];
    const pillBtns = [];
    for (const spec of pillSpecs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-pill${spec.id === activeFilter ? ' active' : ''}`;
      btn.dataset.filter = spec.id;
      btn.textContent = spec.label;
      btn.addEventListener('click', () => {
        activeFilter = spec.id;
        for (const p of pillBtns) {
          p.classList.toggle('active', p.dataset.filter === activeFilter);
        }
        const filtered = getFilteredSummaries();
        if (selectedE164 && !filtered.some((e) => e.e164 === selectedE164)) {
          selectedE164 = filtered[0]?.e164 || '';
          selectedEntry = null;
          if (selectedE164) {
            selectEntry(selectedE164);
          }
        }
        renderList();
        renderDetail();
      });
      pillBtns.push(btn);
      filterPills.appendChild(btn);
    }
    toolbar.append(searchInput, filterPills);

    const statusBar = document.createElement('div');
    statusBar.className = 'status-bar';
    statusBar.hidden = true;

    const workspace = document.createElement('div');
    workspace.className = 'workspace';
    const listPane = document.createElement('div');
    listPane.className = 'list-pane';
    const detailPane = document.createElement('div');
    detailPane.className = 'detail-pane';
    workspace.append(listPane, detailPane);

    dialog.append(header, toolbar, statusBar, workspace);
    shadow.appendChild(dialog);

    for (const evtName of ['keydown', 'keyup', 'keypress']) {
      dialog.addEventListener(evtName, (e) => {
        if (e.key === 'Escape' && evtName === 'keydown') {
          if (disarmAllButtons()) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
        e.stopPropagation();
      });
    }

    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      if (disarmAllButtons()) return;
      removePopup();
    });

    shadow.addEventListener('click', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const hitArmed = path.some((node) => node && node.classList && node.classList.contains('armed'));
      if (!hitArmed) disarmAllButtons();
    }, true);

    const focusCardViewport = () => {
      try {
        dialog.focus({ preventScroll: true });
      } catch {
        try { dialog.focus(); } catch {}
      }
    };

    const isPopupFocused = () => {
      if (!currentHost || !currentHost.isConnected || !currentShadow) return false;
      if (IS_STANDALONE) return document.hasFocus();
      const active = document.activeElement;
      if (!active) return false;
      return active === currentHost || currentHost.contains(active) || Boolean(currentShadow.activeElement);
    };

    dialog.addEventListener('pointerdown', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const hitInteractive = path.some((node) => (
        node && node.tagName && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'SUMMARY'].includes(node.tagName)
      ));
      if (!hitInteractive) {
        focusCardViewport();
      }
    });

    refreshBtn.addEventListener('click', () => {
      disarmAllButtons();
      refreshList(false);
    });

    clearAllBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (summaries.length === 0) return;
      if (!clearAllBtn.classList.contains('armed')) {
        disarmAllButtons();
        clearAllBtn.classList.add('armed');
        clearAllBtn.textContent = 'Confirm Clear';
        return;
      }
      clearAllBtn.disabled = true;
      const res = await sendMessageAsync({ action: 'phone_lookup_history_clear' });
      disarmButton(clearAllBtn);
      if (!res?.ok) {
        clearAllBtn.disabled = false;
        setStatus(res?.error || 'Failed to clear history.', 'err');
        return;
      }
      summaries = [];
      selectedE164 = '';
      selectedEntry = null;
      renderCount();
      renderList();
      renderDetail();
      setStatus('Cleared all saved lookups.', 'ok');
    });

    closeBtn.addEventListener('click', () => {
      removePopup();
    });

    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value || '';
      renderList();
    });

    keydownHandler = (e) => {
      if (e.key !== 'Escape') return;
      if (!isPopupFocused()) return;
      if (disarmAllButtons()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      removePopup();
    };
    document.addEventListener('keydown', keydownHandler, true);

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      storageChangeHandler = (changes, areaName) => {
        if (areaName !== 'local' || !changes.phoneLookupHistory) return;
        refreshList(true);
      };
      chrome.storage.onChanged.addListener(storageChangeHandler);
    }

    (document.body || document.documentElement).appendChild(host);
    currentHost = host;
    currentShadow = shadow;
    currentDialog = dialog;
    dom = {
      countBadge,
      clearAllBtn,
      searchInput,
      statusBar,
      listPane,
      detailPane,
      focusCardViewport
    };

    if (!dialog.open) {
      if (typeof dialog.show === 'function') {
        dialog.show();
      } else {
        dialog.setAttribute('open', '');
      }
    }

    if (statusMessage) {
      setStatus(statusMessage, statusKind);
    }
    return dialog;
  }

  async function open() {
    ensureMounted();
    dom?.focusCardViewport?.();
    await refreshList(false);
  }

  window.__ctoolkitLookupHistoryPopup = {
    open,
    close: removePopup,
    isOpen: () => Boolean(currentHost && currentHost.isConnected)
  };

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && !window.__ctoolkitLookupHistoryListenerAttached) {
    window.__ctoolkitLookupHistoryListenerAttached = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === 'lookup_history_popup_show') {
        open();
        if (typeof sendResponse === 'function') {
          sendResponse({ shown: true });
        }
      }
      return false;
    });
  }
})();
