(() => {
  'use strict';

  const PROVIDER_SPECS = [
    {
      id: 'agentmail',
      title: 'AgentMail',
      description: 'Temporary mailboxes and messages (api.agentmail.to)',
      validationHint: 'Validated on save',
      headerNote: 'Bearer token pool'
    },
    {
      id: 'apify',
      title: 'Apify',
      description: 'Reverse phone lookup pool (api.apify.com)',
      validationHint: 'Validated on use',
      headerNote: 'Multi-key rotation'
    },
    {
      id: 'exa',
      title: 'Exa',
      description: 'Reddit history manual web search fallback (api.exa.ai)',
      validationHint: 'Validated on use',
      headerNote: 'x-api-key pool'
    },
    {
      id: 'tavily',
      title: 'Tavily',
      description: 'Reddit history manual web search fallback (api.tavily.com)',
      validationHint: 'Validated on use',
      headerNote: 'Bearer token pool'
    },
    {
      id: 'treg',
      title: 'Treg',
      description: 'Reddit history opt-in fallback (treg.to/call, :free routes)',
      validationHint: 'Validated on use',
      headerNote: 'X-Treg-Token pool'
    }
  ];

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

  const dom = {
    nav: document.getElementById('providerNav'),
    grid: document.getElementById('providersGrid'),
    globalStatus: document.getElementById('globalStatus'),
    btnRefresh: document.getElementById('btnRefresh'),
    btnClose: document.getElementById('btnClose'),
    cards: new Map()
  };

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
    if (!dom.globalStatus) return;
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
    const cardRef = dom.cards.get(providerId);
    if (!cardRef) return;
    cardRef.feedbackEl.textContent = message || '';
    cardRef.feedbackEl.className = 'card-feedback';
    if (kind) cardRef.feedbackEl.classList.add(kind);
  }

  function renderNav() {
    if (!dom.nav) return;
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
    });
    buttons.push(allBtn);

    for (const spec of PROVIDER_SPECS) {
      const pool = state.pools[spec.id];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `nav-tab${state.activeFilter === spec.id ? ' active' : ''}`;
      btn.setAttribute('aria-pressed', String(state.activeFilter === spec.id));
      btn.textContent = spec.title;
      const count = document.createElement('span');
      count.className = 'nav-count';
      count.textContent = String(pool?.totalCount || 0);
      btn.appendChild(count);
      btn.addEventListener('click', () => {
        state.activeFilter = spec.id;
        renderNav();
        applyFilterVisibility();
      });
      buttons.push(btn);
    }

    dom.nav.replaceChildren(...buttons);
  }

  function applyFilterVisibility() {
    if (!dom.grid) return;
    dom.grid.classList.toggle('single-view', state.activeFilter !== 'all');
    for (const spec of PROVIDER_SPECS) {
      const cardRef = dom.cards.get(spec.id);
      if (!cardRef) continue;
      cardRef.el.hidden = state.activeFilter !== 'all' && state.activeFilter !== spec.id;
    }
  }

  function updateClearButton(providerId) {
    const cardRef = dom.cards.get(providerId);
    if (!cardRef) return;
    const pool = state.pools[providerId];
    const isBusy = Boolean(state.busy[providerId]);
    const armed = Boolean(state.armedClear[providerId]);
    cardRef.clearBtn.disabled = isBusy || !pool || pool.totalCount === 0;
    cardRef.clearBtn.classList.toggle('armed', armed);
    cardRef.clearBtn.textContent = armed ? 'Confirm clear' : 'Clear all';
  }

  function renderProviderCard(providerId) {
    const cardRef = dom.cards.get(providerId);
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

  function renderAll() {
    renderNav();
    for (const spec of PROVIDER_SPECS) {
      renderProviderCard(spec.id);
    }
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
    if (dom.btnRefresh) dom.btnRefresh.disabled = true;
    showGlobalBanner('');
    try {
      const [amRes, apifyRes, wsRes, tregRes] = await Promise.all([
        sendMessage({ action: 'agent_mail_get_key_status' }),
        sendMessage({ action: 'get_apify_token_status' }),
        sendMessage({ action: 'get_reddit_websearch_config' }),
        sendMessage({ action: 'get_treg_token_status' })
      ]);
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
      if (dom.btnRefresh) dom.btnRefresh.disabled = false;
    }
  }

  async function handleAddTokens(providerId) {
    const cardRef = dom.cards.get(providerId);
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

  function buildCards() {
    if (!dom.grid) return;
    const nodes = [];
    for (const spec of PROVIDER_SPECS) {
      const card = document.createElement('section');
      card.className = 'provider-card';
      card.dataset.provider = spec.id;
      card.setAttribute('aria-labelledby', `title-${spec.id}`);

      const header = document.createElement('div');
      header.className = 'card-header';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'card-title-group';
      const titleEl = document.createElement('h2');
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

      const feedbackEl = document.createElement('p');
      feedbackEl.id = `feedback-${spec.id}`;
      feedbackEl.className = 'card-feedback';
      feedbackEl.setAttribute('role', 'status');
      feedbackEl.setAttribute('aria-live', 'polite');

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
      card.appendChild(feedbackEl);

      const listEl = document.createElement('ul');
      listEl.className = 'token-list';
      listEl.setAttribute('aria-label', `${spec.title} token pool`);
      card.appendChild(listEl);

      dom.cards.set(spec.id, {
        el: card,
        statusBadge,
        inputEl,
        addBtn,
        clearBtn,
        feedbackEl,
        listEl
      });
      nodes.push(card);
    }
    dom.grid.replaceChildren(...nodes);
  }

  dom.btnRefresh?.addEventListener('click', () => {
    refreshAllProviders();
  });

  dom.btnClose?.addEventListener('click', () => {
    window.close();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    let disarmedAny = false;
    for (const spec of PROVIDER_SPECS) {
      if (state.armedClear[spec.id]) {
        state.armedClear[spec.id] = false;
        updateClearButton(spec.id);
        setCardFeedback(spec.id, '', '');
        disarmedAny = true;
      }
    }
    if (disarmedAny) {
      event.preventDefault();
    }
  });

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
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
    });
  }

  buildCards();
  renderAll();
  refreshAllProviders();
})();
