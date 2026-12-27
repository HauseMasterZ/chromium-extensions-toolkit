/* reddit-history-dump.js */
/* Ephemeral modern Reddit user history dumper (hybrid: Reddit live + Arctic Shift + PullPush) */

(() => {
  if (window.__TOOLKIT_REDDIT_HISTORY_LOADED__) return;
  window.__TOOLKIT_REDDIT_HISTORY_LOADED__ = true;

  const MODERN_REDDIT_HOSTS = new Set(['www.reddit.com', 'reddit.com', 'sh.reddit.com']);
  const MAX_RETRIES = 2; // User-specified retry count before switching provider
  const ARCHIVE_PAGE_SIZE = 100; // Documented max size/limit for Arctic Shift & PullPush
  const RENDER_BATCH_SIZE = 20;

  // Empirically grounded per-provider request spacing (from approved feasibility report)
  const PROVIDERS = {
    'reddit-live': { label: 'Live', minIntervalMs: 1200 },
    'arctic-shift': { label: 'Arctic Shift', minIntervalMs: 700 },
    'pullpush': { label: 'PullPush', minIntervalMs: 4000 }
  };

  const PROVIDER_ORDER = ['reddit-live', 'arctic-shift', 'pullpush'];
  const PLACEHOLDER_TEXTS = new Set(['[deleted]', '[removed]', 'removed by reddit', 'deleted by user']);

  const state = {
    username: '',
    runId: 0,
    running: false,
    abortController: null,
    activeFilter: 'all', // 'all' | 'posts' | 'comments'
    itemsById: new Map(), // key: 't3_<id>' | 't1_<id>'
    lastRequestAt: {
      'reddit-live': 0,
      'arctic-shift': 0,
      'pullpush': 0
    },
    sourceStatus: {
      'reddit-live': { posts: 'idle', comments: 'idle', detail: '' },
      'arctic-shift': { posts: 'idle', comments: 'idle', detail: '' },
      'pullpush': { posts: 'idle', comments: 'idle', detail: '' }
    },
    renderedCount: 0,
    displayLimit: 100,
    dirtyRender: false,
    renderScheduled: false,
    renderVersion: 0,
    toastDismissTimer: null,
    toastFocused: false,
    lastKnownPath: location.pathname,
    observer: null,
    rootEl: null,
    toastEl: null
  };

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

  async function waitForProviderPace(providerKey, signal) {
    const provider = PROVIDERS[providerKey];
    if (!provider) return;
    const now = Date.now();
    const elapsed = now - (state.lastRequestAt[providerKey] || 0);
    const waitMs = provider.minIntervalMs - elapsed;
    if (waitMs > 0) {
      await abortableSleep(waitMs, signal);
    }
    state.lastRequestAt[providerKey] = Date.now();
  }

  function proxyArchiveFetch(url) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: 'reddit_history_fetch', url }, (response) => {
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              status: 0,
              retryAfterMs: 0,
              cfCacheStatus: '',
              contentType: '',
              json: null,
              error: chrome.runtime.lastError.message || 'IPC error'
            });
            return;
          }
          resolve(response || {
            ok: false,
            status: 0,
            retryAfterMs: 0,
            cfCacheStatus: '',
            contentType: '',
            json: null,
            error: 'Empty proxy response'
          });
        });
      } catch (err) {
        resolve({
          ok: false,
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
    const sample = String(text || '').slice(0, 1500).toLowerCase();
    return (
      sample.includes('cf-challenge') ||
      sample.includes('challenge-platform') ||
      sample.includes('just a moment') ||
      sample.includes('blocked by network security') ||
      sample.includes('whoa there, pardner')
    );
  }

  async function sameOriginFetch(url, accept, signal) {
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
      return { ok: false, status: res.status, retryAfterMs, contentType, text, error: `HTTP ${res.status}` };
    }
    if (isChallengeHtml(text)) {
      return { ok: false, status: res.status, retryAfterMs, contentType, text: '', error: 'Challenge page' };
    }
    return { ok: true, status: res.status, retryAfterMs, contentType, text, error: '' };
  }

  async function fetchWithRetry(providerKey, executor, signal, onRetry) {
    let lastError = 'Request failed';
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      await waitForProviderPace(providerKey, signal);
      const result = await executor();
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
    return { ok: false, error: lastError };
  }

  function mergeRecord(raw) {
    if (!raw || !raw.fullname) return false;
    const existing = state.itemsById.get(raw.fullname);
    if (!existing) {
      state.itemsById.set(raw.fullname, {
        ...raw,
        sources: new Set([raw.source])
      });
      state.dirtyRender = true;
      return true;
    }

    existing.sources.add(raw.source);
    if ((!Number.isFinite(existing.createdUtc) || existing.createdUtc <= 0) && Number.isFinite(raw.createdUtc) && raw.createdUtc > 0) {
      existing.createdUtc = raw.createdUtc;
    }
    if (isPlaceholderText(existing.title) && !isPlaceholderText(raw.title)) {
      existing.title = raw.title;
    }
    if (isPlaceholderText(existing.body) && !isPlaceholderText(raw.body)) {
      existing.body = raw.body;
      existing.deleted = Boolean(raw.deleted);
    } else if (existing.deleted && !raw.deleted && !isPlaceholderText(raw.body)) {
      existing.deleted = false;
    }
    if (!existing.subreddit && raw.subreddit) existing.subreddit = raw.subreddit;
    if (!existing.permalink && raw.permalink) existing.permalink = raw.permalink;
    if (!existing.externalUrl && raw.externalUrl) existing.externalUrl = raw.externalUrl;
    if (!existing.linkTitle && raw.linkTitle) existing.linkTitle = raw.linkTitle;
    if ((existing.score === null || existing.score === undefined) && Number.isFinite(raw.score)) {
      existing.score = raw.score;
    } else if (raw.source === 'reddit-live' && Number.isFinite(raw.score)) {
      existing.score = raw.score;
    }
    if ((existing.numComments === null || existing.numComments === undefined) && Number.isFinite(raw.numComments)) {
      existing.numComments = raw.numComments;
    } else if (raw.source === 'reddit-live' && Number.isFinite(raw.numComments)) {
      existing.numComments = raw.numComments;
    }
    state.dirtyRender = true;
    return false;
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
    const deleted = isPlaceholderText(selftext) && Boolean(selftext)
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
    const deleted = isPlaceholderText(body) || Boolean(item?.collapsed_reason_code === 'DELETED');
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
      deleted,
      source
    };
  }

  function parseShredditPostsHtml(htmlText, targetUserLower) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const items = [];
    const seenLocal = new Set();

    const postNodes = doc.querySelectorAll('search-telemetry-tracker[data-testid="search-sdui-post"], shreddit-post, [data-testid="post-title"]');
    for (const node of postNodes) {
      if (node.closest('shreddit-ad-post, search-ad-unit')) continue;
      const postEl = node.matches('shreddit-post') ? node : node.closest('[data-testid="search-sdui-post"], search-telemetry-tracker, article') || node;
      const titleLink = postEl.querySelector('a[data-testid="post-title"], a[data-testid="post-title-text"], a[href*="/comments/"]')
        || (node.matches('a[href*="/comments/"]') ? node : null);
      const href = titleLink ? titleLink.getAttribute('href') || '' : (postEl.getAttribute('permalink') || '');
      const idMatch = href.match(/\/comments\/([a-z0-9]+)/i);
      const rawId = postEl.getAttribute('id') || (idMatch ? idMatch[1] : '');
      const id = normalizeBase36Id(rawId, 't3');
      if (!id || seenLocal.has(id)) continue;

      const authorAttr = postEl.getAttribute('author') || '';
      if (authorAttr && authorAttr.toLowerCase() !== targetUserLower) continue;

      seenLocal.add(id);
      const subMatch = href.match(/\/r\/([^/]+)/i);
      const subreddit = (postEl.getAttribute('subreddit-prefixed-name') || postEl.getAttribute('subreddit') || (subMatch ? subMatch[1] : '')).replace(/^r\//i, '');
      const timeEl = postEl.querySelector('faceplate-timeago time, time[datetime]');
      const tsMs = timeEl ? Date.parse(timeEl.getAttribute('datetime') || '') : NaN;
      const createdUtc = Number.isFinite(tsMs) ? Math.floor(tsMs / 1000) : 0;
      const title = (titleLink?.textContent || postEl.getAttribute('post-title') || '').trim();
      const scoreAttr = postEl.getAttribute('score');
      const commentAttr = postEl.getAttribute('comment-count');

      items.push({
        kind: 'post',
        id,
        fullname: `t3_${id}`,
        author: authorAttr || state.username,
        subreddit,
        title: title || '(untitled post)',
        body: '',
        linkTitle: '',
        externalUrl: '',
        permalink: sanitizeHttpUrl(href.startsWith('/') ? `https://www.reddit.com${href}` : href),
        score: scoreAttr !== null && scoreAttr !== '' && Number.isFinite(Number(scoreAttr)) ? Number(scoreAttr) : null,
        numComments: commentAttr !== null && commentAttr !== '' && Number.isFinite(Number(commentAttr)) ? Number(commentAttr) : null,
        createdUtc,
        deleted: false,
        source: 'reddit-live'
      });
    }

    const partialEl = doc.querySelector('faceplate-partial[src*="/svc/shreddit/search"]');
    const nextUrl = partialEl ? sanitizeHttpUrl(partialEl.getAttribute('src') || '', location.origin) : '';
    return { items, nextUrl };
  }

  function parseShredditCommentsHtml(htmlText, targetUserLower) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const items = [];
    const seenLocal = new Set();

    const containers = doc.querySelectorAll('[data-testid="search-comment"], search-telemetry-tracker, div[id^="comment-"], shreddit-comment');
    for (const el of containers) {
      if (el.closest('shreddit-ad-post, search-ad-unit')) continue;
      const commentLink = el.querySelector('a[href*="/comment/"], a[href*="/comments/"]');
      const href = commentLink?.getAttribute('href') || el.getAttribute('permalink') || '';
      const commentIdMatch = href.match(/\/comment\/([a-z0-9]+)/i);
      const rawId = el.getAttribute('thingid') || el.getAttribute('comment-id') || (commentIdMatch ? commentIdMatch[1] : '');
      const id = normalizeBase36Id(rawId, 't1');
      if (!id || seenLocal.has(id)) continue;

      const authorEl = el.querySelector('a[href^="/user/"], a[href^="/u/"]');
      const authorAttr = (el.getAttribute('author') || authorEl?.textContent || '').trim().replace(/^u\//i, '');
      if (authorAttr && authorAttr.toLowerCase() !== targetUserLower) continue;

      const bodyNode = el.querySelector('[slot="comment"], [data-testid="comment-body"], [id$="-comment-rtjson-content"], p');
      const body = (bodyNode?.textContent || '').trim();
      if (!body && !commentIdMatch) continue;

      seenLocal.add(id);
      const subMatch = href.match(/\/r\/([^/]+)/i);
      const subEl = el.querySelector('a[href^="/r/"]');
      const subreddit = (subMatch ? subMatch[1] : (subEl?.textContent || '')).trim().replace(/^r\//i, '');

      const threadLink = el.querySelector('a[data-testid="post-title"], h2 a[href*="/comments/"], h3 a[href*="/comments/"]');
      const linkTitle = (threadLink?.textContent || '').trim();
      const timeEl = el.querySelector('faceplate-timeago time, time[datetime]');
      const tsMs = timeEl ? Date.parse(timeEl.getAttribute('datetime') || '') : NaN;
      const createdUtc = Number.isFinite(tsMs) ? Math.floor(tsMs / 1000) : 0;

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
        score: null,
        numComments: null,
        createdUtc,
        deleted: isPlaceholderText(body),
        source: 'reddit-live'
      });
    }

    const partialEl = doc.querySelector('faceplate-partial[src*="/svc/shreddit/search"]');
    const nextUrl = partialEl ? sanitizeHttpUrl(partialEl.getAttribute('src') || '', location.origin) : '';
    return { items, nextUrl };
  }

  async function runRedditLiveProvider(kind, username, signal, runId) {
    const targetLower = username.toLowerCase();
    const statusKey = kind === 'post' ? 'posts' : 'comments';
    state.sourceStatus['reddit-live'][statusKey] = 'active';
    updateHeaderAndSources();

    let page = 0;

    if (kind === 'post') {
      // First try structured JSON search (works when user session permits)
      let after = '';
      let useHtmlFallback = false;

      while (true) {
        if (signal.aborted || runId !== state.runId) return false;
        page += 1;
        updateToast(`Reddit history: u/${username} | Live posts (p.${page}) | ${countsLabel()}`, 'active');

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
          (attempt, err, waitMs) => {
            updateToast(`Live posts retry ${attempt}/${MAX_RETRIES} (${err}, wait ${(waitMs / 1000).toFixed(1)}s)`, 'warn');
          }
        );

        if (!res.ok) {
          if (page === 1) {
            useHtmlFallback = true;
            break;
          }
          state.sourceStatus['reddit-live'][statusKey] = 'error';
          state.sourceStatus['reddit-live'].detail = res.error;
          updateHeaderAndSources();
          return false;
        }

        let payload = null;
        try {
          payload = JSON.parse(res.text);
        } catch {
          if (page === 1) {
            useHtmlFallback = true;
            break;
          }
          state.sourceStatus['reddit-live'][statusKey] = 'error';
          state.sourceStatus['reddit-live'].detail = 'Non-JSON response';
          updateHeaderAndSources();
          return false;
        }

        const children = Array.isArray(payload?.data?.children) ? payload.data.children : [];
        let newCount = 0;
        for (const child of children) {
          if (child?.kind !== 't3' || !child.data) continue;
          if (String(child.data.author || '').toLowerCase() !== targetLower) continue;
          const normalized = normalizeArchivePost(child.data, 'reddit-live');
          if (normalized && mergeRecord(normalized)) newCount += 1;
        }
        scheduleRender();

        const nextAfter = typeof payload?.data?.after === 'string' ? payload.data.after : '';
        if (!nextAfter || nextAfter === after || children.length === 0 || (newCount === 0 && !nextAfter)) {
          state.sourceStatus['reddit-live'][statusKey] = 'ok';
          updateHeaderAndSources();
          return true;
        }
        after = nextAfter;
      }

      if (!useHtmlFallback) return true;
    }

    // Shreddit HTML partial search (used for comments and post fallback)
    const searchType = kind === 'post' ? 'posts' : 'comments';
    let nextUrl = new URL('/svc/shreddit/search/', location.origin);
    nextUrl.searchParams.set('q', `author:${username}`);
    nextUrl.searchParams.set('type', searchType);
    nextUrl.searchParams.set('sort', 'new');
    let currentUrl = nextUrl.toString();
    const visitedUrls = new Set();
    page = 0;

    while (currentUrl && !visitedUrls.has(currentUrl)) {
      if (signal.aborted || runId !== state.runId) return false;
      visitedUrls.add(currentUrl);
      page += 1;
      updateToast(`Reddit history: u/${username} | Live ${searchType} (p.${page}) | ${countsLabel()}`, 'active');

      const res = await fetchWithRetry(
        'reddit-live',
        () => sameOriginFetch(currentUrl, 'text/html,application/xhtml+xml', signal),
        signal,
        (attempt, err, waitMs) => {
          updateToast(`Live ${searchType} retry ${attempt}/${MAX_RETRIES} (${err}, wait ${(waitMs / 1000).toFixed(1)}s)`, 'warn');
        }
      );

      if (!res.ok) {
        state.sourceStatus['reddit-live'][statusKey] = 'error';
        state.sourceStatus['reddit-live'].detail = res.error;
        updateHeaderAndSources();
        return false;
      }

      const parsed = kind === 'post'
        ? parseShredditPostsHtml(res.text, targetLower)
        : parseShredditCommentsHtml(res.text, targetLower);

      for (const item of parsed.items) {
        mergeRecord(item);
      }
      scheduleRender();

      if (!parsed.nextUrl || !parsed.nextUrl.startsWith(location.origin)) {
        break;
      }
      currentUrl = parsed.nextUrl;
    }

    state.sourceStatus['reddit-live'][statusKey] = 'ok';
    updateHeaderAndSources();
    return true;
  }

  async function runArcticShiftProvider(kind, username, signal, runId) {
    const statusKey = kind === 'post' ? 'posts' : 'comments';
    const endpoint = kind === 'post'
      ? 'https://arctic-shift.photon-reddit.com/api/posts/search'
      : 'https://arctic-shift.photon-reddit.com/api/comments/search';

    state.sourceStatus['arctic-shift'][statusKey] = 'active';
    updateHeaderAndSources();

    let before = null;
    const seenIds = new Set();
    let page = 0;

    while (true) {
      if (signal.aborted || runId !== state.runId) return false;
      page += 1;
      updateToast(`Reddit history: u/${username} | Arctic Shift ${statusKey} (p.${page}) | ${countsLabel()}`, 'active');

      const url = new URL(endpoint);
      url.searchParams.set('author', username);
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('limit', String(ARCHIVE_PAGE_SIZE));
      if (before !== null) url.searchParams.set('before', String(before));

      const res = await fetchWithRetry(
        'arctic-shift',
        async () => {
          const proxyRes = await proxyArchiveFetch(url.toString());
          if (!proxyRes.ok) return proxyRes;
          if (proxyRes.cfCacheStatus === 'STALE') {
            return { ok: false, status: proxyRes.status, retryAfterMs: 0, error: 'CF STALE cache' };
          }
          if (!Array.isArray(proxyRes.json?.data)) {
            return { ok: false, status: proxyRes.status, retryAfterMs: 0, error: 'Malformed archive payload' };
          }
          return proxyRes;
        },
        signal,
        (attempt, err, waitMs) => {
          updateToast(`Arctic Shift retry ${attempt}/${MAX_RETRIES} (${err}, wait ${(waitMs / 1000).toFixed(1)}s)`, 'warn');
        }
      );

      if (!res.ok) {
        state.sourceStatus['arctic-shift'][statusKey] = 'error';
        state.sourceStatus['arctic-shift'].detail = res.error;
        updateHeaderAndSources();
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
          mergeRecord(normalized);
        }
        if (normalized.createdUtc > 0 && normalized.createdUtc < oldestUtc) {
          oldestUtc = normalized.createdUtc;
        }
      }
      scheduleRender();

      if (newInPage === 0 || !Number.isFinite(oldestUtc)) break;
      if (before !== null && oldestUtc >= before) break;
      before = oldestUtc;
    }

    state.sourceStatus['arctic-shift'][statusKey] = 'ok';
    updateHeaderAndSources();
    return true;
  }

  async function runPullPushProvider(kind, username, signal, runId) {
    const statusKey = kind === 'post' ? 'posts' : 'comments';
    const endpoint = kind === 'post'
      ? 'https://api.pullpush.io/reddit/search/submission/'
      : 'https://api.pullpush.io/reddit/search/comment/';

    state.sourceStatus['pullpush'][statusKey] = 'active';
    updateHeaderAndSources();

    // Tie-safe pagination per official pullpush.io docs (inclusive bounds + exclude_ids)
    let boundaryUtc = null;
    let boundaryExcludeIds = new Set();
    const seenIds = new Set();
    let page = 0;

    while (true) {
      if (signal.aborted || runId !== state.runId) return false;
      page += 1;
      updateToast(`Reddit history: u/${username} | PullPush ${statusKey} (p.${page}) | ${countsLabel()}`, 'active');

      const url = new URL(endpoint);
      url.searchParams.set('author', username);
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('sort_type', 'created_utc');
      url.searchParams.set('size', String(ARCHIVE_PAGE_SIZE));
      if (boundaryUtc !== null) {
        url.searchParams.set('before', String(boundaryUtc));
        if (boundaryExcludeIds.size > 0) {
          url.searchParams.set('exclude_ids', Array.from(boundaryExcludeIds).join(','));
        }
      }

      const res = await fetchWithRetry(
        'pullpush',
        async () => {
          const proxyRes = await proxyArchiveFetch(url.toString());
          if (!proxyRes.ok) return proxyRes;
          if (!Array.isArray(proxyRes.json?.data)) {
            return { ok: false, status: proxyRes.status, retryAfterMs: 0, error: 'Malformed PullPush payload' };
          }
          return proxyRes;
        },
        signal,
        (attempt, err, waitMs) => {
          updateToast(`PullPush retry ${attempt}/${MAX_RETRIES} (${err}, wait ${(waitMs / 1000).toFixed(1)}s)`, 'warn');
        }
      );

      if (!res.ok) {
        state.sourceStatus['pullpush'][statusKey] = 'error';
        state.sourceStatus['pullpush'].detail = res.error;
        updateHeaderAndSources();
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
          mergeRecord(normalized);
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
      scheduleRender();

      if (newInPage === 0) break;
      boundaryUtc = nextBoundary;
    }

    state.sourceStatus['pullpush'][statusKey] = 'ok';
    updateHeaderAndSources();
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

  function ensureToastElement() {
    if (state.toastEl && state.toastEl.isConnected) return state.toastEl;
    const existing = document.getElementById('toolkit-reddit-toast');
    if (existing) {
      state.toastEl = existing;
      return existing;
    }

    const toast = document.createElement('div');
    toast.id = 'toolkit-reddit-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    if ('popover' in HTMLElement.prototype) {
      toast.setAttribute('popover', 'manual');
    }

    const dot = document.createElement('span');
    dot.className = 'toolkit-rh-toast-dot';
    toast.appendChild(dot);

    const text = document.createElement('span');
    text.className = 'toolkit-rh-toast-text';
    toast.appendChild(text);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toolkit-rh-toast-btn';
    btn.textContent = 'Stop';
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
      if (!state.running && toast.classList.contains('visible')) {
        scheduleToastDismiss(3000);
      }
    });

    (document.body || document.documentElement).appendChild(toast);
    state.toastEl = toast;
    return toast;
  }

  function scheduleToastDismiss(delayMs) {
    if (state.toastDismissTimer) clearTimeout(state.toastDismissTimer);
    state.toastDismissTimer = setTimeout(() => {
      state.toastDismissTimer = null;
      if (!state.toastFocused && !state.running) {
        hideToast();
      }
    }, delayMs);
  }

  function hideToast() {
    if (state.toastDismissTimer) {
      clearTimeout(state.toastDismissTimer);
      state.toastDismissTimer = null;
    }
    const toast = state.toastEl;
    if (!toast) return;
    toast.classList.remove('visible');
    if (toast.hasAttribute('popover') && typeof toast.hidePopover === 'function') {
      try {
        if (toast.matches(':popover-open')) toast.hidePopover();
      } catch {}
    }
  }

  function updateToast(message, tone = 'active', autoDismissMs = 0) {
    const toast = ensureToastElement();
    const dot = toast.querySelector('.toolkit-rh-toast-dot');
    const text = toast.querySelector('.toolkit-rh-toast-text');
    const btn = toast.querySelector('.toolkit-rh-toast-btn');

    if (dot) dot.className = `toolkit-rh-toast-dot${tone && tone !== 'active' ? ` ${tone}` : ''}`;
    if (text) text.textContent = message;
    if (btn) btn.textContent = state.running ? 'Stop' : 'Dismiss';

    if (toast.hasAttribute('popover') && typeof toast.showPopover === 'function') {
      try {
        if (!toast.matches(':popover-open')) toast.showPopover();
      } catch {}
    }
    requestAnimationFrame(() => {
      toast.classList.add('visible');
    });

    if (typeof toast.ariaNotify === 'function' && (tone === 'done' || tone === 'error')) {
      try { toast.ariaNotify(message); } catch {}
    }

    if (state.toastDismissTimer) {
      clearTimeout(state.toastDismissTimer);
      state.toastDismissTimer = null;
    }
    if (autoDismissMs > 0 && !state.running && !state.toastFocused) {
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

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'toolkit-rh-action-btn';
    stopBtn.dataset.action = 'stop';
    stopBtn.textContent = 'Stop';
    stopBtn.addEventListener('click', () => {
      if (state.running) stopFetch('Stopped');
    });
    controls.appendChild(stopBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toolkit-rh-action-btn';
    closeBtn.dataset.action = 'close';
    closeBtn.textContent = 'Clear';
    closeBtn.addEventListener('click', () => {
      teardown(true);
    });
    controls.appendChild(closeBtn);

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

  function updateHeaderAndSources() {
    if (!state.rootEl) return;
    const heading = state.rootEl.querySelector('.toolkit-rh-heading');
    const summary = state.rootEl.querySelector('.toolkit-rh-summary');
    const stopBtn = state.rootEl.querySelector('[data-action="stop"]');
    const sourcesEl = state.rootEl.querySelector('.toolkit-rh-sources');

    if (heading) heading.textContent = `u/${state.username} history`;
    if (summary) summary.textContent = `${countsLabel()}${state.running ? ' (loading...)' : ''}`;
    if (stopBtn) stopBtn.hidden = !state.running;

    for (const btn of state.rootEl.querySelectorAll('.toolkit-rh-tab-btn')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.filter === state.activeFilter));
    }

    if (sourcesEl) {
      const pills = [];
      for (const key of PROVIDER_ORDER) {
        const st = state.sourceStatus[key];
        const pill = document.createElement('span');
        let cls = 'toolkit-rh-source-pill';
        if (st.posts === 'active' || st.comments === 'active') cls += ' active';
        else if (st.posts === 'error' && st.comments === 'error') cls += ' error';
        else if (st.posts === 'ok' || st.comments === 'ok') cls += ' ok';
        pill.className = cls;

        const detail = st.detail ? ` (${st.detail})` : '';
        pill.textContent = `${PROVIDERS[key].label}: P=${st.posts}, C=${st.comments}${detail}`;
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
      timeEl.title = iso;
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
    out.sort((a, b) => (b.createdUtc || 0) - (a.createdUtc || 0));
    return out;
  }

  function scheduleRender() {
    if (state.renderScheduled) return;
    state.renderScheduled = true;
    requestAnimationFrame(() => {
      state.renderScheduled = false;
      renderList();
    });
  }

  async function renderList() {
    const root = ensureRootElement();
    const listEl = root.querySelector('.toolkit-rh-list');
    const moreBtn = root.querySelector('.toolkit-rh-more-btn');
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
      if (version !== state.renderVersion) return;
      const end = Math.min(i + RENDER_BATCH_SIZE, slice.length);
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          if (version === state.renderVersion) {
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

    if (moreBtn) {
      const remaining = allItems.length - slice.length;
      if (remaining > 0) {
        moreBtn.hidden = false;
        moreBtn.textContent = `Show ${Math.min(100, remaining)} more (${remaining} remaining)`;
      } else {
        moreBtn.hidden = true;
      }
    }
    state.dirtyRender = false;
  }

  function stopFetch(reason = 'Stopped') {
    if (state.abortController) {
      try { state.abortController.abort(); } catch {}
      state.abortController = null;
    }
    state.running = false;
    state.runId += 1;
    updateHeaderAndSources();
    updateToast(`Reddit history ${reason.toLowerCase()}: ${countsLabel()}`, 'warn', 3500);
  }

  function resetStateForUser(username, tab) {
    state.username = username;
    state.activeFilter = tab || 'all';
    state.itemsById.clear();
    state.displayLimit = 100;
    for (const key of PROVIDER_ORDER) {
      state.sourceStatus[key] = { posts: 'idle', comments: 'idle', detail: '' };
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
    if (!state.popstateBound) {
      state.popstateBound = true;
      window.addEventListener('popstate', () => {
        state.lastKnownPath = '';
      });
    }
  }

  function teardown(showDismissToast) {
    if (state.abortController) {
      try { state.abortController.abort(); } catch {}
      state.abortController = null;
    }
    state.running = false;
    state.runId += 1;
    if (state.rootEl) {
      state.rootEl.remove();
      state.rootEl = null;
    }
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (showDismissToast) {
      updateToast('Reddit history dismissed', 'done', 1500);
    } else {
      hideToast();
    }
  }

  async function startDump(username) {
    const route = parseModernUserRoute(location.pathname, location.hostname);
    if (!route) {
      updateToast('Not user page', 'warn', 1500);
      return;
    }

    const targetUser = username || route.username;
    resetStateForUser(targetUser, route.tab);
    const runId = ++state.runId;
    const controller = new AbortController();
    state.abortController = controller;
    state.running = true;
    state.lastKnownPath = location.pathname;

    updateToast(`Reddit history: starting u/${targetUser}...`, 'active');

    try {
      ensureRootElement();
      ensureSpaWatcher();
      updateHeaderAndSources();
      renderList();
    } catch (err) {
      state.running = false;
      state.abortController = null;
      updateToast(`Reddit history UI error: ${err?.message || 'mount failed'}`, 'error', 4000);
      return;
    }

    try {
      // Synchronous per-provider sequence: complete or switch on failure after MAX_RETRIES
      for (const providerKey of PROVIDER_ORDER) {
        if (controller.signal.aborted || runId !== state.runId) return;
        for (const kind of ['post', 'comment']) {
          if (controller.signal.aborted || runId !== state.runId) return;
          if (providerKey === 'reddit-live') {
            await runRedditLiveProvider(kind, targetUser, controller.signal, runId);
          } else if (providerKey === 'arctic-shift') {
            await runArcticShiftProvider(kind, targetUser, controller.signal, runId);
          } else if (providerKey === 'pullpush') {
            await runPullPushProvider(kind, targetUser, controller.signal, runId);
          }
        }
      }

      if (controller.signal.aborted || runId !== state.runId) return;
      state.running = false;
      state.abortController = null;
      await renderList();

      const { total } = getCounts();
      const anyError = PROVIDER_ORDER.some((k) => {
        const s = state.sourceStatus[k];
        return s.posts === 'error' || s.comments === 'error';
      });
      if (total === 0 && anyError) {
        updateToast('Reddit history: all providers degraded or empty', 'error', 4000);
      } else {
        updateToast(`Reddit history done: ${countsLabel()}`, anyError ? 'warn' : 'done', 4000);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || runId !== state.runId) return;
      state.running = false;
      state.abortController = null;
      updateHeaderAndSources();
      updateToast(`Reddit history error: ${err?.message || 'Unknown error'}`, 'error', 4000);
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
      teardown(true);
      return { ok: true, handled: true, state: 'dismissed' };
    }

    startDump(requestedUsername || route.username);
    return { ok: true, handled: true, state: 'started' };
  }

  window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__ = toggleRedditHistory;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.action !== 'toggle_reddit_history') return false;
    sendResponse(toggleRedditHistory(msg.username));
    return false;
  });
})();
