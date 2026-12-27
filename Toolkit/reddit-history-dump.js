/* reddit-history-dump.js */
/* Ephemeral modern Reddit user history dumper (async hybrid: Live + PullPush default; manual Arctic Shift + Thinkpol) */

(() => {
  if (window.__TOOLKIT_REDDIT_HISTORY_LOADED__) return;
  window.__TOOLKIT_REDDIT_HISTORY_LOADED__ = true;

  const MODERN_REDDIT_HOSTS = new Set(['www.reddit.com', 'reddit.com', 'sh.reddit.com']);
  const MAX_RETRIES = 2; // User-specified retry count before failing a stream
  const ARCHIVE_PAGE_SIZE = 100; // Documented max size/limit for Arctic Shift & PullPush
  const RENDER_BATCH_SIZE = 20;

  // Empirically grounded per-provider request spacing (from approved feasibility report)
  const PROVIDERS = {
    'reddit-live': { label: 'Live', minIntervalMs: 1200 },
    'arctic-shift': { label: 'Arctic Shift', minIntervalMs: 700 },
    'pullpush': { label: 'PullPush', minIntervalMs: 4000 },
    'thinkpol': { label: 'Thinkpol', minIntervalMs: 0 }
  };

  const DEFAULT_PROVIDER_ORDER = ['reddit-live', 'pullpush'];
  const MANUAL_PROVIDERS = new Set(['arctic-shift', 'thinkpol']);
  const PROVIDER_ORDER = ['reddit-live', 'pullpush', 'arctic-shift', 'thinkpol'];
  const PLACEHOLDER_TEXTS = new Set(['[deleted]', '[removed]', 'removed by reddit', 'deleted by user']);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const THINKPOL_POPOVER_ID = 'toolkit-reddit-thinkpol-popover';

  const state = {
    username: '',
    runId: 0,
    reqSeq: 0,
    running: false,
    activeStreams: 0,
    hasHydratedRun: false,
    manualRunning: {
      'arctic-shift': false,
      'thinkpol': false
    },
    abortController: null,
    abortSignalCleanup: null,
    activeFilter: 'all', // 'all' | 'posts' | 'comments'
    itemsById: new Map(), // key: 't3_<id>' | 't1_<id>'
    rawRecords: null, // populated during active hydration, nulled after unification
    lastRequestAt: {
      'reddit-live': 0,
      'arctic-shift': 0,
      'pullpush': 0,
      'thinkpol': 0
    },
    providerQueues: {
      'reddit-live': Promise.resolve(),
      'arctic-shift': Promise.resolve(),
      'pullpush': Promise.resolve(),
      'thinkpol': Promise.resolve()
    },
    sourceStatus: createEmptySourceStatus(),
    displayLimit: 100,
    pendingRenderRafId: null,
    batchRenderRafId: null,
    renderVersion: 0,
    toastDismissTimer: null,
    toastFocused: false,
    lastKnownPath: location.pathname,
    observer: null,
    popstateHandler: null,
    pagehideHandler: null,
    rootEl: null,
    toastEl: null,
    thinkpolPopoverEl: null,
    thinkpolPopoverOpen: false,
    thinkpolPoolSummary: null,
    thinkpolStatusMsg: '',
    thinkpolStatusKind: ''
  };

  function createEmptySourceStatus() {
    return {
      'reddit-live': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'pullpush': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'arctic-shift': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'thinkpol': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' }
    };
  }

  function resetProviderQueues() {
    state.providerQueues = {
      'reddit-live': Promise.resolve(),
      'arctic-shift': Promise.resolve(),
      'pullpush': Promise.resolve(),
      'thinkpol': Promise.resolve()
    };
  }

  function parseModernUserRoute(pathname = location.pathname, hostname = location.hostname) {
    if (!MODERN_REDDIT_HOSTS.has(String(hostname).toLowerCase())) return null;
    const match = String(pathname).match(/^\/(?:user|u)\/([^/]+)(?:\/([^/]+))?/i);
    if (!match) return null;
    let username = '';
    try {
      username = decodeURIComponent(match[1]).trim();
    } catch {
      return null;
    }
    if (!username || !/^[A-Za-z0-9_-]+$/.test(username)) return null;
    const sub = String(match[2] || '').toLowerCase();
    let tab = 'all';
    if (sub === 'submitted' || sub === 'posts') tab = 'posts';
    else if (sub === 'comments') tab = 'comments';
    return { username, tab };
  }

  function sanitizeHttpUrl(rawUrl, baseOrigin = location.origin) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
    try {
      const parsed = new URL(rawUrl.trim(), baseOrigin);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
      return parsed.href;
    } catch {
      return '';
    }
  }

  function normalizeBase36Id(rawId, expectedPrefix) {
    if (typeof rawId !== 'string' && typeof rawId !== 'number') return '';
    let clean = String(rawId).trim();
    if (!clean) return '';
    if (clean.startsWith(`${expectedPrefix}_`)) {
      clean = clean.slice(expectedPrefix.length + 1);
    } else if (/^t[1-6]_/.test(clean)) {
      clean = clean.slice(3);
    }
    if (!/^[a-z0-9]+$/i.test(clean)) return '';
    return clean.toLowerCase();
  }

  function isPlaceholderText(text) {
    const trimmed = String(text || '').trim().toLowerCase();
    return !trimmed || PLACEHOLDER_TEXTS.has(trimmed);
  }

  function parseEditedUtc(rawEdited) {
    if (typeof rawEdited === 'number' && Number.isFinite(rawEdited) && rawEdited > 0) {
      return rawEdited;
    }
    if (typeof rawEdited === 'string' && rawEdited.trim() && rawEdited.trim().toLowerCase() !== 'false') {
      const num = Number(rawEdited);
      if (Number.isFinite(num) && num > 0) return num;
    }
    return 0;
  }

  function parseTimestampAttr(raw) {
    if (raw === null || raw === undefined) return 0;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw >= 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
    }
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed.toLowerCase() === 'false') return 0;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric >= 1e12 ? Math.floor(numeric / 1000) : Math.floor(numeric);
    }
    const parsedMs = Date.parse(trimmed);
    return Number.isFinite(parsedMs) && parsedMs > 0 ? Math.floor(parsedMs / 1000) : 0;
  }

  function parseOptionalNumber(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }

  function getEffectiveTimestamp(record) {
    const created = Number.isFinite(record?.createdUtc) ? record.createdUtc : 0;
    const edited = Number.isFinite(record?.editedUtc) ? record.editedUtc : 0;
    return Math.max(created, edited);
  }

  function formatRelativeTime(createdUtc) {
    if (!Number.isFinite(createdUtc) || createdUtc <= 0) return 'unknown time';
    const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - createdUtc));
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return `${diffDay}d ago`;
    const diffMo = Math.floor(diffDay / 30);
    if (diffMo < 12) return `${diffMo}mo ago`;
    const diffYr = Math.floor(diffDay / 365);
    return `${diffYr}y ago`;
  }

  function formatIsoTime(createdUtc) {
    if (!Number.isFinite(createdUtc) || createdUtc <= 0) return '';
    try {
      return new Date(createdUtc * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    } catch {
      return '';
    }
  }

  function formatScore(score) {
    if (score === null || score === undefined || !Number.isFinite(Number(score))) return '';
    const n = Number(score);
    if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(n);
  }

  function abortableSleep(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function acquireProviderSlot(providerKey, signal, runId) {
    const prev = state.providerQueues[providerKey] || Promise.resolve();
    let release;
    const slotDone = new Promise((resolve) => { release = resolve; });
    state.providerQueues[providerKey] = slotDone;

    try {
      await prev;
      if (signal.aborted || runId !== state.runId) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const provider = PROVIDERS[providerKey];
      if (provider) {
        const elapsed = Date.now() - (state.lastRequestAt[providerKey] || 0);
        const waitMs = provider.minIntervalMs - elapsed;
        if (waitMs > 0) {
          await abortableSleep(waitMs, signal);
        }
        if (signal.aborted || runId !== state.runId) {
          throw new DOMException('Aborted', 'AbortError');
        }
        state.lastRequestAt[providerKey] = Date.now();
      }
    } finally {
      release();
    }
  }

  async function enqueueProviderRequest(providerKey, task, signal, runId) {
    await acquireProviderSlot(providerKey, signal, runId);
    if (signal.aborted || runId !== state.runId) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return task();
  }

  function sendAbortToBackground(runId) {
    try {
      chrome.runtime.sendMessage({ action: 'reddit_history_abort', runId }, () => {
        if (chrome.runtime.lastError) return;
      });
    } catch {}
  }

  function proxyArchiveFetch(url, runId, signal) {
    if (signal?.aborted || runId !== state.runId) {
      return Promise.resolve({
        ok: false,
        aborted: true,
        status: 0,
        retryAfterMs: 0,
        cfCacheStatus: '',
        contentType: '',
        json: null,
        error: 'Aborted'
      });
    }
    const requestId = `${runId}-${++state.reqSeq}`;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(payload);
      };
      const onAbort = () => {
        finish({
          ok: false,
          aborted: true,
          status: 0,
          retryAfterMs: 0,
          cfCacheStatus: '',
          contentType: '',
          json: null,
          error: 'Aborted'
        });
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      try {
        chrome.runtime.sendMessage({ action: 'reddit_history_fetch', url, requestId, runId }, (response) => {
          if (chrome.runtime.lastError) {
            finish({
              ok: false,
              aborted: Boolean(signal?.aborted),
              status: 0,
              retryAfterMs: 0,
              cfCacheStatus: '',
              contentType: '',
              json: null,
              error: chrome.runtime.lastError.message || 'IPC error'
            });
            return;
          }
          finish(response || {
            ok: false,
            aborted: false,
            status: 0,
            retryAfterMs: 0,
            cfCacheStatus: '',
            contentType: '',
            json: null,
            error: 'Empty proxy response'
          });
        });
      } catch (err) {
        finish({
          ok: false,
          aborted: false,
          status: 0,
          retryAfterMs: 0,
          cfCacheStatus: '',
          contentType: '',
          json: null,
          error: err?.message || 'sendMessage failed'
        });
      }
    });
  }

  function sendPoolMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'IPC error' });
            return;
          }
          resolve(response || { ok: false, error: 'Empty response' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'sendMessage failed' });
      }
    });
  }

  function proxyThinkpolFetch(username, runId, signal) {
    if (signal?.aborted || runId !== state.runId) {
      return Promise.resolve({
        ok: false,
        aborted: true,
        csvText: '',
        notFound: false,
        usedTokenSuffix: '',
        rolledOverCount: 0,
        allFatalAuthOrQuota: false,
        tokenPool: null,
        error: 'Aborted'
      });
    }
    const requestId = `${runId}-${++state.reqSeq}`;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(payload);
      };
      const onAbort = () => {
        finish({
          ok: false,
          aborted: true,
          csvText: '',
          notFound: false,
          usedTokenSuffix: '',
          rolledOverCount: 0,
          allFatalAuthOrQuota: false,
          tokenPool: null,
          error: 'Aborted'
        });
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      try {
        chrome.runtime.sendMessage({ action: 'reddit_history_thinkpol_fetch', username, requestId, runId }, (response) => {
          if (chrome.runtime.lastError) {
            finish({
              ok: false,
              aborted: Boolean(signal?.aborted),
              csvText: '',
              notFound: false,
              usedTokenSuffix: '',
              rolledOverCount: 0,
              allFatalAuthOrQuota: false,
              tokenPool: null,
              error: chrome.runtime.lastError.message || 'IPC error'
            });
            return;
          }
          finish(response || {
            ok: false,
            aborted: false,
            csvText: '',
            notFound: false,
            usedTokenSuffix: '',
            rolledOverCount: 0,
            allFatalAuthOrQuota: false,
            tokenPool: null,
            error: 'Empty Thinkpol proxy response'
          });
        });
      } catch (err) {
        finish({
          ok: false,
          aborted: false,
          csvText: '',
          notFound: false,
          usedTokenSuffix: '',
          rolledOverCount: 0,
          allFatalAuthOrQuota: false,
          tokenPool: null,
          error: err?.message || 'sendMessage failed'
        });
      }
    });
  }

  function parseRetryAfterMs(headerValue) {
    if (!headerValue) return 0;
    const trimmed = String(headerValue).trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric * 1000);
    const dateMs = Date.parse(trimmed);
    if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
    return 0;
  }

  function isChallengeHtml(text) {
    const raw = String(text || '');
    const sample = raw.slice(0, 4000).toLowerCase();
    if (
      sample.includes('cf-challenge') ||
      sample.includes('challenge-platform') ||
      sample.includes('just a moment') ||
      sample.includes('blocked by network security') ||
      sample.includes('whoa there, pardner')
    ) {
      return true;
    }
    if (sample.includes('js_challenge') || raw.toLowerCase().includes('name="js_challenge"')) {
      const lower = raw.toLowerCase();
      if (
        !lower.includes('<shreddit-post') &&
        !lower.includes('<shreddit-profile-comment') &&
        !lower.includes('<shreddit-comment')
      ) {
        return true;
      }
    }
    return false;
  }

  async function sameOriginFetch(url, accept, signal) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: accept },
        signal
      });
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const text = await res.text();
      if (!res.ok) {
        return { ok: false, aborted: false, status: res.status, retryAfterMs, contentType, text, error: `HTTP ${res.status}` };
      }
      if (isChallengeHtml(text)) {
        return { ok: false, aborted: false, status: res.status, retryAfterMs, contentType, text: '', error: 'Challenge page' };
      }
      return { ok: true, aborted: false, status: res.status, retryAfterMs, contentType, text, error: '' };
    } catch (err) {
      const aborted = err?.name === 'AbortError' || Boolean(signal?.aborted);
      return {
        ok: false,
        aborted,
        status: 0,
        retryAfterMs: 0,
        contentType: '',
        text: '',
        error: aborted ? 'Aborted' : (err?.message || 'Network error')
      };
    }
  }

  async function fetchWithRetry(providerKey, executor, signal, runId, onRetry) {
    let lastError = 'Request failed';
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (signal.aborted || runId !== state.runId) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const result = await enqueueProviderRequest(providerKey, executor, signal, runId);
      if (signal.aborted || runId !== state.runId || result?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (result.ok) return result;
      lastError = result.error || `HTTP ${result.status || 0}`;
      if (attempt < MAX_RETRIES) {
        const waitMs = result.retryAfterMs > 0
          ? result.retryAfterMs
          : PROVIDERS[providerKey].minIntervalMs * (attempt + 1);
        if (onRetry) onRetry(attempt + 1, lastError, waitMs);
        await abortableSleep(waitMs, signal);
      }
    }
    return { ok: false, aborted: false, error: lastError };
  }

  function mergeTwoRecords(existing, incoming) {
    const existingTs = getEffectiveTimestamp(existing);
    const incomingTs = getEffectiveTimestamp(incoming);
    const incomingIsNewer =
      incomingTs > existingTs ||
      (incomingTs === existingTs && incoming.source === 'reddit-live' && existing.source !== 'reddit-live');

    const winner = incomingIsNewer ? incoming : existing;
    const loser = incomingIsNewer ? existing : incoming;

    const mergedSources = new Set(existing.sources || [existing.source]);
    if (incoming.sources) {
      for (const s of incoming.sources) mergedSources.add(s);
    } else if (incoming.source) {
      mergedSources.add(incoming.source);
    }

    const title = !isPlaceholderText(winner.title)
      ? winner.title
      : (!isPlaceholderText(loser.title) ? loser.title : (winner.title || loser.title));

    const winnerHasRealBody = !isPlaceholderText(winner.body);
    const loserHasRealBody = !isPlaceholderText(loser.body);
    const body = winnerHasRealBody
      ? winner.body
      : (loserHasRealBody ? loser.body : (winner.body || loser.body));
    const deleted = winnerHasRealBody || loserHasRealBody ? false : Boolean(winner.deleted && loser.deleted);

    const score = Number.isFinite(winner.score) ? winner.score : (Number.isFinite(loser.score) ? loser.score : null);
    const numComments = Number.isFinite(winner.numComments)
      ? winner.numComments
      : (Number.isFinite(loser.numComments) ? loser.numComments : null);

    return {
      kind: winner.kind || loser.kind,
      id: winner.id || loser.id,
      fullname: winner.fullname || loser.fullname,
      author: winner.author || loser.author,
      subreddit: winner.subreddit || loser.subreddit,
      title,
      body,
      linkTitle: winner.linkTitle || loser.linkTitle,
      externalUrl: winner.externalUrl || loser.externalUrl,
      permalink: winner.permalink || loser.permalink,
      score,
      numComments,
      createdUtc: Math.max(winner.createdUtc || 0, loser.createdUtc || 0),
      editedUtc: Math.max(winner.editedUtc || 0, loser.editedUtc || 0),
      deleted,
      source: winner.source || loser.source,
      sources: mergedSources
    };
  }

  function recordHydratedItem(raw, runId) {
    if (!raw || !raw.fullname || runId !== state.runId) return false;
    if (Array.isArray(state.rawRecords)) {
      state.rawRecords.push(raw);
    }
    const existing = state.itemsById.get(raw.fullname);
    if (!existing) {
      state.itemsById.set(raw.fullname, {
        ...raw,
        sources: new Set([raw.source])
      });
      return true;
    }
    state.itemsById.set(raw.fullname, mergeTwoRecords(existing, raw));
    return false;
  }

  function unifyHydratedRecords(records) {
    const unified = new Map();
    if (!Array.isArray(records)) return unified;
    // Sort oldest -> newest by latest available timestamp so newest record wins ties cleanly
    const ordered = records.slice().sort((a, b) => {
      const diff = getEffectiveTimestamp(a) - getEffectiveTimestamp(b);
      if (diff !== 0) return diff;
      const createdDiff = (a.createdUtc || 0) - (b.createdUtc || 0);
      if (createdDiff !== 0) return createdDiff;
      if (a.source === 'reddit-live' && b.source !== 'reddit-live') return 1;
      if (b.source === 'reddit-live' && a.source !== 'reddit-live') return -1;
      return 0;
    });
    for (const rec of ordered) {
      if (!rec || !rec.fullname) continue;
      const prev = unified.get(rec.fullname);
      if (!prev) {
        const seededSources = rec.sources instanceof Set
          ? new Set(rec.sources)
          : (Array.isArray(rec.sources) ? new Set(rec.sources) : new Set([rec.source]));
        unified.set(rec.fullname, {
          ...rec,
          sources: seededSources
        });
      } else {
        unified.set(rec.fullname, mergeTwoRecords(prev, rec));
      }
    }
    return unified;
  }

  function normalizeArchivePost(item, source) {
    const id = normalizeBase36Id(item?.id || item?.name, 't3');
    if (!id) return null;
    const selftext = typeof item?.selftext === 'string' ? item.selftext : '';
    const title = typeof item?.title === 'string' ? item.title : '';
    const permalinkRaw = typeof item?.permalink === 'string' ? item.permalink : '';
    const permalink = permalinkRaw
      ? sanitizeHttpUrl(permalinkRaw.startsWith('/') ? `https://www.reddit.com${permalinkRaw}` : permalinkRaw)
      : `https://www.reddit.com/comments/${id}/`;
    const urlField = typeof item?.url === 'string' ? sanitizeHttpUrl(item.url) : '';
    const externalUrl = urlField && !urlField.includes(`/comments/${id}`) ? urlField : '';
    const deleted = (isPlaceholderText(selftext) && Boolean(selftext))
      || Boolean(item?.removed_by_category)
      || isPlaceholderText(title);
    const createdUtc = Number(item?.created_utc || 0);
    return {
      kind: 'post',
      id,
      fullname: `t3_${id}`,
      author: String(item?.author || ''),
      subreddit: String(item?.subreddit || '').replace(/^r\//i, ''),
      title: title || '(untitled post)',
      body: selftext,
      linkTitle: '',
      externalUrl,
      permalink,
      score: Number.isFinite(Number(item?.score)) ? Number(item.score) : null,
      numComments: Number.isFinite(Number(item?.num_comments)) ? Number(item.num_comments) : null,
      createdUtc: Number.isFinite(createdUtc) ? createdUtc : 0,
      editedUtc: parseEditedUtc(item?.edited),
      deleted,
      source
    };
  }

  function normalizeArchiveComment(item, source) {
    const id = normalizeBase36Id(item?.id || item?.name, 't1');
    if (!id) return null;
    const body = typeof item?.body === 'string' ? item.body : '';
    const linkId = normalizeBase36Id(item?.link_id, 't3');
    const permalinkRaw = typeof item?.permalink === 'string' ? item.permalink : '';
    const permalink = permalinkRaw
      ? sanitizeHttpUrl(permalinkRaw.startsWith('/') ? `https://www.reddit.com${permalinkRaw}` : permalinkRaw)
      : (linkId ? `https://www.reddit.com/comments/${linkId}/_/${id}/` : '');
    const deleted = isPlaceholderText(body) || item?.collapsed_reason_code === 'DELETED';
    const createdUtc = Number(item?.created_utc || 0);
    return {
      kind: 'comment',
      id,
      fullname: `t1_${id}`,
      author: String(item?.author || ''),
      subreddit: String(item?.subreddit || '').replace(/^r\//i, ''),
      title: '',
      body,
      linkTitle: typeof item?.link_title === 'string' ? item.link_title : '',
      externalUrl: '',
      permalink,
      score: Number.isFinite(Number(item?.score)) ? Number(item.score) : null,
      numComments: null,
      createdUtc: Number.isFinite(createdUtc) ? createdUtc : 0,
      editedUtc: parseEditedUtc(item?.edited),
      deleted,
      source
    };
  }

  function parseThinkpolTimestamp(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return 0;
    const direct = parseTimestampAttr(trimmed);
    if (direct > 0) return direct;
    // Documented Thinkpol Go format: '15:04 January 2006' (no day-of-month; anchor to day 01 UTC)
    const match = trimmed.match(/^(\d{1,2}):(\d{2})\s+([A-Za-z]+)\s+(\d{4})$/);
    if (match) {
      const ms = Date.parse(`01 ${match[3]} ${match[4]} ${match[1].padStart(2, '0')}:${match[2]}:00 UTC`);
      if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
    }
    const dmy = trimmed.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
    if (dmy) {
      const hh = (dmy[4] || '00').padStart(2, '0');
      const mm = (dmy[5] || '00').padStart(2, '0');
      const ms = Date.parse(`${dmy[1].padStart(2, '0')} ${dmy[2]} ${dmy[3]} ${hh}:${mm}:00 UTC`);
      if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
    }
    return 0;
  }

  function parseSemicolonCsvRows(csvText) {
    const text = String(csvText || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ';') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') i += 1;
        row.push(field);
        field = '';
        if (row.some((c) => c.length > 0)) rows.push(row);
        row = [];
      } else if (ch === '\n') {
        row.push(field);
        field = '';
        if (row.some((c) => c.length > 0)) rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.some((c) => c.length > 0)) rows.push(row);
    }
    return rows;
  }

  function parseThinkpolCsv(csvText, username) {
    const rows = parseSemicolonCsvRows(csvText);
    const items = [];
    const seen = new Set();

    for (let idx = 0; idx < rows.length; idx++) {
      const cols = rows[idx];
      if (cols.length < 2) continue;
      const rawText = String(cols[0] || '').trim();
      const rawIdCell = String(cols[1] || '').trim();
      const rawTime = String(cols[2] || '').trim();
      const rawSub = String(cols[3] || '').trim().replace(/^r\//i, '');

      // Skip optional CSV header row if present
      if (idx === 0 && /^(text|comment|body)$/i.test(rawText) && /^(id|comment_id)$/i.test(rawIdCell)) {
        continue;
      }

      const unwrappedId = rawIdCell.replace(/^\[(.*)\]$/, '$1').trim();
      const isPostFullname = /^t3_/i.test(unwrappedId);
      const id = normalizeBase36Id(unwrappedId, isPostFullname ? 't3' : 't1');
      if (!id) continue;

      const prefix = isPostFullname ? 't3' : 't1';
      const fullname = `${prefix}_${id}`;
      if (seen.has(fullname)) continue;
      seen.add(fullname);

      let linkTitle = '';
      let body = rawText;
      const titlePrefixMatch = rawText.match(/^\[([^\]]+)\]\s+([\s\S]*)$/);
      if (titlePrefixMatch) {
        linkTitle = titlePrefixMatch[1].trim();
        body = titlePrefixMatch[2].trim();
      }

      const createdUtc = parseThinkpolTimestamp(rawTime);
      const deleted = isPlaceholderText(body) && !linkTitle;
      const subreddit = rawSub;

      if (isPostFullname) {
        const permalink = subreddit
          ? `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/comments/${id}/`
          : `https://www.reddit.com/comments/${id}/`;
        items.push({
          kind: 'post',
          id,
          fullname,
          author: username,
          subreddit,
          title: linkTitle || body || '(untitled post)',
          body: linkTitle ? body : '',
          linkTitle: '',
          externalUrl: '',
          permalink,
          score: null,
          numComments: null,
          createdUtc,
          editedUtc: 0,
          deleted: isPlaceholderText(linkTitle || body),
          source: 'thinkpol'
        });
      } else {
        items.push({
          kind: 'comment',
          id,
          fullname,
          author: username,
          subreddit,
          title: '',
          body,
          linkTitle,
          externalUrl: '',
          permalink: '',
          score: null,
          numComments: null,
          createdUtc,
          editedUtc: 0,
          deleted,
          source: 'thinkpol'
        });
      }
    }

    return items;
  }

  const SHREDDIT_COMMENT_OWNER_SEL = 'shreddit-profile-comment, shreddit-comment, [data-testid="search-comment"]';
  const SHREDDIT_POST_OWNER_SEL = 'shreddit-post, article[data-post-id], [data-testid="search-post-unit"]';
  const SHREDDIT_SKIP_SEL = 'shreddit-ad-post, search-ad-unit, shreddit-comments-page-ad, #toolkit-reddit-history-root';

  function findScopedElement(root, selector, ownerSelector) {
    const candidates = root.querySelectorAll(selector);
    for (const cand of candidates) {
      if (cand.closest(SHREDDIT_SKIP_SEL)) continue;
      const owner = cand.closest(ownerSelector);
      if (!owner || owner === root) return cand;
    }
    return null;
  }

  function extractNextPartialUrl(doc) {
    const partials = doc.querySelectorAll('faceplate-partial[src]');
    for (const partial of partials) {
      const src = partial.getAttribute('src') || '';
      if (
        src.includes('/svc/shreddit/search') ||
        src.includes('/svc/shreddit/profiles/') ||
        src.includes('cursor=') ||
        src.includes('after=')
      ) {
        const sanitized = sanitizeHttpUrl(src, location.origin);
        if (sanitized) return sanitized;
      }
    }
    const nextAnchor = doc.querySelector('a[rel="next"][href]');
    if (nextAnchor) {
      return sanitizeHttpUrl(nextAnchor.getAttribute('href') || '', location.origin);
    }
    return '';
  }

  function parseShredditPostsFromDoc(doc, targetUserLower) {
    const items = [];
    const seenLocal = new Set();

    const postNodes = doc.querySelectorAll(
      'shreddit-post, article[data-post-id], search-telemetry-tracker[data-testid="search-sdui-post"], [data-testid="search-post-unit"], [data-testid="post-title"]'
    );
    for (const node of postNodes) {
      if (node.closest(SHREDDIT_SKIP_SEL)) continue;
      const postEl = node.matches(SHREDDIT_POST_OWNER_SEL)
        ? node
        : (node.closest('shreddit-post, article[data-post-id], [data-testid="search-sdui-post"], [data-testid="search-post-unit"], search-telemetry-tracker, article') || node);
      if (postEl.closest(SHREDDIT_SKIP_SEL)) continue;

      const titleLink = findScopedElement(postEl, 'a[data-testid="post-title"], a[data-testid="post-title-text"], [slot="title"] a, a[href*="/comments/"]', SHREDDIT_POST_OWNER_SEL)
        || (node.matches('a[href*="/comments/"]') ? node : null);
      const href = postEl.getAttribute('permalink') || titleLink?.getAttribute('href') || '';
      const idMatch = href.match(/\/comments\/([a-z0-9]+)/i);
      const rawId = postEl.getAttribute('data-post-id') || postEl.getAttribute('id') || (idMatch ? idMatch[1] : '');
      const id = normalizeBase36Id(rawId, 't3');
      if (!id || seenLocal.has(id)) continue;

      const authorAttr = (postEl.getAttribute('author') || '').trim().replace(/^u\//i, '');
      if (authorAttr && authorAttr.toLowerCase() !== targetUserLower) continue;

      seenLocal.add(id);
      const subMatch = href.match(/\/r\/([^/]+)/i);
      const subreddit = (
        postEl.getAttribute('subreddit-prefixed-name') ||
        postEl.getAttribute('subreddit') ||
        (subMatch ? subMatch[1] : '')
      ).replace(/^r\//i, '');

      let createdUtc = parseTimestampAttr(postEl.getAttribute('created-timestamp'));
      if (!createdUtc) {
        const timeEl = findScopedElement(postEl, 'faceplate-timeago time, time[datetime]', SHREDDIT_POST_OWNER_SEL);
        if (timeEl) createdUtc = parseTimestampAttr(timeEl.getAttribute('datetime'));
      }
      const editedUtc = parseTimestampAttr(postEl.getAttribute('edited-timestamp'));

      const title = (postEl.getAttribute('post-title') || titleLink?.textContent || '').trim();
      const bodyEl = findScopedElement(postEl, '[slot="text-body"], [data-click-id="text"], [data-testid="post-body"]', SHREDDIT_POST_OWNER_SEL);
      const body = (bodyEl?.textContent || '').trim();

      const rawContentHref = postEl.getAttribute('content-href') || postEl.getAttribute('url') || '';
      const contentUrl = sanitizeHttpUrl(rawContentHref, location.origin);
      const externalUrl = contentUrl && !contentUrl.includes(`/comments/${id}`) ? contentUrl : '';

      const postType = String(postEl.getAttribute('post-type') || '').toLowerCase();
      const deleted = postType === 'removed'
        || (Boolean(title) && isPlaceholderText(title))
        || (Boolean(body) && isPlaceholderText(body));

      items.push({
        kind: 'post',
        id,
        fullname: `t3_${id}`,
        author: authorAttr || state.username,
        subreddit,
        title: title || '(untitled post)',
        body,
        linkTitle: '',
        externalUrl,
        permalink: sanitizeHttpUrl(href.startsWith('/') ? `https://www.reddit.com${href}` : href),
        score: parseOptionalNumber(postEl.getAttribute('score')),
        numComments: parseOptionalNumber(postEl.getAttribute('comment-count')),
        createdUtc,
        editedUtc,
        deleted,
        source: 'reddit-live'
      });
    }

    return { items, nextUrl: extractNextPartialUrl(doc) };
  }

  function parseShredditPostsHtml(htmlText, targetUserLower) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    return parseShredditPostsFromDoc(doc, targetUserLower);
  }

  function parseShredditCommentsFromDoc(doc, targetUserLower) {
    const items = [];
    const seenLocal = new Set();

    const containers = doc.querySelectorAll(
      'shreddit-profile-comment, [data-testid="search-comment"], search-telemetry-tracker, div[id^="comment-"], shreddit-comment'
    );
    for (const el of containers) {
      if (el.closest(SHREDDIT_SKIP_SEL)) continue;
      if (el.matches('search-telemetry-tracker') && el.querySelector(SHREDDIT_COMMENT_OWNER_SEL)) continue;

      const commentLink = findScopedElement(el, 'a[href*="/comment/"], a[href*="/comments/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const href = el.getAttribute('permalink') || el.getAttribute('href') || commentLink?.getAttribute('href') || '';
      const commentIdMatch = href.match(/\/comment\/([a-z0-9]+)/i) || href.match(/\/comments\/[a-z0-9]+\/[^/]+\/([a-z0-9]+)/i);
      const elIdSuffix = el.id && el.id.startsWith('comment-') ? el.id.slice(8) : '';
      const rawId = el.getAttribute('thingid') || el.getAttribute('comment-id') || (commentIdMatch ? commentIdMatch[1] : '') || elIdSuffix;
      const id = normalizeBase36Id(rawId, 't1');
      if (!id || seenLocal.has(id)) continue;

      const authorEl = findScopedElement(el, 'a[href^="/user/"], a[href^="/u/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const authorAttr = (el.getAttribute('author') || authorEl?.textContent || '').trim().replace(/^u\//i, '');
      if (authorAttr && authorAttr.toLowerCase() !== targetUserLower) continue;

      const bodyNode = findScopedElement(el, '[slot="comment"], [data-testid="comment-body"], [id$="-comment-rtjson-content"], p', SHREDDIT_COMMENT_OWNER_SEL);
      const body = (bodyNode?.textContent || '').trim();
      if (!body && !commentIdMatch && !el.matches('shreddit-profile-comment')) continue;

      seenLocal.add(id);
      const subMatch = href.match(/\/r\/([^/]+)/i);
      const subEl = findScopedElement(el, 'a[href^="/r/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const subreddit = (
        el.getAttribute('subreddit-prefixed-name') ||
        el.getAttribute('subreddit') ||
        (subMatch ? subMatch[1] : (subEl?.textContent || ''))
      ).trim().replace(/^r\//i, '');

      const threadLink = findScopedElement(el, 'a[data-testid="post-title"], h2 a[href*="/comments/"], h3 a[href*="/comments/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const linkTitle = (el.getAttribute('post-title') || threadLink?.textContent || '').trim();

      let createdUtc = parseTimestampAttr(el.getAttribute('created-timestamp'));
      if (!createdUtc) {
        const timeEl = findScopedElement(el, 'faceplate-timeago time, time[datetime]', SHREDDIT_COMMENT_OWNER_SEL);
        if (timeEl) createdUtc = parseTimestampAttr(timeEl.getAttribute('datetime'));
      }
      const editedUtc = parseTimestampAttr(el.getAttribute('edited-timestamp'));

      const deleted = isPlaceholderText(body) || el.hasAttribute('is-removed') || el.hasAttribute('is-deleted');

      items.push({
        kind: 'comment',
        id,
        fullname: `t1_${id}`,
        author: authorAttr || state.username,
        subreddit,
        title: '',
        body,
        linkTitle,
        externalUrl: '',
        permalink: sanitizeHttpUrl(href.startsWith('/') ? `https://www.reddit.com${href}` : href),
        score: parseOptionalNumber(el.getAttribute('score')),
        numComments: null,
        createdUtc,
        editedUtc,
        deleted,
        source: 'reddit-live'
      });
    }

    return { items, nextUrl: extractNextPartialUrl(doc) };
  }

  function parseShredditCommentsHtml(htmlText, targetUserLower) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    return parseShredditCommentsFromDoc(doc, targetUserLower);
  }

  function setStreamStatus(providerKey, statusKey, statusValue, detail = '') {
    const entry = state.sourceStatus[providerKey];
    if (!entry) return;
    entry[statusKey] = statusValue;
    const detailKey = statusKey === 'posts' ? 'postDetail' : 'commentDetail';
    entry[detailKey] = detail;
    updateHeaderAndSources();
  }

  function bumpStreamCount(providerKey, statusKey, delta) {
    const entry = state.sourceStatus[providerKey];
    if (!entry || delta <= 0) return;
    const countKey = statusKey === 'posts' ? 'postCount' : 'commentCount';
    entry[countKey] += delta;
  }

  function refreshActiveToast(username) {
    if (!state.running) return;
    const activeLabels = [];
    for (const key of PROVIDER_ORDER) {
      const st = state.sourceStatus[key];
      if (st.posts === 'active' || st.comments === 'active') {
        activeLabels.push(PROVIDERS[key].label);
      }
    }
    const label = activeLabels.length > 0 ? activeLabels.join(' + ') : 'starting';
    updateToast(`Reddit history: u/${username} | ${label} | ${countsLabel()}`, 'active');
  }

  async function runRedditLiveProvider(kind, username, signal, runId) {
    const targetLower = username.toLowerCase();
    const statusKey = kind === 'post' ? 'posts' : 'comments';
    setStreamStatus('reddit-live', statusKey, 'active', '');
    refreshActiveToast(username);

    const seenIds = new Set();
    const recordUniqueBatch = (items) => {
      let added = 0;
      for (const item of items) {
        if (!item || !item.fullname) continue;
        recordHydratedItem(item, runId);
        if (!seenIds.has(item.fullname)) {
          seenIds.add(item.fullname);
          added += 1;
        }
      }
      if (added > 0) {
        bumpStreamCount('reddit-live', statusKey, added);
        scheduleRender();
        refreshActiveToast(username);
      }
      return added;
    };

    // Step 0: Parse live items already rendered in the open profile viewport (zero network cost)
    const activeDomParsed = kind === 'post'
      ? parseShredditPostsFromDoc(document, targetLower)
      : parseShredditCommentsFromDoc(document, targetLower);
    if (activeDomParsed.items.length > 0) {
      recordUniqueBatch(activeDomParsed.items);
    }

    const visitedUrls = new Set();
    let lastError = '';

    const crawlShredditHtml = async (startUrl) => {
      let currentUrl = startUrl;
      let pagesOk = 0;
      let totalAdded = 0;
      while (currentUrl && !visitedUrls.has(currentUrl)) {
        if (signal.aborted || runId !== state.runId) {
          return { aborted: true, ok: false, pagesOk, totalAdded, error: 'Aborted' };
        }
        visitedUrls.add(currentUrl);

        const res = await fetchWithRetry(
          'reddit-live',
          () => sameOriginFetch(currentUrl, 'text/html,application/xhtml+xml', signal),
          signal,
          runId
        );
        if (signal.aborted || runId !== state.runId) {
          return { aborted: true, ok: false, pagesOk, totalAdded, error: 'Aborted' };
        }

        if (!res.ok) {
          return { aborted: false, ok: false, pagesOk, totalAdded, error: res.error || 'Request failed' };
        }

        pagesOk += 1;
        const parsed = kind === 'post'
          ? parseShredditPostsHtml(res.text, targetLower)
          : parseShredditCommentsHtml(res.text, targetLower);

        totalAdded += recordUniqueBatch(parsed.items);
        if (!parsed.nextUrl || !parsed.nextUrl.startsWith(location.origin)) {
          break;
        }
        currentUrl = parsed.nextUrl;
      }
      return { aborted: false, ok: true, pagesOk, totalAdded, error: '' };
    };

    // Step 1: Profile listing HTML yields <shreddit-profile-comment> real scores and edited timestamps
    const profileSegment = kind === 'post' ? 'submitted' : 'comments';
    const profileUrlObj = new URL(`/user/${encodeURIComponent(username)}/${profileSegment}/`, location.origin);
    profileUrlObj.searchParams.set('sort', 'new');
    const listingRes = await crawlShredditHtml(profileUrlObj.toString());
    if (listingRes.aborted || signal.aborted || runId !== state.runId) return false;
    if (listingRes.ok && listingRes.totalAdded > 0) {
      setStreamStatus('reddit-live', statusKey, 'ok', '');
      return true;
    }
    if (!listingRes.ok) {
      lastError = listingRes.error;
      if (listingRes.pagesOk > 0) {
        setStreamStatus('reddit-live', statusKey, 'error', lastError);
        return false;
      }
    }

    // Step 2: Fallback for posts via /search.json when profile listing is empty or unavailable
    if (kind === 'post') {
      let after = '';
      let page = 0;
      let searchJsonOk = true;

      while (true) {
        if (signal.aborted || runId !== state.runId) return false;
        page += 1;

        const url = new URL('/search.json', location.origin);
        url.searchParams.set('q', `author:${username}`);
        url.searchParams.set('sort', 'new');
        url.searchParams.set('limit', String(ARCHIVE_PAGE_SIZE));
        url.searchParams.set('raw_json', '1');
        if (after) url.searchParams.set('after', after);

        const res = await fetchWithRetry(
          'reddit-live',
          () => sameOriginFetch(url.toString(), 'application/json', signal),
          signal,
          runId
        );
        if (signal.aborted || runId !== state.runId) return false;

        if (!res.ok) {
          lastError = res.error || 'Request failed';
          if (page === 1) {
            searchJsonOk = false;
            break;
          }
          setStreamStatus('reddit-live', statusKey, 'error', lastError);
          return false;
        }

        let payload = null;
        try {
          payload = JSON.parse(res.text);
        } catch {
          lastError = 'Non-JSON';
          if (page === 1) {
            searchJsonOk = false;
            break;
          }
          setStreamStatus('reddit-live', statusKey, 'error', lastError);
          return false;
        }

        const children = Array.isArray(payload?.data?.children) ? payload.data.children : [];
        const batch = [];
        for (const child of children) {
          if (child?.kind !== 't3' || !child.data) continue;
          if (String(child.data.author || '').toLowerCase() !== targetLower) continue;
          const normalized = normalizeArchivePost(child.data, 'reddit-live');
          if (normalized) batch.push(normalized);
        }
        recordUniqueBatch(batch);

        const nextAfter = typeof payload?.data?.after === 'string' ? payload.data.after : '';
        if (!nextAfter || nextAfter === after || children.length === 0) {
          break;
        }
        after = nextAfter;
      }

      if (searchJsonOk) {
        setStreamStatus('reddit-live', statusKey, 'ok', '');
        return true;
      }
    }

    // Step 3: Fallback via /svc/shreddit/search/
    const searchType = kind === 'post' ? 'posts' : 'comments';
    const searchUrlObj = new URL('/svc/shreddit/search/', location.origin);
    searchUrlObj.searchParams.set('q', `author:${username}`);
    searchUrlObj.searchParams.set('type', searchType);
    searchUrlObj.searchParams.set('sort', 'new');
    const searchRes = await crawlShredditHtml(searchUrlObj.toString());
    if (searchRes.aborted || signal.aborted || runId !== state.runId) return false;
    if (!searchRes.ok) {
      setStreamStatus('reddit-live', statusKey, 'error', searchRes.error || lastError || 'Request failed');
      return false;
    }

    setStreamStatus('reddit-live', statusKey, 'ok', '');
    return true;
  }

  async function runArcticShiftProvider(kind, username, signal, runId) {
    const statusKey = kind === 'post' ? 'posts' : 'comments';
    const endpoint = kind === 'post'
      ? 'https://arctic-shift.photon-reddit.com/api/posts/search'
      : 'https://arctic-shift.photon-reddit.com/api/comments/search';

    setStreamStatus('arctic-shift', statusKey, 'active', '');
    refreshActiveToast(username);

    let before = null;
    const seenIds = new Set();

    while (true) {
      if (signal.aborted || runId !== state.runId) return false;

      const url = new URL(endpoint);
      url.searchParams.set('author', username);
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('limit', String(ARCHIVE_PAGE_SIZE));
      if (before !== null) url.searchParams.set('before', String(before));

      const res = await fetchWithRetry(
        'arctic-shift',
        async () => {
          const proxyRes = await proxyArchiveFetch(url.toString(), runId, signal);
          if (!proxyRes.ok || proxyRes.aborted) return proxyRes;
          if (proxyRes.cfCacheStatus === 'STALE') {
            return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, error: 'CF STALE cache' };
          }
          if (!Array.isArray(proxyRes.json?.data)) {
            return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, error: 'Malformed payload' };
          }
          if (proxyRes.json?.error) {
            return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, error: String(proxyRes.json.error) };
          }
          return proxyRes;
        },
        signal,
        runId
      );
      if (signal.aborted || runId !== state.runId) return false;

      if (!res.ok) {
        setStreamStatus('arctic-shift', statusKey, 'error', res.error);
        return false;
      }

      const rows = res.json.data;
      if (rows.length === 0) break;

      let newInPage = 0;
      let oldestUtc = Infinity;
      for (const row of rows) {
        const normalized = kind === 'post'
          ? normalizeArchivePost(row, 'arctic-shift')
          : normalizeArchiveComment(row, 'arctic-shift');
        if (!normalized) continue;
        if (!seenIds.has(normalized.fullname)) {
          seenIds.add(normalized.fullname);
          newInPage += 1;
          recordHydratedItem(normalized, runId);
        }
        if (normalized.createdUtc > 0 && normalized.createdUtc < oldestUtc) {
          oldestUtc = normalized.createdUtc;
        }
      }
      bumpStreamCount('arctic-shift', statusKey, newInPage);
      scheduleRender();
      refreshActiveToast(username);

      if (newInPage === 0 || !Number.isFinite(oldestUtc)) break;
      if (before !== null && oldestUtc >= before) break;
      before = oldestUtc;
    }

    setStreamStatus('arctic-shift', statusKey, 'ok', '');
    return true;
  }

  async function runPullPushProvider(kind, username, signal, runId) {
    const statusKey = kind === 'post' ? 'posts' : 'comments';
    const endpoint = kind === 'post'
      ? 'https://api.pullpush.io/reddit/search/submission/'
      : 'https://api.pullpush.io/reddit/search/comment/';

    setStreamStatus('pullpush', statusKey, 'active', '');
    refreshActiveToast(username);

    // Tie-safe pagination per official pullpush.io docs (inclusive bounds + exclude_ids)
    let boundaryUtc = null;
    let boundaryExcludeIds = new Set();
    const seenIds = new Set();

    while (true) {
      if (signal.aborted || runId !== state.runId) return false;

      const isFirstPage = boundaryUtc === null;
      const url = new URL(endpoint);
      url.searchParams.set('author', username);
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('sort_type', 'created_utc');
      url.searchParams.set('size', String(ARCHIVE_PAGE_SIZE));
      if (!isFirstPage) {
        url.searchParams.set('before', String(boundaryUtc));
        if (boundaryExcludeIds.size > 0) {
          url.searchParams.set('exclude_ids', Array.from(boundaryExcludeIds).join(','));
        }
      }

      const res = await fetchWithRetry(
        'pullpush',
        async () => {
          const proxyRes = await proxyArchiveFetch(url.toString(), runId, signal);
          if (!proxyRes.ok || proxyRes.aborted) return proxyRes;
          if (!Array.isArray(proxyRes.json?.data)) {
            return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, error: 'Malformed payload' };
          }
          if (proxyRes.json?.error) {
            return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, error: String(proxyRes.json.error) };
          }
          if (isFirstPage && proxyRes.json.data.length === 0) {
            return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, emptyInitial: true, error: 'Empty initial response' };
          }
          return proxyRes;
        },
        signal,
        runId
      );
      if (signal.aborted || runId !== state.runId) return false;

      if (!res.ok) {
        if (isFirstPage && res.error === 'Empty initial response') {
          setStreamStatus('pullpush', statusKey, 'ok', '');
          return true;
        }
        setStreamStatus('pullpush', statusKey, 'error', res.error);
        return false;
      }

      const rows = res.json.data;
      if (rows.length === 0) break;

      let newInPage = 0;
      let nextBoundary = boundaryUtc;
      for (const row of rows) {
        const normalized = kind === 'post'
          ? normalizeArchivePost(row, 'pullpush')
          : normalizeArchiveComment(row, 'pullpush');
        if (!normalized) continue;

        if (!seenIds.has(normalized.fullname)) {
          seenIds.add(normalized.fullname);
          newInPage += 1;
          recordHydratedItem(normalized, runId);
        }

        if (normalized.createdUtc > 0) {
          if (nextBoundary === null || normalized.createdUtc < nextBoundary) {
            nextBoundary = normalized.createdUtc;
            boundaryExcludeIds = new Set([normalized.id]);
          } else if (normalized.createdUtc === nextBoundary) {
            boundaryExcludeIds.add(normalized.id);
          }
        }
      }
      bumpStreamCount('pullpush', statusKey, newInPage);
      scheduleRender();
      refreshActiveToast(username);

      if (newInPage === 0) break;
      boundaryUtc = nextBoundary;
    }

    setStreamStatus('pullpush', statusKey, 'ok', '');
    return true;
  }

  async function runThinkpolProvider(username, signal, runId) {
    setStreamStatus('thinkpol', 'posts', 'active', '');
    setStreamStatus('thinkpol', 'comments', 'active', '');
    refreshActiveToast(username);

    const res = await proxyThinkpolFetch(username, runId, signal);
    if (signal.aborted || runId !== state.runId || res?.aborted) return false;

    if (res?.tokenPool) {
      state.thinkpolPoolSummary = res.tokenPool;
      if (state.thinkpolPopoverOpen) renderThinkpolPopover();
    }

    if (!res?.ok) {
      const errMsg = res?.error || 'Failed';
      setStreamStatus('thinkpol', 'posts', 'error', errMsg);
      setStreamStatus('thinkpol', 'comments', 'error', errMsg);
      return false;
    }

    const items = res.notFound ? [] : parseThinkpolCsv(res.csvText, username);
    const seenPosts = new Set();
    const seenComments = new Set();
    let newPosts = 0;
    let newComments = 0;

    for (const item of items) {
      recordHydratedItem(item, runId);
      if (item.kind === 'post') {
        if (!seenPosts.has(item.fullname)) {
          seenPosts.add(item.fullname);
          newPosts += 1;
        }
      } else if (!seenComments.has(item.fullname)) {
        seenComments.add(item.fullname);
        newComments += 1;
      }
    }

    bumpStreamCount('thinkpol', 'posts', newPosts);
    bumpStreamCount('thinkpol', 'comments', newComments);

    const detail = res.notFound
      ? 'not indexed'
      : (res.rolledOverCount > 0
        ? `${res.rolledOverCount} rollover`
        : (res.usedTokenSuffix ? `...${res.usedTokenSuffix}` : ''));
    setStreamStatus('thinkpol', 'posts', 'ok', detail);
    setStreamStatus('thinkpol', 'comments', 'ok', detail);
    scheduleRender();
    refreshActiveToast(username);
    return true;
  }

  function getCounts() {
    let posts = 0;
    let comments = 0;
    for (const item of state.itemsById.values()) {
      if (item.kind === 'post') posts += 1;
      else comments += 1;
    }
    return { posts, comments, total: posts + comments };
  }

  function countsLabel() {
    const { posts, comments } = getCounts();
    return `${posts} posts, ${comments} comments`;
  }

  function createToastIconSvg(mode) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    if (mode === 'stop') {
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '2');
      rect.setAttribute('y', '2');
      rect.setAttribute('width', '8');
      rect.setAttribute('height', '8');
      rect.setAttribute('rx', '1.5');
      svg.appendChild(rect);
    } else if (mode === 'arctic') {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', 'M6 1v10M1.7 3.5l8.6 5M10.3 3.5l-8.6 5');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.35');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('fill', 'none');
      svg.appendChild(path);
    } else if (mode === 'thinkpol') {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', 'M6 1.2L10 2.8V5.9C10 8.2 8.3 10 6 10.8C3.7 10 2 8.2 2 5.9V2.8L6 1.2Z');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.3');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('fill', 'none');
      svg.appendChild(path);
    } else {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', 'M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.6');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('fill', 'none');
      svg.appendChild(path);
    }
    return svg;
  }

  function setToastButtonState(btn, running) {
    if (!btn) return;
    const mode = running ? 'stop' : 'dismiss';
    if (btn.dataset.mode === mode) return;
    btn.dataset.mode = mode;
    const label = running ? 'Stop' : 'Dismiss';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.replaceChildren(createToastIconSvg(mode));
  }

  function updateManualTriggerButtons() {
    const toast = state.toastEl;
    if (!toast) return;
    const showManual = Boolean(state.hasHydratedRun && state.rootEl && state.rootEl.isConnected);
    const arcticBtn = toast.querySelector('.toolkit-rh-toast-arctic');
    const thinkpolBtn = toast.querySelector('.toolkit-rh-toast-thinkpol');

    if (arcticBtn) {
      arcticBtn.hidden = !showManual;
      const isActive = Boolean(state.manualRunning['arctic-shift']);
      arcticBtn.disabled = isActive;
      arcticBtn.classList.toggle('manual-active', isActive);
    }
    if (thinkpolBtn) {
      thinkpolBtn.hidden = !showManual;
      const isActive = Boolean(state.manualRunning['thinkpol']);
      thinkpolBtn.classList.toggle('manual-active', isActive);
    }
    if (showManual && supportsNativePopover()) {
      ensureThinkpolPopoverElement();
    }
    if (!showManual && state.thinkpolPopoverOpen) {
      closeThinkpolPopover();
    }
  }

  function supportsNativePopover() {
    return typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;
  }

  function closeThinkpolPopover() {
    const popover = state.thinkpolPopoverEl;
    if (!popover) return;
    if (popover.hasAttribute('popover') && typeof popover.hidePopover === 'function') {
      try {
        if (popover.matches(':popover-open')) popover.hidePopover();
      } catch {}
    } else {
      popover.hidden = true;
    }
    state.thinkpolPopoverOpen = false;
  }

  function removeThinkpolPopover() {
    const popover = state.thinkpolPopoverEl;
    if (popover) {
      closeThinkpolPopover();
      popover.remove();
      state.thinkpolPopoverEl = null;
    }
    state.thinkpolPopoverOpen = false;
    state.thinkpolPoolSummary = null;
    state.thinkpolStatusMsg = '';
    state.thinkpolStatusKind = '';
  }

  function setThinkpolStatus(msg, kind = '') {
    state.thinkpolStatusMsg = msg;
    state.thinkpolStatusKind = kind;
    const popover = state.thinkpolPopoverEl;
    if (!popover) return;
    const statusEl = popover.querySelector('.toolkit-rh-thinkpol-status');
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.hidden = !msg;
    statusEl.className = `toolkit-rh-thinkpol-status${kind ? ` ${kind}` : ''}`;
  }

  function applyThinkpolPoolResponse(res) {
    if (!res || typeof res !== 'object') return;
    state.thinkpolPoolSummary = {
      configured: Boolean(res.configured),
      totalCount: Number(res.totalCount || 0),
      activeCount: Number(res.activeCount || 0),
      tokens: Array.isArray(res.tokens) ? res.tokens : []
    };
    renderThinkpolPopover();
  }

  async function refreshThinkpolTokenPool() {
    const res = await sendPoolMessage({ action: 'get_thinkpol_token_status' });
    if (!state.thinkpolPopoverEl) return;
    if (!res?.ok) {
      setThinkpolStatus(res?.error || 'Could not load token pool.', 'err');
      return;
    }
    applyThinkpolPoolResponse(res);
  }

  function renderThinkpolPopover() {
    const popover = state.thinkpolPopoverEl;
    if (!popover) return;
    const summary = state.thinkpolPoolSummary || { configured: false, totalCount: 0, activeCount: 0, tokens: [] };
    const readyEl = popover.querySelector('.toolkit-rh-thinkpol-ready');
    const runBtn = popover.querySelector('.toolkit-rh-thinkpol-run');
    const quotaBtn = popover.querySelector('.toolkit-rh-thinkpol-quota');
    const listEl = popover.querySelector('.toolkit-rh-thinkpol-list');
    const clearBtn = popover.querySelector('.toolkit-rh-thinkpol-clear');
    const statusEl = popover.querySelector('.toolkit-rh-thinkpol-status');

    if (readyEl) readyEl.textContent = `${summary.activeCount}/${summary.totalCount} ready`;
    if (runBtn) {
      const running = Boolean(state.manualRunning['thinkpol']);
      runBtn.disabled = running || summary.activeCount === 0 || !state.username;
      runBtn.textContent = running ? 'Running...' : 'Run Thinkpol';
    }
    if (quotaBtn) {
      quotaBtn.disabled = summary.totalCount === 0;
    }
    if (clearBtn) {
      clearBtn.disabled = summary.totalCount === 0;
    }
    if (statusEl) {
      statusEl.textContent = state.thinkpolStatusMsg;
      statusEl.hidden = !state.thinkpolStatusMsg;
      statusEl.className = `toolkit-rh-thinkpol-status${state.thinkpolStatusKind ? ` ${state.thinkpolStatusKind}` : ''}`;
    }
    if (listEl) {
      if (!summary.tokens.length) {
        const empty = document.createElement('div');
        empty.className = 'toolkit-rh-thinkpol-empty';
        empty.textContent = 'No Thinkpol tokens configured.';
        listEl.replaceChildren(empty);
      } else {
        const rows = summary.tokens.map((tok) => {
          const row = document.createElement('div');
          row.className = 'toolkit-rh-thinkpol-token-row';

          const idLabel = document.createElement('span');
          idLabel.className = 'toolkit-rh-thinkpol-token-id';
          idLabel.textContent = `#${tok.index || 1} ...${tok.suffix || ''}`;

          const badge = document.createElement('span');
          badge.className = `toolkit-rh-thinkpol-token-state ${tok.stateKind || 'ok'}`;
          badge.textContent = tok.stateLabel || 'Ready';

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'toolkit-rh-thinkpol-token-remove';
          removeBtn.dataset.tokenId = tok.id || '';
          removeBtn.setAttribute('aria-label', `Remove token ...${tok.suffix || ''}`);
          removeBtn.title = 'Remove token';
          removeBtn.textContent = 'x';

          row.appendChild(idLabel);
          row.appendChild(badge);
          row.appendChild(removeBtn);
          return row;
        });
        listEl.replaceChildren(...rows);
      }
    }
  }

  function ensureThinkpolPopoverElement() {
    if (state.thinkpolPopoverEl && state.thinkpolPopoverEl.isConnected) return state.thinkpolPopoverEl;
    const existing = document.getElementById(THINKPOL_POPOVER_ID);
    if (existing) existing.remove();

    const popover = document.createElement('div');
    popover.id = THINKPOL_POPOVER_ID;
    popover.setAttribute('aria-label', 'Thinkpol API token pool');
    if (supportsNativePopover()) {
      popover.setAttribute('popover', 'auto');
    } else {
      popover.hidden = true;
    }

    const head = document.createElement('div');
    head.className = 'toolkit-rh-thinkpol-head';
    const title = document.createElement('span');
    title.className = 'toolkit-rh-thinkpol-title';
    title.textContent = 'Thinkpol';
    const ready = document.createElement('span');
    ready.className = 'toolkit-rh-thinkpol-ready';
    ready.textContent = '0/0 ready';
    head.appendChild(title);
    head.appendChild(ready);
    popover.appendChild(head);

    const runRow = document.createElement('div');
    runRow.className = 'toolkit-rh-thinkpol-run-row';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'toolkit-rh-thinkpol-run';
    runBtn.textContent = 'Run Thinkpol';
    runBtn.addEventListener('click', () => {
      closeThinkpolPopover();
      triggerThinkpol();
    });
    const quotaBtn = document.createElement('button');
    quotaBtn.type = 'button';
    quotaBtn.className = 'toolkit-rh-thinkpol-quota';
    quotaBtn.textContent = 'Check quota';
    quotaBtn.title = 'Check remaining credits via GET /quota';
    quotaBtn.addEventListener('click', async () => {
      quotaBtn.disabled = true;
      setThinkpolStatus('Checking quotas...', '');
      const res = await sendPoolMessage({ action: 'check_thinkpol_quotas' });
      quotaBtn.disabled = false;
      if (!state.thinkpolPopoverEl) return;
      if (!res?.ok) {
        setThinkpolStatus(res?.error || 'Quota check failed.', 'err');
        return;
      }
      setThinkpolStatus('Quota check updated.', 'ok');
      applyThinkpolPoolResponse(res);
    });
    runRow.appendChild(runBtn);
    runRow.appendChild(quotaBtn);
    popover.appendChild(runRow);

    const addRow = document.createElement('div');
    addRow.className = 'toolkit-rh-thinkpol-add-row';
    const input = document.createElement('input');
    input.type = 'password';
    input.className = 'toolkit-rh-thinkpol-input';
    input.placeholder = 'Bearer token(s) (comma/space)';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Thinkpol Bearer tokens');

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'toolkit-rh-thinkpol-add-btn';
    addBtn.textContent = 'Add';

    const handleAddTokens = async () => {
      const raw = input.value.trim();
      if (!raw) {
        setThinkpolStatus('Enter one or more Thinkpol Bearer tokens.', 'err');
        return;
      }
      addBtn.disabled = true;
      const res = await sendPoolMessage({ action: 'add_thinkpol_tokens', rawTokens: raw });
      addBtn.disabled = false;
      if (!state.thinkpolPopoverEl) return;
      if (!res?.ok) {
        setThinkpolStatus(res?.error || 'Failed to add token(s).', 'err');
        return;
      }
      input.value = '';
      setThinkpolStatus(res.addedCount > 0 ? `Added ${res.addedCount} token(s).` : 'Pool refreshed.', 'ok');
      applyThinkpolPoolResponse(res);
    };

    addBtn.addEventListener('click', handleAddTokens);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        handleAddTokens();
      }
    });

    addRow.appendChild(input);
    addRow.appendChild(addBtn);
    popover.appendChild(addRow);

    const statusEl = document.createElement('div');
    statusEl.className = 'toolkit-rh-thinkpol-status';
    statusEl.hidden = true;
    popover.appendChild(statusEl);

    const listEl = document.createElement('div');
    listEl.className = 'toolkit-rh-thinkpol-list';
    listEl.addEventListener('click', async (e) => {
      const rmBtn = e.target?.closest?.('.toolkit-rh-thinkpol-token-remove');
      if (!rmBtn || rmBtn.disabled) return;
      const tokenId = rmBtn.dataset.tokenId || '';
      if (!tokenId) return;
      rmBtn.disabled = true;
      const res = await sendPoolMessage({ action: 'remove_thinkpol_token', tokenId });
      rmBtn.disabled = false;
      if (!state.thinkpolPopoverEl || !res?.ok) return;
      setThinkpolStatus('', '');
      applyThinkpolPoolResponse(res);
    });
    popover.appendChild(listEl);

    const footer = document.createElement('div');
    footer.className = 'toolkit-rh-thinkpol-footer';
    const note = document.createElement('span');
    note.className = 'toolkit-rh-thinkpol-note';
    note.textContent = 'LRU multi-token rollover';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'toolkit-rh-thinkpol-clear';
    clearBtn.textContent = 'Clear all';
    clearBtn.addEventListener('click', async () => {
      clearBtn.disabled = true;
      const res = await sendPoolMessage({ action: 'clear_thinkpol_tokens' });
      clearBtn.disabled = false;
      if (!state.thinkpolPopoverEl || !res?.ok) return;
      input.value = '';
      setThinkpolStatus('Cleared token pool.', 'warn');
      applyThinkpolPoolResponse(res);
    });
    footer.appendChild(note);
    footer.appendChild(clearBtn);
    popover.appendChild(footer);

    popover.addEventListener('toggle', (e) => {
      const isOpen = e.newState === 'open';
      state.thinkpolPopoverOpen = isOpen;
      if (isOpen) {
        if (state.toastDismissTimer) {
          clearTimeout(state.toastDismissTimer);
          state.toastDismissTimer = null;
        }
        renderThinkpolPopover();
        refreshThinkpolTokenPool();
      }
    });

    (document.body || document.documentElement).appendChild(popover);
    state.thinkpolPopoverEl = popover;
    renderThinkpolPopover();
    return popover;
  }

  function ensureToastElement() {
    if (state.toastEl && state.toastEl.isConnected) return state.toastEl;
    const existing = document.getElementById('toolkit-reddit-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'toolkit-reddit-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    if (supportsNativePopover()) {
      toast.setAttribute('popover', 'manual');
    }

    const dot = document.createElement('span');
    dot.className = 'toolkit-rh-toast-dot';
    toast.appendChild(dot);

    const text = document.createElement('span');
    text.className = 'toolkit-rh-toast-text';
    toast.appendChild(text);

    const arcticBtn = document.createElement('button');
    arcticBtn.type = 'button';
    arcticBtn.className = 'toolkit-rh-toast-btn toolkit-rh-toast-arctic';
    arcticBtn.setAttribute('aria-label', 'Fetch Arctic Shift');
    arcticBtn.title = 'Fetch Arctic Shift';
    arcticBtn.hidden = true;
    arcticBtn.appendChild(createToastIconSvg('arctic'));
    arcticBtn.addEventListener('click', () => {
      triggerArcticShift();
    });
    toast.appendChild(arcticBtn);

    const thinkpolBtn = document.createElement('button');
    thinkpolBtn.type = 'button';
    thinkpolBtn.className = 'toolkit-rh-toast-btn toolkit-rh-toast-thinkpol';
    thinkpolBtn.setAttribute('aria-label', 'Thinkpol API tokens');
    thinkpolBtn.title = 'Thinkpol (token pool)';
    thinkpolBtn.hidden = true;
    thinkpolBtn.appendChild(createToastIconSvg('thinkpol'));
    if (supportsNativePopover()) {
      thinkpolBtn.setAttribute('popovertarget', THINKPOL_POPOVER_ID);
      thinkpolBtn.addEventListener('click', () => {
        ensureThinkpolPopoverElement();
      });
    } else {
      thinkpolBtn.addEventListener('click', () => {
        const popover = ensureThinkpolPopoverElement();
        const nextOpen = Boolean(popover.hidden);
        popover.hidden = !nextOpen;
        state.thinkpolPopoverOpen = nextOpen;
        if (nextOpen) {
          renderThinkpolPopover();
          refreshThinkpolTokenPool();
        }
      });
    }
    toast.appendChild(thinkpolBtn);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toolkit-rh-toast-btn toolkit-rh-toast-primary';
    setToastButtonState(btn, state.running);
    btn.addEventListener('click', () => {
      if (state.running) {
        stopFetch('Stopped');
      } else {
        hideToast();
      }
    });
    toast.appendChild(btn);

    toast.addEventListener('focusin', () => {
      state.toastFocused = true;
      if (state.toastDismissTimer) {
        clearTimeout(state.toastDismissTimer);
        state.toastDismissTimer = null;
      }
    });
    toast.addEventListener('focusout', () => {
      state.toastFocused = false;
      const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
      if (!state.running && !state.thinkpolPopoverOpen && !keepOpen && state.toastEl && state.toastEl.classList.contains('visible')) {
        scheduleToastDismiss(3000);
      }
    });

    (document.body || document.documentElement).appendChild(toast);
    state.toastEl = toast;
    updateManualTriggerButtons();
    return toast;
  }

  function scheduleToastDismiss(delayMs) {
    if (state.toastDismissTimer) clearTimeout(state.toastDismissTimer);
    state.toastDismissTimer = setTimeout(() => {
      state.toastDismissTimer = null;
      const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
      if (!state.toastFocused && !state.running && !state.thinkpolPopoverOpen && !keepOpen) {
        hideToast();
      }
    }, delayMs);
  }

  function hideToast() {
    if (state.toastDismissTimer) {
      clearTimeout(state.toastDismissTimer);
      state.toastDismissTimer = null;
    }
    state.toastFocused = false;
    removeThinkpolPopover();
    const toast = state.toastEl;
    if (!toast) return;
    toast.classList.remove('visible');
    if (toast.hasAttribute('popover') && typeof toast.hidePopover === 'function') {
      try {
        if (toast.matches(':popover-open')) toast.hidePopover();
      } catch {}
    }
    toast.remove();
    state.toastEl = null;
  }

  function updateToast(message, tone = 'active', autoDismissMs = 0) {
    const toast = ensureToastElement();
    const dot = toast.querySelector('.toolkit-rh-toast-dot');
    const text = toast.querySelector('.toolkit-rh-toast-text');
    const btn = toast.querySelector('.toolkit-rh-toast-primary');

    if (dot) dot.className = `toolkit-rh-toast-dot${tone && tone !== 'active' ? ` ${tone}` : ''}`;
    if (text) text.textContent = message;
    setToastButtonState(btn, state.running);
    updateManualTriggerButtons();

    if (toast.hasAttribute('popover') && typeof toast.showPopover === 'function') {
      try {
        if (!toast.matches(':popover-open')) toast.showPopover();
      } catch {}
    }
    requestAnimationFrame(() => {
      if (state.toastEl === toast) {
        toast.classList.add('visible');
      }
    });

    if (typeof toast.ariaNotify === 'function' && (tone === 'done' || tone === 'error')) {
      try { toast.ariaNotify(message); } catch {}
    }

    if (state.toastDismissTimer) {
      clearTimeout(state.toastDismissTimer);
      state.toastDismissTimer = null;
    }
    if (autoDismissMs > 0 && !state.running && !state.toastFocused && !state.thinkpolPopoverOpen) {
      scheduleToastDismiss(autoDismissMs);
    }
  }

  function findFeedMountTarget() {
    const selectors = [
      'shreddit-feed',
      '[data-testid="profile-main"]',
      'main [role="main"]',
      'main',
      '#main-content'
    ];
    for (const sel of selectors) {
      const node = document.querySelector(sel);
      if (node && node.parentNode) return node;
    }
    return document.body || document.documentElement;
  }

  function ensureRootElement() {
    if (state.rootEl && state.rootEl.isConnected) return state.rootEl;

    const root = document.createElement('section');
    root.id = 'toolkit-reddit-history-root';
    root.setAttribute('aria-label', `Emulated Reddit history for u/${state.username}`);

    const header = document.createElement('div');
    header.className = 'toolkit-rh-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'toolkit-rh-title-wrap';
    const heading = document.createElement('h2');
    heading.className = 'toolkit-rh-heading';
    heading.textContent = `u/${state.username} history`;
    const summary = document.createElement('span');
    summary.className = 'toolkit-rh-summary';
    titleWrap.appendChild(heading);
    titleWrap.appendChild(summary);

    const controls = document.createElement('div');
    controls.className = 'toolkit-rh-controls';

    for (const [filterKey, label] of [['all', 'All'], ['posts', 'Posts'], ['comments', 'Comments']]) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'toolkit-rh-tab-btn';
      tabBtn.dataset.filter = filterKey;
      tabBtn.textContent = label;
      tabBtn.setAttribute('aria-pressed', String(state.activeFilter === filterKey));
      tabBtn.addEventListener('click', () => {
        state.activeFilter = filterKey;
        state.displayLimit = 100;
        updateHeaderAndSources();
        renderList();
      });
      controls.appendChild(tabBtn);
    }

    header.appendChild(titleWrap);
    header.appendChild(controls);

    const sources = document.createElement('div');
    sources.className = 'toolkit-rh-sources';

    const list = document.createElement('div');
    list.className = 'toolkit-rh-list';

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'toolkit-rh-more-btn';
    moreBtn.hidden = true;
    moreBtn.addEventListener('click', () => {
      state.displayLimit += 100;
      renderList();
    });

    root.appendChild(header);
    root.appendChild(sources);
    root.appendChild(list);
    root.appendChild(moreBtn);

    const target = findFeedMountTarget();
    if (target === document.body || target === document.documentElement) {
      target.prepend(root);
    } else {
      target.parentNode.insertBefore(root, target);
    }
    state.rootEl = root;
    updateHeaderAndSources();
    return root;
  }

  function formatStatusSegment(label, status, count, detail, isManual = false) {
    if (status === 'error') return `${label}=error${detail ? ` (${detail})` : ''}`;
    if (status === 'ok') return `${label}=${count > 0 ? 'ok' : 'empty'} (${count})`;
    if (status === 'active') return `${label}=active (${count})`;
    return isManual ? `${label}=manual` : `${label}=idle`;
  }

  function updateHeaderAndSources() {
    if (!state.rootEl) return;
    const heading = state.rootEl.querySelector('.toolkit-rh-heading');
    const summary = state.rootEl.querySelector('.toolkit-rh-summary');
    const sourcesEl = state.rootEl.querySelector('.toolkit-rh-sources');

    if (heading) heading.textContent = `u/${state.username} history`;
    if (summary) summary.textContent = `${countsLabel()}${state.running ? ' (loading...)' : ''}`;

    for (const btn of state.rootEl.querySelectorAll('.toolkit-rh-tab-btn')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.filter === state.activeFilter));
    }

    if (sourcesEl) {
      const pills = [];
      for (const key of PROVIDER_ORDER) {
        const st = state.sourceStatus[key];
        const isManual = MANUAL_PROVIDERS.has(key);
        const pill = document.createElement('span');
        let cls = 'toolkit-rh-source-pill';
        const hasData = st.postCount > 0 || st.commentCount > 0;
        if (st.posts === 'active' || st.comments === 'active') cls += ' active';
        else if (st.posts === 'error' && st.comments === 'error') cls += ' error';
        else if (hasData && (st.posts === 'ok' || st.comments === 'ok')) cls += ' ok';
        else if (isManual && st.posts === 'idle' && st.comments === 'idle') cls += ' manual';
        pill.className = cls;

        const pText = formatStatusSegment('P', st.posts, st.postCount, st.postDetail, isManual);
        const cText = formatStatusSegment('C', st.comments, st.commentCount, st.commentDetail, isManual);
        pill.textContent = `${PROVIDERS[key].label}: ${pText}, ${cText}`;
        pills.push(pill);
      }
      sourcesEl.replaceChildren(...pills);
    }
  }

  function appendLinkifiedText(container, text) {
    const raw = String(text || '');
    const urlRegex = /https?:\/\/[^\s<>()]+/gi;
    let lastIndex = 0;
    let match;
    while ((match = urlRegex.exec(raw)) !== null) {
      if (match.index > lastIndex) {
        container.appendChild(document.createTextNode(raw.slice(lastIndex, match.index)));
      }
      const cleanHref = sanitizeHttpUrl(match[0]);
      if (cleanHref) {
        const anchor = document.createElement('a');
        anchor.href = cleanHref;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.textContent = match[0];
        container.appendChild(anchor);
      } else {
        container.appendChild(document.createTextNode(match[0]));
      }
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < raw.length) {
      container.appendChild(document.createTextNode(raw.slice(lastIndex)));
    }
  }

  function buildCardElement(item) {
    const card = document.createElement('article');
    card.className = 'toolkit-rh-card';
    card.dataset.fullname = item.fullname;

    const meta = document.createElement('div');
    meta.className = 'toolkit-rh-meta';

    const kindBadge = document.createElement('span');
    kindBadge.className = `toolkit-rh-badge ${item.kind === 'post' ? 'kind-post' : 'kind-comment'}`;
    kindBadge.textContent = item.kind === 'post' ? 'Post' : 'Comment';
    meta.appendChild(kindBadge);

    if (item.subreddit) {
      const sub = document.createElement('a');
      sub.className = 'toolkit-rh-sub';
      sub.href = `https://www.reddit.com/r/${encodeURIComponent(item.subreddit)}/`;
      sub.textContent = `r/${item.subreddit}`;
      meta.appendChild(sub);
    }

    const timeEl = document.createElement('time');
    timeEl.textContent = formatRelativeTime(item.createdUtc);
    const iso = formatIsoTime(item.createdUtc);
    if (iso) {
      timeEl.dateTime = new Date(item.createdUtc * 1000).toISOString();
      timeEl.title = item.editedUtc > item.createdUtc
        ? `${iso} (edited ${formatIsoTime(item.editedUtc)})`
        : iso;
    }
    meta.appendChild(timeEl);

    for (const srcKey of item.sources) {
      const srcBadge = document.createElement('span');
      srcBadge.className = 'toolkit-rh-badge';
      srcBadge.textContent = PROVIDERS[srcKey]?.label || srcKey;
      meta.appendChild(srcBadge);
    }

    if (item.deleted) {
      const delBadge = document.createElement('span');
      delBadge.className = 'toolkit-rh-badge deleted';
      delBadge.textContent = 'Deleted/Removed';
      meta.appendChild(delBadge);
    }

    card.appendChild(meta);

    if (item.kind === 'post') {
      const titleEl = document.createElement('a');
      titleEl.className = 'toolkit-rh-post-title';
      if (item.permalink) titleEl.href = item.permalink;
      titleEl.target = '_blank';
      titleEl.rel = 'noopener noreferrer';
      titleEl.textContent = item.title || '(untitled post)';
      card.appendChild(titleEl);

      if (item.externalUrl) {
        const ext = document.createElement('a');
        ext.className = 'toolkit-rh-ext-link';
        ext.href = item.externalUrl;
        ext.target = '_blank';
        ext.rel = 'noopener noreferrer';
        ext.textContent = item.externalUrl;
        card.appendChild(ext);
      }

      if (item.body) {
        const bodyEl = document.createElement('p');
        bodyEl.className = 'toolkit-rh-body';
        appendLinkifiedText(bodyEl, item.body);
        card.appendChild(bodyEl);
      }
    } else {
      if (item.linkTitle) {
        const ctx = document.createElement('div');
        ctx.className = 'toolkit-rh-meta';
        ctx.appendChild(document.createTextNode('On: '));
        const ctxLink = document.createElement('a');
        ctxLink.className = 'toolkit-rh-context-title';
        if (item.permalink) ctxLink.href = item.permalink;
        ctxLink.target = '_blank';
        ctxLink.rel = 'noopener noreferrer';
        ctxLink.textContent = item.linkTitle;
        ctx.appendChild(ctxLink);
        card.appendChild(ctx);
      }

      const bodyEl = document.createElement('p');
      bodyEl.className = 'toolkit-rh-body';
      appendLinkifiedText(bodyEl, item.body || '(empty comment)');
      card.appendChild(bodyEl);
    }

    const footer = document.createElement('div');
    footer.className = 'toolkit-rh-footer';

    const scoreText = formatScore(item.score);
    if (scoreText) {
      const scoreEl = document.createElement('span');
      scoreEl.className = 'toolkit-rh-stat';
      scoreEl.textContent = `${scoreText} pts`;
      footer.appendChild(scoreEl);
    }

    if (item.kind === 'post' && Number.isFinite(item.numComments)) {
      const countEl = document.createElement('span');
      countEl.className = 'toolkit-rh-stat';
      countEl.textContent = `${item.numComments} comments`;
      footer.appendChild(countEl);
    }

    if (item.permalink) {
      const openLink = document.createElement('a');
      openLink.className = 'toolkit-rh-link';
      openLink.href = item.permalink;
      openLink.target = '_blank';
      openLink.rel = 'noopener noreferrer';
      openLink.textContent = item.kind === 'post' ? 'Open thread' : 'Context';
      footer.appendChild(openLink);
    }

    card.appendChild(footer);
    return card;
  }

  function getFilteredSortedItems() {
    const out = [];
    for (const item of state.itemsById.values()) {
      if (state.activeFilter === 'posts' && item.kind !== 'post') continue;
      if (state.activeFilter === 'comments' && item.kind !== 'comment') continue;
      out.push(item);
    }
    out.sort((a, b) => {
      const createdDiff = (b.createdUtc || 0) - (a.createdUtc || 0);
      if (createdDiff !== 0) return createdDiff;
      return getEffectiveTimestamp(b) - getEffectiveTimestamp(a);
    });
    return out;
  }

  function cancelPendingRafs() {
    if (state.pendingRenderRafId !== null) {
      cancelAnimationFrame(state.pendingRenderRafId);
      state.pendingRenderRafId = null;
    }
    if (state.batchRenderRafId !== null) {
      cancelAnimationFrame(state.batchRenderRafId);
      state.batchRenderRafId = null;
    }
  }

  function scheduleRender() {
    if (state.pendingRenderRafId !== null || !state.rootEl) return;
    state.pendingRenderRafId = requestAnimationFrame(() => {
      state.pendingRenderRafId = null;
      if (state.rootEl) renderList();
    });
  }

  async function renderList() {
    if (!state.rootEl || !state.rootEl.isConnected) return;
    const listEl = state.rootEl.querySelector('.toolkit-rh-list');
    const moreBtn = state.rootEl.querySelector('.toolkit-rh-more-btn');
    if (!listEl) return;

    updateHeaderAndSources();
    const version = ++state.renderVersion;
    const allItems = getFilteredSortedItems();
    const slice = allItems.slice(0, state.displayLimit);

    if (slice.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'toolkit-rh-empty';
      empty.textContent = state.running
        ? `Fetching ${state.activeFilter === 'all' ? 'posts and comments' : state.activeFilter} for u/${state.username}...`
        : 'No matching items found across available providers.';
      listEl.replaceChildren(empty);
      if (moreBtn) moreBtn.hidden = true;
      return;
    }

    const fragment = document.createDocumentFragment();
    listEl.textContent = '';

    for (let i = 0; i < slice.length; i += RENDER_BATCH_SIZE) {
      if (version !== state.renderVersion || !state.rootEl) return;
      const end = Math.min(i + RENDER_BATCH_SIZE, slice.length);
      await new Promise((resolve) => {
        state.batchRenderRafId = requestAnimationFrame(() => {
          state.batchRenderRafId = null;
          if (version === state.renderVersion && state.rootEl) {
            for (let j = i; j < end; j++) {
              fragment.appendChild(buildCardElement(slice[j]));
            }
            listEl.appendChild(fragment);
          }
          resolve();
        });
      });
      if (globalThis.scheduler?.yield) {
        try { await globalThis.scheduler.yield(); } catch {}
      }
    }

    if (version !== state.renderVersion || !state.rootEl) return;
    if (moreBtn) {
      const remaining = allItems.length - slice.length;
      if (remaining > 0) {
        moreBtn.hidden = false;
        moreBtn.textContent = `Show ${Math.min(100, remaining)} more (${remaining} remaining)`;
      } else {
        moreBtn.hidden = true;
      }
    }
  }

  function releaseActiveController() {
    const runId = state.runId;
    if (state.abortSignalCleanup) {
      state.abortSignalCleanup();
      state.abortSignalCleanup = null;
    }
    if (state.abortController) {
      try { state.abortController.abort(); } catch {}
      state.abortController = null;
    }
    sendAbortToBackground(runId);
  }

  function stopFetch(reason = 'Stopped') {
    releaseActiveController();
    state.running = false;
    state.activeStreams = 0;
    state.manualRunning['arctic-shift'] = false;
    state.manualRunning['thinkpol'] = false;
    state.runId += 1;
    state.rawRecords = null;
    resetProviderQueues();
    updateManualTriggerButtons();
    updateHeaderAndSources();
    const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
    updateToast(`Reddit history ${reason.toLowerCase()}: ${countsLabel()}`, 'warn', keepOpen ? 0 : 3500);
  }

  function disconnectSpaWatcher() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.popstateHandler) {
      window.removeEventListener('popstate', state.popstateHandler);
      state.popstateHandler = null;
    }
  }

  function ensureSpaWatcher() {
    if (state.observer) return;
    state.observer = new MutationObserver(() => {
      if (location.pathname === state.lastKnownPath) return;
      state.lastKnownPath = location.pathname;
      const route = parseModernUserRoute(location.pathname, location.hostname);
      if (!route || route.username.toLowerCase() !== state.username.toLowerCase()) {
        if (state.rootEl || state.running) {
          teardown(false);
        }
        return;
      }
      state.activeFilter = route.tab;
      if (state.rootEl) {
        if (!state.rootEl.isConnected) {
          ensureRootElement();
        }
        updateHeaderAndSources();
        renderList();
      }
    });
    state.observer.observe(document.documentElement, { childList: true, subtree: true });

    state.popstateHandler = () => {
      state.lastKnownPath = '';
    };
    window.addEventListener('popstate', state.popstateHandler);
  }

  function resetStateForUser(username, tab) {
    state.username = username;
    state.activeFilter = tab || 'all';
    state.activeStreams = 0;
    state.manualRunning['arctic-shift'] = false;
    state.manualRunning['thinkpol'] = false;
    state.itemsById.clear();
    state.rawRecords = [];
    state.displayLimit = 100;
    state.sourceStatus = createEmptySourceStatus();
    resetProviderQueues();
  }

  function ensureActiveRunController() {
    if (state.abortController && !state.abortController.signal.aborted) {
      return { runId: state.runId, controller: state.abortController };
    }
    const runId = state.runId;
    const controller = new AbortController();
    state.abortController = controller;
    const onAbort = () => sendAbortToBackground(runId);
    controller.signal.addEventListener('abort', onAbort, { once: true });
    state.abortSignalCleanup = () => controller.signal.removeEventListener('abort', onAbort);
    return { runId, controller };
  }

  async function finalizeStreamGroup(runId, controller) {
    if (runId !== state.runId || controller?.signal?.aborted) return;
    if (state.activeStreams > 0) {
      updateManualTriggerButtons();
      refreshActiveToast(state.username);
      return;
    }

    if (state.rawRecords) {
      state.itemsById = unifyHydratedRecords(state.rawRecords);
      state.rawRecords = null;
    }
    state.running = false;

    if (state.abortSignalCleanup) {
      state.abortSignalCleanup();
      state.abortSignalCleanup = null;
    }
    if (state.abortController === controller) {
      state.abortController = null;
    }
    resetProviderQueues();
    updateManualTriggerButtons();

    await renderList();

    const { total } = getCounts();
    const anyError = PROVIDER_ORDER.some((k) => {
      const s = state.sourceStatus[k];
      return s.posts === 'error' || s.comments === 'error';
    });
    const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
    const autoDismissMs = keepOpen ? 0 : 4000;
    if (total === 0 && anyError) {
      updateToast('Reddit history: all providers degraded or empty', 'error', autoDismissMs);
    } else {
      updateToast(`Reddit history done: ${countsLabel()}`, anyError ? 'warn' : 'done', autoDismissMs);
    }
  }

  async function triggerArcticShift() {
    if (!state.username || !state.rootEl || !state.rootEl.isConnected) return;
    if (state.manualRunning['arctic-shift']) return;

    const { runId, controller } = ensureActiveRunController();
    const targetUser = state.username;
    if (!state.rawRecords) {
      state.rawRecords = Array.from(state.itemsById.values());
    }
    state.manualRunning['arctic-shift'] = true;
    state.running = true;
    state.activeStreams += 1;
    updateManualTriggerButtons();
    refreshActiveToast(targetUser);

    try {
      await Promise.allSettled([
        runArcticShiftProvider('comment', targetUser, controller.signal, runId),
        runArcticShiftProvider('post', targetUser, controller.signal, runId)
      ]);
    } finally {
      if (runId === state.runId) {
        state.manualRunning['arctic-shift'] = false;
        state.activeStreams = Math.max(0, state.activeStreams - 1);
        await finalizeStreamGroup(runId, controller);
      }
    }
  }

  async function triggerThinkpol() {
    if (!state.username || !state.rootEl || !state.rootEl.isConnected) return;
    if (state.manualRunning['thinkpol']) return;

    const { runId, controller } = ensureActiveRunController();
    const targetUser = state.username;
    if (!state.rawRecords) {
      state.rawRecords = Array.from(state.itemsById.values());
    }
    state.manualRunning['thinkpol'] = true;
    state.running = true;
    state.activeStreams += 1;
    updateManualTriggerButtons();
    if (state.thinkpolPopoverOpen) renderThinkpolPopover();
    refreshActiveToast(targetUser);

    try {
      await runThinkpolProvider(targetUser, controller.signal, runId);
    } finally {
      if (runId === state.runId) {
        state.manualRunning['thinkpol'] = false;
        state.activeStreams = Math.max(0, state.activeStreams - 1);
        if (state.thinkpolPopoverOpen) renderThinkpolPopover();
        await finalizeStreamGroup(runId, controller);
      }
    }
  }

  function teardown(showDismissToast, isPageUnload = false) {
    releaseActiveController();
    cancelPendingRafs();
    state.running = false;
    state.activeStreams = 0;
    state.hasHydratedRun = false;
    state.manualRunning['arctic-shift'] = false;
    state.manualRunning['thinkpol'] = false;
    state.runId += 1;
    state.renderVersion += 1;
    state.rawRecords = null;
    state.itemsById.clear();
    state.username = '';
    state.sourceStatus = createEmptySourceStatus();
    resetProviderQueues();
    disconnectSpaWatcher();
    removeThinkpolPopover();

    if (state.rootEl) {
      state.rootEl.remove();
      state.rootEl = null;
    }

    if (showDismissToast && !isPageUnload) {
      updateToast('Reddit history dismissed', 'done', 1500);
    } else {
      hideToast();
    }

    if (isPageUnload) {
      try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch {}
      if (state.pagehideHandler) {
        window.removeEventListener('pagehide', state.pagehideHandler);
        state.pagehideHandler = null;
      }
      delete window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__;
      delete window.__TOOLKIT_REDDIT_HISTORY_LOADED__;
    }
  }

  async function startDump(username) {
    const route = parseModernUserRoute(location.pathname, location.hostname);
    if (!route) {
      updateToast('Not user page', 'warn', 1500);
      return;
    }

    releaseActiveController();
    cancelPendingRafs();

    const targetUser = username || route.username;
    const runId = ++state.runId;
    resetStateForUser(targetUser, route.tab);
    state.hasHydratedRun = true;

    const controller = new AbortController();
    state.abortController = controller;
    const onAbort = () => sendAbortToBackground(runId);
    controller.signal.addEventListener('abort', onAbort, { once: true });
    state.abortSignalCleanup = () => controller.signal.removeEventListener('abort', onAbort);

    state.running = true;
    state.activeStreams = 1;
    state.lastKnownPath = location.pathname;

    try {
      ensureRootElement();
      ensureSpaWatcher();
      updateHeaderAndSources();
      renderList();
      updateToast(`Reddit history: starting u/${targetUser}...`, 'active');
    } catch (err) {
      state.running = false;
      state.activeStreams = 0;
      state.hasHydratedRun = false;
      releaseActiveController();
      state.rawRecords = null;
      updateToast(`Reddit history UI error: ${err?.message || 'mount failed'}`, 'error', 4000);
      return;
    }

    try {
      // Default auto-run: Live + PullPush only (Arctic Shift + Thinkpol require explicit toast icon trigger)
      const tasks = [];
      for (const providerKey of DEFAULT_PROVIDER_ORDER) {
        for (const kind of ['comment', 'post']) {
          if (providerKey === 'reddit-live') {
            tasks.push(runRedditLiveProvider(kind, targetUser, controller.signal, runId));
          } else if (providerKey === 'pullpush') {
            tasks.push(runPullPushProvider(kind, targetUser, controller.signal, runId));
          }
        }
      }

      await Promise.allSettled(tasks);

      if (controller.signal.aborted || runId !== state.runId) return;

      state.activeStreams = Math.max(0, state.activeStreams - 1);
      await finalizeStreamGroup(runId, controller);
    } catch (err) {
      if (err?.name === 'AbortError' || runId !== state.runId) return;
      state.running = false;
      state.activeStreams = 0;
      state.rawRecords = null;
      releaseActiveController();
      resetProviderQueues();
      updateManualTriggerButtons();
      updateHeaderAndSources();
      const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
      updateToast(`Reddit history error: ${err?.message || 'Unknown error'}`, 'error', keepOpen ? 0 : 4000);
    }
  }

  function toggleRedditHistory(requestedUsername) {
    const route = parseModernUserRoute(location.pathname, location.hostname);
    if (!route) {
      updateToast('Not user page', 'warn', 1500);
      return { ok: false, handled: true, reason: 'not_user_page' };
    }

    if (state.running) {
      stopFetch('Stopped');
      return { ok: true, handled: true, state: 'stopped' };
    }

    if (state.rootEl && state.rootEl.isConnected && state.username.toLowerCase() === route.username.toLowerCase()) {
      teardown(true, false);
      return { ok: true, handled: true, state: 'dismissed' };
    }

    startDump(requestedUsername || route.username);
    return { ok: true, handled: true, state: 'started' };
  }

  function onRuntimeMessage(msg, _sender, sendResponse) {
    if (msg?.action !== 'toggle_reddit_history') return false;
    sendResponse(toggleRedditHistory(msg.username));
    return false;
  }

  state.pagehideHandler = () => {
    teardown(false, true);
  };
  window.addEventListener('pagehide', state.pagehideHandler);

  window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__ = toggleRedditHistory;
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
})();
