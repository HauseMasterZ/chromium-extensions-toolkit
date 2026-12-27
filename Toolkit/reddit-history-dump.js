/* reddit-history-dump.js */
/* Ephemeral modern Reddit user history dumper (async hybrid: Reddit live + Arctic Shift + PullPush) */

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
    'pullpush': { label: 'PullPush', minIntervalMs: 4000 }
  };

  const PROVIDER_ORDER = ['reddit-live', 'arctic-shift', 'pullpush'];
  const PLACEHOLDER_TEXTS = new Set(['[deleted]', '[removed]', 'removed by reddit', 'deleted by user']);
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const state = {
    username: '',
    runId: 0,
    reqSeq: 0,
    running: false,
    abortController: null,
    abortSignalCleanup: null,
    activeFilter: 'all', // 'all' | 'posts' | 'comments'
    itemsById: new Map(), // key: 't3_<id>' | 't1_<id>'
    rawRecords: null, // populated during active hydration, nulled after unification
    lastRequestAt: {
      'reddit-live': 0,
      'arctic-shift': 0,
      'pullpush': 0
    },
    providerQueues: {
      'reddit-live': Promise.resolve(),
      'arctic-shift': Promise.resolve(),
      'pullpush': Promise.resolve()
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
    toastEl: null
  };

  function createEmptySourceStatus() {
    return {
      'reddit-live': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'arctic-shift': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' },
      'pullpush': { posts: 'idle', comments: 'idle', postCount: 0, commentCount: 0, postDetail: '', commentDetail: '' }
    };
  }

  function resetProviderQueues() {
    state.providerQueues = {
      'reddit-live': Promise.resolve(),
      'arctic-shift': Promise.resolve(),
      'pullpush': Promise.resolve()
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
        unified.set(rec.fullname, {
          ...rec,
          sources: new Set([rec.source])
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
        editedUtc: 0,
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
        editedUtc: 0,
        deleted: isPlaceholderText(body),
        source: 'reddit-live'
      });
    }

    const partialEl = doc.querySelector('faceplate-partial[src*="/svc/shreddit/search"]');
    const nextUrl = partialEl ? sanitizeHttpUrl(partialEl.getAttribute('src') || '', location.origin) : '';
    return { items, nextUrl };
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

    let page = 0;

    if (kind === 'post') {
      let after = '';
      let useHtmlFallback = false;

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
          if (page === 1) {
            useHtmlFallback = true;
            break;
          }
          setStreamStatus('reddit-live', statusKey, 'error', res.error);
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
          setStreamStatus('reddit-live', statusKey, 'error', 'Non-JSON');
          return false;
        }

        const children = Array.isArray(payload?.data?.children) ? payload.data.children : [];
        let matched = 0;
        for (const child of children) {
          if (child?.kind !== 't3' || !child.data) continue;
          if (String(child.data.author || '').toLowerCase() !== targetLower) continue;
          const normalized = normalizeArchivePost(child.data, 'reddit-live');
          if (normalized) {
            recordHydratedItem(normalized, runId);
            matched += 1;
          }
        }
        bumpStreamCount('reddit-live', statusKey, matched);
        scheduleRender();
        refreshActiveToast(username);

        const nextAfter = typeof payload?.data?.after === 'string' ? payload.data.after : '';
        if (!nextAfter || nextAfter === after || children.length === 0) {
          setStreamStatus('reddit-live', statusKey, 'ok', '');
          return true;
        }
        after = nextAfter;
      }

      if (!useHtmlFallback) return true;
    }

    const searchType = kind === 'post' ? 'posts' : 'comments';
    const nextUrlObj = new URL('/svc/shreddit/search/', location.origin);
    nextUrlObj.searchParams.set('q', `author:${username}`);
    nextUrlObj.searchParams.set('type', searchType);
    nextUrlObj.searchParams.set('sort', 'new');
    let currentUrl = nextUrlObj.toString();
    const visitedUrls = new Set();

    while (currentUrl && !visitedUrls.has(currentUrl)) {
      if (signal.aborted || runId !== state.runId) return false;
      visitedUrls.add(currentUrl);

      const res = await fetchWithRetry(
        'reddit-live',
        () => sameOriginFetch(currentUrl, 'text/html,application/xhtml+xml', signal),
        signal,
        runId
      );
      if (signal.aborted || runId !== state.runId) return false;

      if (!res.ok) {
        setStreamStatus('reddit-live', statusKey, 'error', res.error);
        return false;
      }

      const parsed = kind === 'post'
        ? parseShredditPostsHtml(res.text, targetLower)
        : parseShredditCommentsHtml(res.text, targetLower);

      for (const item of parsed.items) {
        recordHydratedItem(item, runId);
      }
      bumpStreamCount('reddit-live', statusKey, parsed.items.length);
      scheduleRender();
      refreshActiveToast(username);

      if (!parsed.nextUrl || !parsed.nextUrl.startsWith(location.origin)) {
        break;
      }
      currentUrl = parsed.nextUrl;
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

  function ensureToastElement() {
    if (state.toastEl && state.toastEl.isConnected) return state.toastEl;
    const existing = document.getElementById('toolkit-reddit-toast');
    if (existing) existing.remove();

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
      if (!state.running && state.toastEl && state.toastEl.classList.contains('visible')) {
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
    state.toastFocused = false;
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
    const btn = toast.querySelector('.toolkit-rh-toast-btn');

    if (dot) dot.className = `toolkit-rh-toast-dot${tone && tone !== 'active' ? ` ${tone}` : ''}`;
    if (text) text.textContent = message;
    setToastButtonState(btn, state.running);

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

  function formatStatusSegment(label, status, count, detail) {
    if (status === 'error') return `${label}=error${detail ? ` (${detail})` : ''}`;
    if (status === 'ok') return `${label}=${count > 0 ? 'ok' : 'empty'} (${count})`;
    if (status === 'active') return `${label}=active (${count})`;
    return `${label}=idle`;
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
        const pill = document.createElement('span');
        let cls = 'toolkit-rh-source-pill';
        const hasData = st.postCount > 0 || st.commentCount > 0;
        if (st.posts === 'active' || st.comments === 'active') cls += ' active';
        else if (st.posts === 'error' && st.comments === 'error') cls += ' error';
        else if (hasData && (st.posts === 'ok' || st.comments === 'ok')) cls += ' ok';
        pill.className = cls;

        const pText = formatStatusSegment('P', st.posts, st.postCount, st.postDetail);
        const cText = formatStatusSegment('C', st.comments, st.commentCount, st.commentDetail);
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
    state.runId += 1;
    state.rawRecords = null;
    resetProviderQueues();
    updateHeaderAndSources();
    updateToast(`Reddit history ${reason.toLowerCase()}: ${countsLabel()}`, 'warn', 3500);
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
    state.itemsById.clear();
    state.rawRecords = [];
    state.displayLimit = 100;
    state.sourceStatus = createEmptySourceStatus();
    resetProviderQueues();
  }

  function teardown(showDismissToast, isPageUnload = false) {
    releaseActiveController();
    cancelPendingRafs();
    state.running = false;
    state.runId += 1;
    state.renderVersion += 1;
    state.rawRecords = null;
    state.itemsById.clear();
    state.username = '';
    state.sourceStatus = createEmptySourceStatus();
    resetProviderQueues();
    disconnectSpaWatcher();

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

    const controller = new AbortController();
    state.abortController = controller;
    const onAbort = () => sendAbortToBackground(runId);
    controller.signal.addEventListener('abort', onAbort, { once: true });
    state.abortSignalCleanup = () => controller.signal.removeEventListener('abort', onAbort);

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
      releaseActiveController();
      state.rawRecords = null;
      updateToast(`Reddit history UI error: ${err?.message || 'mount failed'}`, 'error', 4000);
      return;
    }

    try {
      // Async parallel fetch across all 3 providers (comment first; dispatch-paced per provider)
      const tasks = [];
      for (const providerKey of PROVIDER_ORDER) {
        for (const kind of ['comment', 'post']) {
          if (providerKey === 'reddit-live') {
            tasks.push(runRedditLiveProvider(kind, targetUser, controller.signal, runId));
          } else if (providerKey === 'arctic-shift') {
            tasks.push(runArcticShiftProvider(kind, targetUser, controller.signal, runId));
          } else if (providerKey === 'pullpush') {
            tasks.push(runPullPushProvider(kind, targetUser, controller.signal, runId));
          }
        }
      }

      await Promise.allSettled(tasks);

      if (controller.signal.aborted || runId !== state.runId) return;

      // Post-hydration unification across all sources with latest available timestamp as tiebreaker
      state.itemsById = unifyHydratedRecords(state.rawRecords);
      state.rawRecords = null;
      state.running = false;

      if (state.abortSignalCleanup) {
        state.abortSignalCleanup();
        state.abortSignalCleanup = null;
      }
      state.abortController = null;
      resetProviderQueues();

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
      state.rawRecords = null;
      releaseActiveController();
      resetProviderQueues();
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
