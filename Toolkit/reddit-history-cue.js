/* reddit-history-cue.js */
/* Lightweight floating cue to trigger Reddit history strictly on modern user profile pages */

(() => {
  if (window !== window.top) return;
  if (window.__TOOLKIT_REDDIT_HISTORY_CUE_LOADED__) return;
  window.__TOOLKIT_REDDIT_HISTORY_CUE_LOADED__ = true;

  const MODERN_REDDIT_HOSTS = new Set(['www.reddit.com', 'reddit.com', 'sh.reddit.com']);
  const HOST_ID = 'toolkit-reddit-history-cue-host';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let hostEl = null;
  let btnEl = null;
  let dotEl = null;
  let labelEl = null;
  let currentUsername = '';
  let cueState = { active: false, running: false };

  function parseProfileTabRoute(pathname = location.pathname, hostname = location.hostname) {
    if (!MODERN_REDDIT_HOSTS.has(String(hostname).toLowerCase())) return null;
    const match = String(pathname).match(/^\/(?:user|u)\/([^/]+)(?:\/(overview|submitted|posts|comments))?\/?$/i);
    if (!match) return null;
    let username = '';
    try {
      username = decodeURIComponent(match[1]).trim();
    } catch {
      return null;
    }
    if (!username || !/^[A-Za-z0-9_-]+$/.test(username)) return null;
    return { username };
  }

  function createHistoryIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const arc = document.createElementNS(SVG_NS, 'path');
    arc.setAttribute('d', 'M2.75 6.5A5.5 5.5 0 1 1 3.9 11.4');
    svg.appendChild(arc);

    const arrow = document.createElementNS(SVG_NS, 'path');
    arrow.setAttribute('d', 'M2.25 3.75v3h3');
    svg.appendChild(arrow);

    const hands = document.createElementNS(SVG_NS, 'path');
    hands.setAttribute('d', 'M8 5.25V8l2 1.25');
    svg.appendChild(hands);

    return svg;
  }

  function updateButtonUi() {
    if (!btnEl || !dotEl || !labelEl) return;
    const isRunning = Boolean(cueState.running);
    const isActive = Boolean(cueState.active || isRunning);
    btnEl.classList.remove('is-error');
    btnEl.classList.toggle('is-running', isRunning);
    btnEl.classList.toggle('is-active', isActive && !isRunning);
    btnEl.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    dotEl.hidden = !isActive;
    labelEl.textContent = isRunning ? 'Stop' : 'History';

    const userLabel = currentUsername ? ` for u/${currentUsername}` : '';
    const desc = isRunning
      ? `Stop Reddit history search${userLabel}`
      : (isActive
          ? `Dismiss Reddit history${userLabel}`
          : `Trigger Reddit history search${userLabel}`);
    btnEl.setAttribute('aria-label', desc);
    btnEl.title = desc;
  }

  function mountCue(username) {
    if (!hostEl || !hostEl.isConnected) {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      hostEl.style.cssText = 'all: initial !important; position: fixed !important; top: 16px !important; right: auto !important; bottom: auto !important; left: 50% !important; transform: translateX(-50%) !important; z-index: 2147483646 !important; pointer-events: none !important;';

      const shadow = hostEl.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial !important;
          position: fixed !important;
          top: 16px !important;
          right: auto !important;
          bottom: auto !important;
          left: 50% !important;
          transform: translateX(-50%) !important;
          z-index: 2147483646 !important;
          pointer-events: none !important;
        }
        .cue-btn {
          appearance: none;
          pointer-events: auto !important;
          touch-action: manipulation;
          -webkit-tap-highlight-color: transparent;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 11px 6px 9px;
          border-radius: 9999px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(18, 18, 22, 0.92);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          color: #e2e8f0;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 12px;
          font-weight: 500;
          line-height: 1.25;
          letter-spacing: 0.01em;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
          cursor: pointer;
          opacity: 0.86;
          user-select: none;
          box-sizing: border-box;
          transition: opacity 0.18s ease-out, background 0.12s ease, border-color 0.12s ease, scale 0.12s ease-out;
        }
        .cue-btn svg {
          display: block;
          flex: 0 0 auto;
          color: #bae6fd;
          pointer-events: none;
        }
        .cue-btn:hover {
          opacity: 1;
          background: rgba(24, 24, 30, 0.96);
          border-color: rgba(56, 189, 248, 0.55);
        }
        @media (hover: hover) and (pointer: fine) {
          .cue-btn:active {
            scale: 0.97;
          }
        }
        .cue-btn:focus-visible {
          opacity: 1;
          outline: 2px solid #0284c7;
          outline-offset: 2px;
        }
        .cue-btn.is-running {
          opacity: 1;
          border-color: rgba(56, 189, 248, 0.6);
        }
        .cue-btn.is-active {
          opacity: 0.94;
          border-color: rgba(34, 197, 94, 0.45);
        }
        .cue-btn.is-error {
          opacity: 1;
          border-color: rgba(248, 113, 113, 0.65);
          color: #fecaca;
        }
        .cue-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #38bdf8;
          flex: 0 0 auto;
        }
        .cue-btn.is-active .cue-dot {
          background: #22c55e;
        }
        .cue-dot[hidden] {
          display: none;
        }
        @media (prefers-reduced-motion: reduce) {
          .cue-btn {
            transition: none;
          }
        }
        @media (forced-colors: active) {
          .cue-btn:focus-visible {
            outline-color: Highlight;
          }
        }
      `;
      shadow.appendChild(style);

      btnEl = document.createElement('button');
      btnEl.type = 'button';
      btnEl.className = 'cue-btn';
      btnEl.appendChild(createHistoryIcon());

      dotEl = document.createElement('span');
      dotEl.className = 'cue-dot';
      dotEl.hidden = true;
      btnEl.appendChild(dotEl);

      labelEl = document.createElement('span');
      labelEl.textContent = 'History';
      btnEl.appendChild(labelEl);

      btnEl.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!chrome?.runtime?.id) {
          console.warn('[Reddit History Cue] Extension context invalidated.');
          removeCue();
          return;
        }
        const route = parseProfileTabRoute();
        if (!route) {
          console.warn('[Reddit History Cue] Not a profile tab route:', location.href);
          removeCue();
          return;
        }
        btnEl.classList.remove('is-error');
        labelEl.textContent = 'Working...';
        try {
          chrome.runtime.sendMessage({ action: 'trigger_reddit_history' }, (resp) => {
            if (chrome.runtime.lastError) {
              const errMsg = chrome.runtime.lastError.message || 'Runtime message failed';
              console.warn('[Reddit History Cue] sendMessage error:', errMsg);
              if (btnEl && labelEl) {
                btnEl.classList.add('is-error');
                labelEl.textContent = 'Err: msg';
                btnEl.title = errMsg;
              }
              return;
            }
            if (!resp || resp.ok === false) {
              const errMsg = resp?.error || 'Trigger rejected';
              console.warn('[Reddit History Cue] trigger failed:', errMsg);
              if (btnEl && labelEl) {
                btnEl.classList.add('is-error');
                labelEl.textContent = `Err: ${String(errMsg).slice(0, 24)}`;
                btnEl.title = errMsg;
              }
              return;
            }
            updateButtonUi();
          });
        } catch (err) {
          console.warn('[Reddit History Cue] sendMessage threw:', err);
          removeCue();
        }
      });

      shadow.appendChild(btnEl);
      (document.body || document.documentElement).appendChild(hostEl);
    }

    if (currentUsername.toLowerCase() !== username.toLowerCase()) {
      currentUsername = username;
      cueState = { active: false, running: false };
    }
    updateButtonUi();
  }

  function removeCue() {
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
    }
    btnEl = null;
    dotEl = null;
    labelEl = null;
    currentUsername = '';
    cueState = { active: false, running: false };
  }

  function syncCue() {
    const route = parseProfileTabRoute();
    if (!route) {
      removeCue();
      return;
    }
    mountCue(route.username);
  }

  function handleStateSync(nextState) {
    if (!nextState || typeof nextState !== 'object') return;
    cueState = {
      active: Boolean(nextState.active),
      running: Boolean(nextState.running)
    };
    updateButtonUi();
  }

  window.__TOOLKIT_REDDIT_HISTORY_CUE_SYNC__ = handleStateSync;

  const nav = window.navigation;
  const hasNavigationApi = Boolean(nav && typeof nav.addEventListener === 'function');
  if (hasNavigationApi) {
    nav.addEventListener('navigatesuccess', syncCue);
    nav.addEventListener('currententrychange', syncCue);
  } else {
    window.addEventListener('popstate', syncCue);
  }

  function onPageShow() {
    syncCue();
  }

  function onPageHide(event) {
    removeCue();
    if (!event?.persisted) {
      if (hasNavigationApi) {
        nav.removeEventListener('navigatesuccess', syncCue);
        nav.removeEventListener('currententrychange', syncCue);
      } else {
        window.removeEventListener('popstate', syncCue);
      }
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pagehide', onPageHide);
      delete window.__TOOLKIT_REDDIT_HISTORY_CUE_SYNC__;
      delete window.__TOOLKIT_REDDIT_HISTORY_CUE_LOADED__;
    }
  }

  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);

  syncCue();
})();
