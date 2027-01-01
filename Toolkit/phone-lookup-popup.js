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
  let lastE164 = '';
  let isCurrentlyLoading = false;
  let hasMoreInfo = false;
  let retryAction = 'phone_lookup_start';
  let tokenPanelOpen = false;
  let tokenManageOnly = false;
  let tokenRetryOnSave = false;
  let userToggledTokenPanel = false;
  let tokenPoolState = normalizeTokenPoolState(null);
  let keydownHandler = null;
  let outsidePointerHandler = null;
  let outsideAttachRaf = 0;

  function groupPhoneDigits(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    if (!d) return '';
    return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join(' ');
  }

  function formatPhonePillText(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'Lookup';
    const ccMatch = /^(\+\d{1,3})[\s-]+([\d\s()-]+)$/.exec(s);
    if (ccMatch) {
      const grouped = groupPhoneDigits(ccMatch[2]);
      return grouped ? `${ccMatch[1]} ${grouped}` : ccMatch[1];
    }
    if (/^[\d\s()-]+$/.test(s)) {
      return groupPhoneDigits(s) || s;
    }
    return s;
  }

  function formatCacheTimestamp(tsMs) {
    const n = Number(tsMs) || 0;
    if (!n) return '';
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

  function normalizeTokenPoolState(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const tokens = Array.isArray(src.tokens) ? src.tokens : [];
    return {
      configured: Boolean(src.configured ?? tokens.length > 0),
      totalCount: Number(src.totalCount ?? tokens.length) || 0,
      activeCount: Number(src.activeCount ?? tokens.filter(t => t.tier3Ready).length) || 0,
      tcReadyCount: Number(src.tcReadyCount ?? tokens.filter(t => t.tcReady).length) || 0,
      nvReadyCount: Number(src.nvReadyCount ?? tokens.filter(t => t.nvReady).length) || 0,
      suffix: typeof src.suffix === 'string' ? src.suffix : (tokens[0]?.suffix || ''),
      tokens
    };
  }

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
    lastE164 = '';
    isCurrentlyLoading = false;
    hasMoreInfo = false;
    retryAction = 'phone_lookup_start';
    tokenPanelOpen = false;
    tokenManageOnly = false;
    tokenRetryOnSave = false;
    userToggledTokenPanel = false;
  }

  function renderTokenPoolRows(shadow) {
    const tokenList = shadow.getElementById('token-list');
    if (!tokenList) return;
    tokenList.textContent = '';
    const tokens = tokenPoolState.tokens;
    if (tokens.length === 0) {
      tokenList.style.display = 'none';
      return;
    }
    tokenList.style.display = 'flex';
    for (const entry of tokens) {
      const row = document.createElement('div');
      row.className = 'token-item';

      const info = document.createElement('div');
      info.className = 'token-item-meta';

      const idxEl = document.createElement('span');
      idxEl.className = 'token-idx';
      idxEl.textContent = `#${entry.index}`;

      const tailEl = document.createElement('span');
      tailEl.className = 'token-tail';
      tailEl.textContent = entry.suffix ? `...${entry.suffix}` : 'key';

      const badgeEl = document.createElement('span');
      const kindClass = entry.stateKind === 'error' ? ' err' : (entry.stateKind === 'warn' ? ' warn' : '');
      badgeEl.className = `token-badge${kindClass}`;
      badgeEl.textContent = entry.stateLabel || 'Ready';

      info.append(idxEl, tailEl, badgeEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn token-remove-btn';
      removeBtn.dataset.tokenId = entry.id || '';
      removeBtn.textContent = 'Remove';

      row.append(info, removeBtn);
      tokenList.appendChild(row);
    }
  }

  function syncManageModeHeader(shadow) {
    if (!tokenManageOnly) return;
    const bodyEl = shadow.getElementById('body');
    const metaEl = shadow.getElementById('meta');
    const { totalCount, activeCount } = tokenPoolState;
    if (bodyEl) {
      bodyEl.className = activeCount > 0 ? 'body setup manage' : 'body setup';
      bodyEl.textContent = totalCount > 0
        ? 'Manage pooled Apify tokens below. Paste key(s) or remove exhausted accounts.'
        : 'Paste one or more Apify API tokens below (from console.apify.com > Settings > API & Integrations).';
    }
    if (metaEl) {
      metaEl.textContent = `${activeCount}/${totalCount} active | Esc to close`;
    }
  }

  function applyTokenPoolResponse(shadow, rawPool, isRetry = false) {
    tokenPoolState = normalizeTokenPoolState(rawPool);
    refreshTokenSection(shadow, isRetry);
    syncManageModeHeader(shadow);
  }

  function refreshTokenSection(shadow, isRetry) {
    const tokenSection = shadow.getElementById('token-section');
    const tokenStatus = shadow.getElementById('token-status');
    const tokenInput = shadow.getElementById('token-input');
    const tokenSaveBtn = shadow.getElementById('token-save-btn');
    const tokenClearBtn = shadow.getElementById('token-clear-btn');
    const tokensBtn = shadow.getElementById('tokens-btn');

    if (tokenSection) {
      tokenSection.style.display = tokenPanelOpen ? 'flex' : 'none';
    }
    if (tokensBtn) {
      tokensBtn.classList.toggle('active', tokenPanelOpen);
      tokensBtn.setAttribute('aria-expanded', tokenPanelOpen ? 'true' : 'false');
    }
    renderTokenPoolRows(shadow);
    if (tokenStatus) {
      const { totalCount, activeCount, tcReadyCount, nvReadyCount } = tokenPoolState;
      if (totalCount === 0) {
        tokenStatus.textContent = 'No Apify tokens configured';
        tokenStatus.className = 'token-status';
      } else if (activeCount === 0) {
        tokenStatus.textContent = `Pool: 0/${totalCount} active (all invalid or quota-exhausted)`;
        tokenStatus.className = 'token-status err';
      } else {
        tokenStatus.textContent = `Pool: ${activeCount}/${totalCount} active (${tcReadyCount} Lookup, ${nvReadyCount} NV ready)`;
        tokenStatus.className = 'token-status';
      }
    }
    if (tokenInput) {
      tokenInput.placeholder = 'Paste key(s), comma or space separated';
    }
    if (tokenSaveBtn) {
      if (tokenRetryOnSave && lastPhoneText && /^[\+\d]/.test(lastPhoneText)) {
        tokenSaveBtn.textContent = isRetry ? 'Add & Retry' : 'Add & Search';
      } else {
        tokenSaveBtn.textContent = 'Add';
      }
    }
    if (tokenClearBtn) {
      tokenClearBtn.style.display = tokenPoolState.totalCount > 0 ? 'inline-block' : 'none';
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
          background: transparent;
          border: 0;
          box-shadow: none;
          padding: 0;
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
        .origin-bar {
          display: none;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 12px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          background: rgba(255, 255, 255, 0.02);
          font-size: 11px;
        }
        .origin-bar[hidden] {
          display: none !important;
        }
        .origin-info {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          flex: 1;
        }
        .origin-pill {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-weight: 600;
          white-space: nowrap;
          flex-shrink: 0;
        }
        .origin-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          flex-shrink: 0;
        }
        .origin-pill.cache {
          color: #fcd34d;
        }
        .origin-pill.cache .origin-dot {
          background: #fcd34d;
        }
        .origin-pill.live {
          color: #86efac;
        }
        .origin-pill.live .origin-dot {
          background: #86efac;
        }
        .origin-time {
          color: #94a3b8;
          font-size: 10.5px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
        .origin-time.warn {
          color: #fca5a5;
        }
        .revalidate-btn {
          padding: 2px 8px;
          font-size: 10.5px;
          flex-shrink: 0;
        }
        .revalidate-btn[hidden] {
          display: none !important;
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
        .body.setup.manage {
          color: #cbd5e1;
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
        .token-list {
          display: none;
          flex-direction: column;
          gap: 5px;
          max-height: 50vh;
          overflow-y: auto;
        }
        .token-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 5px 7px;
          background: rgba(255, 255, 255, 0.04);
          border: 1px solid rgba(255, 255, 255, 0.09);
          border-radius: 5px;
        }
        .token-item-meta {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          font-size: 11px;
        }
        .token-idx {
          color: #64748b;
          font-variant-numeric: tabular-nums;
          flex-shrink: 0;
        }
        .token-tail {
          color: #e2e8f0;
          font-variant-numeric: tabular-nums;
          flex-shrink: 0;
        }
        .token-badge {
          color: #86efac;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .token-badge.warn {
          color: #fcd34d;
        }
        .token-badge.err {
          color: #fca5a5;
        }
        .token-remove-btn {
          padding: 2px 7px;
          font-size: 10.5px;
          flex-shrink: 0;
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
        .btn.active {
          border-color: #38bdf8;
          color: #f8fafc;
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
        <div class="origin-bar" id="origin-bar" hidden>
          <div class="origin-info">
            <span class="origin-pill" id="origin-pill"><span class="origin-dot" aria-hidden="true"></span><span id="origin-label"></span></span>
            <span class="origin-time" id="origin-time"></span>
          </div>
          <button type="button" class="btn revalidate-btn" id="revalidate-btn" hidden>Revalidate</button>
        </div>
        <div class="body loading" id="body">Searching...</div>
        <div class="token-section" id="token-section">
          <div class="token-status" id="token-status">Apify token pool</div>
          <div class="token-list" id="token-list"></div>
          <div class="token-row">
            <input type="password" class="token-input" id="token-input" placeholder="Paste key(s), comma or space separated" autocomplete="off" spellcheck="false">
            <button type="button" class="btn primary" id="token-save-btn">Add</button>
            <button type="button" class="btn" id="token-clear-btn" style="display:none">Clear All</button>
          </div>
        </div>
        <div class="footer">
          <span class="meta" id="meta">Apify lookup</span>
          <div class="actions">
            <button type="button" class="btn" id="extra-info-btn" disabled>Extra Info</button>
            <button type="button" class="btn" id="tokens-btn" aria-expanded="false">Tokens</button>
            <button type="button" class="btn" id="copy-btn" disabled>Copy</button>
          </div>
        </div>
      </div>
    `;

    const closeBtn = shadow.getElementById('close-btn');
    const revalidateBtn = shadow.getElementById('revalidate-btn');
    const extraInfoBtn = shadow.getElementById('extra-info-btn');
    const tokensBtn = shadow.getElementById('tokens-btn');
    const copyBtn = shadow.getElementById('copy-btn');
    const tokenList = shadow.getElementById('token-list');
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

    revalidateBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = lastE164 || lastPhoneText;
      if (!target || isCurrentlyLoading) return;
      revalidateBtn.disabled = true;
      revalidateBtn.textContent = 'Refreshing...';
      chrome.runtime?.sendMessage?.({ action: 'phone_lookup_revalidate', rawQuery: target }, () => {
        if (chrome.runtime.lastError) {
          revalidateBtn.disabled = false;
          revalidateBtn.textContent = 'Revalidate';
          return;
        }
      });
    });

    const saveToken = () => {
      const raw = (tokenInput?.value || '').trim();
      if (!raw) {
        if (tokenStatus) {
          tokenStatus.textContent = 'Enter one or more Apify tokens first.';
          tokenStatus.className = 'token-status err';
        }
        requestAnimationFrame(() => tokenInput?.focus());
        return;
      }
      tokenSaveBtn.disabled = true;
      chrome.runtime?.sendMessage?.({ action: 'add_apify_tokens', rawTokens: raw }, (res) => {
        tokenSaveBtn.disabled = false;
        if (chrome.runtime.lastError) return;
        if (!res?.ok) {
          if (tokenStatus) {
            tokenStatus.textContent = res?.error || 'Failed to add token(s).';
            tokenStatus.className = 'token-status err';
          }
          return;
        }
        if (tokenInput) tokenInput.value = '';
        if (tokenRetryOnSave && lastPhoneText && /^[\+\d]/.test(lastPhoneText)) {
          tokenPanelOpen = false;
          tokenRetryOnSave = false;
          userToggledTokenPanel = false;
          applyTokenPoolResponse(shadow, res, false);
          let msg;
          if (retryAction === 'phone_lookup_extra_info' && activeJobId) {
            msg = { action: 'phone_lookup_extra_info', jobId: activeJobId };
          } else if (retryAction === 'phone_lookup_revalidate') {
            msg = { action: 'phone_lookup_revalidate', rawQuery: lastE164 || lastPhoneText };
          } else {
            msg = { action: 'phone_lookup_start', rawQuery: lastPhoneText };
          }
          chrome.runtime?.sendMessage?.(msg, () => {
            if (chrome.runtime.lastError) return;
          });
        } else {
          tokenPanelOpen = true;
          applyTokenPoolResponse(shadow, res, false);
        }
      });
    };

    if (tokenList) {
      tokenList.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('.token-remove-btn');
        if (!btn || btn.disabled) return;
        e.preventDefault();
        e.stopPropagation();
        const tokenId = btn.dataset.tokenId || '';
        if (!tokenId) return;
        btn.disabled = true;
        chrome.runtime?.sendMessage?.({ action: 'remove_apify_token', tokenId }, (res) => {
          btn.disabled = false;
          if (chrome.runtime.lastError) return;
          if (!res?.ok) return;
          applyTokenPoolResponse(shadow, res, false);
        });
      });
    }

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
      chrome.runtime?.sendMessage?.({ action: 'clear_apify_tokens' }, (res) => {
        tokenClearBtn.disabled = false;
        if (chrome.runtime.lastError) return;
        if (tokenInput) tokenInput.value = '';
        applyTokenPoolResponse(shadow, res, false);
        requestAnimationFrame(() => tokenInput?.focus());
      });
    });

    extraInfoBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!hasMoreInfo || isCurrentlyLoading || !activeJobId) return;
      extraInfoBtn.disabled = true;
      chrome.runtime?.sendMessage?.({ action: 'phone_lookup_extra_info', jobId: activeJobId }, () => {
        if (chrome.runtime.lastError) return;
      });
    });

    tokensBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      tokenPanelOpen = !tokenPanelOpen;
      userToggledTokenPanel = tokenPanelOpen;
      if (tokenPanelOpen) {
        refreshTokenSection(shadow, false);
        chrome.runtime?.sendMessage?.({ action: 'get_apify_token_status' }, (res) => {
          if (chrome.runtime.lastError) return;
          if (!res || !tokenPanelOpen || !currentShadow) return;
          applyTokenPoolResponse(currentShadow, res, false);
        });
        requestAnimationFrame(() => tokenInput?.focus());
      } else {
        refreshTokenSection(shadow, false);
      }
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
    if (incomingJobId && incomingJobId !== activeJobId) {
      userToggledTokenPanel = false;
    }
    if (incomingJobId) activeJobId = incomingJobId;
    if (incomingSeq) activeSeq = incomingSeq;

    const shadow = ensurePopupMounted();
    const phoneEl = shadow.getElementById('phone');
    const originBar = shadow.getElementById('origin-bar');
    const originPill = shadow.getElementById('origin-pill');
    const originLabel = shadow.getElementById('origin-label');
    const originTime = shadow.getElementById('origin-time');
    const revalidateBtn = shadow.getElementById('revalidate-btn');
    const bodyEl = shadow.getElementById('body');
    const metaEl = shadow.getElementById('meta');
    const extraInfoBtn = shadow.getElementById('extra-info-btn');
    const copyBtn = shadow.getElementById('copy-btn');
    const tokenInput = shadow.getElementById('token-input');

    const status = payload.status || 'loading';
    isCurrentlyLoading = status === 'loading';
    hasMoreInfo = Boolean(payload.hasMoreInfo);
    if (payload.retryAction === 'phone_lookup_extra_info') {
      retryAction = 'phone_lookup_extra_info';
    } else if (payload.retryAction === 'phone_lookup_revalidate') {
      retryAction = 'phone_lookup_revalidate';
    } else {
      retryAction = 'phone_lookup_start';
    }
    lastPhoneText = payload.phone || '';
    tokenManageOnly = Boolean(payload.manageOnly);
    if (typeof payload.e164 === 'string' && payload.e164) {
      lastE164 = payload.e164;
    } else if (tokenManageOnly || payload.meta === 'Invalid input') {
      lastE164 = '';
    }
    phoneEl.textContent = formatPhonePillText(lastPhoneText);

    if (payload.tokenPool) {
      tokenPoolState = normalizeTokenPoolState(payload.tokenPool);
    }

    const showTokenPrompt = status === 'setup' || Boolean(payload.needsSetup);
    const fetchMode = payload.fetchMode === 'cache' || payload.fetchMode === 'live' ? payload.fetchMode : '';
    const showOriginBar = Boolean(
      originBar &&
      fetchMode &&
      !showTokenPrompt &&
      !tokenManageOnly &&
      !isCurrentlyLoading &&
      payload.meta !== 'Invalid input'
    );
    if (originBar) {
      if (showOriginBar) {
        originBar.hidden = false;
        originBar.style.display = 'flex';
        if (fetchMode === 'cache') {
          originPill.className = 'origin-pill cache';
          originLabel.textContent = 'Cache fetch';
          const tsText = payload.cachedAt ? formatCacheTimestamp(payload.cachedAt) : '';
          const revCount = Number(payload.revalidatedCount) || 0;
          originTime.className = 'origin-time';
          originTime.textContent = [tsText, revCount > 0 ? `rev x${revCount}` : ''].filter(Boolean).join(' | ');
          originTime.title = originTime.textContent;
          if (revalidateBtn) {
            revalidateBtn.hidden = false;
            revalidateBtn.disabled = false;
            revalidateBtn.textContent = 'Revalidate';
          }
        } else {
          originPill.className = 'origin-pill live';
          originLabel.textContent = 'Live fetch';
          if (payload.historySaveError) {
            originTime.className = 'origin-time warn';
            originTime.textContent = payload.historySaveError;
            originTime.title = payload.historySaveError;
          } else {
            originTime.className = 'origin-time';
            originTime.textContent = 'Saved locally';
            originTime.title = payload.cachedAt ? `Saved ${formatCacheTimestamp(payload.cachedAt)}` : 'Saved locally';
          }
          if (revalidateBtn) {
            revalidateBtn.hidden = true;
          }
        }
      } else {
        originBar.hidden = true;
        originBar.style.display = 'none';
        if (revalidateBtn) {
          revalidateBtn.hidden = true;
        }
      }
    }

    bodyEl.className = (status === 'setup' && tokenManageOnly && tokenPoolState.activeCount > 0)
      ? 'body setup manage'
      : `body ${status}`;
    copyBtn.textContent = 'Copy';
    if (extraInfoBtn) {
      if (tokenManageOnly) {
        extraInfoBtn.style.display = 'none';
      } else {
        extraInfoBtn.style.display = 'inline-block';
        extraInfoBtn.disabled = showTokenPrompt || isCurrentlyLoading || !hasMoreInfo;
        extraInfoBtn.title = hasMoreInfo
          ? (payload.nextSourceLabel ? `Query next API: ${payload.nextSourceLabel}` : 'Query next API in queue')
          : 'No more APIs in queue';
      }
    }

    if (showTokenPrompt) {
      lastResultText = payload.preservedText || '';
      bodyEl.textContent = payload.error || 'Enter your Apify API token below (Settings > API & Integrations on console.apify.com).';
      metaEl.textContent = payload.meta || 'Token required';
      copyBtn.disabled = !lastResultText;
      tokenRetryOnSave = !tokenManageOnly;
      tokenPanelOpen = true;
      refreshTokenSection(shadow, status === 'error');
      if (!payload.tokenPool) {
        chrome.runtime?.sendMessage?.({ action: 'get_apify_token_status' }, (res) => {
          if (chrome.runtime.lastError) return;
          if (!res || !tokenPanelOpen || !currentShadow) return;
          applyTokenPoolResponse(currentShadow, res, status === 'error');
        });
      }
      requestAnimationFrame(() => tokenInput?.focus());
    } else if (status === 'loading') {
      lastResultText = payload.preservedText || '';
      bodyEl.textContent = payload.text || 'Searching...';
      if (lastResultText) {
        bodyEl.className = 'body';
        bodyEl.scrollTop = bodyEl.scrollHeight;
      }
      metaEl.textContent = payload.meta || 'Apify lookup';
      copyBtn.disabled = !lastResultText;
      tokenRetryOnSave = false;
      tokenPanelOpen = userToggledTokenPanel;
      refreshTokenSection(shadow, false);
    } else if (status === 'success') {
      lastResultText = payload.text || '';
      bodyEl.textContent = lastResultText || 'No result details returned.';
      metaEl.textContent = payload.meta;
      copyBtn.disabled = !lastResultText;
      tokenRetryOnSave = false;
      tokenPanelOpen = userToggledTokenPanel;
      refreshTokenSection(shadow, false);
    } else {
      lastResultText = '';
      bodyEl.textContent = payload.error || 'Lookup failed.';
      metaEl.textContent = payload.meta || 'Failed';
      copyBtn.disabled = true;
      tokenRetryOnSave = false;
      tokenPanelOpen = userToggledTokenPanel;
      refreshTokenSection(shadow, false);
    }
    metaEl.title = metaEl.textContent || '';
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
