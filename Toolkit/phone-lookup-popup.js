(() => {
  if (window.__ctoolkitPhoneLookupPopup) {
    return;
  }

  const HOST_ID = 'ctoolkit-phone-lookup-host';
  let currentHost = null;
  let currentShadow = null;
  let activeJobId = 0;
  let activeSeq = 0;
  let lastResultText = '';
  let lastPhoneText = '';
  let isCurrentlyLoading = false;
  let tokenPanelOpen = false;
  let tokenConfigured = false;
  let tokenSuffix = '';
  let keydownHandler = null;
  let outsidePointerHandler = null;
  let outsideAttachRaf = 0;

  function removePopup() {
    if (outsideAttachRaf) {
      cancelAnimationFrame(outsideAttachRaf);
      outsideAttachRaf = 0;
    }
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
    if (outsidePointerHandler) {
      document.removeEventListener('pointerdown', outsidePointerHandler, true);
      outsidePointerHandler = null;
    }
    if (currentHost && currentHost.isConnected) {
      currentHost.remove();
    }
    const orphan = document.getElementById(HOST_ID);
    if (orphan) orphan.remove();
    currentHost = null;
    currentShadow = null;
    isCurrentlyLoading = false;
    tokenPanelOpen = false;
  }

  function refreshTokenSection(shadow, isRetry) {
    const tokenSection = shadow.getElementById('token-section');
    const tokenStatus = shadow.getElementById('token-status');
    const tokenInput = shadow.getElementById('token-input');
    const tokenSaveBtn = shadow.getElementById('token-save-btn');
    const tokenClearBtn = shadow.getElementById('token-clear-btn');

    if (tokenSection) {
      tokenSection.style.display = tokenPanelOpen ? 'flex' : 'none';
    }
    if (tokenStatus) {
      tokenStatus.textContent = tokenConfigured
        ? (tokenSuffix ? `Current key (...${tokenSuffix}) expired or unauthorized` : 'Current key expired or unauthorized')
        : 'Apify API token not configured';
      tokenStatus.className = 'token-status';
    }
    if (tokenInput) {
      tokenInput.placeholder = tokenConfigured ? 'Paste replacement apify_api_... token' : 'apify_api_...';
    }
    if (tokenSaveBtn) {
      if (lastPhoneText && /^[\+\d]/.test(lastPhoneText)) {
        tokenSaveBtn.textContent = isRetry ? 'Save & Retry' : 'Save & Search';
      } else {
        tokenSaveBtn.textContent = 'Save';
      }
    }
    if (tokenClearBtn) {
      tokenClearBtn.style.display = tokenConfigured ? 'inline-block' : 'none';
    }
  }

  function ensurePopupMounted() {
    if (currentHost && currentHost.isConnected && currentShadow) {
      return currentShadow;
    }

    removePopup();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all: initial; position: fixed; top: 18px; right: 18px; z-index: 2147483647; pointer-events: auto; font-family: Arial, sans-serif;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: Arial, sans-serif;
        }
        .card, .card * {
          box-sizing: border-box;
          font-family: Arial, sans-serif;
        }
        .card {
          width: 360px;
          max-width: calc(100vw - 36px);
          background: rgba(14, 14, 18, 0.94);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          border: 1px solid rgba(255, 255, 255, 0.14);
          border-radius: 8px;
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.7), 0 2px 8px rgba(0, 0, 0, 0.45);
          color: #e2e8f0;
          overflow: hidden;
          font-size: 13px;
          line-height: 1.45;
        }
        .header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 10px 12px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          background: rgba(255, 255, 255, 0.03);
        }
        .title-wrap {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }
        .title {
          font-size: 12px;
          font-weight: 600;
          color: #f8fafc;
          letter-spacing: 0.2px;
          white-space: nowrap;
        }
        .phone-pill {
          font-size: 11px;
          font-variant-numeric: tabular-nums;
          color: #cbd5e1;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.1);
          border-radius: 4px;
          padding: 1px 6px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .close-btn {
          background: transparent;
          border: 0;
          color: #94a3b8;
          font-size: 15px;
          line-height: 1;
          padding: 2px 6px;
          border-radius: 4px;
          cursor: pointer;
          flex-shrink: 0;
        }
        .close-btn:hover {
          color: #ffffff;
          background: rgba(255, 255, 255, 0.1);
        }
        .body {
          padding: 11px 12px;
          max-height: 360px;
          overflow-y: auto;
          white-space: pre-wrap;
          word-break: break-word;
          color: #e2e8f0;
          font-size: 12.5px;
        }
        .body.loading {
          color: #94a3b8;
        }
        .body.error, .body.setup {
          color: #fca5a5;
        }
        .token-section {
          display: none;
          flex-direction: column;
          gap: 7px;
          padding: 9px 12px 11px;
          border-top: 1px solid rgba(255, 255, 255, 0.08);
          background: rgba(255, 255, 255, 0.025);
        }
        .token-status {
          font-size: 11px;
          color: #94a3b8;
        }
        .token-status.err {
          color: #fca5a5;
        }
        .token-row {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .token-input {
          flex: 1;
          min-width: 0;
          background: rgba(255, 255, 255, 0.07);
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 5px;
          padding: 5px 8px;
          color: #f8fafc;
          font-size: 12px;
          outline: none;
        }
        .token-input:focus {
          border-color: #38bdf8;
          background: rgba(255, 255, 255, 0.1);
        }
        .token-input::placeholder {
          color: #64748b;
        }
        .footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 8px 12px;
          border-top: 1px solid rgba(255, 255, 255, 0.08);
          background: rgba(255, 255, 255, 0.02);
        }
        .meta {
          font-size: 10.5px;
          color: #64748b;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .actions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-shrink: 0;
        }
        .btn {
          appearance: none;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(255, 255, 255, 0.06);
          color: #e2e8f0;
          font-size: 11px;
          font-weight: 500;
          padding: 4px 9px;
          border-radius: 5px;
          cursor: pointer;
        }
        .btn:hover:not(:disabled) {
          background: rgba(255, 255, 255, 0.14);
          color: #ffffff;
        }
        .btn.primary {
          background: #0a84ff;
          border-color: #0a84ff;
          color: #ffffff;
        }
        .btn.primary:hover:not(:disabled) {
          background: #409cff;
          border-color: #409cff;
        }
        .btn:disabled {
          opacity: 0.45;
          cursor: default;
        }
      </style>
      <div class="card" role="dialog" aria-label="Caller Lookup">
        <div class="header">
          <div class="title-wrap">
            <span class="title">Caller Lookup</span>
            <span class="phone-pill" id="phone"></span>
          </div>
          <button type="button" class="close-btn" id="close-btn" title="Close (Esc)">&times;</button>
        </div>
        <div class="body loading" id="body">Searching...</div>
        <div class="token-section" id="token-section">
          <div class="token-status" id="token-status">Apify API token</div>
          <div class="token-row">
            <input type="password" class="token-input" id="token-input" placeholder="apify_api_..." autocomplete="off" spellcheck="false">
            <button type="button" class="btn primary" id="token-save-btn">Save</button>
            <button type="button" class="btn" id="token-clear-btn" style="display:none">Clear</button>
          </div>
        </div>
        <div class="footer">
          <span class="meta" id="meta">Apify lookup</span>
          <div class="actions">
            <button type="button" class="btn" id="copy-btn" disabled>Copy</button>
          </div>
        </div>
      </div>
    `;

    const closeBtn = shadow.getElementById('close-btn');
    const copyBtn = shadow.getElementById('copy-btn');
    const tokenInput = shadow.getElementById('token-input');
    const tokenSaveBtn = shadow.getElementById('token-save-btn');
    const tokenClearBtn = shadow.getElementById('token-clear-btn');
    const tokenStatus = shadow.getElementById('token-status');

    const cancelAndClose = () => {
      if (isCurrentlyLoading) {
        try {
          chrome.runtime?.sendMessage?.({ action: 'phone_lookup_abort', jobId: activeJobId }, () => {
            if (chrome.runtime.lastError) return;
          });
        } catch {}
      }
      removePopup();
    };

    closeBtn.addEventListener('click', cancelAndClose);

    const saveToken = () => {
      const raw = (tokenInput?.value || '').trim();
      if (!raw) {
        if (tokenStatus) {
          tokenStatus.textContent = 'Enter a valid Apify token first.';
          tokenStatus.className = 'token-status err';
        }
        requestAnimationFrame(() => tokenInput?.focus());
        return;
      }
      tokenSaveBtn.disabled = true;
      chrome.runtime?.sendMessage?.({ action: 'set_apify_token', token: raw }, (res) => {
        tokenSaveBtn.disabled = false;
        if (chrome.runtime.lastError) return;
        if (!res?.ok) {
          if (tokenStatus) {
            tokenStatus.textContent = res?.error || 'Failed to save token.';
            tokenStatus.className = 'token-status err';
          }
          return;
        }
        tokenConfigured = true;
        tokenSuffix = typeof res.suffix === 'string' ? res.suffix : '';
        if (tokenInput) tokenInput.value = '';
        tokenPanelOpen = false;
        refreshTokenSection(shadow, false);
        if (lastPhoneText && /^[\+\d]/.test(lastPhoneText)) {
          chrome.runtime?.sendMessage?.({ action: 'phone_lookup_start', rawQuery: lastPhoneText }, () => {
            if (chrome.runtime.lastError) return;
          });
        }
      });
    };

    tokenSaveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      saveToken();
    });

    tokenInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        saveToken();
      }
    });

    tokenClearBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      tokenClearBtn.disabled = true;
      chrome.runtime?.sendMessage?.({ action: 'clear_apify_token' }, (res) => {
        tokenClearBtn.disabled = false;
        if (chrome.runtime.lastError) return;
        tokenConfigured = Boolean(res?.configured);
        tokenSuffix = '';
        if (tokenInput) tokenInput.value = '';
        refreshTokenSection(shadow, false);
        requestAnimationFrame(() => tokenInput?.focus());
      });
    });

    copyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!lastResultText) return;
      const textToCopy = lastPhoneText ? `${lastPhoneText}\n${lastResultText}` : lastResultText;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(textToCopy).then(() => {
          copyBtn.textContent = 'Copied';
        }).catch(() => {
          fallbackCopy(textToCopy);
          copyBtn.textContent = 'Copied';
        });
      } else {
        fallbackCopy(textToCopy);
        copyBtn.textContent = 'Copied';
      }
    });

    keydownHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelAndClose();
      }
    };
    document.addEventListener('keydown', keydownHandler, true);

    outsidePointerHandler = (e) => {
      if (!currentHost || !currentHost.isConnected) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (!path.includes(currentHost)) {
        cancelAndClose();
      }
    };
    outsideAttachRaf = requestAnimationFrame(() => {
      outsideAttachRaf = 0;
      if (outsidePointerHandler) {
        document.addEventListener('pointerdown', outsidePointerHandler, true);
      }
    });

    (document.body || document.documentElement).appendChild(host);
    currentHost = host;
    currentShadow = shadow;
    return shadow;
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch {}
  }

  function show(payload) {
    if (!payload) return;
    const incomingJobId = Number(payload.jobId || 0);
    const incomingSeq = Number(payload.seq || 0);
    if (incomingJobId && incomingJobId < activeJobId) {
      return;
    }
    if (incomingJobId === activeJobId && incomingSeq && incomingSeq < activeSeq) {
      return;
    }
    if (incomingJobId) activeJobId = incomingJobId;
    if (incomingSeq) activeSeq = incomingSeq;

    const shadow = ensurePopupMounted();
    const phoneEl = shadow.getElementById('phone');
    const bodyEl = shadow.getElementById('body');
    const metaEl = shadow.getElementById('meta');
    const copyBtn = shadow.getElementById('copy-btn');
    const tokenInput = shadow.getElementById('token-input');

    const status = payload.status || 'loading';
    isCurrentlyLoading = status === 'loading';
    lastPhoneText = payload.phone || '';
    phoneEl.textContent = lastPhoneText || 'Lookup';

    if (typeof payload.tokenConfigured === 'boolean') {
      tokenConfigured = payload.tokenConfigured;
    }
    if (typeof payload.tokenSuffix === 'string') {
      tokenSuffix = payload.tokenSuffix;
    }

    bodyEl.className = `body ${status}`;
    copyBtn.textContent = 'Copy';

    const showTokenPrompt = status === 'setup' || Boolean(payload.needsSetup);
    if (showTokenPrompt) {
      lastResultText = '';
      bodyEl.textContent = payload.error || 'Enter your Apify API token below (Settings > API & Integrations on console.apify.com).';
      metaEl.textContent = payload.meta || 'Token required | Esc to close';
      copyBtn.disabled = true;
      tokenPanelOpen = true;
      refreshTokenSection(shadow, status === 'error');
      requestAnimationFrame(() => tokenInput?.focus());
    } else if (status === 'loading') {
      lastResultText = '';
      bodyEl.textContent = payload.text || 'Searching...';
      metaEl.textContent = payload.meta || 'Apify lookup';
      copyBtn.disabled = true;
      tokenPanelOpen = false;
      refreshTokenSection(shadow, false);
    } else if (status === 'success') {
      lastResultText = payload.text || '';
      bodyEl.textContent = lastResultText || 'No result details returned.';
      metaEl.textContent = payload.meta || 'Esc to close';
      copyBtn.disabled = !lastResultText;
      tokenPanelOpen = false;
      refreshTokenSection(shadow, false);
    } else {
      lastResultText = '';
      bodyEl.textContent = payload.error || 'Lookup failed.';
      metaEl.textContent = payload.meta || 'Failed | Esc to close';
      copyBtn.disabled = true;
      tokenPanelOpen = false;
      refreshTokenSection(shadow, false);
    }
  }

  window.__ctoolkitPhoneLookupPopup = {
    show,
    close: removePopup,
    isLoading: () => isCurrentlyLoading,
    isTokenPromptOpen: () => tokenPanelOpen
  };

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && !window.__ctoolkitPhoneLookupListenerAttached) {
    window.__ctoolkitPhoneLookupListenerAttached = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === 'phone_lookup_popup_update' && msg.payload) {
        show(msg.payload);
        if (typeof sendResponse === 'function') {
          sendResponse({ shown: true });
        }
      }
      return false;
    });
  }
})();
