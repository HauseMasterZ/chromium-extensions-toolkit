(() => {
  'use strict';

  if (window.__ctoolkitTokensPopup) {
    return;
  }

  const HOST_ID = 'ctoolkit-tokens-host';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const IS_STANDALONE = document.documentElement?.getAttribute('data-ctoolkit-standalone-popup') === 'true';

  const CATEGORY_SPECS = [
    {
      id: 'agentmail',
      title: 'AgentMail',
      description: 'Temporary mailboxes and messages'
    },
    {
      id: 'caller',
      title: 'Caller Lookup',
      description: 'Reverse phone lookup pool'
    },
    {
      id: 'reddit',
      title: 'Reddit History',
      description: 'Manual web search and opt-in archive fallbacks'
    }
  ];

  const PROVIDER_SPECS = [
    {
      id: 'agentmail',
      category: 'agentmail',
      title: 'AgentMail',
      description: 'Temporary mailboxes and messages (api.agentmail.to)',
      validationHint: 'Validated on save',
      headerNote: 'Bearer token pool'
    },
    {
      id: 'apify',
      category: 'caller',
      title: 'Apify',
      description: 'Reverse phone lookup pool (api.apify.com)',
      validationHint: 'Validated on use',
      headerNote: 'Multi-key rotation'
    },
    {
      id: 'exa',
      category: 'reddit',
      title: 'Exa',
      description: 'Reddit history manual web search fallback (api.exa.ai)',
      validationHint: 'Validated on use',
      headerNote: 'x-api-key pool'
    },
    {
      id: 'tavily',
      category: 'reddit',
      title: 'Tavily',
      description: 'Reddit history manual web search fallback (api.tavily.com)',
      validationHint: 'Validated on use',
      headerNote: 'Bearer token pool'
    },
    {
      id: 'treg',
      category: 'reddit',
      title: 'Treg',
      description: 'Reddit history opt-in fallback (treg.to/call, :free routes)',
      validationHint: 'Validated on use',
      headerNote: 'X-Treg-Token pool'
    }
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
    .card, .card *, .card *::before, .card *::after {
      box-sizing: border-box;
      font-family: inherit;
    }
    [hidden] {
      display: none !important;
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
      height: min(760px, calc(100vh - 36px));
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
    .card.standalone {
      width: 100vw;
      height: 100vh;
      max-width: 100vw;
      max-height: 100vh;
      border: 0;
      border-radius: 0;
      box-shadow: none;
    }
    .card:focus {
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
    .card button,
    .card input,
    .card textarea,
    .card select {
      font-family: inherit;
      font-size: inherit;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 10px 10px 14px;
      border-bottom: 1px solid var(--border-color);
      background-color: var(--surface-color);
      flex-shrink: 0;
    }
    .header-left {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 6px 10px;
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
    .header-subtitle {
      font-size: 12px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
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
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }
    .icon-btn:hover:not(:disabled) {
      color: var(--text-main);
      background-color: var(--surface-hover);
      border-color: var(--border-color);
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
    .icon-btn:focus-visible,
    .nav-tab:focus-visible,
    .btn:focus-visible,
    .field:focus-visible {
      outline: 2px solid var(--accent-text);
      outline-offset: 1px;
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
      position: relative;
      flex: none;
      appearance: none;
      background: transparent;
      border: 0;
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      padding: 9px 11px;
      cursor: pointer;
      white-space: nowrap;
      transition: color 0.15s ease, background-color 0.15s ease;
    }
    .nav-tab:hover {
      color: var(--text-main);
      background-color: rgba(255, 255, 255, 0.04);
    }
    .nav-tab.active,
    .nav-tab[aria-pressed="true"] {
      color: var(--text-main);
      background-color: rgba(153, 70, 121, 0.14);
    }
    .nav-tab.active::after,
    .nav-tab[aria-pressed="true"]::after {
      content: "";
      position: absolute;
      inset: auto 0 0;
      border-block-end: 2px solid var(--accent-text);
    }
    .nav-count {
      color: var(--text-secondary);
      font-weight: 500;
      margin-left: 4px;
      font-variant-numeric: tabular-nums;
    }
    .content {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px;
    }
    .banner {
      display: none;
      margin: 0 auto 10px auto;
      max-width: 780px;
      padding: 7px 12px;
      border-radius: 6px;
      border: 1px solid var(--border-color);
      background-color: var(--surface-elevated);
      color: var(--text-strong);
      font-size: 12.5px;
    }
    .banner.visible {
      display: block;
    }
    .banner.error {
      color: var(--danger-text);
      background-color: rgba(239, 68, 68, 0.14);
      border-color: rgba(248, 113, 113, 0.55);
    }
    .banner.ok {
      color: #86efac;
      background-color: rgba(74, 222, 128, 0.12);
      border-color: rgba(110, 231, 156, 0.45);
    }
    .providers-grid {
      display: flex;
      flex-direction: column;
      gap: 18px;
      max-width: 780px;
      margin: 0 auto;
    }
    .providers-grid.single-view {
      max-width: 780px;
    }
    .category-group {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .category-group[hidden] {
      display: none !important;
    }
    .category-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 0 2px 6px 2px;
      border-bottom: 1px solid var(--border-color);
    }
    .category-title-group {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 4px 10px;
      min-width: 0;
    }
    .category-title {
      margin: 0;
      font-size: 12.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.45px;
      color: var(--accent-text);
    }
    .category-desc {
      margin: 0;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .category-cards {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .provider-card {
      display: flex;
      flex-direction: column;
      gap: 9px;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle);
      background-color: var(--surface-color);
      min-width: 0;
    }
    .provider-card[hidden] {
      display: none !important;
    }
    .provider-card:hover {
      border-color: var(--border-color);
    }
    .card-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .card-title-group {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .card-title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
      color: var(--text-main);
    }
    .card-desc {
      margin: 0;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .card-badges {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 4px;
      flex-shrink: 0;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      font-size: 10px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--border-color);
      background-color: var(--surface-elevated);
      color: var(--text-strong);
      text-transform: uppercase;
      letter-spacing: 0.25px;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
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
    .input-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .field-label-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
    }
    .field-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-strong);
    }
    .field-hint {
      font-size: 11px;
      color: var(--text-secondary);
    }
    .field {
      width: 100%;
      min-height: 58px;
      max-height: 150px;
      resize: vertical;
      background-color: var(--input-bg);
      border: 1px solid var(--border-color);
      border-radius: 5px;
      color: var(--text-main);
      padding: 6px 8px;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.45;
      outline: none;
    }
    .field:focus {
      border-color: var(--accent-text);
    }
    .field::placeholder {
      font-family: var(--font-sans);
      color: var(--text-placeholder);
      opacity: 1;
    }
    .card-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .action-buttons {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .btn {
      appearance: none;
      background-color: var(--surface-elevated);
      border: 1px solid var(--border-color);
      color: var(--text-main);
      border-radius: 5px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.25;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }
    .btn:hover:not(:disabled) {
      background-color: var(--surface-hover);
      border-color: #777787;
    }
    .btn:disabled {
      opacity: 0.48;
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
    .btn.sm {
      padding: 3px 8px;
      font-size: 11px;
    }
    .card-feedback {
      min-height: 15px;
      margin: 0;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .card-feedback.ok {
      color: var(--ok-color);
    }
    .card-feedback.error {
      color: var(--danger-text);
    }
    .token-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
      max-height: 180px;
      overflow-y: auto;
    }
    .token-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 8px;
      border-radius: 5px;
      border: 1px solid var(--border-subtle);
      background-color: var(--surface-elevated);
      min-width: 0;
    }
    .token-item-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .token-index {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .token-mask {
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--text-main);
      white-space: nowrap;
    }
    .token-label {
      font-size: 11.5px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 170px;
    }
    .token-empty {
      padding: 9px 8px;
      border-radius: 5px;
      border: 1px dashed var(--border-subtle);
      font-size: 12px;
      color: var(--text-secondary);
      text-align: center;
    }
    @media (max-width: 520px) {
      .content {
        padding: 10px;
      }
      .header-subtitle {
        display: none;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .icon-btn,
      .nav-tab,
      .btn {
        transition: none;
      }
    }
  `;

  const state = {
    activeFilter: 'all',
    pools: {
      agentmail: { configured: false, totalCount: 0, activeCount: 0, tokens: [] },
      apify: { configured: false, totalCount: 0, activeCount: 0, tokens: [] },
      exa: { configured: false, totalCount: 0, activeCount: 0, tokens: [] },
      tavily: { configured: false, totalCount: 0, activeCount: 0, tokens: [] },
      treg: { configured: false, totalCount: 0, activeCount: 0, tokens: [] }
    },
    busy: {},
    feedback: {},
    armedClear: {}
  };

  let currentHost = null;
  let currentShadow = null;
  let escapeHandler = null;
  let storageChangeHandler = null;
  let dom = null;

  function sendMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'Extension IPC error.' });
            return;
          }
          resolve(response || { ok: false, error: 'Empty response from background.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'Failed to send message.' });
      }
    });
  }

  function showGlobalBanner(message, kind = '') {
    if (!dom?.globalStatus) return;
    dom.globalStatus.textContent = message || '';
    dom.globalStatus.className = 'banner';
    if (message) {
      dom.globalStatus.classList.add('visible');
      if (kind) dom.globalStatus.classList.add(kind);
    }
  }

  function normalizeAgentMailPool(res) {
    const keys = Array.isArray(res?.keys) ? res.keys : [];
    const tokens = keys.map((k, idx) => ({
      id: String(k.id || ''),
      index: Number(k.index) || (idx + 1),
      suffix: String(k.suffix || ''),
      label: typeof k.username === 'string' && k.username !== `key-...${k.suffix}` ? k.username : '',
      stateKind: k.stateKind === 'error' ? 'error' : (k.stateKind === 'warn' ? 'warn' : 'ok'),
      stateLabel: String(k.stateLabel || (k.invalid ? 'Invalid' : 'Ready'))
    }));
    return {
      configured: Boolean(res?.configured ?? tokens.length > 0),
      totalCount: Number(res?.totalCount ?? tokens.length),
      activeCount: Number(res?.activeCount ?? tokens.filter((t) => t.stateKind !== 'error').length),
      tokens
    };
  }

  function normalizeGenericPool(res, tokenArrayKey = 'tokens') {
    const list = Array.isArray(res?.[tokenArrayKey]) ? res[tokenArrayKey] : [];
    const tokens = list.map((t, idx) => ({
      id: String(t.id || ''),
      index: Number(t.index) || (idx + 1),
      suffix: String(t.suffix || ''),
      label: typeof t.label === 'string' ? t.label : '',
      stateKind: t.stateKind === 'error' ? 'error' : (t.stateKind === 'warn' ? 'warn' : 'ok'),
      stateLabel: String(t.stateLabel || (t.invalid ? 'Invalid' : 'Ready'))
    }));
    return {
      configured: Boolean(res?.configured ?? tokens.length > 0),
      totalCount: Number(res?.totalCount ?? tokens.length),
      activeCount: Number(res?.activeCount ?? tokens.filter((t) => t.stateKind !== 'error').length),
      tokens
    };
  }

  function applyWebSearchConfig(res) {
    if (!res?.ok) return;
    const exaTokens = Array.isArray(res.exaTokens) ? res.exaTokens : [];
    const tavilyTokens = Array.isArray(res.tavilyTokens) ? res.tavilyTokens : [];
    state.pools.exa = normalizeGenericPool({
      configured: res.exaConfigured,
      totalCount: res.exaTotalCount ?? exaTokens.length,
      activeCount: res.exaActiveCount ?? exaTokens.filter((t) => t.stateKind !== 'error').length,
      tokens: exaTokens
    });
    state.pools.tavily = normalizeGenericPool({
      configured: res.tavilyConfigured,
      totalCount: res.tavilyTotalCount ?? tavilyTokens.length,
      activeCount: res.tavilyActiveCount ?? tavilyTokens.filter((t) => t.stateKind !== 'error').length,
      tokens: tavilyTokens
    });
  }

  function setCardFeedback(providerId, message, kind = '') {
    state.feedback[providerId] = { message: message || '', kind };
    const cardRef = dom?.cards.get(providerId);
    if (!cardRef) return;
    cardRef.feedbackEl.textContent = message || '';
    cardRef.feedbackEl.className = 'card-feedback';
    if (kind) cardRef.feedbackEl.classList.add(kind);
  }

  function renderNav() {
    if (!dom?.nav) return;
    const buttons = [];

    const totalAll = PROVIDER_SPECS.reduce((acc, spec) => acc + (state.pools[spec.id]?.totalCount || 0), 0);
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `nav-tab${state.activeFilter === 'all' ? ' active' : ''}`;
    allBtn.setAttribute('aria-pressed', String(state.activeFilter === 'all'));
    allBtn.textContent = 'All';
    const allCount = document.createElement('span');
    allCount.className = 'nav-count';
    allCount.textContent = String(totalAll);
    allBtn.appendChild(allCount);
    allBtn.addEventListener('click', () => {
      state.activeFilter = 'all';
      renderNav();
      applyFilterVisibility();
      allBtn.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    buttons.push(allBtn);

    for (const cat of CATEGORY_SPECS) {
      const catTotal = PROVIDER_SPECS
        .filter((spec) => spec.category === cat.id)
        .reduce((acc, spec) => acc + (state.pools[spec.id]?.totalCount || 0), 0);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nav-tab${state.activeFilter === cat.id ? ' active' : ''}`;
      btn.setAttribute('aria-pressed', String(state.activeFilter === cat.id));
      btn.textContent = cat.title;
      const count = document.createElement('span');
      count.className = 'nav-count';
      count.textContent = String(catTotal);
      btn.appendChild(count);
      btn.addEventListener('click', () => {
        state.activeFilter = cat.id;
        renderNav();
        applyFilterVisibility();
        btn.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      });
      buttons.push(btn);
    }

    dom.nav.replaceChildren(...buttons);
  }

  function applyFilterVisibility() {
    if (!dom?.grid) return;
    const isSingle = state.activeFilter !== 'all';
    dom.grid.classList.toggle('single-view', isSingle);
    if (dom.categoryGroups) {
      for (const cat of CATEGORY_SPECS) {
        const groupRef = dom.categoryGroups.get(cat.id);
        if (!groupRef) continue;
        const shouldHide = isSingle && state.activeFilter !== cat.id;
        groupRef.el.hidden = shouldHide;
        if (shouldHide) groupRef.el.setAttribute('hidden', '');
        else groupRef.el.removeAttribute('hidden');
      }
    }
    for (const spec of PROVIDER_SPECS) {
      const cardRef = dom.cards.get(spec.id);
      if (!cardRef) continue;
      const shouldHide = isSingle && state.activeFilter !== spec.category;
      cardRef.el.hidden = shouldHide;
      if (shouldHide) cardRef.el.setAttribute('hidden', '');
      else cardRef.el.removeAttribute('hidden');
    }
  }

  function updateClearButton(providerId) {
    const cardRef = dom?.cards.get(providerId);
    if (!cardRef) return;
    const pool = state.pools[providerId];
    const isBusy = Boolean(state.busy[providerId]);
    const armed = Boolean(state.armedClear[providerId]);
    cardRef.clearBtn.disabled = isBusy || !pool || pool.totalCount === 0;
    cardRef.clearBtn.classList.toggle('armed', armed);
    cardRef.clearBtn.textContent = armed ? 'Confirm clear' : 'Clear all';
  }

  function renderProviderCard(providerId) {
    const cardRef = dom?.cards.get(providerId);
    if (!cardRef) return;
    const pool = state.pools[providerId] || { totalCount: 0, activeCount: 0, tokens: [] };
    const isBusy = Boolean(state.busy[providerId]);

    let statusClass = 'badge';
    let statusText = 'Empty';
    if (pool.totalCount === 0) {
      statusClass = 'badge warn';
      statusText = 'Not configured';
    } else if (pool.activeCount === 0) {
      statusClass = 'badge error';
      statusText = `0 / ${pool.totalCount} active`;
    } else {
      statusClass = 'badge ok';
      statusText = `${pool.activeCount} / ${pool.totalCount} active`;
    }
    cardRef.statusBadge.className = statusClass;
    cardRef.statusBadge.textContent = statusText;

    cardRef.addBtn.disabled = isBusy;
    cardRef.inputEl.disabled = isBusy;
    updateClearButton(providerId);

    const fb = state.feedback[providerId];
    if (fb) {
      cardRef.feedbackEl.textContent = fb.message;
      cardRef.feedbackEl.className = 'card-feedback';
      if (fb.kind) cardRef.feedbackEl.classList.add(fb.kind);
    }

    const listNodes = [];
    if (!pool.tokens || pool.tokens.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'token-empty';
      empty.textContent = 'No tokens saved.';
      listNodes.push(empty);
    } else {
      for (const tok of pool.tokens) {
        const li = document.createElement('li');
        li.className = 'token-item';

        const meta = document.createElement('div');
        meta.className = 'token-item-meta';

        const idxEl = document.createElement('span');
        idxEl.className = 'token-index';
        idxEl.textContent = `#${tok.index}`;
        meta.appendChild(idxEl);

        const maskEl = document.createElement('span');
        maskEl.className = 'token-mask';
        maskEl.textContent = tok.suffix ? `...${tok.suffix}` : 'saved';
        meta.appendChild(maskEl);

        if (tok.label) {
          const labelEl = document.createElement('span');
          labelEl.className = 'token-label';
          labelEl.title = tok.label;
          labelEl.textContent = tok.label;
          meta.appendChild(labelEl);
        }

        const badgeEl = document.createElement('span');
        badgeEl.className = `badge ${tok.stateKind === 'error' ? 'error' : (tok.stateKind === 'warn' ? 'warn' : 'ok')}`;
        badgeEl.textContent = tok.stateLabel || 'Ready';
        meta.appendChild(badgeEl);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn sm danger';
        removeBtn.textContent = 'Remove';
        removeBtn.disabled = isBusy;
        removeBtn.addEventListener('click', () => {
          handleRemoveToken(providerId, tok.id, tok.suffix);
        });

        li.appendChild(meta);
        li.appendChild(removeBtn);
        listNodes.push(li);
      }
    }

    cardRef.listEl.replaceChildren(...listNodes);
  }

  function renderCategoryHeaders() {
    if (!dom?.categoryGroups) return;
    for (const cat of CATEGORY_SPECS) {
      const groupRef = dom.categoryGroups.get(cat.id);
      if (!groupRef?.countBadge) continue;
      const specs = PROVIDER_SPECS.filter((spec) => spec.category === cat.id);
      const total = specs.reduce((acc, spec) => acc + (state.pools[spec.id]?.totalCount || 0), 0);
      const active = specs.reduce((acc, spec) => acc + (state.pools[spec.id]?.activeCount || 0), 0);
      if (total === 0) {
        groupRef.countBadge.className = 'badge warn';
        groupRef.countBadge.textContent = '0 saved';
      } else if (active === 0) {
        groupRef.countBadge.className = 'badge error';
        groupRef.countBadge.textContent = `0 / ${total} active`;
      } else {
        groupRef.countBadge.className = 'badge ok';
        groupRef.countBadge.textContent = `${active} / ${total} active`;
      }
    }
  }

  function renderAll() {
    if (!dom) return;
    renderNav();
    for (const spec of PROVIDER_SPECS) {
      renderProviderCard(spec.id);
    }
    renderCategoryHeaders();
    applyFilterVisibility();
  }

  async function refreshProvider(providerId) {
    if (providerId === 'agentmail') {
      const res = await sendMessage({ action: 'agent_mail_get_key_status' });
      if (res?.ok) state.pools.agentmail = normalizeAgentMailPool(res);
      return res;
    }
    if (providerId === 'apify') {
      const res = await sendMessage({ action: 'get_apify_token_status' });
      if (res?.ok) state.pools.apify = normalizeGenericPool(res);
      return res;
    }
    if (providerId === 'exa' || providerId === 'tavily') {
      const res = await sendMessage({ action: 'get_reddit_websearch_config' });
      applyWebSearchConfig(res);
      return res;
    }
    if (providerId === 'treg') {
      const res = await sendMessage({ action: 'get_treg_token_status' });
      if (res?.ok) state.pools.treg = normalizeGenericPool(res);
      return res;
    }
    return { ok: false, error: 'Unknown provider' };
  }

  async function refreshAllProviders() {
    if (!dom) return;
    const mountedDom = dom;
    if (mountedDom.btnRefresh) mountedDom.btnRefresh.disabled = true;
    showGlobalBanner('');
    try {
      const [amRes, apifyRes, wsRes, tregRes] = await Promise.all([
        sendMessage({ action: 'agent_mail_get_key_status' }),
        sendMessage({ action: 'get_apify_token_status' }),
        sendMessage({ action: 'get_reddit_websearch_config' }),
        sendMessage({ action: 'get_treg_token_status' })
      ]);
      if (dom !== mountedDom) return;
      if (amRes?.ok) state.pools.agentmail = normalizeAgentMailPool(amRes);
      if (apifyRes?.ok) state.pools.apify = normalizeGenericPool(apifyRes);
      applyWebSearchConfig(wsRes);
      if (tregRes?.ok) state.pools.treg = normalizeGenericPool(tregRes);

      const failures = [amRes, apifyRes, wsRes, tregRes].filter((r) => !r?.ok);
      if (failures.length > 0) {
        showGlobalBanner(failures[0]?.error || 'One or more token pools failed to load.', 'error');
      }
      renderAll();
    } finally {
      if (dom === mountedDom && mountedDom.btnRefresh) mountedDom.btnRefresh.disabled = false;
    }
  }

  async function handleAddTokens(providerId) {
    const cardRef = dom?.cards.get(providerId);
    if (!cardRef || state.busy[providerId]) return;
    const raw = cardRef.inputEl.value.trim();
    if (!raw) {
      setCardFeedback(providerId, 'Enter one or more API tokens first.', 'error');
      return;
    }

    state.armedClear[providerId] = false;
    state.busy[providerId] = true;
    setCardFeedback(providerId, providerId === 'agentmail' ? 'Validating and saving...' : 'Saving...', '');
    renderProviderCard(providerId);

    try {
      let res;
      if (providerId === 'agentmail') {
        res = await sendMessage({ action: 'agent_mail_add_keys', apiKeys: raw });
        if (res?.ok) {
          state.pools.agentmail = normalizeAgentMailPool(res);
          const added = Number(res.addedCount || 0);
          const updated = Number(res.updatedCount || 0);
          const failed = Array.isArray(res.failedKeys) ? res.failedKeys.length : 0;
          const parts = [];
          if (added > 0) parts.push(`Added ${added}`);
          if (updated > 0) parts.push(`updated ${updated}`);
          if (failed > 0) parts.push(`${failed} failed`);
          setCardFeedback(providerId, parts.join(', ') || 'Pool updated.', failed > 0 && added === 0 ? 'error' : 'ok');
          cardRef.inputEl.value = '';
        } else {
          setCardFeedback(providerId, res?.error || 'Failed to add AgentMail key(s).', 'error');
        }
      } else if (providerId === 'apify') {
        res = await sendMessage({ action: 'add_apify_tokens', rawTokens: raw });
        if (res?.ok) {
          state.pools.apify = normalizeGenericPool(res);
          const added = Number(res.addedCount || 0);
          setCardFeedback(providerId, added > 0 ? `Added ${added} token(s).` : 'Existing token(s) reset to ready.', 'ok');
          cardRef.inputEl.value = '';
        } else {
          setCardFeedback(providerId, res?.error || 'Failed to add Apify token(s).', 'error');
        }
      } else if (providerId === 'exa' || providerId === 'tavily') {
        res = await sendMessage({ action: 'add_reddit_websearch_keys', provider: providerId, rawTokens: raw });
        if (res?.ok) {
          applyWebSearchConfig(res);
          const added = Number(res.addedCount || 0);
          setCardFeedback(providerId, added > 0 ? `Added ${added} key(s).` : 'Existing key(s) reset to ready.', 'ok');
          cardRef.inputEl.value = '';
        } else {
          setCardFeedback(providerId, res?.error || 'Failed to add key(s).', 'error');
        }
      } else if (providerId === 'treg') {
        res = await sendMessage({ action: 'add_treg_tokens', rawTokens: raw });
        if (res?.ok) {
          state.pools.treg = normalizeGenericPool(res);
          const added = Number(res.addedCount || 0);
          setCardFeedback(providerId, added > 0 ? `Added ${added} token(s).` : 'Existing token(s) reset to ready.', 'ok');
          cardRef.inputEl.value = '';
        } else {
          setCardFeedback(providerId, res?.error || 'Failed to add Treg token(s).', 'error');
        }
      }
    } finally {
      state.busy[providerId] = false;
      renderAll();
    }
  }

  async function handleRemoveToken(providerId, tokenId, suffix) {
    if (!tokenId || state.busy[providerId]) return;
    state.armedClear[providerId] = false;
    state.busy[providerId] = true;
    renderProviderCard(providerId);

    try {
      let res;
      if (providerId === 'agentmail') {
        res = await sendMessage({ action: 'agent_mail_remove_key', keyId: tokenId });
        if (res?.ok) state.pools.agentmail = normalizeAgentMailPool(res);
      } else if (providerId === 'apify') {
        res = await sendMessage({ action: 'remove_apify_token', tokenId });
        if (res?.ok) state.pools.apify = normalizeGenericPool(res);
      } else if (providerId === 'exa' || providerId === 'tavily') {
        res = await sendMessage({ action: 'remove_reddit_websearch_key', provider: providerId, tokenId });
        applyWebSearchConfig(res);
      } else if (providerId === 'treg') {
        res = await sendMessage({ action: 'remove_treg_token', tokenId });
        if (res?.ok) state.pools.treg = normalizeGenericPool(res);
      }

      if (res?.ok) {
        setCardFeedback(providerId, suffix ? `Removed ...${suffix}.` : 'Removed token.', 'ok');
      } else {
        setCardFeedback(providerId, res?.error || 'Failed to remove token.', 'error');
      }
    } finally {
      state.busy[providerId] = false;
      renderAll();
    }
  }

  async function handleClearPool(providerId) {
    if (state.busy[providerId]) return;
    const pool = state.pools[providerId];
    if (!pool || pool.totalCount === 0) return;

    if (!state.armedClear[providerId]) {
      state.armedClear[providerId] = true;
      updateClearButton(providerId);
      setCardFeedback(providerId, 'Click "Confirm clear" to remove all tokens in this pool.', '');
      return;
    }

    state.armedClear[providerId] = false;
    state.busy[providerId] = true;
    renderProviderCard(providerId);

    try {
      let res;
      if (providerId === 'agentmail') {
        res = await sendMessage({ action: 'agent_mail_clear_keys' });
        if (res?.ok) state.pools.agentmail = normalizeAgentMailPool(res);
      } else if (providerId === 'apify') {
        res = await sendMessage({ action: 'clear_apify_tokens' });
        if (res?.ok) state.pools.apify = normalizeGenericPool(res);
      } else if (providerId === 'exa' || providerId === 'tavily') {
        res = await sendMessage({ action: 'clear_reddit_websearch_keys', provider: providerId });
        applyWebSearchConfig(res);
      } else if (providerId === 'treg') {
        res = await sendMessage({ action: 'clear_treg_tokens' });
        if (res?.ok) state.pools.treg = normalizeGenericPool(res);
      }

      if (res?.ok) {
        setCardFeedback(providerId, 'Cleared pool.', 'ok');
      } else {
        setCardFeedback(providerId, res?.error || 'Failed to clear pool.', 'error');
      }
    } finally {
      state.busy[providerId] = false;
      renderAll();
    }
  }

  function disarmAllClearButtons() {
    let disarmedAny = false;
    for (const spec of PROVIDER_SPECS) {
      if (state.armedClear[spec.id]) {
        state.armedClear[spec.id] = false;
        updateClearButton(spec.id);
        setCardFeedback(spec.id, '', '');
        disarmedAny = true;
      }
    }
    return disarmedAny;
  }

  function buildCloseIconSvg() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5');
    svg.appendChild(path);
    return svg;
  }

  function buildCards(grid) {
    const cards = new Map();
    const categoryGroups = new Map();
    const groupNodes = [];
    for (const cat of CATEGORY_SPECS) {
      const groupEl = document.createElement('section');
      groupEl.className = 'category-group';
      groupEl.dataset.category = cat.id;
      groupEl.setAttribute('aria-labelledby', `cat-title-${cat.id}`);

      const groupHeader = document.createElement('div');
      groupHeader.className = 'category-header';

      const groupTitleWrap = document.createElement('div');
      groupTitleWrap.className = 'category-title-group';
      const groupTitle = document.createElement('h2');
      groupTitle.id = `cat-title-${cat.id}`;
      groupTitle.className = 'category-title';
      groupTitle.textContent = cat.title;
      const groupDesc = document.createElement('p');
      groupDesc.className = 'category-desc';
      groupDesc.textContent = cat.description;
      groupTitleWrap.appendChild(groupTitle);
      groupTitleWrap.appendChild(groupDesc);

      const groupCountBadge = document.createElement('span');
      groupCountBadge.className = 'badge warn';
      groupCountBadge.textContent = 'Loading';

      groupHeader.appendChild(groupTitleWrap);
      groupHeader.appendChild(groupCountBadge);
      groupEl.appendChild(groupHeader);

      const cardsWrap = document.createElement('div');
      cardsWrap.className = 'category-cards';
      const specs = PROVIDER_SPECS.filter((spec) => spec.category === cat.id);

      for (const spec of specs) {
        const card = document.createElement('section');
        card.className = 'provider-card';
        card.dataset.provider = spec.id;
        card.dataset.category = spec.category;
        card.setAttribute('aria-labelledby', `title-${spec.id}`);

        const header = document.createElement('div');
        header.className = 'card-header';

        const titleGroup = document.createElement('div');
        titleGroup.className = 'card-title-group';
        const titleEl = document.createElement('h3');
        titleEl.id = `title-${spec.id}`;
        titleEl.className = 'card-title';
        titleEl.textContent = spec.title;
        const descEl = document.createElement('p');
        descEl.className = 'card-desc';
        descEl.textContent = spec.description;
        titleGroup.appendChild(titleEl);
        titleGroup.appendChild(descEl);

        const badges = document.createElement('div');
        badges.className = 'card-badges';
        const statusBadge = document.createElement('span');
        statusBadge.className = 'badge warn';
        statusBadge.textContent = 'Loading';
        const validationBadge = document.createElement('span');
        validationBadge.className = 'badge';
        validationBadge.textContent = spec.validationHint;
        badges.appendChild(statusBadge);
        badges.appendChild(validationBadge);

        header.appendChild(titleGroup);
        header.appendChild(badges);
        card.appendChild(header);

        const inputGroup = document.createElement('div');
        inputGroup.className = 'input-group';
        const labelRow = document.createElement('div');
        labelRow.className = 'field-label-row';
        const labelEl = document.createElement('label');
        labelEl.className = 'field-label';
        labelEl.htmlFor = `input-${spec.id}`;
        labelEl.textContent = 'Add API token(s)';
        const hintEl = document.createElement('span');
        hintEl.className = 'field-hint';
        hintEl.textContent = spec.headerNote;
        labelRow.appendChild(labelEl);
        labelRow.appendChild(hintEl);

        const inputEl = document.createElement('textarea');
        inputEl.id = `input-${spec.id}`;
        inputEl.className = 'field';
        inputEl.rows = 2;
        inputEl.autocomplete = 'off';
        inputEl.spellcheck = false;
        inputEl.placeholder = 'Paste one or more keys (newline, space, or comma separated)';
        inputEl.setAttribute('aria-describedby', `feedback-${spec.id}`);
        inputEl.addEventListener('keydown', (event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            handleAddTokens(spec.id);
          }
        });

        inputGroup.appendChild(labelRow);
        inputGroup.appendChild(inputEl);
        card.appendChild(inputGroup);

        const actionsRow = document.createElement('div');
        actionsRow.className = 'card-actions';

        const btns = document.createElement('div');
        btns.className = 'action-buttons';

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn primary';
        addBtn.textContent = 'Add to pool';
        addBtn.addEventListener('click', () => handleAddTokens(spec.id));

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn danger';
        clearBtn.textContent = 'Clear all';
        clearBtn.addEventListener('click', () => handleClearPool(spec.id));

        btns.appendChild(addBtn);
        btns.appendChild(clearBtn);
        actionsRow.appendChild(btns);
        card.appendChild(actionsRow);

        const feedbackEl = document.createElement('p');
        feedbackEl.id = `feedback-${spec.id}`;
        feedbackEl.className = 'card-feedback';
        feedbackEl.setAttribute('role', 'status');
        feedbackEl.setAttribute('aria-live', 'polite');
        card.appendChild(feedbackEl);

        const listEl = document.createElement('ul');
        listEl.className = 'token-list';
        listEl.setAttribute('aria-label', `${spec.title} token pool`);
        card.appendChild(listEl);

        cards.set(spec.id, {
          el: card,
          statusBadge,
          inputEl,
          addBtn,
          clearBtn,
          feedbackEl,
          listEl
        });
        cardsWrap.appendChild(card);
      }

      groupEl.appendChild(cardsWrap);
      categoryGroups.set(cat.id, { el: groupEl, countBadge: groupCountBadge });
      groupNodes.push(groupEl);
    }
    grid.replaceChildren(...groupNodes);
    return { cards, categoryGroups };
  }

  function removePopup() {
    if (escapeHandler) {
      document.removeEventListener('keydown', escapeHandler, true);
      escapeHandler = null;
    }
    if (storageChangeHandler && typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.removeListener(storageChangeHandler);
      storageChangeHandler = null;
    }
    for (const spec of PROVIDER_SPECS) {
      state.armedClear[spec.id] = false;
    }
    if (currentHost && currentHost.isConnected) {
      currentHost.remove();
    }
    const orphan = document.getElementById(HOST_ID);
    if (orphan) orphan.remove();
    currentHost = null;
    currentShadow = null;
    dom = null;
  }

  function ensureMounted() {
    if (currentHost && currentHost.isConnected && currentShadow && dom) {
      return currentShadow;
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

    const card = document.createElement('div');
    card.className = `card${IS_STANDALONE ? ' standalone' : ''}`;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'API Tokens');
    card.setAttribute('tabindex', '-1');

    const header = document.createElement('header');
    header.className = 'header';
    const headerLeft = document.createElement('div');
    headerLeft.className = 'header-left';
    const title = document.createElement('h1');
    title.className = 'header-title';
    title.textContent = 'API Tokens';
    const subtitle = document.createElement('span');
    subtitle.className = 'header-subtitle';
    subtitle.textContent = 'Stored locally in extension storage only';
    headerLeft.appendChild(title);
    headerLeft.appendChild(subtitle);

    const headerActions = document.createElement('div');
    headerActions.className = 'header-actions';
    const btnRefresh = document.createElement('button');
    btnRefresh.type = 'button';
    btnRefresh.className = 'icon-btn';
    btnRefresh.title = 'Refresh all token pools';
    btnRefresh.textContent = 'Refresh';
    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'icon-btn close-btn';
    btnClose.setAttribute('aria-label', 'Close API Tokens');
    btnClose.title = 'Close';
    btnClose.appendChild(buildCloseIconSvg());
    headerActions.appendChild(btnRefresh);
    headerActions.appendChild(btnClose);

    header.appendChild(headerLeft);
    header.appendChild(headerActions);
    card.appendChild(header);

    const nav = document.createElement('nav');
    nav.className = 'nav-bar';
    nav.setAttribute('aria-label', 'Filter token categories');
    card.appendChild(nav);

    const content = document.createElement('main');
    content.className = 'content';
    const globalStatus = document.createElement('div');
    globalStatus.className = 'banner';
    globalStatus.setAttribute('role', 'status');
    globalStatus.setAttribute('aria-live', 'polite');
    const grid = document.createElement('div');
    grid.className = 'providers-grid';
    content.appendChild(globalStatus);
    content.appendChild(grid);
    card.appendChild(content);

    shadow.appendChild(card);

    const focusCardViewport = () => {
      try {
        card.focus({ preventScroll: true });
      } catch {
        try { card.focus(); } catch {}
      }
    };

    const isPopupFocused = () => {
      if (!currentHost || !currentHost.isConnected || !currentShadow) return false;
      if (IS_STANDALONE) return document.hasFocus();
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

    shadow.addEventListener('click', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const hitArmedClear = path.some((node) => (
        node && node.classList && node.classList.contains('armed')
      ));
      if (!hitArmedClear) {
        disarmAllClearButtons();
      }
    }, true);

    btnRefresh.addEventListener('click', () => {
      refreshAllProviders();
    });

    btnClose.addEventListener('click', () => {
      removePopup();
    });

    escapeHandler = (event) => {
      if (event.key !== 'Escape') return;
      if (!isPopupFocused()) return;
      if (disarmAllClearButtons()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      removePopup();
    };
    document.addEventListener('keydown', escapeHandler, true);

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      storageChangeHandler = (changes, areaName) => {
        if (areaName !== 'local') return;
        const toRefresh = new Set();
        if (changes.agentMailApiKeys || changes.agentMailApiKeyStates || changes.agentMailApiKey) {
          toRefresh.add('agentmail');
        }
        if (changes.apifyApiTokens || changes.apifyTokenStates) {
          toRefresh.add('apify');
        }
        if (changes.redditWebSearchKeys) {
          toRefresh.add('exa');
        }
        if (changes.tregApiKeys || changes.tregApiKeyStates) {
          toRefresh.add('treg');
        }
        if (toRefresh.size > 0) {
          Promise.all(Array.from(toRefresh).map((id) => refreshProvider(id)))
            .then(() => renderAll())
            .catch(() => {});
        }
      };
      chrome.storage.onChanged.addListener(storageChangeHandler);
    }

    const { cards, categoryGroups } = buildCards(grid);
    dom = { card, nav, grid, globalStatus, btnRefresh, btnClose, cards, categoryGroups, focusCardViewport };

    (document.body || document.documentElement).appendChild(host);
    currentHost = host;
    currentShadow = shadow;

    renderAll();
    return shadow;
  }

  async function open() {
    ensureMounted();
    dom?.focusCardViewport();
    await refreshAllProviders();
  }

  window.__ctoolkitTokensPopup = {
    open,
    close: removePopup,
    isOpen: () => Boolean(currentHost && currentHost.isConnected)
  };

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && !window.__ctoolkitTokensListenerAttached) {
    window.__ctoolkitTokensListenerAttached = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === 'tokens_popup_show') {
        open();
        if (typeof sendResponse === 'function') {
          sendResponse({ shown: true });
        }
      }
      return false;
    });
  }
})();
