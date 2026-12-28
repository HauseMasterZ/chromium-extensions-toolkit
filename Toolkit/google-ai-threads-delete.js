(() => {
  'use strict';

  if (window.__TOOLKIT_GAIM_DELETE_INSTALLED__) return;
  window.__TOOLKIT_GAIM_DELETE_INSTALLED__ = true;

  const PANEL_CONTAINER_SEL = [
    'aim-lhs-panel-threads-view-container',
    '#aim-lhs-panel-threads-view-container',
    '.aim-lhs-panel-threads-view-container',
    '[data-xid="aim-lhs-panel-threads-view-container"]',
    '[data-testid="aim-lhs-panel-threads-view-container"]',
    '[jsname="aim-lhs-panel-threads-view-container"]'
  ].join(', ');

  const ROW_CONTAINER_SEL = [
    'div[data-xid="threads-list-root"] > div[role="listitem"]',
    '[role="listitem"]',
    '[role="option"]',
    '[data-xid="thread-item"]'
  ].join(', ');

  const MENU_GUARD_SEL = 'button[aria-haspopup="menu"], [role="menu"], [role="menuitem"]';
  const SELECTED_CLASS = 'toolkit-gaim-selected';
  const SELECTED_ATTR = 'data-toolkit-gaim-selected';
  const TOAST_ID = 'toolkit-gaim-toast';
  const TOAST_DISMISS_MS = 3000;
  const DEFAULT_DELETE_ENDPOINT = '/httpservice/web/AimThreadsService/DeleteThreads';
  const DEFAULT_FMT = 'jspb';
  const DEFAULT_MSC = 'gwsclient';
  const DEFAULT_OPI = '89978449';
  const DEFAULT_XSGE = '2,isrpe=1,hcs=1';
  const XSRF_PRIORITY_KEYS = ['ahxKmf', 'sYMMbb'];
  const XSRF_KEY_CACHE_NAME = 'toolkit_gaim_xsrf_key';
  const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
  const THREAD_RPC_RE = /AimThreadsService\/|ListThreads|UpdateThreads|DeleteThreads/i;
  const TOKEN_CAPTURE_RE = /ListThreads|UpdateThreads|AimThreadsService\//i;

  const tokenMap = new Map();
  const selectedThreads = new Map();
  const rpcMeta = {
    endpointPath: DEFAULT_DELETE_ENDPOINT,
    authuser: null,
    fmt: null,
    xsrf: null,
    xsrfKey: null,
    msc: null,
    opi: null,
    aep: null,
    source: null,
    udm: null,
    xSgE: null
  };

  let lastAnchorThreadId = null;
  let isDeleting = false;
  let toastEl = null;
  let toastTimer = null;

  const origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  const origXhrOpen = window.XMLHttpRequest?.prototype?.open;
  const origXhrSetHeader = window.XMLHttpRequest?.prototype?.setRequestHeader;
  const origXhrSend = window.XMLHttpRequest?.prototype?.send;

  function redactSecrets(text) {
    return String(text || '')
      .replace(/AUtExf[A-Za-z0-9_-]{8,}/g, 'AUtExf[REDACTED]')
      .replace(/xsrf=[^&\s"']+/gi, 'xsrf=[REDACTED]');
  }

  function extractHeaderValue(headers, targetLower) {
    if (!headers) return '';
    try {
      if (typeof Headers !== 'undefined' && headers instanceof Headers) {
        return headers.get(targetLower) || '';
      }
      if (Array.isArray(headers)) {
        for (let i = 0; i < headers.length; i++) {
          const entry = headers[i];
          if (entry && String(entry[0] || '').toLowerCase() === targetLower) {
            return String(entry[1] || '');
          }
        }
        return '';
      }
      if (typeof headers === 'object') {
        const keys = Object.keys(headers);
        for (let i = 0; i < keys.length; i++) {
          if (keys[i].toLowerCase() === targetLower) {
            return String(headers[keys[i]] || '');
          }
        }
      }
    } catch {}
    return '';
  }

  function captureRequestMeta(rawUrl, headers) {
    if (!rawUrl || !THREAD_RPC_RE.test(rawUrl)) return;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const isDeleteRpc = /\/DeleteThreads\/?$/i.test(parsed.pathname);
      if (isDeleteRpc) {
        rpcMeta.endpointPath = parsed.pathname;
        const deleteXsrf = parsed.searchParams.get('xsrf');
        if (deleteXsrf) {
          rpcMeta.xsrf = deleteXsrf;
          rpcMeta.xsrfKey = null;
        }
      }
      const keys = ['authuser', 'fmt', 'msc', 'opi', 'aep', 'source', 'udm'];
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = parsed.searchParams.get(k);
        if (v !== null && v !== '') {
          rpcMeta[k] = v;
        }
      }
    } catch {}
    const xSgE = extractHeaderValue(headers, 'x-sg-e');
    if (xSgE) rpcMeta.xSgE = xSgE;
  }

  function extractTokensFromText(text) {
    if (!text || typeof text !== 'string') return;
    const patterns = [
      /\[\s*"(AUtExf[A-Za-z0-9_-]{20,})"\s*,\s*"([A-Za-z0-9_-]{10,})"\s*\]/g,
      /\\"(AUtExf[A-Za-z0-9_-]{20,})\\"\s*,\s*\\"([A-Za-z0-9_-]{10,})\\"/g,
      /(AUtExf[A-Za-z0-9_-]{40,})(?:&amp;|&|\\u0026)mtid=([A-Za-z0-9_-]{10,})/g
    ];
    for (let p = 0; p < patterns.length; p++) {
      const re = patterns[p];
      let match;
      while ((match = re.exec(text)) !== null) {
        tokenMap.set(match[2], match[1]);
      }
    }
  }

  if (origXhrOpen && origXhrSetHeader && origXhrSend) {
    window.XMLHttpRequest.prototype.open = function toolkitGaimXhrOpen(method, url) {
      this.__toolkitGaimUrl = typeof url === 'string' ? url : String(url || '');
      if (this.__toolkitGaimUrl) captureRequestMeta(this.__toolkitGaimUrl, null);
      return origXhrOpen.apply(this, arguments);
    };

    window.XMLHttpRequest.prototype.setRequestHeader = function toolkitGaimXhrHeader(name, value) {
      if (this.__toolkitGaimUrl && THREAD_RPC_RE.test(this.__toolkitGaimUrl)) {
        if (String(name || '').toLowerCase() === 'x-sg-e' && value) {
          rpcMeta.xSgE = String(value);
        }
      }
      return origXhrSetHeader.apply(this, arguments);
    };

    window.XMLHttpRequest.prototype.send = function toolkitGaimXhrSend() {
      const url = this.__toolkitGaimUrl || '';
      if (url && TOKEN_CAPTURE_RE.test(url)) {
        this.addEventListener('load', function onToolkitGaimLoad() {
          try {
            if (this.responseType === '' || this.responseType === 'text') {
              extractTokensFromText(this.responseText);
            }
          } catch {}
        }, { once: true });
      }
      return origXhrSend.apply(this, arguments);
    };
  }

  if (origFetch) {
    window.fetch = function toolkitGaimFetch(input, init) {
      const url = typeof input === 'string' ? input : (input?.url || '');
      if (url && THREAD_RPC_RE.test(url)) {
        captureRequestMeta(url, init?.headers || input?.headers || null);
      }
      const promise = origFetch.apply(this, arguments);
      if (url && TOKEN_CAPTURE_RE.test(url)) {
        promise.then((res) => {
          if (res && typeof res.clone === 'function') {
            res.clone().text().then(extractTokensFromText).catch(() => {});
          }
        }).catch(() => {});
      }
      return promise;
    };
  }

  function ensureToast() {
    if (toastEl && toastEl.isConnected) return toastEl;
    const existing = document.getElementById(TOAST_ID);
    if (existing) {
      toastEl = existing;
      return toastEl;
    }
    const toast = document.createElement('div');
    toast.id = TOAST_ID;
    toast.setAttribute('popover', 'manual');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');

    const dot = document.createElement('span');
    dot.className = 'toolkit-gaim-toast-dot';
    const text = document.createElement('span');
    text.className = 'toolkit-gaim-toast-text';

    toast.appendChild(dot);
    toast.appendChild(text);
    (document.body || document.documentElement).appendChild(toast);
    toastEl = toast;
    return toast;
  }

  function hideToast() {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (!toastEl) return;
    toastEl.classList.remove('visible');
    if (toastEl.hasAttribute('popover') && typeof toastEl.hidePopover === 'function') {
      try {
        if (toastEl.matches(':popover-open')) toastEl.hidePopover();
      } catch {}
    }
  }

  function showToast(message, tone = 'active', autoDismissMs = 0) {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const toast = ensureToast();
    const dot = toast.querySelector('.toolkit-gaim-toast-dot');
    const text = toast.querySelector('.toolkit-gaim-toast-text');
    if (dot) {
      dot.className = `toolkit-gaim-toast-dot${tone && tone !== 'active' ? ` ${tone}` : ''}`;
    }
    if (text) text.textContent = String(message || '');
    if (toast.hasAttribute('popover') && typeof toast.showPopover === 'function') {
      try {
        if (!toast.matches(':popover-open')) toast.showPopover();
      } catch {}
    }
    toast.classList.add('visible');
    if (autoDismissMs > 0) {
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (selectedThreads.size === 0 && !isDeleting) {
          hideToast();
        } else if (selectedThreads.size > 0 && !isDeleting) {
          showSelectionToast();
        }
      }, autoDismissMs);
    }
  }

  function showSelectionToast() {
    const count = selectedThreads.size;
    if (count === 0) {
      hideToast();
      return;
    }
    const label = count === 1 ? '1 thread selected' : `${count} threads selected`;
    showToast(`${label} - Delete to remove, Shift+Click range, Esc to cancel`, 'active', 0);
  }

  function isEditableTarget(target) {
    const candidates = [target, document.activeElement];
    for (let i = 0; i < candidates.length; i++) {
      const node = candidates[i];
      if (!node || node.nodeType !== 1) continue;
      if (EDITABLE_TAGS.has(String(node.tagName || '').toUpperCase())) return true;
      if (node.isContentEditable) return true;
      if (typeof node.closest === 'function' && node.closest('[contenteditable="true"], [role="textbox"]')) {
        return true;
      }
    }
    return false;
  }

  function isContainerVisible(container) {
    if (!container || !container.isConnected) return false;
    try {
      const style = window.getComputedStyle(container);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = container.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return false;
    }
  }

  function extractThreadIdFromHref(href) {
    if (!href) return '';
    try {
      const parsed = new URL(href, window.location.origin);
      const mtid = parsed.searchParams.get('mtid');
      return mtid ? String(mtid).trim() : '';
    } catch {
      const m = String(href).match(/[?&]mtid=([A-Za-z0-9_-]+)/);
      return m ? m[1] : '';
    }
  }

  function extractThreadIdFromElement(el) {
    if (!el || el.nodeType !== 1) return '';
    const direct = el.getAttribute('data-thread-id') || el.getAttribute('data-mtid') || '';
    if (direct) return direct.trim();
    const childWithId = el.querySelector('[data-thread-id], [data-mtid]');
    if (childWithId) {
      const val = childWithId.getAttribute('data-thread-id') || childWithId.getAttribute('data-mtid') || '';
      if (val) return val.trim();
    }
    if (String(el.tagName || '').toUpperCase() === 'A') {
      const id = extractThreadIdFromHref(el.getAttribute('href') || '');
      if (id) return id;
    }
    const mtidLink = el.querySelector('a[href*="mtid="]');
    if (mtidLink) {
      const id = extractThreadIdFromHref(mtidLink.getAttribute('href') || '');
      if (id) return id;
    }
    return '';
  }

  function findThreadTarget(rawTarget) {
    const el = rawTarget?.nodeType === 1 ? rawTarget : rawTarget?.parentElement;
    if (!el || typeof el.closest !== 'function') return null;
    const container = el.closest(PANEL_CONTAINER_SEL);
    if (!container || !isContainerVisible(container)) return null;
    if (el.closest(MENU_GUARD_SEL)) return null;

    const idNode = el.closest('[data-thread-id], [data-mtid]');
    const rowCandidate = el.closest(ROW_CONTAINER_SEL);
    const scopedIdNode = idNode && container.contains(idNode) ? idNode : null;
    const scopedRow = rowCandidate && container.contains(rowCandidate) ? rowCandidate : null;

    const threadId = extractThreadIdFromElement(scopedIdNode)
      || extractThreadIdFromElement(scopedRow)
      || extractThreadIdFromElement(el.closest('a[href*="mtid="]'));
    if (!threadId) return null;

    const rowEl = scopedRow || scopedIdNode || el.closest('a[href*="mtid="]');
    if (!rowEl || !container.contains(rowEl)) return null;
    return { container, rowEl, threadId };
  }

  function markRowSelected(rowEl, selected) {
    if (!rowEl) return;
    if (selected) {
      rowEl.classList.add(SELECTED_CLASS);
      rowEl.setAttribute(SELECTED_ATTR, 'true');
    } else {
      rowEl.classList.remove(SELECTED_CLASS);
      rowEl.removeAttribute(SELECTED_ATTR);
    }
  }

  function clearSelection() {
    for (const rowEl of selectedThreads.values()) {
      markRowSelected(rowEl, false);
    }
    selectedThreads.clear();
    lastAnchorThreadId = null;
  }

  function readCachedXsrfKey() {
    if (rpcMeta.xsrfKey) return rpcMeta.xsrfKey;
    try {
      const fromLocal = window.localStorage?.getItem(XSRF_KEY_CACHE_NAME);
      if (fromLocal) {
        rpcMeta.xsrfKey = fromLocal;
        return fromLocal;
      }
    } catch {}
    try {
      const fromSession = window.sessionStorage?.getItem(XSRF_KEY_CACHE_NAME);
      if (fromSession) {
        rpcMeta.xsrfKey = fromSession;
        return fromSession;
      }
    } catch {}
    return '';
  }

  function writeCachedXsrfKey(key) {
    if (!key || typeof key !== 'string') return;
    rpcMeta.xsrfKey = key;
    try {
      window.localStorage?.setItem(XSRF_KEY_CACHE_NAME, key);
    } catch {}
    try {
      window.sessionStorage?.setItem(XSRF_KEY_CACHE_NAME, key);
    } catch {}
  }

  function collectXsrfCandidates() {
    const list = [];
    const seen = new Set();
    const push = (key, val) => {
      if (typeof val !== 'string') return;
      const trimmed = val.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      list.push({ key: key || null, token: trimmed });
    };
    push(rpcMeta.xsrfKey, rpcMeta.xsrf);
    const xsrfObj = window.google?.xsrf;
    if (xsrfObj && typeof xsrfObj === 'object') {
      const cachedKey = readCachedXsrfKey();
      if (cachedKey) push(cachedKey, xsrfObj[cachedKey]);
      for (let i = 0; i < XSRF_PRIORITY_KEYS.length; i++) {
        const pk = XSRF_PRIORITY_KEYS[i];
        push(pk, xsrfObj[pk]);
      }
      const entries = Object.entries(xsrfObj);
      for (let i = 0; i < entries.length; i++) {
        push(entries[i][0], entries[i][1]);
      }
    }
    return list;
  }

  function buildDeleteUrl(xsrf) {
    const params = new URLSearchParams();
    const pageParams = new URLSearchParams(window.location.search || '');
    const authuser = rpcMeta.authuser !== null ? rpcMeta.authuser : pageParams.get('authuser');
    if (authuser !== null && authuser !== '') params.set('authuser', authuser);
    if (rpcMeta.aep) params.set('aep', rpcMeta.aep);
    if (rpcMeta.source) params.set('source', rpcMeta.source);
    if (rpcMeta.udm) params.set('udm', rpcMeta.udm);
    params.set('fmt', rpcMeta.fmt || DEFAULT_FMT);
    params.set('xsrf', xsrf);
    params.set('msc', rpcMeta.msc || DEFAULT_MSC);
    params.set('opi', rpcMeta.opi || DEFAULT_OPI);
    return `${rpcMeta.endpointPath}?${params.toString()}`;
  }

  function parseDeleteResponse(status, ok, rawText) {
    if (!ok) {
      return { ok: false, status, detail: redactSecrets(String(rawText || '')).slice(0, 200) };
    }
    const trimmed = String(rawText || '').replace(/^\)\]\}'\s*/, '').trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && parsed.error) {
          return { ok: false, status, detail: redactSecrets(JSON.stringify(parsed.error)).slice(0, 200) };
        }
      } catch {}
    }
    return { ok: true, status, detail: '' };
  }

  function findLiveRowsByThreadId(threadId) {
    const found = new Set();
    const stored = selectedThreads.get(threadId);
    if (stored && stored.isConnected) found.add(stored);

    const containers = document.querySelectorAll(PANEL_CONTAINER_SEL);
    for (let c = 0; c < containers.length; c++) {
      const container = containers[c];
      const candidates = container.querySelectorAll('[data-thread-id], [data-mtid], a[href*="mtid="]');
      for (let i = 0; i < candidates.length; i++) {
        const node = candidates[i];
        const id = extractThreadIdFromElement(node);
        if (id !== threadId) continue;
        const row = node.closest(ROW_CONTAINER_SEL);
        found.add(row && container.contains(row) ? row : node);
      }
    }
    return found;
  }

  function getOrderedThreadRows(container) {
    if (!container) return [];
    const results = [];
    const seen = new Set();
    const pushRow = (threadId, rowEl) => {
      if (!threadId || !rowEl || seen.has(threadId)) return;
      seen.add(threadId);
      results.push({ threadId, rowEl });
    };

    const rowNodes = container.querySelectorAll(ROW_CONTAINER_SEL);
    for (let i = 0; i < rowNodes.length; i++) {
      const row = rowNodes[i];
      if (!container.contains(row)) continue;
      pushRow(extractThreadIdFromElement(row), row);
    }
    if (results.length > 0) return results;

    const fallbackNodes = container.querySelectorAll('[data-thread-id], [data-mtid], a[href*="mtid="]');
    for (let i = 0; i < fallbackNodes.length; i++) {
      const node = fallbackNodes[i];
      if (!container.contains(node)) continue;
      if (node.closest(MENU_GUARD_SEL)) continue;
      pushRow(extractThreadIdFromElement(node), node);
    }
    return results;
  }

  function selectThreadRange(hit) {
    if (!lastAnchorThreadId) {
      selectedThreads.set(hit.threadId, hit.rowEl);
      markRowSelected(hit.rowEl, true);
      lastAnchorThreadId = hit.threadId;
      return;
    }
    const ordered = getOrderedThreadRows(hit.container);
    let anchorIdx = -1;
    let targetIdx = -1;
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i].threadId === lastAnchorThreadId) anchorIdx = i;
      if (ordered[i].threadId === hit.threadId) targetIdx = i;
    }
    if (anchorIdx === -1 || targetIdx === -1) {
      selectedThreads.set(hit.threadId, hit.rowEl);
      markRowSelected(hit.rowEl, true);
      lastAnchorThreadId = hit.threadId;
      return;
    }
    const lo = Math.min(anchorIdx, targetIdx);
    const hi = Math.max(anchorIdx, targetIdx);
    for (let i = lo; i <= hi; i++) {
      const entry = ordered[i];
      selectedThreads.set(entry.threadId, entry.rowEl);
      markRowSelected(entry.rowEl, true);
    }
  }

  function isRetryableXsrfStatus(status) {
    return status === 400 || status === 401 || status === 403;
  }

  function removeDeletedThreadFromDom(id) {
    const rows = findLiveRowsByThreadId(id);
    for (const row of rows) {
      markRowSelected(row, false);
      row.remove();
    }
    selectedThreads.delete(id);
    tokenMap.delete(id);
    if (lastAnchorThreadId === id) {
      lastAnchorThreadId = null;
    }
  }

  async function sendSingleDelete(pair, candidate, headers) {
    const url = buildDeleteUrl(candidate.token);
    const body = JSON.stringify([null, [pair]]);
    try {
      const res = await origFetch(url, {
        method: 'POST',
        credentials: 'include',
        mode: 'cors',
        headers,
        body
      });
      const text = await res.text().catch(() => '');
      return parseDeleteResponse(res.status, res.ok, text);
    } catch (err) {
      return { ok: false, status: 0, detail: redactSecrets(err?.message || String(err)) };
    }
  }

  async function executeBatchDelete() {
    if (isDeleting || selectedThreads.size === 0) return;
    if (!origFetch) {
      showToast('Fetch unavailable on this page.', 'error', TOAST_DISMISS_MS);
      return;
    }

    const ids = Array.from(selectedThreads.keys());
    let missingAny = false;
    for (let i = 0; i < ids.length; i++) {
      if (!tokenMap.has(ids[i])) {
        missingAny = true;
        break;
      }
    }
    if (missingAny) {
      try {
        extractTokensFromText(document.documentElement?.innerHTML || '');
      } catch {}
    }

    const items = [];
    const missingIds = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const signedToken = tokenMap.get(id);
      if (signedToken) {
        items.push({ id, pair: [signedToken, id] });
      } else {
        missingIds.push(id);
      }
    }

    if (items.length === 0) {
      showToast('Missing deletion token(s). Toggle sidebar or refresh and retry.', 'error', TOAST_DISMISS_MS);
      return;
    }

    const xsrfCandidates = collectXsrfCandidates();
    if (xsrfCandidates.length === 0) {
      showToast('Missing Google xsrf token. Refresh page and retry.', 'error', TOAST_DISMISS_MS);
      return;
    }

    isDeleting = true;
    const headers = {
      Accept: '*/*',
      'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
      'x-sg-e': rpcMeta.xSgE || DEFAULT_XSGE
    };

    let activeCandidate = xsrfCandidates[0];
    let deletedCount = 0;
    let failedCount = 0;
    let rateLimited = false;
    let lastError = { ok: false, status: 0, detail: 'Network error' };

    try {
      for (let idx = 0; idx < items.length; idx++) {
        const entry = items[idx];
        showToast(`Deleting ${idx + 1}/${items.length}...`, 'active', 0);

        let result = await sendSingleDelete(entry.pair, activeCandidate, headers);
        if (result.ok) {
          rpcMeta.xsrf = activeCandidate.token;
          if (activeCandidate.key) writeCachedXsrfKey(activeCandidate.key);
        } else if (isRetryableXsrfStatus(result.status)) {
          for (let c = 0; c < xsrfCandidates.length; c++) {
            const candidate = xsrfCandidates[c];
            if (candidate.token === activeCandidate.token) continue;
            if (typeof console.debug === 'function') {
              console.debug(
                `[Toolkit GAIM] DeleteThreads xsrf retry #${c} (${candidate.key || 'live'}) after HTTP ${result.status}`
              );
            }
            const retryRes = await sendSingleDelete(entry.pair, candidate, headers);
            result = retryRes;
            if (retryRes.ok) {
              activeCandidate = candidate;
              rpcMeta.xsrf = candidate.token;
              if (candidate.key) writeCachedXsrfKey(candidate.key);
              break;
            }
            if (!isRetryableXsrfStatus(retryRes.status)) {
              break;
            }
          }
        }

        if (result.ok) {
          removeDeletedThreadFromDom(entry.id);
          deletedCount += 1;
        } else {
          lastError = result;
          failedCount += 1;
          if (result.status === 429 || result.status === 413) {
            rateLimited = result.status === 429;
            failedCount += items.length - idx - 1;
            break;
          }
        }
      }

      if (failedCount > 0) {
        console.log(
          `[Toolkit GAIM] DeleteThreads finished with failures: deleted=${deletedCount}/${items.length}, failed=${failedCount}, missingTokens=${missingIds.length}, lastStatus=${lastError.status || 'ERR'}, authuser=${rpcMeta.authuser ?? 'default'}, detail=${lastError.detail}`
        );
      }

      if (failedCount === 0 && missingIds.length === 0) {
        showToast(`Deleted ${deletedCount} thread${deletedCount === 1 ? '' : 's'}.`, 'done', TOAST_DISMISS_MS);
      } else if (deletedCount > 0) {
        const parts = [`Deleted ${deletedCount}/${items.length}`];
        if (failedCount > 0) parts.push(`${failedCount} failed (HTTP ${lastError.status || 'ERR'})`);
        if (missingIds.length > 0) parts.push(`${missingIds.length} missing token(s)`);
        showToast(`${parts.join('; ')}.`, 'warn', TOAST_DISMISS_MS);
      } else {
        const reason = rateLimited ? 'HTTP 429' : `HTTP ${lastError.status || 'ERR'}`;
        showToast(`Delete failed (${reason}). Check console.`, 'error', TOAST_DISMISS_MS);
      }
    } finally {
      isDeleting = false;
    }
  }

  function getEventTargetNode(e) {
    if (e && typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (path && path.length > 0 && path[0]) return path[0];
    }
    return e?.target || null;
  }

  function onMouseDownCapture(e) {
    if (e.button !== 0 || (!e.ctrlKey && !e.shiftKey) || e.metaKey || e.altKey) return;
    if (!findThreadTarget(getEventTargetNode(e))) return;
    e.preventDefault();
  }

  function onClickCapture(e) {
    if (e.button !== 0 || (!e.ctrlKey && !e.shiftKey) || e.metaKey || e.altKey) return;
    const hit = findThreadTarget(getEventTargetNode(e));
    if (!hit) return;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();

    if (isDeleting) {
      showToast('Deletion in progress...', 'active', 0);
      return;
    }

    if (e.shiftKey) {
      selectThreadRange(hit);
    } else {
      const existingRow = selectedThreads.get(hit.threadId);
      if (existingRow) {
        markRowSelected(existingRow, false);
        markRowSelected(hit.rowEl, false);
        selectedThreads.delete(hit.threadId);
      } else {
        selectedThreads.set(hit.threadId, hit.rowEl);
        markRowSelected(hit.rowEl, true);
      }
      lastAnchorThreadId = hit.threadId;
    }
    showSelectionToast();
  }

  function onKeyDownCapture(e) {
    if (selectedThreads.size === 0) return;

    if (e.key === 'Escape') {
      if (isDeleting || isEditableTarget(getEventTargetNode(e))) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      clearSelection();
      showToast('Selection cleared.', 'active', TOAST_DISMISS_MS);
      return;
    }

    if (e.key === 'Delete') {
      if (isDeleting || e.repeat || e.altKey || e.metaKey || e.shiftKey) return;
      if (isEditableTarget(getEventTargetNode(e))) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      executeBatchDelete();
    }
  }

  function onPageHide(e) {
    clearSelection();
    hideToast();
    if (e && e.persisted) return;
    tokenMap.clear();
    if (toastEl && toastEl.parentNode) {
      toastEl.remove();
      toastEl = null;
    }
    document.removeEventListener('mousedown', onMouseDownCapture, true);
    document.removeEventListener('click', onClickCapture, true);
    document.removeEventListener('keydown', onKeyDownCapture, true);
    window.removeEventListener('pagehide', onPageHide);
  }

  document.addEventListener('mousedown', onMouseDownCapture, true);
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('keydown', onKeyDownCapture, true);
  window.addEventListener('pagehide', onPageHide);
})();
