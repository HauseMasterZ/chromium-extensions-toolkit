(() => {
  if (window.__ctoolkitTruecallerPopup) {
    return;
  }

  const HOST_ID = 'ctoolkit-tg-lookup-host';
  let currentHost = null;
  let currentShadow = null;
  let activeJobId = 0;
  let lastResultText = '';
  let lastPhoneText = '';
  let keydownHandler = null;

  function removePopup() {
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
    if (currentHost && currentHost.isConnected) {
      currentHost.remove();
    }
    const orphan = document.getElementById(HOST_ID);
    if (orphan) orphan.remove();
    currentHost = null;
    currentShadow = null;
  }

  function ensurePopupMounted() {
    if (currentHost && currentHost.isConnected && currentShadow) {
      return currentShadow;
    }

    removePopup();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all: initial; position: fixed; top: 18px; right: 18px; z-index: 2147483647; pointer-events: auto;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        * {
          box-sizing: border-box;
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
          animation: popIn 0.14s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes popIn {
          from { opacity: 0; transform: translateY(-6px) scale(0.98); }
          to { opacity: 1; transform: translateY(0) scale(1); }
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
        .dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          flex-shrink: 0;
          background: #94a3b8;
        }
        .dot.loading {
          background: #ff3333;
          animation: pulse 1s ease-in-out infinite;
        }
        .dot.success {
          background: #22c55e;
        }
        .dot.error {
          background: #ef4444;
        }
        @keyframes pulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.4; transform: scale(0.85); }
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
          padding: 2px 5px;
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
        .body.error {
          color: #fca5a5;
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
        }
        .actions {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .btn {
          appearance: none;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(255, 255, 255, 0.06);
          color: #e2e8f0;
          font-size: 11px;
          font-weight: 500;
          padding: 4px 9px;
          border-radius: 4px;
          cursor: pointer;
          text-decoration: none;
          line-height: 1.3;
        }
        .btn:hover:not(:disabled) {
          background: rgba(255, 255, 255, 0.12);
          border-color: rgba(255, 255, 255, 0.25);
          color: #ffffff;
        }
        .btn:disabled {
          opacity: 0.45;
          cursor: default;
        }
      </style>
      <div class="card" role="dialog" aria-label="Truecaller Lookup">
        <div class="header">
          <div class="title-wrap">
            <span class="dot loading" id="dot"></span>
            <span class="title">Truecaller</span>
            <span class="phone-pill" id="phone"></span>
          </div>
          <button type="button" class="close-btn" id="close-btn" aria-label="Close">x</button>
        </div>
        <div class="body loading" id="body">Searching @TrueCalleRobot...</div>
        <div class="footer">
          <span class="meta" id="meta">Esc to close</span>
          <div class="actions">
            <button type="button" class="btn" id="setup-btn" style="display:none">Setup MTProto</button>
            <a class="btn" id="open-link" href="https://web.telegram.org/k/#@TrueCalleRobot" target="_blank" rel="noopener noreferrer" style="display:none">Open Web K</a>
            <button type="button" class="btn" id="copy-btn" disabled>Copy</button>
          </div>
        </div>
      </div>
    `;

    shadow.getElementById('close-btn').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (dotStateIsLoading()) {
        chrome.runtime?.sendMessage?.({ action: 'tg_abort_lookup' }, () => {
          if (chrome.runtime.lastError) return;
        });
      }
      removePopup();
    });

    shadow.getElementById('setup-btn').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime?.sendMessage?.({ action: 'open_tg_setup' }, () => {
        if (chrome.runtime.lastError) return;
      });
    });

    const copyBtn = shadow.getElementById('copy-btn');
    copyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const textToCopy = lastResultText || lastPhoneText;
      if (!textToCopy) return;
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
        if (dotStateIsLoading()) {
          chrome.runtime?.sendMessage?.({ action: 'tg_abort_lookup' }, () => {
            if (chrome.runtime.lastError) return;
          });
        }
        removePopup();
      }
    };
    document.addEventListener('keydown', keydownHandler, true);

    function dotStateIsLoading() {
      const d = shadow.getElementById('dot');
      return Boolean(d && d.classList.contains('loading'));
    }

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
    if (incomingJobId && incomingJobId < activeJobId) {
      return;
    }
    if (incomingJobId) {
      activeJobId = incomingJobId;
    }

    const shadow = ensurePopupMounted();
    const dot = shadow.getElementById('dot');
    const phoneEl = shadow.getElementById('phone');
    const bodyEl = shadow.getElementById('body');
    const metaEl = shadow.getElementById('meta');
    const copyBtn = shadow.getElementById('copy-btn');
    const setupBtn = shadow.getElementById('setup-btn');
    const openLink = shadow.getElementById('open-link');

    const status = payload.status || 'loading';
    lastPhoneText = payload.phone || '';
    phoneEl.textContent = lastPhoneText || 'Lookup';

    dot.className = `dot ${status}`;
    bodyEl.className = `body ${status}`;
    copyBtn.textContent = 'Copy';

    if (status === 'loading') {
      lastResultText = '';
      bodyEl.textContent = payload.text || 'Searching @TrueCalleRobot...';
      metaEl.textContent = 'MTProto lookup';
      copyBtn.disabled = true;
      setupBtn.style.display = 'none';
      openLink.style.display = 'none';
    } else if (status === 'success') {
      lastResultText = payload.text || '';
      bodyEl.textContent = lastResultText || 'No result text returned.';
      metaEl.textContent = 'MTProto | Esc to close';
      copyBtn.disabled = !lastResultText;
      setupBtn.style.display = 'none';
      openLink.style.display = 'none';
    } else {
      lastResultText = '';
      bodyEl.textContent = payload.error || 'Lookup failed.';
      metaEl.textContent = 'Failed | Esc to close';
      copyBtn.disabled = true;
      const needsSetup = Boolean(payload.needsSetup);
      setupBtn.style.display = needsSetup ? 'inline-block' : 'none';
      openLink.style.display = needsSetup ? 'none' : 'inline-block';
    }
  }

  window.__ctoolkitTruecallerPopup = {
    show,
    close: removePopup
  };

  window.__ctoolkitTruecallerShow = show;

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && !window.__ctoolkitTruecallerPopupListenerAttached) {
    window.__ctoolkitTruecallerPopupListenerAttached = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === 'truecaller_popup_update' && msg.payload) {
        show(msg.payload);
        if (typeof sendResponse === 'function') {
          sendResponse({ shown: true });
        }
      }
      return false;
    });
  }
})();
