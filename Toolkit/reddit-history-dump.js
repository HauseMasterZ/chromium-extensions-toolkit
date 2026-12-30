/* reddit-history-dump.js */
/* Ephemeral modern Reddit user history dumper (async hybrid: Live + PullPush default; manual Arctic Shift + PostRewind + Web Search) */

(() => {
  if (window.__TOOLKIT_REDDIT_HISTORY_LOADED__) return;
  window.__TOOLKIT_REDDIT_HISTORY_LOADED__ = true;

  const MODERN_REDDIT_HOSTS = new Set(['www.reddit.com', 'reddit.com', 'sh.reddit.com']);
  const REDDIT_URL_HOSTS = new Set([
    'www.reddit.com',
    'reddit.com',
    'old.reddit.com',
    'sh.reddit.com',
    'new.reddit.com',
    'np.reddit.com',
    'm.reddit.com'
  ]);
  const MAX_RETRIES = 2; // User-specified retry count before failing a stream
  const ARCHIVE_PAGE_SIZE = 100; // Documented max size/limit for Arctic Shift, PullPush, and r/<sub>/search.json
  const API_SEARCH_PAGE_SIZE = 25; // Standard Reddit API search listing page size
  const SHREDDIT_PARTIAL_ACCEPT = 'text/vnd.reddit.partial+html, text/html;q=0.9';
  const POST_SEARCH_SWEEPS = [
    ['new', null],
    ['top', 'all'],
    ['top', 'year'],
    ['top', 'month'],
    ['top', 'week'],
    ['top', 'day'],
    ['relevance', null],
    ['comments', null]
  ];
  const COMMENT_SEARCH_SORTS = ['new', 'top', 'relevance', 'comments'];

  // Empirically grounded per-provider request spacing (from approved feasibility report)
  const PROVIDERS = {
    'reddit-live': { label: 'Live', minIntervalMs: 1200 },
    'arctic-shift': { label: 'Arctic Shift', minIntervalMs: 700 },
    'pullpush': { label: 'PullPush', minIntervalMs: 4000 },
    'postrewind': { label: 'PostRewind', minIntervalMs: 0 },
    'websearch': { label: 'Web Search', minIntervalMs: 0 },
    'treg': { label: 'Treg', minIntervalMs: 0 }
  };
  const SOURCE_BADGE_LABELS = {
    'reddit-live': 'Live',
    'arctic-shift': 'Arctic Shift',
    'pullpush': 'PullPush',
    'postrewind': 'PostRewind',
    'websearch': 'Web Search',
    'exa': 'Exa',
    'tavily': 'Tavily',
    'treg': 'Treg'
  };

  const DEFAULT_PROVIDER_ORDER = ['reddit-live', 'pullpush'];
  const MANUAL_PROVIDERS = new Set(['arctic-shift', 'postrewind', 'websearch', 'treg']);
  const PROVIDER_ORDER = ['reddit-live', 'pullpush', 'arctic-shift', 'postrewind', 'websearch', 'treg'];
  const PLACEHOLDER_TEXTS = new Set(['[deleted]', '[removed]', 'removed by reddit', 'deleted by user']);
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const state = {
    username: '',
    runId: 0,
    reqSeq: 0,
    running: false,
    activeStreams: 0,
    hasHydratedRun: false,
    manualRunning: {
      'arctic-shift': false,
      'postrewind': false,
      'websearch': false,
      'treg': false
    },
    abortController: null,
    abortSignalCleanup: null,
    activeFilter: 'all', // 'all' | 'posts' | 'comments'
    excludedSources: new Set(), // opted-out provider keys from PROVIDER_ORDER
    itemsById: new Map(), // key: 't3_<id>' | 't1_<id>'
    discoveredSubreddits: new Set(),
    rawRecords: null, // populated during active hydration, nulled after unification
    lastRequestAt: {
      'reddit-live': 0,
      'arctic-shift': 0,
      'pullpush': 0,
      'postrewind': 0,
      'websearch': 0,
      'treg': 0
    },
    providerQueues: {
      'reddit-live': Promise.resolve(),
      'arctic-shift': Promise.resolve(),
      'pullpush': Promise.resolve(),
      'postrewind': Promise.resolve(),
      'websearch': Promise.resolve(),
      'treg': Promise.resolve()
    },
    sourceStatus: createEmptySourceStatus(),
    renderedCards: new Map(), // key: fullname -> { el, sig }
    displayLimit: 100,
    pendingRenderRafId: null,
    renderVersion: 0,
    toastDismissTimer: null,
    toastFocused: false,
    webSearchConfig: {
      configured: false,
      provider: 'exa',
      exaConfigured: false,
      exaSuffix: '',
      tavilyConfigured: false,
      tavilySuffix: ''
    },
    webSearchFeedback: '',
    webSearchPopoverEl: null,
    webSearchDocClickHandler: null,
    webSearchEscHandler: null,
    lastKnownPath: location.pathname,
    awaitingHydration: false,
    pendingRenderAfterHydration: false,
    routeTransitionGen: 0,
    routeTransitionRafId: null,
    routeTransition: null,
    domMutationSeq: 0,
    observer: null,
    popstateHandler: null,
    navClickHandler: null,
    navigationHandler: null,
    navigationSuccessHandler: null,
    navigationErrorHandler: null,
    pagehideHandler: null,
    rootEl: null,
    toastEl: null
  };

  function createEmptySourceStatus() {
    return {
      'reddit-live': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'pullpush': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'arctic-shift': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'postrewind': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'websearch': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'treg': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' }
    };
  }

  function resetProviderQueues() {
    state.providerQueues = {
      'reddit-live': Promise.resolve(),
      'arctic-shift': Promise.resolve(),
      'pullpush': Promise.resolve(),
      'postrewind': Promise.resolve(),
      'websearch': Promise.resolve(),
      'treg': Promise.resolve()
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

  function proxyRuntimeRequest(buildPayload, makeFallback, runId, signal) {
    if (signal?.aborted || runId !== state.runId) {
      return Promise.resolve(makeFallback(true, 'Aborted'));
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
        finish(makeFallback(true, 'Aborted'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      try {
        chrome.runtime.sendMessage(buildPayload(requestId), (response) => {
          if (chrome.runtime.lastError) {
            finish(makeFallback(Boolean(signal?.aborted), chrome.runtime.lastError.message || 'IPC error'));
            return;
          }
          finish(response || makeFallback(false, 'Empty proxy response'));
        });
      } catch (err) {
        finish(makeFallback(false, err?.message || 'sendMessage failed'));
      }
    });
  }

  function proxyArchiveFetch(url, runId, signal) {
    return proxyRuntimeRequest(
      (requestId) => ({ action: 'reddit_history_fetch', url, requestId, runId }),
      (aborted, error) => ({
        ok: false,
        aborted,
        status: 0,
        retryAfterMs: 0,
        cfCacheStatus: '',
        contentType: '',
        json: null,
        error
      }),
      runId,
      signal
    );
  }

  function proxyPostRewindFetch(username, mode, runId, signal) {
    return proxyRuntimeRequest(
      (requestId) => ({ action: 'reddit_postrewind_fetch', username, mode, requestId, runId }),
      (aborted, error) => ({
        ok: false,
        aborted,
        status: 0,
        retryAfterMs: 0,
        contentType: '',
        json: null,
        error
      }),
      runId,
      signal
    );
  }

  function proxyWebSearchFetch(username, provider, runId, signal) {
    return proxyRuntimeRequest(
      (requestId) => ({ action: 'reddit_websearch_fetch', username, provider, requestId, runId }),
      (aborted, error) => ({
        ok: false,
        aborted,
        status: 0,
        retryAfterMs: 0,
        provider: provider === 'tavily' ? 'tavily' : 'exa',
        json: null,
        error
      }),
      runId,
      signal
    );
  }

  function proxyTregFetch(username, mode, runId, signal) {
    return proxyRuntimeRequest(
      (requestId) => ({ action: 'reddit_treg_fetch', username, mode, requestId, runId }),
      (aborted, error) => ({
        ok: false,
        aborted,
        status: 0,
        code: '',
        retryAfterMs: 0,
        mode: mode === 'web-search' ? 'web-search' : 'reddit-posts',
        servedBy: '',
        costMicro: '',
        resultState: '',
        json: null,
        error
      }),
      runId,
      signal
    );
  }

  function sendWebSearchConfigIpc(payload) {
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

  const VERIFIED_AUTHOR_SOURCES = new Set(['reddit-live', 'pullpush', 'arctic-shift', 'postrewind']);

  function extractPostIdFromPermalink(permalink) {
    if (!permalink) return '';
    const match = String(permalink).match(/\/comments\/([a-z0-9]+)/i);
    return match ? normalizeBase36Id(match[1], 't3') : '';
  }

  function extractCommentIdFromPermalink(permalink) {
    if (!permalink) return '';
    try {
      const parsed = new URL(String(permalink), 'https://www.reddit.com');
      const p = parsed.pathname || '';
      const fullMatch = p.match(/\/comments\/[a-z0-9]+\/[^/]+\/([a-z0-9]+)(?:\/|$)/i);
      if (fullMatch) return normalizeBase36Id(fullMatch[1], 't1');
      const shortMatch = p.match(/\/comment\/([a-z0-9]+)(?:\/|$)/i);
      if (shortMatch) return normalizeBase36Id(shortMatch[1], 't1');
      return '';
    } catch {
      return '';
    }
  }

  function isExactCommentPermalink(permalink, expectedCommentId = '') {
    const cid = extractCommentIdFromPermalink(permalink);
    if (!cid) return false;
    if (!expectedCommentId) return true;
    return cid === String(expectedCommentId).toLowerCase();
  }

  function ensureExactCommentPermalink(rawUrl, postId, commentId, subreddit = '') {
    const normCommentId = normalizeBase36Id(commentId, 't1');
    const cleanInput = rawUrl
      ? sanitizeHttpUrl(String(rawUrl).startsWith('/') ? `https://www.reddit.com${rawUrl}` : String(rawUrl))
      : '';
    if (cleanInput && isExactCommentPermalink(cleanInput, normCommentId)) {
      return cleanInput;
    }
    if (cleanInput && normCommentId) {
      try {
        const parsed = new URL(cleanInput);
        if (REDDIT_URL_HOSTS.has(parsed.hostname.toLowerCase())) {
          const p = parsed.pathname || '';
          const withSlug = p.match(/^(\/(?:(?:r|user|u)\/[^/]+\/)?comments\/([a-z0-9]+)\/([^/]+))\/?$/i);
          if (withSlug) {
            parsed.pathname = `${withSlug[1]}/${normCommentId}/`;
            parsed.hash = '';
            return sanitizeHttpUrl(parsed.toString());
          }
          const noSlug = p.match(/^(\/(?:(?:r|user|u)\/[^/]+\/)?comments\/([a-z0-9]+))\/?$/i);
          if (noSlug) {
            parsed.pathname = `${noSlug[1]}/_/${normCommentId}/`;
            parsed.hash = '';
            return sanitizeHttpUrl(parsed.toString());
          }
        }
      } catch {}
    }
    const normPostId = normalizeBase36Id(postId, 't3') || extractPostIdFromPermalink(cleanInput);
    const subClean = String(subreddit || '').trim().replace(/^r\//i, '');
    if (normPostId && normCommentId) {
      if (subClean && /^[A-Za-z0-9_]+$/.test(subClean)) {
        return `https://www.reddit.com/r/${encodeURIComponent(subClean)}/comments/${normPostId}/_/${normCommentId}/`;
      }
      return `https://www.reddit.com/comments/${normPostId}/_/${normCommentId}/`;
    }
    if (normCommentId) {
      return `https://www.reddit.com/comment/${normCommentId}/`;
    }
    return cleanInput;
  }

  function rankCommentPermalink(permalink, commentId) {
    if (!permalink) return 0;
    if (isExactCommentPermalink(permalink, commentId)) {
      return /\/comments\/[a-z0-9]+/i.test(permalink) ? 3 : 2;
    }
    if (/\/comments\/[a-z0-9]+/i.test(permalink)) return 1;
    return 0;
  }

  function chooseBestCommentPermalink(winnerUrl, loserUrl, postId, commentId, subreddit) {
    const winRank = rankCommentPermalink(winnerUrl, commentId);
    const loseRank = rankCommentPermalink(loserUrl, commentId);
    const chosen = loseRank > winRank ? loserUrl : (winnerUrl || loserUrl || '');
    return ensureExactCommentPermalink(chosen, postId, commentId, subreddit);
  }

  const SEARCH_SNIPPET_SOURCES = new Set(['treg', 'exa', 'tavily', 'websearch']);

  function hasVerifiedAuthorSource(item) {
    if (!item) return false;
    return item.sources instanceof Set
      ? Array.from(item.sources).some((src) => VERIFIED_AUTHOR_SOURCES.has(src))
      : VERIFIED_AUTHOR_SOURCES.has(item.source);
  }

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function containsExactUsername(targetLower, ...fields) {
    const clean = String(targetLower || '').trim().replace(/^u\//i, '').toLowerCase();
    if (!clean) return false;
    const re = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(clean)}(?![a-z0-9_-])`, 'i');
    for (const f of fields) {
      if (typeof f === 'string' && f && re.test(f)) return true;
    }
    return false;
  }

  function isCommentByOp(item) {
    if (!item || item.kind !== 'comment') return false;
    if (item.isOp === true) return true;
    const postId = item.postId || extractPostIdFromPermalink(item.permalink);
    if (!postId) return false;
    const post = state.itemsById.get(`t3_${postId}`);
    if (!post || post.kind !== 'post') return false;
    if (!hasVerifiedAuthorSource(post)) return false;
    const commentAuthor = String(item.author || '').trim().replace(/^u\//i, '');
    const postAuthor = String(post.author || '').trim().replace(/^u\//i, '');
    if (!commentAuthor || !postAuthor || isPlaceholderText(commentAuthor) || isPlaceholderText(postAuthor)) {
      return false;
    }
    return commentAuthor.toLowerCase() === postAuthor.toLowerCase();
  }

  function mergeTwoRecords(existing, incoming) {
    const existingTs = getEffectiveTimestamp(existing);
    const incomingTs = getEffectiveTimestamp(incoming);
    const existingIsSnippetOnly = Boolean(existing.isSearchSnippet && !hasVerifiedAuthorSource(existing));
    const incomingIsSnippetOnly = Boolean(incoming.isSearchSnippet && !hasVerifiedAuthorSource(incoming));
    const incomingIsNewer = existingIsSnippetOnly !== incomingIsSnippetOnly
      ? !incomingIsSnippetOnly
      : (
          incomingTs > existingTs ||
          (incomingTs === existingTs && incoming.source === 'reddit-live' && existing.source !== 'reddit-live')
        );

    const winner = incomingIsNewer ? incoming : existing;
    const loser = incomingIsNewer ? existing : incoming;
    const winnerVerified = hasVerifiedAuthorSource(winner);
    const winnerIsNonSnippet = winnerVerified || !winner.isSearchSnippet;
    const loserIsSnippetOnly = Boolean(loser.isSearchSnippet && !hasVerifiedAuthorSource(loser));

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
    const allowLoserBody = loserHasRealBody && !(winnerIsNonSnippet && loserIsSnippetOnly);
    const body = winnerHasRealBody
      ? winner.body
      : (allowLoserBody ? loser.body : (winner.body || (loserIsSnippetOnly && winnerIsNonSnippet ? '' : loser.body) || ''));
    const deleted = winnerHasRealBody || allowLoserBody
      ? false
      : (winnerIsNonSnippet && loserIsSnippetOnly ? Boolean(winner.deleted) : Boolean(winner.deleted && loser.deleted));
    const removalStatus = winner.removalStatus || loser.removalStatus || '';

    const score = Number.isFinite(winner.score) ? winner.score : (Number.isFinite(loser.score) ? loser.score : null);
    const numComments = Number.isFinite(winner.numComments)
      ? winner.numComments
      : (Number.isFinite(loser.numComments) ? loser.numComments : null);

    const kind = winner.kind || loser.kind;
    const id = winner.id || loser.id;
    const postId = winner.postId || loser.postId || '';
    const subreddit = winner.subreddit || loser.subreddit;
    const permalink = kind === 'comment'
      ? chooseBestCommentPermalink(winner.permalink, loser.permalink, postId, id, subreddit)
      : (winner.permalink || loser.permalink);
    const keepWinnerTimestamps = winnerIsNonSnippet && loserIsSnippetOnly && (winner.createdUtc || 0) > 0;
    const createdUtc = keepWinnerTimestamps
      ? winner.createdUtc
      : Math.max(winner.createdUtc || 0, loser.createdUtc || 0);
    const editedUtc = keepWinnerTimestamps
      ? (winner.editedUtc || 0)
      : Math.max(winner.editedUtc || 0, loser.editedUtc || 0);
    const isSearchSnippet = !hasVerifiedAuthorSource({ sources: mergedSources })
      && Boolean(existing.isSearchSnippet && incoming.isSearchSnippet);

    return {
      kind,
      id,
      postId,
      fullname: winner.fullname || loser.fullname,
      author: winner.author || loser.author,
      subreddit,
      title,
      body,
      linkTitle: winner.linkTitle || loser.linkTitle,
      externalUrl: winner.externalUrl || loser.externalUrl,
      permalink,
      score,
      numComments,
      createdUtc,
      editedUtc,
      deleted,
      removalStatus,
      isOp: Boolean(winner.isOp || loser.isOp),
      isSearchSnippet,
      source: winner.source || loser.source,
      sources: mergedSources
    };
  }

  function recordHydratedItem(raw, runId) {
    if (!raw || !raw.fullname || runId !== state.runId) return false;
    if (raw.subreddit) {
      const subClean = String(raw.subreddit).trim().replace(/^r\//i, '');
      if (subClean && /^[A-Za-z0-9_]+$/.test(subClean)) {
        state.discoveredSubreddits.add(subClean.toLowerCase());
      }
    }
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
      postId: id,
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
      isOp: false,
      source
    };
  }

  function normalizeArchiveComment(item, source) {
    const id = normalizeBase36Id(item?.id || item?.name, 't1');
    if (!id) return null;
    const body = typeof item?.body === 'string' ? item.body : '';
    const linkId = normalizeBase36Id(item?.link_id, 't3');
    const permalinkRaw = typeof item?.permalink === 'string' ? item.permalink : '';
    const subreddit = String(item?.subreddit || '').replace(/^r\//i, '');
    const postId = linkId || extractPostIdFromPermalink(permalinkRaw);
    const permalink = ensureExactCommentPermalink(permalinkRaw, postId, id, subreddit);
    const authorStr = String(item?.author || '').trim().replace(/^u\//i, '');
    const linkAuthor = typeof item?.link_author === 'string' ? item.link_author.trim().replace(/^u\//i, '') : '';
    const isOp = Boolean(
      item?.is_submitter === true ||
      (linkAuthor && authorStr && !isPlaceholderText(linkAuthor) && !isPlaceholderText(authorStr) &&
        linkAuthor.toLowerCase() === authorStr.toLowerCase())
    );
    const deleted = isPlaceholderText(body) || item?.collapsed_reason_code === 'DELETED';
    const createdUtc = Number(item?.created_utc || 0);
    return {
      kind: 'comment',
      id,
      postId,
      fullname: `t1_${id}`,
      author: authorStr,
      subreddit,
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
      isOp,
      source
    };
  }

  function normalizePostRewindItem(item, mode, targetUserLower) {
    if (!item || typeof item !== 'object') return null;
    const isPost = mode === 'posts';
    const author = String(item.author || '').trim().replace(/^u\//i, '');
    if (author && targetUserLower && author.toLowerCase() !== targetUserLower) return null;
    const id = normalizeBase36Id(item.id, isPost ? 't3' : 't1');
    if (!id) return null;
    const postId = normalizeBase36Id(item.postId, 't3');
    const subreddit = String(item.subreddit || '').trim().replace(/^r\//i, '');
    const title = typeof item.title === 'string' ? item.title : '';
    const text = typeof item.text === 'string' ? item.text : '';
    const parentTitle = typeof item.parentTitle === 'string' ? item.parentTitle : '';
    const statusStr = typeof item.status === 'string' ? item.status.trim() : '';
    const removalStatus = statusStr && statusStr.toLowerCase() !== 'live' ? statusStr : '';
    const rawUrl = typeof item.url === 'string' ? item.url : '';
    const resolvedPostId = isPost ? id : (postId || extractPostIdFromPermalink(rawUrl));
    const fallbackPostUrl = subreddit
      ? `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/comments/${id}/`
      : `https://www.reddit.com/comments/${id}/`;
    const permalink = isPost
      ? (rawUrl ? sanitizeHttpUrl(rawUrl) : fallbackPostUrl)
      : ensureExactCommentPermalink(rawUrl, resolvedPostId, id, subreddit);
    const effectiveAuthor = author || state.username;
    const postAuthor = typeof item.postAuthor === 'string' ? item.postAuthor.trim().replace(/^u\//i, '') : '';
    const isOp = !isPost && Boolean(
      item.isOp === true ||
      item.is_submitter === true ||
      (postAuthor && effectiveAuthor && !isPlaceholderText(postAuthor) && !isPlaceholderText(effectiveAuthor) &&
        postAuthor.toLowerCase() === effectiveAuthor.toLowerCase())
    );
    const deleted = Boolean(removalStatus)
      || (isPost ? (isPlaceholderText(title) && isPlaceholderText(text)) : isPlaceholderText(text));

    return {
      kind: isPost ? 'post' : 'comment',
      id,
      postId: resolvedPostId,
      fullname: `${isPost ? 't3' : 't1'}_${id}`,
      author: effectiveAuthor,
      subreddit,
      title: isPost ? (title || '(untitled post)') : '',
      body: text,
      linkTitle: isPost ? '' : parentTitle,
      externalUrl: '',
      permalink,
      score: parseOptionalNumber(item.score),
      numComments: null,
      createdUtc: parseTimestampAttr(item.createdAt),
      editedUtc: 0,
      deleted,
      removalStatus,
      isOp,
      source: 'postrewind'
    };
  }

  function parseRedditUrlInfo(rawUrl) {
    const clean = sanitizeHttpUrl(rawUrl);
    if (!clean) return null;
    try {
      const parsed = new URL(clean);
      if (!REDDIT_URL_HOSTS.has(parsed.hostname.toLowerCase())) return null;
      const pathname = parsed.pathname || '';
      const subMatch = pathname.match(/\/r\/([^/]+)/i);
      const subreddit = subMatch ? decodeURIComponent(subMatch[1]).replace(/^r\//i, '') : '';
      const commentFullMatch = pathname.match(/\/comments\/([a-z0-9]+)\/[^/]+\/([a-z0-9]+)/i);
      if (commentFullMatch) {
        const postId = normalizeBase36Id(commentFullMatch[1], 't3');
        const commentId = normalizeBase36Id(commentFullMatch[2], 't1');
        if (commentId) {
          return { kind: 'comment', id: commentId, postId, subreddit, permalink: clean };
        }
      }
      const commentShortMatch = pathname.match(/\/comment\/([a-z0-9]+)/i);
      if (commentShortMatch) {
        const commentId = normalizeBase36Id(commentShortMatch[1], 't1');
        if (commentId) {
          return { kind: 'comment', id: commentId, postId: '', subreddit, permalink: clean };
        }
      }
      const postMatch = pathname.match(/\/comments\/([a-z0-9]+)/i);
      if (postMatch) {
        const postId = normalizeBase36Id(postMatch[1], 't3');
        if (postId) {
          return { kind: 'post', id: postId, postId, subreddit, permalink: clean };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  function normalizeWebSearchResult(item, provider, targetLower = '') {
    if (!item || typeof item !== 'object') return null;
    const info = parseRedditUrlInfo(item.url);
    if (!info) return null;
    const src = provider === 'tavily' ? 'tavily' : 'exa';
    const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
    const body = src === 'exa'
      ? (Array.isArray(item.highlights)
          ? item.highlights.map((h) => (typeof h === 'string' ? h.trim() : '')).filter(Boolean).join('\n...\n')
          : '')
      : (typeof item.content === 'string' ? item.content.trim() : '');
    const expectedUser = targetLower || state.username;
    if (expectedUser && !containsExactUsername(expectedUser, item.url, rawTitle, body)) {
      return null;
    }
    const createdUtc = parseTimestampAttr(item.publishedDate || item.published_date);
    const permalink = info.kind === 'comment'
      ? ensureExactCommentPermalink(info.permalink, info.postId, info.id, info.subreddit)
      : info.permalink;

    // Do not filter on item.author because search index author fields on Reddit threads may name the OP.
    return {
      kind: info.kind,
      id: info.id,
      postId: info.postId || '',
      fullname: `${info.kind === 'post' ? 't3' : 't1'}_${info.id}`,
      author: state.username,
      subreddit: info.subreddit,
      title: info.kind === 'post' ? (rawTitle || '(untitled post)') : '',
      body,
      linkTitle: info.kind === 'comment' ? rawTitle : '',
      externalUrl: '',
      permalink,
      score: null,
      numComments: null,
      createdUtc,
      editedUtc: 0,
      deleted: false,
      removalStatus: '',
      isOp: false,
      isSearchSnippet: true,
      source: src
    };
  }

  function extractTregRows(json, mode) {
    if (!json || typeof json !== 'object') return [];
    const output = json.output;
    if (Array.isArray(output)) return output;
    if (output && typeof output === 'object') {
      const keys = mode === 'reddit-posts'
        ? ['posts', 'results', 'items', 'data', 'rows']
        : ['results', 'items', 'data', 'rows', 'pages'];
      for (const k of keys) {
        if (Array.isArray(output[k])) return output[k];
      }
    }
    const raw = json.raw;
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.data?.children)) return raw.data.children;
      const keys = mode === 'reddit-posts'
        ? ['posts', 'results', 'items', 'data', 'rows']
        : ['results', 'items', 'data', 'rows', 'pages'];
      for (const k of keys) {
        if (Array.isArray(raw[k])) return raw[k];
      }
    }
    if (Array.isArray(json.results)) return json.results;
    if (Array.isArray(json.posts)) return json.posts;
    return [];
  }

  function normalizeTregRedditPost(entry, targetLower) {
    if (!entry || typeof entry !== 'object') return null;
    const row = (entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data))
      ? entry.data
      : entry;
    const rawAuthorVal = row.author ?? row.username ?? row.author_name;
    const rawAuthor = typeof rawAuthorVal === 'string'
      ? rawAuthorVal.trim().replace(/^u\//i, '').toLowerCase()
      : '';
    if (rawAuthor && targetLower && rawAuthor !== targetLower) {
      return null;
    }
    const expectedUser = targetLower || state.username;
    const rowBody = typeof row.selftext === 'string'
      ? row.selftext
      : (typeof row.body === 'string' ? row.body : (typeof row.text === 'string' ? row.text : ''));
    if (!rawAuthor && expectedUser && !containsExactUsername(expectedUser, row.url, row.permalink, row.title, rowBody)) {
      return null;
    }
    const id = normalizeBase36Id(row.id || row.name || row.post_id || row.postId, 't3');
    if (id) {
      const normalized = normalizeArchivePost({
        id,
        author: rawAuthor || state.username,
        subreddit: row.subreddit || row.subreddit_name_prefixed?.replace(/^r\//i, '') || '',
        title: typeof row.title === 'string' ? row.title : '',
        selftext: rowBody,
        permalink: typeof row.permalink === 'string'
          ? row.permalink
          : (typeof row.url === 'string' && /reddit\.com\/.*\/comments\//i.test(row.url) ? row.url : ''),
        url: typeof row.external_url === 'string' ? row.external_url : (typeof row.url === 'string' ? row.url : ''),
        created_utc: parseTimestampAttr(row.created_utc ?? row.createdUtc ?? row.created ?? row.published_at ?? row.publishedAt),
        score: parseOptionalNumber(row.score ?? row.ups),
        num_comments: parseOptionalNumber(row.num_comments ?? row.numComments ?? row.comments_count),
        removed_by_category: row.removed_by_category || ''
      }, 'treg');
      if (normalized) {
        normalized.isSearchSnippet = !rawAuthor;
        return normalized;
      }
    }
    const fallbackUrl = typeof row.url === 'string' ? row.url : (typeof row.permalink === 'string' ? row.permalink : '');
    if (!fallbackUrl) return null;
    const info = parseRedditUrlInfo(fallbackUrl);
    if (!info) return null;
    const permalink = info.kind === 'comment'
      ? ensureExactCommentPermalink(info.permalink, info.postId, info.id, info.subreddit)
      : info.permalink;
    return {
      kind: info.kind,
      id: info.id,
      postId: info.postId || '',
      fullname: `${info.kind === 'post' ? 't3' : 't1'}_${info.id}`,
      author: rawAuthor || state.username,
      subreddit: info.subreddit,
      title: info.kind === 'post' ? (String(row.title || '').trim() || '(untitled post)') : '',
      body: rowBody.trim(),
      linkTitle: info.kind === 'comment' ? String(row.title || '').trim() : '',
      externalUrl: '',
      permalink,
      score: parseOptionalNumber(row.score ?? row.ups),
      numComments: parseOptionalNumber(row.num_comments ?? row.numComments),
      createdUtc: parseTimestampAttr(row.created_utc ?? row.createdUtc ?? row.created ?? row.published_at ?? row.publishedAt),
      editedUtc: 0,
      deleted: false,
      removalStatus: '',
      isOp: false,
      isSearchSnippet: !rawAuthor,
      source: 'treg'
    };
  }

  function normalizeTregWebResult(item, targetLower = '') {
    if (!item || typeof item !== 'object') return null;
    const rawUrl = typeof item.url === 'string'
      ? item.url
      : (typeof item.link === 'string' ? item.link : '');
    const info = parseRedditUrlInfo(rawUrl);
    if (!info) return null;
    const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
    let body = '';
    if (Array.isArray(item.highlights)) {
      body = item.highlights.map((h) => (typeof h === 'string' ? h.trim() : '')).filter(Boolean).join('\n...\n');
    } else if (Array.isArray(item.passages)) {
      body = item.passages.map((p) => (typeof p === 'string' ? p.trim() : (typeof p?.text === 'string' ? p.text.trim() : ''))).filter(Boolean).join('\n...\n');
    } else if (typeof item.content === 'string') {
      body = item.content.trim();
    } else if (typeof item.snippet === 'string') {
      body = item.snippet.trim();
    } else if (typeof item.description === 'string') {
      body = item.description.trim();
    }
    const expectedUser = targetLower || state.username;
    if (expectedUser && !containsExactUsername(expectedUser, rawUrl, rawTitle, body)) {
      return null;
    }
    const createdUtc = parseTimestampAttr(item.publishedDate || item.published_date || item.date || item.publishedAt);
    const permalink = info.kind === 'comment'
      ? ensureExactCommentPermalink(info.permalink, info.postId, info.id, info.subreddit)
      : info.permalink;
    return {
      kind: info.kind,
      id: info.id,
      postId: info.postId || '',
      fullname: `${info.kind === 'post' ? 't3' : 't1'}_${info.id}`,
      author: state.username,
      subreddit: info.subreddit,
      title: info.kind === 'post' ? (rawTitle || '(untitled post)') : '',
      body,
      linkTitle: info.kind === 'comment' ? rawTitle : '',
      externalUrl: '',
      permalink,
      score: null,
      numComments: null,
      createdUtc,
      editedUtc: 0,
      deleted: false,
      removalStatus: '',
      isOp: false,
      isSearchSnippet: true,
      source: 'treg'
    };
  }

  const SHREDDIT_COMMENT_OWNER_SEL = 'shreddit-profile-comment, shreddit-comment, [data-testid="search-comment"], [data-testid="search-sdui-comment-unit"]';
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

  function findScopedElementByPriority(root, selectors, ownerSelector) {
    for (let i = 0; i < selectors.length; i++) {
      const hit = findScopedElement(root, selectors[i], ownerSelector);
      if (hit) return { node: hit, selector: selectors[i] };
    }
    return null;
  }

  const ALWAYS_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'SVG', 'NOSCRIPT', 'TEMPLATE']);
  const CHROME_SKIP_TAGS = new Set([
    'FACEPLATE-TIMEAGO',
    'FACEPLATE-NUMBER',
    'BUTTON',
    'SHREDDIT-COMMENT-ACTION-ROW',
    'SHREDDIT-COMMENT-AUTHOR-MODIFIER-ICON'
  ]);
  const CHROME_SKIP_SEL = '[slot="credit-bar"], [slot="authorName"], [slot="commentMeta"], [data-testid="comment-top-meta"], [data-testid="search-comment-author"], [slot="actionRow"]';
  const BLOCK_TAGS = new Set(['P', 'DIV', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'UL', 'OL']);
  const LINE_BREAK_BLOCK_TAGS = new Set(['LI', 'TR']);

  function isSkippedChromeElement(el) {
    if (!el || !el.tagName) return false;
    const tag = String(el.tagName).toUpperCase();
    if (CHROME_SKIP_TAGS.has(tag)) return true;
    if (tag === 'A') {
      const href = typeof el.getAttribute === 'function' ? String(el.getAttribute('href') || '') : '';
      if (/^\/(?:user|u)\//i.test(href)) return true;
    }
    if (typeof el.matches === 'function') {
      try {
        if (el.matches(CHROME_SKIP_SEL)) return true;
      } catch {}
    }
    return false;
  }

  function normalizeExtractedWhitespace(raw) {
    const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
    const cleaned = lines.map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim());
    return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function extractCleanBodyText(node, skipChrome = false, preserveNewlines = false) {
    if (!node) return '';
    const kids = node.childNodes || node.children;
    if (!kids || typeof kids.length !== 'number') {
      return normalizeExtractedWhitespace(node.textContent || '');
    }

    const segments = [];
    const normalBuf = [];
    const flushNormal = () => {
      if (normalBuf.length === 0) return;
      const norm = normalizeExtractedWhitespace(normalBuf.join(''));
      if (norm) segments.push(norm);
      normalBuf.length = 0;
    };

    const walk = (cur, targetBuf, inPre) => {
      if (!cur) return;
      const isText = cur.nodeType === 3 || cur.tagName === '#TEXT';
      if (isText) {
        const val = typeof cur.nodeValue === 'string' ? cur.nodeValue : (cur.textContent || '');
        if (!val) return;
        if (inPre) {
          targetBuf.push(val);
        } else if (preserveNewlines) {
          targetBuf.push(val.replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' '));
        } else {
          targetBuf.push(val.replace(/[ \t\r\n\u00a0]+/g, ' '));
        }
        return;
      }
      const isElem = cur.nodeType === 1 || (cur.tagName && cur.tagName !== '#TEXT');
      if (!isElem) return;

      const tag = String(cur.tagName || '').toUpperCase();
      if (ALWAYS_SKIP_TAGS.has(tag)) return;
      if (skipChrome && cur !== node && isSkippedChromeElement(cur)) return;

      if (tag === 'BR') {
        targetBuf.push('\n');
        return;
      }

      if (!inPre && tag === 'PRE') {
        flushNormal();
        const preBuf = [];
        const preKids = cur.childNodes || cur.children || [];
        for (let i = 0; i < preKids.length; i++) {
          walk(preKids[i], preBuf, true);
        }
        const preText = preBuf.join('').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
        if (preText) segments.push(preText);
        return;
      }

      const isBlock = BLOCK_TAGS.has(tag);
      const isLineBlock = LINE_BREAK_BLOCK_TAGS.has(tag);
      if (!inPre) {
        if (isBlock) targetBuf.push('\n\n');
        else if (isLineBlock) targetBuf.push('\n');
      }

      const curKids = cur.childNodes || cur.children || [];
      for (let i = 0; i < curKids.length; i++) {
        walk(curKids[i], targetBuf, inPre);
      }

      if (!inPre) {
        if (isBlock) targetBuf.push('\n\n');
        else if (isLineBlock) targetBuf.push('\n');
      }
    };

    walk(node, normalBuf, false);
    flushNormal();
    return segments.join('\n\n');
  }

  function stripWrapperChromeLines(text, authorAttr) {
    const authorLower = String(authorAttr || '').trim().replace(/^u\//i, '').toLowerCase();
    const lines = String(text || '').split('\n');
    while (lines.length > 0) {
      const top = lines[0].trim();
      const topLower = top.replace(/^u\//i, '').toLowerCase();
      if (
        !top ||
        top === '.' ||
        top === '\u2022' ||
        top === '\u00b7' ||
        (authorLower && topLower === authorLower) ||
        /^\d+\s*[smhdwy]o?\s+ago$/i.test(top)
      ) {
        lines.shift();
      } else {
        break;
      }
    }
    while (lines.length > 0) {
      const bot = lines[lines.length - 1].trim();
      if (!bot || /^votes?$/i.test(bot) || /^reply$/i.test(bot) || /^share$/i.test(bot)) {
        lines.pop();
      } else {
        break;
      }
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function extractCommentBodyText(bodyHit, authorAttr) {
    if (!bodyHit || !bodyHit.node) return '';
    const { node, selector } = bodyHit;
    const isBroadWrapper = selector === '[data-testid="search-comment-content"]' || selector === '[slot="comment"]';
    if (isBroadWrapper && typeof node.querySelectorAll === 'function') {
      const innerRtjson = node.querySelector('[id$="-rtjson-content"], [data-testid="comment-body"]');
      if (innerRtjson && !innerRtjson.closest(SHREDDIT_SKIP_SEL)) {
        return extractCleanBodyText(innerRtjson, false);
      }
      const paras = node.querySelectorAll('p');
      const cleanParas = [];
      for (let i = 0; i < paras.length; i++) {
        const p = paras[i];
        if (p.closest(SHREDDIT_SKIP_SEL)) continue;
        if (p.closest(CHROME_SKIP_SEL) || p.closest('button, shreddit-comment-action-row')) continue;
        const pText = extractCleanBodyText(p, false);
        if (pText) cleanParas.push(pText);
      }
      if (cleanParas.length > 0) {
        return cleanParas.join('\n\n');
      }
      return stripWrapperChromeLines(extractCleanBodyText(node, true, true), authorAttr);
    }
    return extractCleanBodyText(node, false);
  }

  const POST_BODY_SELECTORS = [
    '[id$="-post-rtjson-content"]',
    '[slot="text-body"]',
    '[data-click-id="text"]',
    '[data-testid="post-body"]'
  ];
  const COMMENT_BODY_SELECTORS = [
    '[id^="search-comment-"][id$="-post-rtjson-content"]',
    '[id$="-comment-rtjson-content"]',
    '[id$="-post-rtjson-content"]',
    '[data-testid="comment-body"]',
    '[slot="comment"]',
    '[data-testid="search-comment-content"]',
    'p'
  ];

  function extractNextPartialUrl(doc) {
    const partials = doc.querySelectorAll('faceplate-partial[src]');
    for (const partial of partials) {
      const src = partial.getAttribute('src') || '';
      const isLazy = partial.getAttribute('loading') === 'lazy';
      if (
        isLazy ||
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
        const timeAgoEl = findScopedElement(postEl, 'faceplate-timeago[ts]', SHREDDIT_POST_OWNER_SEL);
        if (timeAgoEl) createdUtc = parseTimestampAttr(timeAgoEl.getAttribute('ts'));
      }
      if (!createdUtc) {
        const timeEl = findScopedElement(postEl, 'faceplate-timeago time, time[datetime]', SHREDDIT_POST_OWNER_SEL);
        if (timeEl) createdUtc = parseTimestampAttr(timeEl.getAttribute('datetime'));
      }
      const editedUtc = parseTimestampAttr(postEl.getAttribute('edited-timestamp'));

      const title = (postEl.getAttribute('post-title') || titleLink?.textContent || '').trim();
      const bodyHit = findScopedElementByPriority(postEl, POST_BODY_SELECTORS, SHREDDIT_POST_OWNER_SEL);
      const body = bodyHit ? extractCleanBodyText(bodyHit.node, false) : '';

      const rawContentHref = postEl.getAttribute('content-href') || postEl.getAttribute('url') || '';
      const contentUrl = sanitizeHttpUrl(rawContentHref, location.origin);
      const externalUrl = contentUrl && !contentUrl.includes(`/comments/${id}`) ? contentUrl : '';

      let score = parseOptionalNumber(postEl.getAttribute('score'));
      if (score === null) {
        const scoreEl = findScopedElement(postEl, 'faceplate-number[number]', SHREDDIT_POST_OWNER_SEL);
        if (scoreEl) score = parseOptionalNumber(scoreEl.getAttribute('number'));
      }

      const postType = String(postEl.getAttribute('post-type') || '').toLowerCase();
      const deleted = postType === 'removed'
        || (Boolean(title) && isPlaceholderText(title))
        || (Boolean(body) && isPlaceholderText(body));

      items.push({
        kind: 'post',
        id,
        postId: id,
        fullname: `t3_${id}`,
        author: authorAttr || state.username,
        subreddit,
        title: title || '(untitled post)',
        body,
        linkTitle: '',
        externalUrl,
        permalink: sanitizeHttpUrl(href.startsWith('/') ? `https://www.reddit.com${href}` : href),
        score,
        numComments: parseOptionalNumber(postEl.getAttribute('comment-count')),
        createdUtc,
        editedUtc,
        deleted,
        removalStatus: '',
        isOp: false,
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
      'shreddit-profile-comment, [data-testid="search-sdui-comment-unit"], [data-testid="search-comment"], search-telemetry-tracker, div[id^="comment-"], shreddit-comment'
    );
    for (const el of containers) {
      if (el.closest(SHREDDIT_SKIP_SEL)) continue;
      if (el.matches('search-telemetry-tracker')) {
        if (el.querySelector(SHREDDIT_COMMENT_OWNER_SEL)) continue;
        if (el.parentElement && el.parentElement.closest(SHREDDIT_COMMENT_OWNER_SEL)) continue;
      }

      let trackingCtx = null;
      const tracker = el.hasAttribute('data-faceplate-tracking-context')
        ? el
        : findScopedElement(el, 'search-telemetry-tracker[data-faceplate-tracking-context]', SHREDDIT_COMMENT_OWNER_SEL);
      const rawCtx = tracker?.getAttribute('data-faceplate-tracking-context') || '';
      if (rawCtx) {
        try { trackingCtx = JSON.parse(rawCtx); } catch {}
      }
      const ctxCommentId = typeof trackingCtx?.comment?.id === 'string' ? trackingCtx.comment.id : '';
      const ctxPostId = typeof trackingCtx?.post?.id === 'string' ? trackingCtx.post.id : '';
      const ctxPostTitle = typeof trackingCtx?.post?.title === 'string' ? trackingCtx.post.title.trim() : '';
      const ctxPostAuthor = typeof trackingCtx?.post?.author === 'string' ? trackingCtx.post.author.trim().replace(/^u\//i, '') : '';
      const ctxSubreddit = typeof trackingCtx?.subreddit?.name === 'string' ? trackingCtx.subreddit.name.trim() : '';

      const COMMENT_LINK_SELECTORS = [
        'a[aria-labelledby^="comment-content-"]',
        'a[data-testid="comment-permalink"]',
        'a[href*="/comment/"]',
        'a[href*="/comments/"]'
      ];
      const findBestCommentLink = (expectedCommentId) => {
        const attrUrls = [el.getAttribute('permalink') || '', el.getAttribute('href') || ''].filter(Boolean);
        for (const attrUrl of attrUrls) {
          if (isExactCommentPermalink(attrUrl, expectedCommentId)) {
            return { exactHref: attrUrl, fallbackHref: attrUrl };
          }
        }
        let fallbackHref = attrUrls[0] || '';
        for (const sel of COMMENT_LINK_SELECTORS) {
          const candidates = el.querySelectorAll(sel);
          for (const cand of candidates) {
            if (cand.closest(SHREDDIT_SKIP_SEL)) continue;
            if (cand.closest('[id$="-rtjson-content"], [data-testid="comment-body"]')) continue;
            const owner = cand.closest(SHREDDIT_COMMENT_OWNER_SEL);
            if (owner && owner !== el) continue;
            const candHref = cand.getAttribute('href') || '';
            if (!candHref) continue;
            if (isExactCommentPermalink(candHref, expectedCommentId)) {
              return { exactHref: candHref, fallbackHref: candHref };
            }
            if (!fallbackHref) fallbackHref = candHref;
          }
        }
        return { exactHref: '', fallbackHref };
      };

      const elIdSuffix = el.id && el.id.startsWith('comment-') ? el.id.slice(8) : '';
      const rawAttrId = el.getAttribute('thingid')
        || el.getAttribute('comment-id')
        || ctxCommentId
        || elIdSuffix;
      const knownId = normalizeBase36Id(rawAttrId, 't1');
      const { exactHref, fallbackHref } = findBestCommentLink(knownId);
      const href = exactHref || fallbackHref;
      const commentIdFromHref = extractCommentIdFromPermalink(exactHref);
      const id = knownId || commentIdFromHref;
      if (!id || seenLocal.has(id)) continue;

      const authorEl = findScopedElement(el, 'a[href^="/user/"], a[href^="/u/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const authorAttr = (el.getAttribute('author') || authorEl?.textContent || '').trim().replace(/^u\//i, '');
      if (authorAttr && authorAttr.toLowerCase() !== targetUserLower) continue;

      const bodyHit = findScopedElementByPriority(el, COMMENT_BODY_SELECTORS, SHREDDIT_COMMENT_OWNER_SEL);
      const body = extractCommentBodyText(bodyHit, authorAttr);
      if (!body && !commentIdFromHref && !ctxCommentId && !el.matches('shreddit-profile-comment')) continue;

      seenLocal.add(id);
      const subMatch = href.match(/\/r\/([^/]+)/i);
      const subEl = findScopedElement(el, 'a[href^="/r/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const subreddit = (
        el.getAttribute('subreddit-prefixed-name') ||
        el.getAttribute('subreddit') ||
        ctxSubreddit ||
        (subMatch ? subMatch[1] : (subEl?.textContent || ''))
      ).trim().replace(/^r\//i, '');

      const threadLink = findScopedElement(el, 'a[data-testid="post-title"], h2 a[href*="/comments/"], h3 a[href*="/comments/"]', SHREDDIT_COMMENT_OWNER_SEL);
      const linkTitle = (el.getAttribute('post-title') || ctxPostTitle || threadLink?.textContent || '').trim();

      let createdUtc = parseTimestampAttr(el.getAttribute('created-timestamp'));
      if (!createdUtc) {
        const timeAgoEl = findScopedElement(el, 'faceplate-timeago[ts]', SHREDDIT_COMMENT_OWNER_SEL);
        if (timeAgoEl) createdUtc = parseTimestampAttr(timeAgoEl.getAttribute('ts'));
      }
      if (!createdUtc) {
        const timeEl = findScopedElement(el, 'faceplate-timeago time, time[datetime]', SHREDDIT_COMMENT_OWNER_SEL);
        if (timeEl) createdUtc = parseTimestampAttr(timeEl.getAttribute('datetime'));
      }
      const editedUtc = parseTimestampAttr(el.getAttribute('edited-timestamp'));

      let score = parseOptionalNumber(el.getAttribute('score'));
      if (score === null) {
        const scoreEl = findScopedElement(el, 'faceplate-number[number]', SHREDDIT_COMMENT_OWNER_SEL);
        if (scoreEl) score = parseOptionalNumber(scoreEl.getAttribute('number'));
      }

      const normPostId = normalizeBase36Id(ctxPostId, 't3')
        || extractPostIdFromPermalink(href)
        || extractPostIdFromPermalink(threadLink?.getAttribute('href') || '');
      const permalink = ensureExactCommentPermalink(href, normPostId, id, subreddit);
      const effectiveAuthor = authorAttr || state.username;
      const postAuthorAttr = (el.getAttribute('post-author') || ctxPostAuthor || '').trim().replace(/^u\//i, '');
      const hasDomOpFlag = (el.hasAttribute('is-op') && el.getAttribute('is-op') !== 'false')
        || el.getAttribute('author-is-op') === 'true'
        || Boolean(findScopedElement(el, '[author-is-op]:not([author-is-op="false"]), shreddit-comment-author-modifier-icon[type="op"], [aria-label="OP"]', SHREDDIT_COMMENT_OWNER_SEL));
      const isOp = Boolean(
        hasDomOpFlag ||
        (postAuthorAttr && effectiveAuthor && !isPlaceholderText(postAuthorAttr) && !isPlaceholderText(effectiveAuthor) &&
          postAuthorAttr.toLowerCase() === effectiveAuthor.toLowerCase())
      );
      const deleted = isPlaceholderText(body) || el.hasAttribute('is-removed') || el.hasAttribute('is-deleted');

      items.push({
        kind: 'comment',
        id,
        postId: normPostId,
        fullname: `t1_${id}`,
        author: effectiveAuthor,
        subreddit,
        title: '',
        body,
        linkTitle,
        externalUrl: '',
        permalink,
        score,
        numComments: null,
        createdUtc,
        editedUtc,
        deleted,
        removalStatus: '',
        isOp,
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
    const authorQuery = `author:"${username}"`;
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
    let anySourceOk = false;
    let useApiProxyFallback = false;

    const crawlShredditHtml = async (startUrl, acceptHeader) => {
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
          () => sameOriginFetch(currentUrl, acceptHeader, signal),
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

    const fetchPostJsonPage = async (sameOriginUrl, apiProxyUrl) => {
      const attemptApiProxy = async () => {
        const proxyRes = await proxyArchiveFetch(apiProxyUrl, runId, signal);
        if (!proxyRes.ok || proxyRes.aborted) return proxyRes;
        if (!proxyRes.json || typeof proxyRes.json !== 'object') {
          return { ok: false, aborted: false, status: proxyRes.status, retryAfterMs: 0, error: 'Malformed payload' };
        }
        return { ok: true, aborted: false, status: proxyRes.status, retryAfterMs: 0, payload: proxyRes.json, error: '' };
      };

      if (useApiProxyFallback) {
        return attemptApiProxy();
      }

      const localRes = await sameOriginFetch(sameOriginUrl, 'application/json', signal);
      if (localRes.aborted) return localRes;
      if (localRes.ok) {
        try {
          const payload = JSON.parse(localRes.text);
          return { ok: true, aborted: false, status: localRes.status, retryAfterMs: 0, payload, error: '' };
        } catch {
          // Fall through to api.reddit.com proxy on non-JSON same-origin response
        }
      }

      const proxyRes = await attemptApiProxy();
      if (proxyRes.ok) {
        useApiProxyFallback = true;
        return proxyRes;
      }
      return proxyRes.aborted ? proxyRes : {
        ok: false,
        aborted: false,
        status: localRes.status || proxyRes.status || 0,
        retryAfterMs: localRes.retryAfterMs || proxyRes.retryAfterMs || 0,
        error: localRes.ok ? 'Non-JSON' : (localRes.error || proxyRes.error || 'Request failed')
      };
    };

    const crawlPostJsonSearch = async (sameOriginBase, apiProxyBase, sort, timeRange, restrictSr) => {
      let after = '';
      let sweepOk = false;

      while (true) {
        if (signal.aborted || runId !== state.runId) return { aborted: true, ok: false };

        const localUrl = new URL(sameOriginBase, location.origin);
        localUrl.searchParams.set('q', authorQuery);
        if (restrictSr) localUrl.searchParams.set('restrict_sr', '1');
        localUrl.searchParams.set('include_over_18', 'on');
        localUrl.searchParams.set('sort', sort);
        if (timeRange) localUrl.searchParams.set('t', timeRange);
        localUrl.searchParams.set('limit', String(ARCHIVE_PAGE_SIZE));
        localUrl.searchParams.set('raw_json', '1');
        if (after) localUrl.searchParams.set('after', after);

        const apiUrl = new URL(apiProxyBase);
        apiUrl.searchParams.set('q', authorQuery);
        if (restrictSr) apiUrl.searchParams.set('restrict_sr', '1');
        apiUrl.searchParams.set('include_over_18', 'on');
        apiUrl.searchParams.set('sort', sort);
        if (timeRange) apiUrl.searchParams.set('t', timeRange);
        apiUrl.searchParams.set('limit', String(API_SEARCH_PAGE_SIZE));
        apiUrl.searchParams.set('raw_json', '1');
        if (after) apiUrl.searchParams.set('after', after);

        const res = await fetchWithRetry(
          'reddit-live',
          () => fetchPostJsonPage(localUrl.toString(), apiUrl.toString()),
          signal,
          runId
        );
        if (signal.aborted || runId !== state.runId) return { aborted: true, ok: false };

        if (!res.ok) {
          lastError = res.error || 'Request failed';
          return { aborted: false, ok: sweepOk };
        }

        sweepOk = true;
        const children = Array.isArray(res.payload?.data?.children) ? res.payload.data.children : [];
        const batch = [];
        for (const child of children) {
          if (child?.kind !== 't3' || !child.data) continue;
          if (String(child.data.author || '').toLowerCase() !== targetLower) continue;
          const normalized = normalizeArchivePost(child.data, 'reddit-live');
          if (normalized) batch.push(normalized);
        }
        recordUniqueBatch(batch);

        const nextAfter = typeof res.payload?.data?.after === 'string' ? res.payload.data.after : '';
        if (!nextAfter || nextAfter === after || children.length === 0) {
          break;
        }
        after = nextAfter;
      }

      return { aborted: false, ok: sweepOk };
    };

    // Step 1: Profile listing HTML yields <shreddit-profile-comment> real scores and edited timestamps
    const profileSegment = kind === 'post' ? 'submitted' : 'comments';
    const profileUrlObj = new URL(`/user/${encodeURIComponent(username)}/${profileSegment}/`, location.origin);
    profileUrlObj.searchParams.set('sort', 'new');
    const listingRes = await crawlShredditHtml(profileUrlObj.toString(), 'text/html,application/xhtml+xml');
    if (listingRes.aborted || signal.aborted || runId !== state.runId) return false;
    if (listingRes.ok) {
      anySourceOk = true;
    } else {
      lastError = listingRes.error;
    }

    if (kind === 'post') {
      // Step 2: Multi-sort sweeps across /search.json with api.reddit.com/search/ proxy fallback
      let postSearchOk = false;
      for (const [sort, timeRange] of POST_SEARCH_SWEEPS) {
        if (signal.aborted || runId !== state.runId) return false;
        const sweepRes = await crawlPostJsonSearch('/search.json', 'https://api.reddit.com/search/', sort, timeRange, false);
        if (sweepRes.aborted || signal.aborted || runId !== state.runId) return false;
        if (sweepRes.ok) {
          postSearchOk = true;
          anySourceOk = true;
        } else if (!postSearchOk) {
          break;
        }
      }

      // Step 3: Fallback via /svc/shreddit/search/ when JSON search failed across sweeps
      if (!postSearchOk) {
        for (const sort of COMMENT_SEARCH_SORTS) {
          if (signal.aborted || runId !== state.runId) return false;
          const searchUrlObj = new URL('/svc/shreddit/search/', location.origin);
          searchUrlObj.searchParams.set('q', authorQuery);
          searchUrlObj.searchParams.set('type', 'posts');
          searchUrlObj.searchParams.set('sort', sort);
          searchUrlObj.searchParams.set('include_over_18', 'on');
          const searchRes = await crawlShredditHtml(searchUrlObj.toString(), SHREDDIT_PARTIAL_ACCEPT);
          if (searchRes.aborted || signal.aborted || runId !== state.runId) return false;
          if (searchRes.ok) {
            anySourceOk = true;
          } else if (searchRes.error) {
            lastError = searchRes.error;
          }
        }
      }

      // Step 4: Subreddit sharding for posts using subreddits discovered across live/archive/comments
      const shardedSubs = new Set();
      const subsSnapshot = Array.from(state.discoveredSubreddits);
      for (const sub of subsSnapshot) {
        if (signal.aborted || runId !== state.runId) return false;
        if (!sub || shardedSubs.has(sub) || !/^[A-Za-z0-9_]+$/.test(sub)) continue;
        shardedSubs.add(sub);
        const shardRes = await crawlPostJsonSearch(
          `/r/${encodeURIComponent(sub)}/search.json`,
          `https://api.reddit.com/r/${encodeURIComponent(sub)}/search/`,
          'new',
          null,
          true
        );
        if (shardRes.aborted || signal.aborted || runId !== state.runId) return false;
        if (shardRes.ok) {
          anySourceOk = true;
        }
      }
    } else {
      // Step 2 (comments): Multi-sort sweeps via /svc/shreddit/search/ with partial HTML Accept header (no t= param)
      for (const sort of COMMENT_SEARCH_SORTS) {
        if (signal.aborted || runId !== state.runId) return false;
        const searchUrlObj = new URL('/svc/shreddit/search/', location.origin);
        searchUrlObj.searchParams.set('q', authorQuery);
        searchUrlObj.searchParams.set('type', 'comments');
        searchUrlObj.searchParams.set('sort', sort);
        searchUrlObj.searchParams.set('include_over_18', 'on');
        const searchRes = await crawlShredditHtml(searchUrlObj.toString(), SHREDDIT_PARTIAL_ACCEPT);
        if (searchRes.aborted || signal.aborted || runId !== state.runId) return false;
        if (searchRes.ok) {
          anySourceOk = true;
        } else if (searchRes.error) {
          lastError = searchRes.error;
        }
      }
    }

    if (!anySourceOk && seenIds.size === 0) {
      setStreamStatus('reddit-live', statusKey, 'error', lastError || 'Request failed');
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

  async function runPostRewindProvider(username, signal, runId) {
    const targetLower = username.toLowerCase();

    const fetchMode = async (mode) => {
      setStreamStatus('postrewind', mode, 'active', '');
      refreshActiveToast(username);

      const proxyRes = await enqueueProviderRequest(
        'postrewind',
        () => proxyPostRewindFetch(username, mode, runId, signal),
        signal,
        runId
      );
      if (signal.aborted || runId !== state.runId || proxyRes?.aborted) return false;

      if (!proxyRes?.ok) {
        const detail = proxyRes?.status === 429
          ? 'rate limited'
          : (proxyRes?.error || 'Failed');
        setStreamStatus('postrewind', mode, 'error', detail);
        return false;
      }

      const rows = Array.isArray(proxyRes.json?.rows) ? proxyRes.json.rows : null;
      if (!rows) {
        setStreamStatus('postrewind', mode, 'error', 'Malformed payload');
        return false;
      }

      const seenIds = new Set();
      let newInPage = 0;
      for (const row of rows) {
        const normalized = normalizePostRewindItem(row, mode, targetLower);
        if (!normalized) continue;
        recordHydratedItem(normalized, runId);
        if (!seenIds.has(normalized.fullname)) {
          seenIds.add(normalized.fullname);
          newInPage += 1;
        }
      }
      bumpStreamCount('postrewind', mode, newInPage);
      scheduleRender();
      refreshActiveToast(username);

      const parts = [];
      if (proxyRes.json?.available === false && rows.length === 0) {
        parts.push('unavailable');
      } else if (proxyRes.json?.previewLimited === true) {
        parts.push('preview');
      }
      const monthsCount = Array.isArray(proxyRes.json?.snapshotMonths)
        ? proxyRes.json.snapshotMonths.length
        : 0;
      if (monthsCount > 0) {
        parts.push(`${monthsCount} mo`);
      }

      setStreamStatus('postrewind', mode, 'ok', parts.join(', '));
      return true;
    };

    const results = await Promise.allSettled([fetchMode('comments'), fetchMode('posts')]);
    return results.some((r) => r.status === 'fulfilled' && r.value === true);
  }

  async function runWebSearchProvider(username, providerChoice, signal, runId) {
    setStreamStatus('websearch', 'posts', 'active', '');
    setStreamStatus('websearch', 'comments', 'active', '');
    refreshActiveToast(username);

    const proxyRes = await enqueueProviderRequest(
      'websearch',
      () => proxyWebSearchFetch(username, providerChoice, runId, signal),
      signal,
      runId
    );
    if (signal.aborted || runId !== state.runId || proxyRes?.aborted) return false;

    if (!proxyRes?.ok) {
      let detail = proxyRes?.error || 'Failed';
      if (proxyRes?.status === 401 || proxyRes?.status === 403) detail = 'invalid key';
      else if (proxyRes?.status === 429) detail = 'rate limited';
      setStreamStatus('websearch', 'posts', 'error', detail);
      setStreamStatus('websearch', 'comments', 'error', detail);
      return false;
    }

    const usedProvider = proxyRes.provider === 'tavily' ? 'tavily' : 'exa';
    const providerLabel = usedProvider === 'tavily' ? 'Tavily' : 'Exa';
    const rows = Array.isArray(proxyRes.json?.results) ? proxyRes.json.results : null;
    if (!rows) {
      setStreamStatus('websearch', 'posts', 'error', 'Malformed payload');
      setStreamStatus('websearch', 'comments', 'error', 'Malformed payload');
      return false;
    }

    const seenIds = new Set();
    let newPosts = 0;
    let newComments = 0;
    for (const row of rows) {
      const normalized = normalizeWebSearchResult(row, usedProvider, username.toLowerCase());
      if (!normalized) continue;
      recordHydratedItem(normalized, runId);
      if (!seenIds.has(normalized.fullname)) {
        seenIds.add(normalized.fullname);
        if (normalized.kind === 'post') newPosts += 1;
        else newComments += 1;
      }
    }
    bumpStreamCount('websearch', 'posts', newPosts);
    bumpStreamCount('websearch', 'comments', newComments);
    scheduleRender();
    refreshActiveToast(username);

    setStreamStatus('websearch', 'posts', 'ok', providerLabel);
    setStreamStatus('websearch', 'comments', 'ok', providerLabel);
    return true;
  }

  async function runTregProvider(username, signal, runId) {
    const targetLower = username.toLowerCase();
    setStreamStatus('treg', 'posts', 'active', '');
    setStreamStatus('treg', 'comments', 'active', '');
    refreshActiveToast(username);

    const fetchTregMode = async (mode) => {
      const proxyRes = await enqueueProviderRequest(
        'treg',
        () => proxyTregFetch(username, mode, runId, signal),
        signal,
        runId
      );
      if (signal.aborted || runId !== state.runId || proxyRes?.aborted) {
        return { ok: false, aborted: true, posts: 0, comments: 0, detail: '', code: '' };
      }
      if (!proxyRes?.ok) {
        let detail = proxyRes?.error || 'Failed';
        if (proxyRes?.code === 'missing_treg_token') detail = 'no token';
        else if (proxyRes?.status === 401 || proxyRes?.status === 403) detail = 'invalid token';
        else if (proxyRes?.status === 402) detail = 'quota exhausted';
        else if (proxyRes?.status === 429) detail = 'rate limited';
        return { ok: false, aborted: false, posts: 0, comments: 0, detail, code: proxyRes?.code || '' };
      }

      const rows = extractTregRows(proxyRes.json, mode);
      const seenIds = new Set();
      let newPosts = 0;
      let newComments = 0;
      for (const row of rows) {
        const normalized = mode === 'reddit-posts'
          ? normalizeTregRedditPost(row, targetLower)
          : normalizeTregWebResult(row, targetLower);
        if (!normalized) continue;
        recordHydratedItem(normalized, runId);
        if (!seenIds.has(normalized.fullname)) {
          seenIds.add(normalized.fullname);
          if (normalized.kind === 'post') newPosts += 1;
          else newComments += 1;
        }
      }
      if (newPosts > 0) bumpStreamCount('treg', 'posts', newPosts);
      if (newComments > 0) bumpStreamCount('treg', 'comments', newComments);
      scheduleRender();
      refreshActiveToast(username);
      return {
        ok: true,
        aborted: false,
        posts: newPosts,
        comments: newComments,
        detail: proxyRes.servedBy || '',
        code: ''
      };
    };

    const settled = await Promise.allSettled([
      fetchTregMode('reddit-posts'),
      fetchTregMode('web-search')
    ]);
    if (signal.aborted || runId !== state.runId) return false;

    const outcomes = settled.map((s) => s.status === 'fulfilled'
      ? s.value
      : { ok: false, aborted: false, posts: 0, comments: 0, detail: 'Failed', code: '' });
    const anyOk = outcomes.some((o) => o.ok);
    const missingToken = outcomes.some((o) => o.code === 'missing_treg_token');

    if (!anyOk) {
      const errDetail = missingToken
        ? 'set token in Tokens'
        : (outcomes.find((o) => o.detail)?.detail || 'Failed');
      setStreamStatus('treg', 'posts', 'error', errDetail);
      setStreamStatus('treg', 'comments', 'error', errDetail);
      if (missingToken) {
        updateToast('Treg: add token in Tokens window', 'warn', 0);
      }
      return false;
    }

    const servedLabels = [...new Set(outcomes.map((o) => o.detail).filter(Boolean))];
    const okDetail = servedLabels.length > 0 ? servedLabels.join(', ') : ':free';
    setStreamStatus('treg', 'posts', 'ok', okDetail);
    setStreamStatus('treg', 'comments', 'ok', okDetail);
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
    } else if (mode === 'postrewind') {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', 'M2.2 6a3.8 3.8 0 1 0 1.1-2.7L2 4.6M2 1.8v2.8h2.8M6 3.8v2.4l1.6 1');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.2');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('fill', 'none');
      svg.appendChild(path);
    } else if (mode === 'websearch') {
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', '5.2');
      circle.setAttribute('cy', '5.2');
      circle.setAttribute('r', '3');
      circle.setAttribute('stroke', 'currentColor');
      circle.setAttribute('stroke-width', '1.25');
      circle.setAttribute('fill', 'none');
      svg.appendChild(circle);
      const handle = document.createElementNS(SVG_NS, 'path');
      handle.setAttribute('d', 'M7.5 7.5L10.2 10.2');
      handle.setAttribute('stroke', 'currentColor');
      handle.setAttribute('stroke-width', '1.35');
      handle.setAttribute('stroke-linecap', 'round');
      handle.setAttribute('fill', 'none');
      svg.appendChild(handle);
    } else if (mode === 'treg') {
      const edges = document.createElementNS(SVG_NS, 'path');
      edges.setAttribute('d', 'M6 2.5L2.6 8.8M6 2.5L9.4 8.8M2.6 8.8H9.4');
      edges.setAttribute('stroke', 'currentColor');
      edges.setAttribute('stroke-width', '1.15');
      edges.setAttribute('stroke-linecap', 'round');
      edges.setAttribute('fill', 'none');
      svg.appendChild(edges);
      for (const [cx, cy] of [['6', '2.5'], ['2.6', '8.8'], ['9.4', '8.8']]) {
        const node = document.createElementNS(SVG_NS, 'circle');
        node.setAttribute('cx', cx);
        node.setAttribute('cy', cy);
        node.setAttribute('r', '1.35');
        svg.appendChild(node);
      }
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

  function isWebSearchPopoverOpen() {
    const pop = state.webSearchPopoverEl;
    if (!pop || !pop.isConnected) return false;
    if (pop.hasAttribute('popover')) {
      try {
        return pop.matches(':popover-open');
      } catch {
        return false;
      }
    }
    return pop.classList.contains('fallback-open');
  }

  function closeWebSearchPopover() {
    const pop = state.webSearchPopoverEl;
    if (!pop) return;
    pop.classList.remove('fallback-open');
    if (pop.hasAttribute('popover') && typeof pop.hidePopover === 'function') {
      try {
        if (pop.matches(':popover-open')) pop.hidePopover();
      } catch {}
    }
  }

  function removeWebSearchPopover() {
    closeWebSearchPopover();
    if (state.webSearchDocClickHandler) {
      document.removeEventListener('click', state.webSearchDocClickHandler);
      state.webSearchDocClickHandler = null;
    }
    if (state.webSearchEscHandler) {
      document.removeEventListener('keydown', state.webSearchEscHandler);
      state.webSearchEscHandler = null;
    }
    if (state.webSearchPopoverEl) {
      state.webSearchPopoverEl.remove();
      state.webSearchPopoverEl = null;
    }
    state.webSearchFeedback = '';
  }

  function updateWebSearchPopoverUi() {
    const pop = state.webSearchPopoverEl;
    if (!pop) return;
    const selectEl = pop.querySelector('#toolkit-rh-ws-provider');
    const statusEl = pop.querySelector('#toolkit-rh-ws-status');
    const clearBtn = pop.querySelector('.toolkit-rh-ws-clear');
    const runBtn = pop.querySelector('.toolkit-rh-ws-run');

    const cfg = state.webSearchConfig;
    const selectedProvider = cfg.provider === 'tavily' ? 'tavily' : 'exa';
    if (selectEl && selectEl.value !== selectedProvider) {
      selectEl.value = selectedProvider;
    }
    const isTavily = selectedProvider === 'tavily';
    const providerConfigured = isTavily ? Boolean(cfg.tavilyConfigured) : Boolean(cfg.exaConfigured);
    const suffix = isTavily ? cfg.tavilySuffix : cfg.exaSuffix;
    const label = isTavily ? 'Tavily' : 'Exa';

    if (statusEl) {
      if (state.webSearchFeedback) {
        statusEl.textContent = state.webSearchFeedback;
      } else if (providerConfigured) {
        statusEl.textContent = suffix ? `${label} key saved (...${suffix})` : `${label} key saved`;
      } else {
        statusEl.textContent = `No ${label} key saved`;
      }
    }
    if (clearBtn) {
      clearBtn.disabled = !providerConfigured;
    }
    if (runBtn) {
      runBtn.disabled = !providerConfigured || Boolean(state.manualRunning['websearch']);
    }
  }

  async function refreshWebSearchConfig() {
    const res = await sendWebSearchConfigIpc({ action: 'get_reddit_websearch_config' });
    if (res?.ok) {
      state.webSearchConfig = {
        configured: Boolean(res.configured),
        provider: res.provider === 'tavily' ? 'tavily' : 'exa',
        exaConfigured: Boolean(res.exaConfigured),
        exaSuffix: String(res.exaSuffix || ''),
        tavilyConfigured: Boolean(res.tavilyConfigured),
        tavilySuffix: String(res.tavilySuffix || '')
      };
    }
    updateWebSearchPopoverUi();
  }

  function ensureWebSearchPopover() {
    if (state.webSearchPopoverEl && state.webSearchPopoverEl.isConnected) {
      return state.webSearchPopoverEl;
    }
    const existing = document.getElementById('toolkit-reddit-websearch-popover');
    if (existing) existing.remove();

    const pop = document.createElement('div');
    pop.id = 'toolkit-reddit-websearch-popover';
    pop.className = 'toolkit-rh-ws-popover';
    pop.setAttribute('aria-label', 'Web Search API settings');
    if (supportsNativePopover()) {
      pop.setAttribute('popover', 'auto');
    }

    const heading = document.createElement('h3');
    heading.className = 'toolkit-rh-ws-title';
    heading.textContent = 'Web Search discovery';
    pop.appendChild(heading);

    const providerField = document.createElement('div');
    providerField.className = 'toolkit-rh-ws-field';
    const providerLabel = document.createElement('label');
    providerLabel.htmlFor = 'toolkit-rh-ws-provider';
    providerLabel.textContent = 'Provider';
    const providerSelect = document.createElement('select');
    providerSelect.id = 'toolkit-rh-ws-provider';
    providerSelect.className = 'toolkit-rh-ws-select';
    for (const [val, txt] of [['exa', 'Exa ($10/mo free)'], ['tavily', 'Tavily (1,000/mo free)']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = txt;
      providerSelect.appendChild(opt);
    }
    providerField.appendChild(providerLabel);
    providerField.appendChild(providerSelect);
    pop.appendChild(providerField);

    const keyField = document.createElement('div');
    keyField.className = 'toolkit-rh-ws-field';
    const keyLabel = document.createElement('label');
    keyLabel.htmlFor = 'toolkit-rh-ws-key';
    keyLabel.textContent = 'API key';
    const keyHint = document.createElement('span');
    keyHint.id = 'toolkit-rh-ws-hint';
    keyHint.className = 'toolkit-rh-ws-hint';
    keyHint.textContent = 'Stored locally in extension storage only.';
    const keyInput = document.createElement('input');
    keyInput.id = 'toolkit-rh-ws-key';
    keyInput.className = 'toolkit-rh-ws-input';
    keyInput.type = 'password';
    keyInput.autocomplete = 'off';
    keyInput.spellcheck = false;
    keyInput.setAttribute('aria-describedby', 'toolkit-rh-ws-hint toolkit-rh-ws-status');
    keyField.appendChild(keyLabel);
    keyField.appendChild(keyHint);
    keyField.appendChild(keyInput);
    pop.appendChild(keyField);

    const status = document.createElement('p');
    status.id = 'toolkit-rh-ws-status';
    status.className = 'toolkit-rh-ws-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    pop.appendChild(status);

    const actions = document.createElement('div');
    actions.className = 'toolkit-rh-ws-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'toolkit-rh-ws-btn toolkit-rh-ws-save';
    saveBtn.textContent = 'Save key';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'toolkit-rh-ws-btn toolkit-rh-ws-clear';
    clearBtn.textContent = 'Clear';

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'toolkit-rh-ws-btn toolkit-rh-ws-run';
    runBtn.textContent = 'Run search';

    actions.appendChild(saveBtn);
    actions.appendChild(clearBtn);
    actions.appendChild(runBtn);
    pop.appendChild(actions);

    providerSelect.addEventListener('change', async () => {
      const nextProvider = providerSelect.value === 'tavily' ? 'tavily' : 'exa';
      state.webSearchFeedback = '';
      state.webSearchConfig.provider = nextProvider;
      updateWebSearchPopoverUi();
      const res = await sendWebSearchConfigIpc({ action: 'save_reddit_websearch_key', provider: nextProvider });
      if (res?.ok) {
        state.webSearchConfig = {
          configured: Boolean(res.configured),
          provider: res.provider === 'tavily' ? 'tavily' : 'exa',
          exaConfigured: Boolean(res.exaConfigured),
          exaSuffix: String(res.exaSuffix || ''),
          tavilyConfigured: Boolean(res.tavilyConfigured),
          tavilySuffix: String(res.tavilySuffix || '')
        };
      }
      updateWebSearchPopoverUi();
    });

    const handleSaveKey = async () => {
      const selectedProvider = providerSelect.value === 'tavily' ? 'tavily' : 'exa';
      const rawVal = keyInput.value.trim();
      if (!rawVal) {
        state.webSearchFeedback = 'Enter an API key first.';
        updateWebSearchPopoverUi();
        return;
      }
      keyInput.value = '';
      const res = await sendWebSearchConfigIpc({
        action: 'save_reddit_websearch_key',
        provider: selectedProvider,
        apiKey: rawVal
      });
      if (res?.ok) {
        state.webSearchConfig = {
          configured: Boolean(res.configured),
          provider: res.provider === 'tavily' ? 'tavily' : 'exa',
          exaConfigured: Boolean(res.exaConfigured),
          exaSuffix: String(res.exaSuffix || ''),
          tavilyConfigured: Boolean(res.tavilyConfigured),
          tavilySuffix: String(res.tavilySuffix || '')
        };
        const suffix = selectedProvider === 'tavily' ? state.webSearchConfig.tavilySuffix : state.webSearchConfig.exaSuffix;
        state.webSearchFeedback = suffix
          ? `Saved ${selectedProvider === 'tavily' ? 'Tavily' : 'Exa'} key (...${suffix}).`
          : `Saved ${selectedProvider === 'tavily' ? 'Tavily' : 'Exa'} key.`;
      } else {
        state.webSearchFeedback = res?.error || 'Failed to save key.';
      }
      updateWebSearchPopoverUi();
    };

    saveBtn.addEventListener('click', handleSaveKey);

    clearBtn.addEventListener('click', async () => {
      const selectedProvider = providerSelect.value === 'tavily' ? 'tavily' : 'exa';
      keyInput.value = '';
      const res = await sendWebSearchConfigIpc({
        action: 'clear_reddit_websearch_key',
        provider: selectedProvider
      });
      if (res?.ok) {
        state.webSearchConfig = {
          configured: Boolean(res.configured),
          provider: res.provider === 'tavily' ? 'tavily' : 'exa',
          exaConfigured: Boolean(res.exaConfigured),
          exaSuffix: String(res.exaSuffix || ''),
          tavilyConfigured: Boolean(res.tavilyConfigured),
          tavilySuffix: String(res.tavilySuffix || '')
        };
        state.webSearchFeedback = `Cleared ${selectedProvider === 'tavily' ? 'Tavily' : 'Exa'} key.`;
      } else {
        state.webSearchFeedback = res?.error || 'Failed to clear key.';
      }
      updateWebSearchPopoverUi();
    });

    runBtn.addEventListener('click', () => {
      const selectedProvider = providerSelect.value === 'tavily' ? 'tavily' : 'exa';
      closeWebSearchPopover();
      triggerWebSearch(selectedProvider);
    });

    keyInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (keyInput.value.trim()) {
          handleSaveKey();
        } else if (!runBtn.disabled) {
          closeWebSearchPopover();
          triggerWebSearch(providerSelect.value === 'tavily' ? 'tavily' : 'exa');
        }
      }
    });

    pop.addEventListener('focusin', () => {
      state.toastFocused = true;
      if (state.toastDismissTimer) {
        clearTimeout(state.toastDismissTimer);
        state.toastDismissTimer = null;
      }
    });
    pop.addEventListener('focusout', (event) => {
      const next = event.relatedTarget;
      if ((state.toastEl && state.toastEl.contains(next)) || pop.contains(next)) return;
      state.toastFocused = false;
    });

    if (supportsNativePopover()) {
      pop.addEventListener('toggle', (event) => {
        if (event.newState === 'open') {
          state.webSearchFeedback = '';
          refreshWebSearchConfig();
        }
      });
    } else {
      state.webSearchDocClickHandler = (event) => {
        if (!isWebSearchPopoverOpen()) return;
        const triggerBtn = state.toastEl?.querySelector('.toolkit-rh-toast-websearch');
        if (pop.contains(event.target) || (triggerBtn && triggerBtn.contains(event.target))) return;
        closeWebSearchPopover();
      };
      state.webSearchEscHandler = (event) => {
        if (event.key === 'Escape' && isWebSearchPopoverOpen()) {
          closeWebSearchPopover();
        }
      };
      document.addEventListener('click', state.webSearchDocClickHandler);
      document.addEventListener('keydown', state.webSearchEscHandler);
    }

    (document.body || document.documentElement).appendChild(pop);
    state.webSearchPopoverEl = pop;
    updateWebSearchPopoverUi();
    return pop;
  }

  function updateManualTriggerButtons() {
    const toast = state.toastEl;
    if (!toast) return;
    const showManual = Boolean(state.hasHydratedRun && state.rootEl && state.rootEl.isConnected);
    const arcticBtn = toast.querySelector('.toolkit-rh-toast-arctic');
    const postRewindBtn = toast.querySelector('.toolkit-rh-toast-postrewind');
    const webSearchBtn = toast.querySelector('.toolkit-rh-toast-websearch');
    const tregBtn = toast.querySelector('.toolkit-rh-toast-treg');

    if (arcticBtn) {
      arcticBtn.hidden = !showManual;
      const isActive = Boolean(state.manualRunning['arctic-shift']);
      arcticBtn.disabled = isActive;
      arcticBtn.classList.toggle('manual-active', isActive);
    }
    if (postRewindBtn) {
      postRewindBtn.hidden = !showManual;
      const isActive = Boolean(state.manualRunning['postrewind']);
      postRewindBtn.disabled = isActive;
      postRewindBtn.classList.toggle('manual-active', isActive);
    }
    if (webSearchBtn) {
      webSearchBtn.hidden = !showManual;
      const isActive = Boolean(state.manualRunning['websearch']);
      webSearchBtn.disabled = isActive;
      webSearchBtn.classList.toggle('manual-active', isActive);
    }
    if (tregBtn) {
      tregBtn.hidden = !showManual;
      const isActive = Boolean(state.manualRunning['treg']);
      tregBtn.disabled = isActive;
      tregBtn.classList.toggle('manual-active', isActive);
    }
    if (!showManual) {
      closeWebSearchPopover();
    }
    updateWebSearchPopoverUi();
    if (typeof window.__TOOLKIT_REDDIT_HISTORY_CUE_SYNC__ === 'function') {
      window.__TOOLKIT_REDDIT_HISTORY_CUE_SYNC__({
        active: Boolean(state.rootEl && state.rootEl.isConnected),
        running: Boolean(state.running)
      });
    }
  }

  function supportsNativePopover() {
    return typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;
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

    const postRewindBtn = document.createElement('button');
    postRewindBtn.type = 'button';
    postRewindBtn.className = 'toolkit-rh-toast-btn toolkit-rh-toast-postrewind';
    postRewindBtn.setAttribute('aria-label', 'Fetch PostRewind archive preview');
    postRewindBtn.title = 'Fetch PostRewind (posts + comments preview)';
    postRewindBtn.hidden = true;
    postRewindBtn.appendChild(createToastIconSvg('postrewind'));
    postRewindBtn.addEventListener('click', () => {
      triggerPostRewind();
    });
    toast.appendChild(postRewindBtn);

    ensureWebSearchPopover();
    const webSearchBtn = document.createElement('button');
    webSearchBtn.type = 'button';
    webSearchBtn.className = 'toolkit-rh-toast-btn toolkit-rh-toast-websearch';
    webSearchBtn.setAttribute('aria-label', 'Web Search discovery (Exa or Tavily)');
    webSearchBtn.title = 'Web Search discovery (Exa / Tavily)';
    webSearchBtn.hidden = true;
    if (supportsNativePopover()) {
      webSearchBtn.setAttribute('popovertarget', 'toolkit-reddit-websearch-popover');
    } else {
      webSearchBtn.addEventListener('click', () => {
        const pop = ensureWebSearchPopover();
        const willOpen = !pop.classList.contains('fallback-open');
        pop.classList.toggle('fallback-open', willOpen);
        if (willOpen) {
          state.webSearchFeedback = '';
          refreshWebSearchConfig();
        }
      });
    }
    webSearchBtn.appendChild(createToastIconSvg('websearch'));
    toast.appendChild(webSearchBtn);

    const tregBtn = document.createElement('button');
    tregBtn.type = 'button';
    tregBtn.className = 'toolkit-rh-toast-btn toolkit-rh-toast-treg';
    tregBtn.setAttribute('aria-label', 'Fetch Treg (:free Reddit + web search fallback)');
    tregBtn.title = 'Fetch Treg (:free fallback using Tokens pool)';
    tregBtn.hidden = true;
    tregBtn.appendChild(createToastIconSvg('treg'));
    tregBtn.addEventListener('click', () => {
      triggerTreg();
    });
    toast.appendChild(tregBtn);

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
    toast.addEventListener('focusout', (event) => {
      const next = event.relatedTarget;
      if (state.webSearchPopoverEl && state.webSearchPopoverEl.contains(next)) return;
      state.toastFocused = false;
      const keepOpen = Boolean((state.rootEl && state.rootEl.isConnected) || isWebSearchPopoverOpen());
      if (!state.running && !keepOpen && state.toastEl && state.toastEl.classList.contains('visible')) {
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
      const keepOpen = Boolean((state.rootEl && state.rootEl.isConnected) || isWebSearchPopoverOpen());
      if (!state.toastFocused && !state.running && !keepOpen) {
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
    closeWebSearchPopover();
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
    if (autoDismissMs > 0 && !state.running && !state.toastFocused && !isWebSearchPopoverOpen()) {
      scheduleToastDismiss(autoDismissMs);
    }
  }

  function getProfileScope() {
    return document.querySelector('[data-testid="profile-main"], #main-content, main') || null;
  }

  function hasNonToolkitChildren(container) {
    if (!container || !container.children) return false;
    for (let i = 0; i < container.children.length; i++) {
      const child = container.children[i];
      if (!child || child === state.rootEl || child === state.toastEl || child === state.webSearchPopoverEl) {
        continue;
      }
      return true;
    }
    return false;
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

  function findHydratedFeedMountTarget() {
    const feed = document.querySelector('shreddit-feed');
    if (feed && feed.isConnected && feed.parentNode) return feed;

    const profileMain = document.querySelector('[data-testid="profile-main"]');
    if (profileMain && profileMain.isConnected && profileMain.parentNode && hasNonToolkitChildren(profileMain)) {
      return profileMain;
    }

    const fallbackSelectors = ['main [role="main"]', '#main-content', 'main'];
    for (const sel of fallbackSelectors) {
      const node = document.querySelector(sel);
      if (node && node.isConnected && node.parentNode && hasNonToolkitChildren(node)) {
        return node;
      }
    }
    return null;
  }

  function mountRootBeforeTarget(root, target) {
    if (!root || !target) return false;
    if (target === root || root.contains(target)) return false;

    if (target === document.body || target === document.documentElement) {
      if (root.parentNode === target && target.firstElementChild === root) return true;
      if (root.isConnected && 'moveBefore' in Element.prototype && typeof target.moveBefore === 'function') {
        try {
          target.moveBefore(root, target.firstChild || null);
          return true;
        } catch {}
      }
      target.prepend(root);
      return true;
    }

    const parent = target.parentNode;
    if (!parent) return false;
    if (root.parentNode === parent && root.nextElementSibling === target) return true;
    if (root.isConnected && 'moveBefore' in Element.prototype && typeof parent.moveBefore === 'function') {
      try {
        parent.moveBefore(root, target);
        return true;
      } catch {}
    }
    parent.insertBefore(root, target);
    return true;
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
    mountRootBeforeTarget(root, target);
    state.rootEl = root;
    updateHeaderAndSources();
    return root;
  }

  function formatStatusSegment(label, status, count, detail, isManual = false) {
    if (status === 'error') return `${label}=error${detail ? ` (${detail})` : ''}`;
    if (status === 'ok') return `${label}=${count > 0 ? 'ok' : 'empty'} (${count}${detail ? `, ${detail}` : ''})`;
    if (status === 'active') return `${label}=active (${count})`;
    return isManual ? `${label}=manual` : `${label}=idle`;
  }

  const WEBSEARCH_SOURCE_KEYS = new Set(['websearch', 'exa', 'tavily']);

  function resolveProviderKeyForSource(sourceKey) {
    if (WEBSEARCH_SOURCE_KEYS.has(sourceKey)) return 'websearch';
    return String(sourceKey || '');
  }

  function itemPassesSourceExclusions(item, excludedSources) {
    if (!excludedSources || excludedSources.size === 0) return true;
    if (item?.sources instanceof Set) {
      if (item.sources.size === 0) return true;
      for (const s of item.sources) {
        if (!excludedSources.has(resolveProviderKeyForSource(s))) {
          return true;
        }
      }
      return false;
    }
    const single = resolveProviderKeyForSource(item?.source);
    return !single || !excludedSources.has(single);
  }

  function getExcludedSourceLabels() {
    const labels = [];
    for (const key of PROVIDER_ORDER) {
      if (state.excludedSources.has(key)) {
        labels.push(PROVIDERS[key]?.label || key);
      }
    }
    return labels;
  }

  function updateHeaderAndSources() {
    if (!state.rootEl) return;
    if (state.awaitingHydration) {
      state.pendingRenderAfterHydration = true;
      return;
    }
    const heading = state.rootEl.querySelector('.toolkit-rh-heading');
    const summary = state.rootEl.querySelector('.toolkit-rh-summary');
    const sourcesEl = state.rootEl.querySelector('.toolkit-rh-sources');

    const nextHeading = `u/${state.username} history`;
    if (heading && heading.textContent !== nextHeading) heading.textContent = nextHeading;
    let nextSummary = `${countsLabel()}${state.running ? ' (loading...)' : ''}`;
    if (state.excludedSources.size > 0) {
      let matched = 0;
      for (const item of state.itemsById.values()) {
        if (state.activeFilter === 'posts' && item.kind !== 'post') continue;
        if (state.activeFilter === 'comments' && item.kind !== 'comment') continue;
        if (itemPassesSourceExclusions(item, state.excludedSources)) matched += 1;
      }
      const hiddenLabels = getExcludedSourceLabels();
      nextSummary = `${matched} shown (${countsLabel()}, hiding ${hiddenLabels.join(', ')})${state.running ? ' (loading...)' : ''}`;
    }
    if (summary && summary.textContent !== nextSummary) summary.textContent = nextSummary;

    for (const btn of state.rootEl.querySelectorAll('.toolkit-rh-tab-btn')) {
      const nextPressed = String(btn.dataset.filter === state.activeFilter);
      if (btn.getAttribute('aria-pressed') !== nextPressed) {
        btn.setAttribute('aria-pressed', nextPressed);
      }
    }

    if (sourcesEl) {
      const canReuse = sourcesEl.children
        && sourcesEl.children.length === PROVIDER_ORDER.length
        && sourcesEl.children[0]?.tagName === 'BUTTON';
      const pills = canReuse ? null : [];
      for (let i = 0; i < PROVIDER_ORDER.length; i++) {
        const key = PROVIDER_ORDER[i];
        const st = state.sourceStatus[key];
        const isManual = MANUAL_PROVIDERS.has(key);
        const isExcluded = state.excludedSources.has(key);
        const providerLabel = PROVIDERS[key]?.label || key;
        let cls = 'toolkit-rh-source-pill';
        const hasData = st.postCount > 0 || st.commentCount > 0;
        if (st.posts === 'active' || st.comments === 'active') cls += ' active';
        else if (st.posts === 'error' && st.comments === 'error') cls += ' error';
        else if (hasData && (st.posts === 'ok' || st.comments === 'ok')) cls += ' ok';
        else if (isManual && st.posts === 'idle' && st.comments === 'idle') cls += ' manual';
        if (isExcluded) cls += ' excluded';

        let text = '';
        if (key === 'websearch' || key === 'treg') {
          const total = st.postCount + st.commentCount;
          if (st.posts === 'error' && st.comments === 'error') {
            text = `${providerLabel}: error${st.postDetail ? ` (${st.postDetail})` : ''}`;
          } else if (st.posts === 'active' || st.comments === 'active') {
            text = `${providerLabel}: active (${total})`;
          } else if (st.posts === 'ok' || st.comments === 'ok') {
            const labelDetail = st.postDetail ? `, ${st.postDetail}` : '';
            text = `${providerLabel}: ${total > 0 ? 'ok' : 'empty'} (${total}${labelDetail})`;
          } else {
            text = `${providerLabel}: manual`;
          }
        } else {
          const pText = formatStatusSegment('P', st.posts, st.postCount, st.postDetail, isManual);
          const cText = formatStatusSegment('C', st.comments, st.commentCount, st.commentDetail, isManual);
          text = `${providerLabel}: ${pText}, ${cText}`;
        }

        const nextPressed = String(!isExcluded);
        const nextTitle = isExcluded
          ? `Hidden ${providerLabel} (click to show)`
          : `Click to hide ${providerLabel}`;

        if (canReuse) {
          const existingPill = sourcesEl.children[i];
          if (existingPill.className !== cls) existingPill.className = cls;
          if (existingPill.textContent !== text) existingPill.textContent = text;
          if (existingPill.getAttribute('aria-pressed') !== nextPressed) {
            existingPill.setAttribute('aria-pressed', nextPressed);
          }
          if (existingPill.title !== nextTitle) existingPill.title = nextTitle;
        } else {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = cls;
          pill.dataset.source = key;
          pill.setAttribute('aria-pressed', nextPressed);
          pill.title = nextTitle;
          pill.textContent = text;
          pill.addEventListener('click', () => {
            if (state.excludedSources.has(key)) {
              state.excludedSources.delete(key);
            } else {
              state.excludedSources.add(key);
            }
            updateHeaderAndSources();
            renderList({ preserveScroll: false });
          });
          pills.push(pill);
        }
      }
      if (!canReuse) {
        sourcesEl.replaceChildren(...pills);
      }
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

  function buildCardElement(item, isOp = false) {
    const card = document.createElement('article');
    card.className = 'toolkit-rh-card';
    card.dataset.fullname = item.fullname;

    const meta = document.createElement('div');
    meta.className = 'toolkit-rh-meta';

    const kindBadge = document.createElement('span');
    kindBadge.className = `toolkit-rh-badge ${item.kind === 'post' ? 'kind-post' : 'kind-comment'}`;
    kindBadge.textContent = item.kind === 'post' ? 'Post' : 'Comment';
    meta.appendChild(kindBadge);

    if (item.kind === 'comment' && isOp) {
      const opBadge = document.createElement('span');
      opBadge.className = 'toolkit-rh-badge op';
      opBadge.textContent = 'OP';
      opBadge.title = 'Original Poster of this thread';
      meta.appendChild(opBadge);
    }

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
      srcBadge.textContent = SOURCE_BADGE_LABELS[srcKey] || PROVIDERS[srcKey]?.label || srcKey;
      if (item.isSearchSnippet && SEARCH_SNIPPET_SOURCES.has(srcKey)) {
        srcBadge.title = 'Search snippet match (author unverified)';
      }
      meta.appendChild(srcBadge);
    }

    if (item.removalStatus) {
      const statusBadge = document.createElement('span');
      statusBadge.className = 'toolkit-rh-badge removal';
      statusBadge.textContent = item.removalStatus;
      meta.appendChild(statusBadge);
    } else if (item.deleted) {
      const delBadge = document.createElement('span');
      delBadge.className = 'toolkit-rh-badge deleted';
      delBadge.textContent = 'Deleted/Removed';
      meta.appendChild(delBadge);
    }

    card.appendChild(meta);

    const itemHref = item.kind === 'comment'
      ? ensureExactCommentPermalink(item.permalink, item.postId, item.id, item.subreddit)
      : (item.permalink || '');

    if (item.kind === 'post') {
      const titleEl = document.createElement('a');
      titleEl.className = 'toolkit-rh-post-title';
      if (itemHref) titleEl.href = itemHref;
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
        if (itemHref) ctxLink.href = itemHref;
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

    if (itemHref) {
      const openLink = document.createElement('a');
      openLink.className = 'toolkit-rh-link';
      openLink.href = itemHref;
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
      if (!itemPassesSourceExclusions(item, state.excludedSources)) continue;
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
  }

  function scheduleRender() {
    if (state.awaitingHydration) {
      state.pendingRenderAfterHydration = true;
      return;
    }
    if (state.pendingRenderRafId !== null || !state.rootEl) return;
    state.pendingRenderRafId = requestAnimationFrame(() => {
      state.pendingRenderRafId = null;
      if (state.awaitingHydration) {
        state.pendingRenderAfterHydration = true;
        return;
      }
      if (state.rootEl) renderList();
    });
  }

  function buildCardSignature(item, isOp = false) {
    const sourcesKey = item.sources ? Array.from(item.sources).sort().join(',') : String(item.source || '');
    return [
      item.kind,
      item.subreddit || '',
      item.title || '',
      item.body || '',
      item.linkTitle || '',
      item.externalUrl || '',
      item.permalink || '',
      item.score === null || item.score === undefined ? '' : String(item.score),
      item.numComments === null || item.numComments === undefined ? '' : String(item.numComments),
      String(item.createdUtc || 0),
      String(item.editedUtc || 0),
      item.deleted ? '1' : '0',
      item.removalStatus || '',
      isOp ? '1' : '0',
      sourcesKey
    ].join('\u001f');
  }

  function captureScrollAnchor(listEl) {
    if (typeof window === 'undefined' || !((window.scrollY || 0) > 0)) return null;
    const viewportH = Number(window.innerHeight) || Infinity;
    const children = listEl.children || [];
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      if (!el.classList || !el.classList.contains('toolkit-rh-card')) continue;
      const rect = el.getBoundingClientRect();
      if (rect && rect.bottom > 0 && rect.top < viewportH) {
        return { el, edge: 'top', pos: rect.top };
      }
    }
    if (state.rootEl && typeof state.rootEl.getBoundingClientRect === 'function') {
      const rootRect = state.rootEl.getBoundingClientRect();
      if (rootRect && rootRect.bottom <= 0) {
        return { el: state.rootEl, edge: 'bottom', pos: rootRect.bottom };
      }
    }
    return null;
  }

  function restoreScrollAnchor(anchor) {
    if (!anchor || !anchor.el || !anchor.el.isConnected) return;
    if (typeof anchor.el.getBoundingClientRect !== 'function' || typeof window.scrollBy !== 'function') return;
    const rect = anchor.el.getBoundingClientRect();
    const nextPos = anchor.edge === 'bottom' ? rect.bottom : rect.top;
    const delta = nextPos - anchor.pos;
    if (Number.isFinite(delta) && Math.abs(delta) >= 1) {
      window.scrollBy({ top: delta, behavior: 'instant' });
    }
  }

  function renderList(options = {}) {
    if (state.awaitingHydration) {
      state.pendingRenderAfterHydration = true;
      return;
    }
    if (!state.rootEl || !state.rootEl.isConnected) return;
    const listEl = state.rootEl.querySelector('.toolkit-rh-list');
    const moreBtn = state.rootEl.querySelector('.toolkit-rh-more-btn');
    if (!listEl) return;

    const preserveScroll = options?.preserveScroll !== false;
    updateHeaderAndSources();
    state.renderVersion += 1;
    const allItems = getFilteredSortedItems();
    const slice = allItems.slice(0, state.displayLimit);

    if (slice.length === 0) {
      const hiddenLabels = state.excludedSources.size > 0 ? getExcludedSourceLabels() : [];
      const emptyMsg = state.running
        ? `Fetching ${state.activeFilter === 'all' ? 'posts and comments' : state.activeFilter} for u/${state.username}...`
        : (hiddenLabels.length >= PROVIDER_ORDER.length
            ? 'All sources hidden. Click a source pill to re-enable.'
            : (hiddenLabels.length > 0
                ? `No matching items with ${hiddenLabels.join(', ')} hidden. Click an excluded pill to re-enable.`
                : 'No matching items found across available providers.'));
      for (const entry of state.renderedCards.values()) {
        if (entry.el && entry.el.parentNode === listEl) entry.el.remove();
      }
      state.renderedCards.clear();
      let empty = listEl.querySelector('.toolkit-rh-empty');
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'toolkit-rh-empty';
        empty.textContent = emptyMsg;
        listEl.replaceChildren(empty);
      } else if (empty.textContent !== emptyMsg) {
        empty.textContent = emptyMsg;
      }
      if (moreBtn && !moreBtn.hidden) moreBtn.hidden = true;
      return;
    }

    const anchor = preserveScroll ? captureScrollAnchor(listEl) : null;

    const emptyNode = listEl.querySelector('.toolkit-rh-empty');
    if (emptyNode) emptyNode.remove();

    const desiredIds = new Set();
    for (let i = 0; i < slice.length; i++) {
      desiredIds.add(slice[i].fullname);
    }

    for (const [key, entry] of state.renderedCards.entries()) {
      if (!desiredIds.has(key) || !entry.el || entry.el.parentNode !== listEl) {
        if (entry.el && entry.el.parentNode === listEl) entry.el.remove();
        state.renderedCards.delete(key);
      }
    }

    let cursor = listEl.firstElementChild || null;
    for (let i = 0; i < slice.length; i++) {
      const item = slice[i];
      const isOp = isCommentByOp(item);
      const sig = buildCardSignature(item, isOp);
      let entry = state.renderedCards.get(item.fullname);

      if (entry && entry.el && entry.el.parentNode === listEl) {
        if (entry.sig !== sig) {
          const nextEl = buildCardElement(item, isOp);
          if (cursor === entry.el) cursor = nextEl;
          if (anchor && anchor.el === entry.el) anchor.el = nextEl;
          listEl.replaceChild(nextEl, entry.el);
          entry = { el: nextEl, sig };
          state.renderedCards.set(item.fullname, entry);
        }
        if (entry.el !== cursor) {
          listEl.insertBefore(entry.el, cursor);
        } else {
          cursor = cursor.nextElementSibling || null;
        }
      } else {
        const newEl = buildCardElement(item, isOp);
        state.renderedCards.set(item.fullname, { el: newEl, sig });
        listEl.insertBefore(newEl, cursor);
      }
    }

    if (moreBtn) {
      const remaining = allItems.length - slice.length;
      if (remaining > 0) {
        const label = `Show ${Math.min(100, remaining)} more (${remaining} remaining)`;
        if (moreBtn.hidden) moreBtn.hidden = false;
        if (moreBtn.textContent !== label) moreBtn.textContent = label;
      } else if (!moreBtn.hidden) {
        moreBtn.hidden = true;
      }
    }

    if (anchor) restoreScrollAnchor(anchor);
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
    state.manualRunning['postrewind'] = false;
    state.manualRunning['websearch'] = false;
    state.manualRunning['treg'] = false;
    state.runId += 1;
    state.rawRecords = null;
    resetProviderQueues();
    updateManualTriggerButtons();
    updateHeaderAndSources();
    const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
    updateToast(`Reddit history ${reason.toLowerCase()}: ${countsLabel()}`, 'warn', keepOpen ? 0 : 3500);
  }

  function isToolkitNode(node) {
    return Boolean(node) && (
      node === state.rootEl ||
      node === state.toastEl ||
      node === state.webSearchPopoverEl ||
      node.id === 'toolkit-reddit-history-cue-host'
    );
  }

  function hasActivePartialAncestor(node) {
    let cur = node?.parentElement || null;
    while (cur) {
      if (cur.getAttribute('aria-busy') === 'true') return true;
      if (String(cur.tagName || '').toLowerCase() === 'faceplate-partial' && cur.hasAttribute('loading')) {
        const mode = String(cur.getAttribute('loading') || '').toLowerCase();
        if (mode !== 'lazy' && mode !== 'action') return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isProfileHydrationPending(target) {
    if (document.readyState === 'loading') return true;
    const profileScope = getProfileScope();
    if (!profileScope) return true;
    if (profileScope.getAttribute('aria-busy') === 'true' || profileScope.hasAttribute('loading')) return true;
    if (hasActivePartialAncestor(profileScope)) return true;

    const feed = document.querySelector('shreddit-feed');
    if (feed && feed.isConnected) {
      if (feed.getAttribute('aria-busy') === 'true' || feed.hasAttribute('loading')) return true;
      return hasActivePartialAncestor(feed);
    }

    const loaderSelectors = [
      'faceplate-partial[loading]:not([loading="lazy"]):not([loading="action"])',
      'shreddit-loading:not([hidden])',
      'faceplate-loader:not([hidden])'
    ];
    for (let i = 0; i < loaderSelectors.length; i++) {
      const loaders = profileScope.querySelectorAll(loaderSelectors[i]);
      for (let j = 0; j < loaders.length; j++) {
        const el = loaders[j];
        if (state.rootEl && state.rootEl.contains(el)) continue;
        if (el.closest('aside')) continue;
        return true;
      }
    }
    return !target;
  }

  function isStructuralProfileMutation(record) {
    const t = record?.target;
    if (!t) return false;
    if ((state.rootEl && state.rootEl.contains(t))
      || (state.toastEl && state.toastEl.contains(t))
      || (state.webSearchPopoverEl && state.webSearchPopoverEl.contains(t))) {
      return false;
    }

    const profileScope = getProfileScope();
    const feed = document.querySelector('shreddit-feed');

    if (record.type === 'attributes') {
      if (t === profileScope || t === feed) return true;
      if (String(t.tagName || '').toLowerCase() === 'faceplate-partial') {
        if (profileScope && (t.contains(profileScope) || profileScope.contains(t))) {
          return !(feed && feed.contains(t));
        }
        if (feed && t.contains(feed)) return true;
      }
      return false;
    }

    if (record.type !== 'childList') return false;
    const added = record.addedNodes;
    const removed = record.removedNodes;
    if (added.length === 0 && removed.length === 0) return false;

    let allToolkit = true;
    for (let i = 0; i < added.length; i++) {
      if (!isToolkitNode(added[i])) { allToolkit = false; break; }
    }
    if (allToolkit) {
      for (let i = 0; i < removed.length; i++) {
        if (!isToolkitNode(removed[i])) { allToolkit = false; break; }
      }
    }
    if (allToolkit) return false;

    if (t === profileScope || t === feed || (feed && t === feed.parentNode)) {
      return true;
    }
    if (profileScope && profileScope.contains(t) && !(feed && feed.contains(t))) {
      if (t.nodeType === 1 && typeof t.closest === 'function' && t.closest('aside')) return false;
      return true;
    }
    if (t === document.body || t === document.documentElement) {
      const touchesProfileNode = (nodes) => {
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          if (!n || n.nodeType !== 1) continue;
          const tag = String(n.tagName || '').toLowerCase();
          if (tag === 'main' || tag === 'shreddit-feed') return true;
          if (n.id === 'main-content') return true;
          if (typeof n.matches === 'function' && n.matches('[data-testid="profile-main"]')) return true;
          if (typeof n.querySelector === 'function' && n.querySelector('shreddit-feed, [data-testid="profile-main"], #main-content, main')) {
            return true;
          }
        }
        return false;
      };
      return touchesProfileNode(added) || touchesProfileNode(removed);
    }
    return false;
  }

  function cancelRouteTransition() {
    state.routeTransitionGen += 1;
    if (state.routeTransitionRafId !== null) {
      cancelAnimationFrame(state.routeTransitionRafId);
      state.routeTransitionRafId = null;
    }
    state.routeTransition = null;
    state.awaitingHydration = false;
    state.pendingRenderAfterHydration = false;
  }

  function flushDeferredRender(preserveScroll) {
    state.pendingRenderAfterHydration = false;
    if (!state.rootEl) {
      ensureRootElement();
    }
    updateHeaderAndSources();
    renderList({ preserveScroll });
  }

  function finishRouteTransitionWithoutSwitch(gen) {
    if (gen !== state.routeTransitionGen) return;
    const shouldRender = state.pendingRenderAfterHydration;
    state.routeTransition = null;
    state.routeTransitionRafId = null;
    state.awaitingHydration = false;
    state.pendingRenderAfterHydration = false;
    if (shouldRender && state.rootEl && state.rootEl.isConnected) {
      updateHeaderAndSources();
      renderList({ preserveScroll: true });
    }
  }

  function commitPostHydration(gen, target, preserveScroll) {
    if (gen !== state.routeTransitionGen) return;
    const route = parseModernUserRoute(location.pathname, location.hostname);
    if (!route || route.username.toLowerCase() !== state.username.toLowerCase()) {
      teardown(false);
      return;
    }
    state.lastKnownPath = location.pathname;
    state.activeFilter = route.tab;
    state.routeTransition = null;
    state.routeTransitionRafId = null;
    state.awaitingHydration = false;

    if (state.rootEl) {
      mountRootBeforeTarget(state.rootEl, target);
    } else {
      ensureRootElement();
    }
    flushDeferredRender(preserveScroll);
  }

  function scheduleHydrationCheck(gen) {
    if (gen !== state.routeTransitionGen || !state.routeTransition) return;
    if (state.routeTransitionRafId !== null) return;

    state.routeTransitionRafId = requestAnimationFrame(() => {
      state.routeTransitionRafId = null;
      if (gen !== state.routeTransitionGen || !state.routeTransition) return;

      const transition = state.routeTransition;
      const currentRoute = parseModernUserRoute(location.pathname, location.hostname);
      if (!currentRoute || currentRoute.username.toLowerCase() !== state.username.toLowerCase()) {
        teardown(false);
        return;
      }

      if (!transition.navigationConfirmed && location.pathname !== state.lastKnownPath) {
        transition.navigationConfirmed = true;
        transition.targetPath = location.pathname;
        transition.targetTab = currentRoute.tab;
        transition.idleFrames = 0;
        transition.lastStableTarget = null;
        state.lastKnownPath = location.pathname;
        state.activeFilter = currentRoute.tab;
      }

      const target = findHydratedFeedMountTarget();
      const pending = isProfileHydrationPending(target);

      if (!pending && target) {
        if (transition.lastStableTarget === target && transition.lastDomMutationSeq === state.domMutationSeq) {
          transition.idleFrames += 1;
        } else {
          transition.lastStableTarget = target;
          transition.lastDomMutationSeq = state.domMutationSeq;
          transition.idleFrames = 1;
        }

        // Wait for one full painted frame plus a confirming frame with zero structural churn
        if (transition.idleFrames >= 2) {
          if (!transition.navigationConfirmed && location.pathname === state.lastKnownPath) {
            finishRouteTransitionWithoutSwitch(gen);
            return;
          }
          commitPostHydration(gen, target, Boolean(transition.waitForStableOnly));
          return;
        }
      } else {
        transition.idleFrames = 0;
        transition.lastStableTarget = null;
        transition.lastDomMutationSeq = state.domMutationSeq;
      }

      scheduleHydrationCheck(gen);
    });
  }

  function beginRouteTransition(targetPath, targetTab, options = {}) {
    const navigationConfirmed = Boolean(options.navigationConfirmed);
    const waitForStableOnly = Boolean(options.waitForStableOnly);
    const gen = ++state.routeTransitionGen;

    if (state.pendingRenderRafId !== null) {
      cancelAnimationFrame(state.pendingRenderRafId);
      state.pendingRenderRafId = null;
      state.pendingRenderAfterHydration = true;
    }
    if (state.routeTransitionRafId !== null) {
      cancelAnimationFrame(state.routeTransitionRafId);
      state.routeTransitionRafId = null;
    }

    if (navigationConfirmed && !waitForStableOnly) {
      state.lastKnownPath = location.pathname;
      state.activeFilter = targetTab;
      state.pendingRenderAfterHydration = true;
    }

    state.awaitingHydration = true;
    state.routeTransition = {
      gen,
      targetPath,
      targetTab,
      navigationConfirmed,
      waitForStableOnly,
      idleFrames: 0,
      lastStableTarget: null,
      lastDomMutationSeq: state.domMutationSeq
    };
    scheduleHydrationCheck(gen);
  }

  function handleRouteEvaluation(source = 'mutation') {
    const route = parseModernUserRoute(location.pathname, location.hostname);
    if (!route || route.username.toLowerCase() !== state.username.toLowerCase()) {
      if (state.rootEl || state.running) {
        teardown(false);
      }
      return;
    }

    if (source === 'navigateerror') {
      if (state.awaitingHydration && state.routeTransition && !state.routeTransition.waitForStableOnly && location.pathname === state.lastKnownPath) {
        finishRouteTransitionWithoutSwitch(state.routeTransitionGen);
      }
      return;
    }

    if (location.pathname !== state.lastKnownPath) {
      beginRouteTransition(location.pathname, route.tab, {
        navigationConfirmed: true,
        waitForStableOnly: false
      });
      return;
    }

    if (state.awaitingHydration) {
      scheduleHydrationCheck(state.routeTransitionGen);
      return;
    }

    if (state.rootEl && !state.rootEl.isConnected) {
      beginRouteTransition(location.pathname, route.tab, {
        navigationConfirmed: true,
        waitForStableOnly: true
      });
    }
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
    if (state.navClickHandler) {
      document.removeEventListener('click', state.navClickHandler, true);
      state.navClickHandler = null;
    }
    const nav = window.navigation;
    if (nav && typeof nav.removeEventListener === 'function') {
      if (state.navigationHandler) {
        nav.removeEventListener('navigate', state.navigationHandler);
        state.navigationHandler = null;
      }
      if (state.navigationSuccessHandler) {
        nav.removeEventListener('navigatesuccess', state.navigationSuccessHandler);
        state.navigationSuccessHandler = null;
      }
      if (state.navigationErrorHandler) {
        nav.removeEventListener('navigateerror', state.navigationErrorHandler);
        state.navigationErrorHandler = null;
      }
    }
  }

  function ensureSpaWatcher() {
    if (state.observer) return;

    state.observer = new MutationObserver((mutations) => {
      let sawStructural = false;
      for (let i = 0; i < mutations.length; i++) {
        if (isStructuralProfileMutation(mutations[i])) {
          sawStructural = true;
          break;
        }
      }
      if (sawStructural) {
        state.domMutationSeq += 1;
      }
      if (location.pathname !== state.lastKnownPath) {
        handleRouteEvaluation('mutation');
      } else if (sawStructural && (state.awaitingHydration || (state.rootEl && !state.rootEl.isConnected))) {
        handleRouteEvaluation('mutation');
      }
    });
    state.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-busy', 'loading']
    });

    state.navClickHandler = (event) => {
      if (!state.rootEl && !state.running) return;
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      let anchor = null;
      for (let i = 0; i < path.length; i++) {
        const node = path[i];
        if (!node || node.nodeType !== 1) continue;
        if (isToolkitNode(node)) return;
        if (!anchor && String(node.tagName || '').toUpperCase() === 'A' && node.hasAttribute('href')) {
          anchor = node;
        }
      }
      if (!anchor && event.target && typeof event.target.closest === 'function') {
        if (event.target.closest('#toolkit-reddit-history-root, #toolkit-reddit-toast, #toolkit-rh-websearch-popover, #toolkit-reddit-history-cue-host')) {
          return;
        }
        anchor = event.target.closest('a[href]');
      }
      if (!anchor) return;
      const targetAttr = String(anchor.getAttribute('target') || '').toLowerCase();
      if (targetAttr && targetAttr !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      let parsed;
      try {
        parsed = new URL(anchor.getAttribute('href') || '', location.origin);
      } catch {
        return;
      }
      if (parsed.origin !== location.origin) return;

      const tabRoute = parseProfileTabRoute(parsed.pathname, parsed.hostname);
      if (!tabRoute || tabRoute.username.toLowerCase() !== state.username.toLowerCase()) return;

      if (parsed.pathname !== location.pathname) {
        beginRouteTransition(parsed.pathname, tabRoute.tab, {
          navigationConfirmed: false,
          waitForStableOnly: false
        });
      } else if (!state.awaitingHydration && tabRoute.tab !== state.activeFilter) {
        state.activeFilter = tabRoute.tab;
        updateHeaderAndSources();
        renderList({ preserveScroll: false });
      }
    };
    document.addEventListener('click', state.navClickHandler, true);

    state.popstateHandler = () => {
      handleRouteEvaluation('popstate');
    };
    window.addEventListener('popstate', state.popstateHandler);

    const nav = window.navigation;
    if (nav && typeof nav.addEventListener === 'function') {
      state.navigationHandler = (event) => {
        const destUrl = event?.destination?.url;
        if (!destUrl) return;
        let parsed;
        try {
          parsed = new URL(destUrl);
        } catch {
          return;
        }
        if (parsed.origin !== location.origin) return;
        const route = parseModernUserRoute(parsed.pathname, parsed.hostname);
        if (!route || route.username.toLowerCase() !== state.username.toLowerCase()) return;
        if (parsed.pathname === state.lastKnownPath) return;

        beginRouteTransition(parsed.pathname, route.tab, {
          navigationConfirmed: false,
          waitForStableOnly: false
        });
      };
      state.navigationSuccessHandler = () => {
        handleRouteEvaluation('navigatesuccess');
      };
      state.navigationErrorHandler = () => {
        handleRouteEvaluation('navigateerror');
      };
      nav.addEventListener('navigate', state.navigationHandler);
      nav.addEventListener('navigatesuccess', state.navigationSuccessHandler);
      nav.addEventListener('navigateerror', state.navigationErrorHandler);
    }
  }

  function resetStateForUser(username, tab) {
    state.username = username;
    state.activeFilter = tab || 'all';
    state.excludedSources.clear();
    state.activeStreams = 0;
    state.manualRunning['arctic-shift'] = false;
    state.manualRunning['postrewind'] = false;
    state.manualRunning['websearch'] = false;
    state.manualRunning['treg'] = false;
    state.itemsById.clear();
    state.renderedCards.clear();
    state.discoveredSubreddits.clear();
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

  async function triggerPostRewind() {
    if (!state.username || !state.rootEl || !state.rootEl.isConnected) return;
    if (state.manualRunning['postrewind']) return;

    const { runId, controller } = ensureActiveRunController();
    const targetUser = state.username;
    if (!state.rawRecords) {
      state.rawRecords = Array.from(state.itemsById.values());
    }
    state.manualRunning['postrewind'] = true;
    state.running = true;
    state.activeStreams += 1;
    updateManualTriggerButtons();
    refreshActiveToast(targetUser);

    try {
      await runPostRewindProvider(targetUser, controller.signal, runId);
    } finally {
      if (runId === state.runId) {
        state.manualRunning['postrewind'] = false;
        state.activeStreams = Math.max(0, state.activeStreams - 1);
        await finalizeStreamGroup(runId, controller);
      }
    }
  }

  async function triggerWebSearch(providerChoice) {
    if (!state.username || !state.rootEl || !state.rootEl.isConnected) return;
    if (state.manualRunning['websearch']) return;

    const { runId, controller } = ensureActiveRunController();
    const targetUser = state.username;
    if (!state.rawRecords) {
      state.rawRecords = Array.from(state.itemsById.values());
    }
    state.manualRunning['websearch'] = true;
    state.running = true;
    state.activeStreams += 1;
    updateManualTriggerButtons();
    refreshActiveToast(targetUser);

    try {
      await runWebSearchProvider(targetUser, providerChoice, controller.signal, runId);
    } finally {
      if (runId === state.runId) {
        state.manualRunning['websearch'] = false;
        state.activeStreams = Math.max(0, state.activeStreams - 1);
        await finalizeStreamGroup(runId, controller);
      }
    }
  }

  async function triggerTreg() {
    if (!state.username || !state.rootEl || !state.rootEl.isConnected) return;
    if (state.manualRunning['treg']) return;

    const { runId, controller } = ensureActiveRunController();
    const targetUser = state.username;
    if (!state.rawRecords) {
      state.rawRecords = Array.from(state.itemsById.values());
    }
    state.manualRunning['treg'] = true;
    state.running = true;
    state.activeStreams += 1;
    updateManualTriggerButtons();
    refreshActiveToast(targetUser);

    try {
      await runTregProvider(targetUser, controller.signal, runId);
    } finally {
      if (runId === state.runId) {
        state.manualRunning['treg'] = false;
        state.activeStreams = Math.max(0, state.activeStreams - 1);
        await finalizeStreamGroup(runId, controller);
        if (!state.running && state.sourceStatus.treg?.postDetail === 'set token in Tokens') {
          const keepOpen = Boolean(state.rootEl && state.rootEl.isConnected);
          updateToast('Treg: add token in Tokens window', 'warn', keepOpen ? 0 : 4000);
        }
      }
    }
  }

  function teardown(showDismissToast, isPageUnload = false) {
    releaseActiveController();
    cancelPendingRafs();
    cancelRouteTransition();
    state.running = false;
    state.activeStreams = 0;
    state.hasHydratedRun = false;
    state.manualRunning['arctic-shift'] = false;
    state.manualRunning['postrewind'] = false;
    state.manualRunning['websearch'] = false;
    state.manualRunning['treg'] = false;
    state.runId += 1;
    state.renderVersion += 1;
    state.rawRecords = null;
    state.itemsById.clear();
    state.renderedCards.clear();
    state.discoveredSubreddits.clear();
    state.username = '';
    state.excludedSources.clear();
    state.sourceStatus = createEmptySourceStatus();
    resetProviderQueues();
    disconnectSpaWatcher();
    removeWebSearchPopover();

    if (state.rootEl) {
      state.rootEl.remove();
      state.rootEl = null;
    }

    if (typeof window.__TOOLKIT_REDDIT_HISTORY_CUE_SYNC__ === 'function') {
      window.__TOOLKIT_REDDIT_HISTORY_CUE_SYNC__({ active: false, running: false });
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
    cancelRouteTransition();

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
      // Default auto-run: Live + PullPush only (Arctic Shift, PostRewind, and Web Search require explicit toast icon trigger)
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
