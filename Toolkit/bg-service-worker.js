importScripts('clearurls-engine.js');
importScripts('display-correlator.js');
importScripts('display-zoom.js');

let clearUrlsData = null;
let shortenersSet = new Set();
const cssMemoryCache = new Map();
const unshortenCache = new Map();
const reverseUnshortenCache = new Map();
const ytSuggestControllers = new Map();

let unshortenInitPromise = null;
let persistUnshortenTimer = null;

function ensureUnshortenCacheInitialized() {
  if (unshortenInitPromise) return unshortenInitPromise;

  unshortenInitPromise = (async () => {
    try {
      if (chrome.storage?.session) {
        const res = await chrome.storage.session.get(['unshorten_cache', 'reverse_unshorten_cache']);
        if (Array.isArray(res?.unshorten_cache)) {
          for (const [k, v] of res.unshorten_cache) {
            if (typeof k === 'string' && typeof v === 'string' && !unshortenCache.has(k)) {
              unshortenCache.set(k, v);
            }
          }
        }
        if (Array.isArray(res?.reverse_unshorten_cache)) {
          for (const [k, v] of res.reverse_unshorten_cache) {
            if (typeof k === 'string' && typeof v === 'string' && !reverseUnshortenCache.has(k)) {
              reverseUnshortenCache.set(k, v);
            }
          }
        }
      }
    } catch {}
  })();

  return unshortenInitPromise;
}

function persistUnshortenCache() {
  if (persistUnshortenTimer) clearTimeout(persistUnshortenTimer);
  persistUnshortenTimer = setTimeout(async () => {
    persistUnshortenTimer = null;
    try {
      await ensureUnshortenCacheInitialized();
      if (chrome.storage?.session) {
        await chrome.storage.session.set({
          unshorten_cache: Array.from(unshortenCache.entries()),
          reverse_unshorten_cache: Array.from(reverseUnshortenCache.entries())
        });
      }
    } catch {}
  }, 300);
}

// Load ClearURLs rules with 3-tier fallback
let clearUrlsInitPromise = null;
async function initClearUrlsRules() {
  if (clearUrlsInitPromise) return clearUrlsInitPromise;
  clearUrlsInitPromise = (async () => {
    try {
      const { cachedClearUrlsRules } = await chrome.storage.local.get('cachedClearUrlsRules');
      if (cachedClearUrlsRules?.providers) {
        if (!clearUrlsData || !clearUrlsData.providers) {
          clearUrlsData = cachedClearUrlsRules;
        }
        return;
      }
    } catch {}

    try {
      const res = await fetch(chrome.runtime.getURL('clearurls-rules.json'));
      const bundled = await res.json();
      if (!clearUrlsData || !clearUrlsData.providers) {
        clearUrlsData = bundled;
      }
    } catch (e) {
      console.error('Failed to load bundled clearurls rules:', e);
    }
  })();
  return clearUrlsInitPromise;
}

// Load Shortener Domains with 3-tier fallback
let shortenersInitPromise = null;
async function initShortenersList() {
  if (shortenersInitPromise) return shortenersInitPromise;
  shortenersInitPromise = (async () => {
    try {
      const { cachedShortenersList } = await chrome.storage.local.get('cachedShortenersList');
      if (Array.isArray(cachedShortenersList) && cachedShortenersList.length > 0) {
        if (!shortenersSet || shortenersSet.size === 0) {
          shortenersSet = new Set(cachedShortenersList);
        }
        return;
      }
    } catch {}

    try {
      const res = await fetch(chrome.runtime.getURL('shorteners-rules.json'));
      const list = await res.json();
      if (Array.isArray(list)) {
        if (!shortenersSet || shortenersSet.size === 0) {
          shortenersSet = new Set(list);
        }
        await chrome.storage.local.set({ cachedShortenersList: list });
      }
    } catch (e) {
      console.error('Failed to load bundled shorteners list:', e);
    }
  })();
  return shortenersInitPromise;
}

const UPSTREAM_RULES_BASE_URL = 'https://raw.githubusercontent.com/HauseMasterZ/chromium-extensions-toolkit/main/Toolkit';

// Fetch live rules from GitHub
async function syncRemoteClearUrlsRules(force = false) {
  await initClearUrlsRules();
  if (!force) {
    try {
      const { lastRulesSyncTime } = await chrome.storage.local.get('lastRulesSyncTime');
      if (lastRulesSyncTime && (Date.now() - lastRulesSyncTime) < 86400000) {
        return;
      }
    } catch {}
  }

  const REMOTE_URL = `${UPSTREAM_RULES_BASE_URL}/clearurls-rules.json`;
  try {
    const res = await fetch(REMOTE_URL, { cache: 'no-cache' });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.providers && data?.globalRules) {
      clearUrlsData = data;
      await chrome.storage.local.set({ cachedClearUrlsRules: data, lastRulesSyncTime: Date.now() });
    }
  } catch {}
}

// Fetch live shorteners & clickthroughs (Repo Mirror 40k+ Dataset -> HaGeZi/AdGuard Upstream Fallback)
async function syncRemoteShortenersList(force = false) {
  await initShortenersList();
  if (!force) {
    try {
      const { lastShortenersSyncTime } = await chrome.storage.local.get('lastShortenersSyncTime');
      if (lastShortenersSyncTime && (Date.now() - lastShortenersSyncTime) < 86400000) {
        return;
      }
    } catch {}
  }

  const REPO_URL = `${UPSTREAM_RULES_BASE_URL}/shorteners-rules.json`;
  const HAGEZI_URL = 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/urlshortener-onlydomains.txt';

  try {
    // Primary: Pre-compiled merged dataset (HaGeZi + AdGuard CNAME clickthroughs)
    const res = await fetch(REPO_URL, { cache: 'no-cache' });
    if (res.ok) {
      const jsonList = await res.json();
      if (Array.isArray(jsonList) && jsonList.length > 5000) {
        shortenersSet = new Set(jsonList);
        await chrome.storage.local.set({ cachedShortenersList: jsonList, lastShortenersSyncTime: Date.now() });
        return;
      }
    }
  } catch {}

  try {
    // Secondary fallback: Direct HaGeZi upstream
    const res = await fetch(HAGEZI_URL, { cache: 'no-cache' });
    if (res.ok) {
      const text = await res.text();
      const list = text.split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(s => s && !s.startsWith('#'));
      if (list.length > 500) {
        shortenersSet = new Set(list);
        await chrome.storage.local.set({ cachedShortenersList: list, lastShortenersSyncTime: Date.now() });
      }
    }
  } catch {}
}

// ============================================================================
// Centralized Weather & Geolocation Sync (30-min weather, strictly 24-hr geo)
// ============================================================================
let weatherSyncPromise = null;

async function getOrUpdateCoordinates() {
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();

  let cachedCoords = null;
  let cachedTime = 0;

  try {
    const res = await chrome.storage.local.get(['geoCoordsCache', 'geoCoordsCacheTime']);
    cachedCoords = res?.geoCoordsCache || null;
    cachedTime = parseInt(res?.geoCoordsCacheTime, 10) || 0;
  } catch {}

  // Strictly limit location ping to once per 24 hours per project rules
  if (cachedCoords && cachedTime && (now - cachedTime) < ONE_DAY_MS) {
    return cachedCoords;
  }

  // Mark attempt timestamp immediately to prevent spamming on rapid calls if network fails
  try {
    await chrome.storage.local.set({ geoCoordsCacheTime: now.toString() });
  } catch {}

  try {
    let lat = null, lon = null;
    try {
      const geoRes = await fetch('https://freeipapi.com/api/json', { signal: AbortSignal.timeout(3000) });
      if (geoRes.ok) {
        const geoData = await geoRes.json();
        if (geoData?.latitude && geoData?.longitude) {
          lat = geoData.latitude;
          lon = geoData.longitude;
        }
      }
    } catch {}

    if (!lat || !lon) {
      try {
        const fallbackRes = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(3000) });
        if (fallbackRes.ok) {
          const fallbackData = await fallbackRes.json();
          if (fallbackData?.latitude && fallbackData?.longitude) {
            lat = fallbackData.latitude;
            lon = fallbackData.longitude;
          }
        }
      } catch {}
    }

    if (lat && lon) {
      const coords = { lat, lon };
      await chrome.storage.local.set({
        geoCoordsCache: coords,
        geoCoordsCacheTime: now.toString()
      });
      return coords;
    }
  } catch {}

  // Fall back to previously cached coordinates if daily refresh failed
  return cachedCoords;
}

async function syncWeather(force = false) {
  if (weatherSyncPromise) return weatherSyncPromise;

  weatherSyncPromise = (async () => {
    const now = Date.now();
    const THIRTY_MINUTES_MS = 30 * 60 * 1000;

    if (!force) {
      try {
        const { weatherCache, weatherCacheTime } = await chrome.storage.local.get(['weatherCache', 'weatherCacheTime']);
        const cachedTime = parseInt(weatherCacheTime, 10);
        if (weatherCache && !isNaN(cachedTime) && (now - cachedTime) < THIRTY_MINUTES_MS) {
          return weatherCache;
        }
      } catch {}
    }

    // Check offline status before attempting network request
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      try {
        const { weatherCache } = await chrome.storage.local.get('weatherCache');
        if (weatherCache) return weatherCache;
      } catch {}
      return null;
    }

    try {
      const coords = await getOrUpdateCoordinates();
      if (!coords?.lat || !coords?.lon) {
        throw new Error('Unable to resolve IP location');
      }

      const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,wind_speed_10m&hourly=precipitation_probability&timezone=auto&forecast_days=1`, {
        signal: AbortSignal.timeout(7000)
      });
      if (!res.ok) throw new Error(`Weather fetch failed: ${res.status}`);
      const data = await res.json();
      if (!data?.current || typeof data.current.temperature_2m !== 'number') {
        throw new Error('Invalid weather payload: missing current temperature');
      }
      const temp = data.current.temperature_2m;
      const wind = typeof data.current.wind_speed_10m === 'number' ? data.current.wind_speed_10m : 0;
      const hourIndex = Math.min(23, Math.max(0, new Date().getHours()));
      const hourlyRain = Array.isArray(data.hourly?.precipitation_probability) ? data.hourly.precipitation_probability[hourIndex] : 0;
      const rain = typeof hourlyRain === 'number' ? hourlyRain : 0;

      const weatherString = `${temp}°C &nbsp;|&nbsp; Rain ${rain}% &nbsp;|&nbsp; Wind ${wind} km/h`;

      await chrome.storage.local.set({
        weatherCache: weatherString,
        weatherCacheTime: now.toString()
      });
      return weatherString;
    } catch (e) {
      console.warn('[CToolkit] Weather sync transient network failure, falling back to cache:', e?.message || e);
      try {
        // Schedule a single retry after 15 seconds if network was temporarily unavailable during startup
        chrome.alarms?.create('retry_weather_alarm', { when: Date.now() + 15000 });
      } catch {}
      try {
        const { weatherCache } = await chrome.storage.local.get('weatherCache');
        if (weatherCache) return weatherCache;
      } catch {}
      return null;
    } finally {
      weatherSyncPromise = null;
    }
  })();

  return weatherSyncPromise;
}

(async () => {
  await initClearUrlsRules();
  await syncRemoteClearUrlsRules(false);
})();
(async () => {
  await initShortenersList();
  await syncRemoteShortenersList(false);
})();
ensureUnshortenCacheInitialized();
syncWeather(false);

chrome.alarms.get('sync_clearurls_alarm', (alarm) => {
  if (!alarm) {
    chrome.alarms.create('sync_clearurls_alarm', { periodInMinutes: 1440 });
  }
});
chrome.alarms.get('sync_weather_alarm', (alarm) => {
  if (!alarm) {
    chrome.alarms.create('sync_weather_alarm', { periodInMinutes: 30 });
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'sync_clearurls_alarm') {
    syncRemoteClearUrlsRules(true);
    syncRemoteShortenersList(true);
  } else if (alarm.name === 'sync_weather_alarm') {
    syncWeather(true);
  } else if (alarm.name === 'retry_weather_alarm') {
    syncWeather(true);
  } else if (alarm.name === 'host_idle_teardown_alarm') {
    if (telemetryClients.size === 0) {
      stopNativeTelemetry();
    }
  }
});

async function getActiveTab() {
  const focused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (focused && focused.length > 0) return focused[0];
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs.length > 0 ? tabs[0] : null;
}

function openTarget(targetUrl, isExtensionPage, tabId) {
  if (isExtensionPage && tabId) chrome.tabs.update(tabId, { url: targetUrl });
  else chrome.tabs.create({ url: targetUrl });
}

let offscreenCreationPromise = null;
let offscreenCloseTimer = null;

function refreshOffscreenIdleTimer() {
  if (offscreenCloseTimer) clearTimeout(offscreenCloseTimer);
  offscreenCloseTimer = setTimeout(() => {
    closeOffscreenDocument();
  }, 60000);
}

async function ensureOffscreenDocument() {
  refreshOffscreenIdleTimer();

  if (chrome.offscreen?.hasDocument && await chrome.offscreen.hasDocument()) {
    return;
  }

  const existingContexts = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] }) || [];
  if (existingContexts.length > 0) return;

  if (offscreenCreationPromise) {
    await offscreenCreationPromise;
    return;
  }

  offscreenCreationPromise = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['CLIPBOARD'],
    justification: 'Perform clipboard read and write operations'
  }).catch((err) => {
    if (!err?.message?.includes('Only a single offscreen document')) {
      console.error('Failed to create offscreen document:', err);
    }
  }).finally(() => {
    offscreenCreationPromise = null;
  });

  await offscreenCreationPromise;
}

async function closeOffscreenDocument() {
  try {
    if (chrome.offscreen?.hasDocument && await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch {}
}

// ============================================================================
// Caller Lookup Orchestrator (Number Lookup -> NeuralVerge -> WhatsApp / Telegram / Web)
// ============================================================================
const APIFY_API_BASE = 'https://api.apify.com/v2';
const APIFY_ACTOR_PHONE_EXPERT = 'phone_expert~reverse-phone-lookup-truecaller-scraper';
const APIFY_ACTOR_NEURALVERGE = 'neuralverge~neuralverge-phone-enrichment';
const APIFY_ACTOR_WHATSAPP = 'apivault_labs~whatsapp-data-lookup';
const APIFY_ACTOR_TELEGRAM = 'agentx~telegram-info-scraper';
const APIFY_ACTOR_WEB_BUSINESS = 'automation-lab~business-reverse-phone-lookup';
const PHONE_LOOKUP_WAIT_SECONDS = 60;
const PHONE_EXPERT_COOLDOWN_MS = 60 * 60 * 1000;
const LOOKUP_STAGE_LABELS = ['Number Lookup', 'NeuralVerge', 'WhatsApp', 'Telegram + Web'];
const APIFY_TOKENS_KEY = 'apifyApiTokens';
const APIFY_TOKEN_STATES_KEY = 'apifyTokenStates';
const PHONE_LOOKUP_HISTORY_KEY = 'phoneLookupHistory';

let phoneLookupSeq = 0;
let phonePopupUpdateSeq = 0;
let activePhoneLookup = null;
let latestPhonePopupPayload = null;
let latestPhoneLookupSession = null;
let fallbackLookupWindowId = null;
let fallbackLookupTabId = null;
let fallbackLookupCreatingPromise = null;
let lookupHistoryTaskQueue = Promise.resolve();

function queueLookupHistoryTask(taskFn) {
  const next = lookupHistoryTaskQueue.then(taskFn, taskFn);
  lookupHistoryTaskQueue = next.catch(() => {});
  return next;
}

function normalizeLookupHistoryMap(raw) {
  return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? { ...raw } : {};
}

function extractLookupHeadline(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.status === 'no_match') return 'No match';
  const lines = String(entry.text || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (/^(Name|Business|Web Match):/i.test(line)) {
      return line.replace(/^(Name|Business|Web Match):\s*/i, '').trim();
    }
  }
  const firstContent = lines.find(l => !/^Source:/i.test(l));
  return firstContent || 'Matched';
}

function summarizeLookupHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object' || !entry.e164) return null;
  const rawResponses = (entry.rawResponses && typeof entry.rawResponses === 'object') ? entry.rawResponses : {};
  return {
    e164: entry.e164,
    displayPhone: entry.displayPhone || formatDisplayPhoneNumber(entry.e164),
    status: entry.status === 'no_match' ? 'no_match' : 'success',
    headline: extractLookupHeadline(entry),
    sources: Array.isArray(entry.sources) ? entry.sources : [],
    nextStageIndex: Number.isFinite(Number(entry.nextStageIndex)) ? Number(entry.nextStageIndex) : 0,
    lastMeta: typeof entry.lastMeta === 'string' ? entry.lastMeta : '',
    createdAt: Number(entry.createdAt) || 0,
    updatedAt: Number(entry.updatedAt) || 0,
    revalidatedCount: Number(entry.revalidatedCount) || 0,
    rawKeys: Object.keys(rawResponses)
  };
}

async function readLookupHistoryMapUnsafe() {
  const res = await chrome.storage.local.get({ [PHONE_LOOKUP_HISTORY_KEY]: {} });
  return normalizeLookupHistoryMap(res[PHONE_LOOKUP_HISTORY_KEY]);
}

function getPhoneLookupHistoryEntry(e164) {
  const key = typeof e164 === 'string' ? e164.trim() : '';
  if (!key) return Promise.resolve(null);
  return queueLookupHistoryTask(async () => {
    const map = await readLookupHistoryMapUnsafe();
    const entry = map[key];
    return (entry && typeof entry === 'object' && entry.e164) ? entry : null;
  }).catch(() => null);
}

function listPhoneLookupHistorySummaries() {
  return queueLookupHistoryTask(async () => {
    const map = await readLookupHistoryMapUnsafe();
    return Object.values(map)
      .map(summarizeLookupHistoryEntry)
      .filter(Boolean)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (b.createdAt || 0) - (a.createdAt || 0));
  });
}

function savePhoneLookupHistoryRecord(session, status, lastMeta, errorText = '') {
  if (!session?.e164) return Promise.resolve({ ok: false, error: 'Missing phone number.' });
  return queueLookupHistoryTask(async () => {
    const map = await readLookupHistoryMapUnsafe();
    const existing = map[session.e164];
    const now = Date.now();
    const prev = (existing && typeof existing === 'object') ? existing : session.previousEntry;
    const prevReval = Number(prev?.revalidatedCount) || 0;
    const record = {
      e164: session.e164,
      displayPhone: session.displayPhone || formatDisplayPhoneNumber(session.e164),
      status: status === 'no_match' ? 'no_match' : 'success',
      text: Array.isArray(session.sections) ? session.sections.join('\n\n') : '',
      sections: Array.isArray(session.sections) ? [...session.sections] : [],
      sources: Array.isArray(session.sources) ? [...session.sources] : [],
      nextStageIndex: Number.isFinite(Number(session.nextStageIndex)) ? Number(session.nextStageIndex) : 0,
      tcHitFreeCap: Boolean(session.tcHitFreeCap),
      missReasons: Array.isArray(session.missReasons) ? session.missReasons.filter(Boolean) : [],
      errorText: String(errorText || ''),
      lastMeta: String(lastMeta || ''),
      createdAt: Number(prev?.createdAt) || now,
      updatedAt: now,
      revalidatedCount: session.isRevalidate ? (prevReval + 1) : prevReval,
      rawResponses: (session.rawResponses && typeof session.rawResponses === 'object')
        ? { ...session.rawResponses }
        : {}
    };
    map[session.e164] = record;
    await chrome.storage.local.set({ [PHONE_LOOKUP_HISTORY_KEY]: map });
    return { ok: true, entry: record };
  }).catch((err) => ({
    ok: false,
    error: err?.message || 'Failed to save lookup history.'
  }));
}

function deletePhoneLookupHistoryEntry(e164) {
  const key = typeof e164 === 'string' ? e164.trim() : '';
  return queueLookupHistoryTask(async () => {
    const map = await readLookupHistoryMapUnsafe();
    if (key && Object.prototype.hasOwnProperty.call(map, key)) {
      delete map[key];
      await chrome.storage.local.set({ [PHONE_LOOKUP_HISTORY_KEY]: map });
    }
    const entries = Object.values(map)
      .map(summarizeLookupHistoryEntry)
      .filter(Boolean)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (b.createdAt || 0) - (a.createdAt || 0));
    return { ok: true, entries };
  });
}

function clearPhoneLookupHistory() {
  return queueLookupHistoryTask(async () => {
    await chrome.storage.local.set({ [PHONE_LOOKUP_HISTORY_KEY]: {} });
    return { ok: true, entries: [] };
  });
}

function formatCacheTimestamp(tsMs) {
  const n = Number(tsMs) || 0;
  if (!n) return 'Unknown time';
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

if (chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === fallbackLookupWindowId) {
      fallbackLookupWindowId = null;
      fallbackLookupTabId = null;
    }
  });
}

const E164_TWO_DIGIT_CODES = new Set([
  '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41',
  '43', '44', '45', '46', '47', '48', '49', '51', '52', '53', '54',
  '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66',
  '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98'
]);

function groupPhoneDigits(digits) {
  const d = String(digits || '').replace(/\D/g, '');
  if (!d) return '';
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join(' ');
}

function formatDisplayPhoneNumber(e164) {
  const s = String(e164 || '').trim();
  if (!/^\+\d{7,15}$/.test(s)) return s;
  const digits = s.slice(1);
  let ccLen = 3;
  if (digits[0] === '1' || digits[0] === '7') {
    ccLen = 1;
  } else if (E164_TWO_DIGIT_CODES.has(digits.slice(0, 2))) {
    ccLen = 2;
  }
  if (digits.length <= ccLen) return s;
  return `+${digits.slice(0, ccLen)} ${groupPhoneDigits(digits.slice(ccLen))}`;
}

function isTokenManagerQuery(rawInput) {
  const s = String(rawInput || '').trim().replace(/^t\s+/i, '').trim();
  return /^(keys|tokens)$/i.test(s);
}

function formatLookupPhoneQuery(rawInput) {
  let s = String(rawInput || '').trim();
  if (!s) return '';
  s = s.replace(/^t\s+/i, '').trim();
  const hasPlus = s.startsWith('+');
  const digits = s.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (!hasPlus && /^0\d{10}$/.test(digits)) {
    return '+91' + digits.slice(1);
  }
  if (!hasPlus && /^\d{10}$/.test(digits)) {
    return '+91' + digits;
  }
  if (digits.length < 7 || digits.length > 15 || digits[0] === '0') {
    return '';
  }
  return '+' + digits;
}

function getUtcMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

let tokenPoolTaskQueue = Promise.resolve();

function queueTokenPoolTask(taskFn) {
  const next = tokenPoolTaskQueue.then(taskFn, taskFn);
  tokenPoolTaskQueue = next.catch(() => {});
  return next;
}

function createEmptyTokenState() {
  return {
    tcCooldownUntilMs: 0,
    nvExhaustedMonth: null,
    accountQuotaMonth: null,
    invalid: false,
    lastUsedAt: 0
  };
}

function normalizeTokenState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    tcCooldownUntilMs: Number(src.tcCooldownUntilMs) || 0,
    nvExhaustedMonth: typeof src.nvExhaustedMonth === 'string' ? src.nvExhaustedMonth : null,
    accountQuotaMonth: typeof src.accountQuotaMonth === 'string' ? src.accountQuotaMonth : null,
    invalid: Boolean(src.invalid),
    lastUsedAt: Number(src.lastUsedAt) || 0
  };
}

function parseApifyTokenBatch(rawInput) {
  const parts = String(rawInput || '')
    .split(/[\s,]+/)
    .map(part => part.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

async function computeTokenId(token) {
  const bytes = new TextEncoder().encode(String(token || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function getTokenSummary(token) {
  const t = typeof token === 'string' ? token.trim() : '';
  return {
    configured: Boolean(t),
    suffix: t.length >= 4 ? t.slice(-4) : ''
  };
}

async function readTokenPoolUnsafe() {
  const res = await chrome.storage.local.get({
    [APIFY_TOKENS_KEY]: [],
    [APIFY_TOKEN_STATES_KEY]: {}
  });

  const tokens = Array.isArray(res[APIFY_TOKENS_KEY])
    ? [...new Set(res[APIFY_TOKENS_KEY].map(t => (typeof t === 'string' ? t.trim() : '')).filter(Boolean))]
    : [];
  const states = (res[APIFY_TOKEN_STATES_KEY] && typeof res[APIFY_TOKEN_STATES_KEY] === 'object')
    ? { ...res[APIFY_TOKEN_STATES_KEY] }
    : {};

  const entries = await Promise.all(tokens.map(async (token, idx) => {
    const id = await computeTokenId(token);
    return {
      token,
      id,
      index: idx + 1,
      suffix: getTokenSummary(token).suffix,
      state: normalizeTokenState(states[id])
    };
  }));

  return { tokens, entries, states };
}

function loadTokenPool() {
  return queueTokenPoolTask(() => readTokenPoolUnsafe());
}

function patchTokenStateById(tokenId, patch) {
  if (!tokenId || !patch || typeof patch !== 'object') return Promise.resolve();
  return queueTokenPoolTask(async () => {
    const { entries, states } = await readTokenPoolUnsafe();
    const target = entries.find(e => e.id === tokenId);
    if (!target) return;
    states[tokenId] = {
      ...target.state,
      ...patch
    };
    await chrome.storage.local.set({ [APIFY_TOKEN_STATES_KEY]: states });
  }).catch(() => {});
}

function buildSanitizedPoolSummary(entries, now = Date.now()) {
  const currentMonth = getUtcMonthKey();
  const msPerMin = 60 * 1000;
  const tokens = entries.map((entry) => {
    const invalid = Boolean(entry.state.invalid);
    const quotaExhausted = entry.state.accountQuotaMonth === currentMonth;
    const baseEligible = !invalid && !quotaExhausted;
    const tcCooldownUntilMs = entry.state.tcCooldownUntilMs > now ? entry.state.tcCooldownUntilMs : 0;
    const tcRemainingMin = tcCooldownUntilMs > 0 ? Math.max(1, Math.ceil((tcCooldownUntilMs - now) / msPerMin)) : 0;
    const nvExhausted = entry.state.nvExhaustedMonth === currentMonth;

    let stateKind = 'ok';
    let stateLabel = 'Ready';
    if (invalid) {
      stateKind = 'error';
      stateLabel = 'Invalid (401)';
    } else if (quotaExhausted) {
      stateKind = 'error';
      stateLabel = 'Quota exhausted';
    } else if (tcCooldownUntilMs > 0 && nvExhausted) {
      stateKind = 'warn';
      stateLabel = `Lookup ${tcRemainingMin}m | NV full`;
    } else if (tcCooldownUntilMs > 0) {
      stateKind = 'warn';
      stateLabel = `Lookup cooldown ${tcRemainingMin}m`;
    } else if (nvExhausted) {
      stateKind = 'warn';
      stateLabel = 'NV monthly full';
    }

    return {
      id: entry.id,
      index: entry.index,
      suffix: entry.suffix,
      stateKind,
      stateLabel,
      invalid,
      quotaExhausted,
      tcCooldownUntilMs,
      tcRemainingMin,
      nvExhausted,
      tcReady: baseEligible && tcCooldownUntilMs === 0,
      nvReady: baseEligible && !nvExhausted,
      tier3Ready: baseEligible
    };
  });

  return {
    configured: tokens.length > 0,
    totalCount: tokens.length,
    activeCount: tokens.filter(t => t.tier3Ready).length,
    tcReadyCount: tokens.filter(t => t.tcReady).length,
    nvReadyCount: tokens.filter(t => t.nvReady).length,
    suffix: tokens[0]?.suffix || '',
    tokens
  };
}

function syncSetupPopupPayload(summary) {
  if (!latestPhonePopupPayload?.needsSetup) return;
  latestPhonePopupPayload = {
    ...latestPhonePopupPayload,
    tokenPool: summary,
    tokenConfigured: summary.configured,
    tokenSuffix: summary.suffix
  };
}

function addTokensToPool(rawInput) {
  const parsed = parseApifyTokenBatch(rawInput);
  if (parsed.length === 0) {
    return Promise.resolve({ ok: false, error: 'Enter one or more Apify tokens.' });
  }
  return queueTokenPoolTask(async () => {
    const { tokens, states } = await readTokenPoolUnsafe();
    const existingSet = new Set(tokens);
    const nextTokens = [...tokens];
    const nextStates = { ...states };
    let addedCount = 0;

    for (const token of parsed) {
      const id = await computeTokenId(token);
      if (existingSet.has(token)) {
        // Re-adding a previously rejected or quota-capped key clears billing/auth locks while keeping actor cooldowns
        nextStates[id] = {
          ...normalizeTokenState(nextStates[id]),
          invalid: false,
          accountQuotaMonth: null
        };
      } else {
        existingSet.add(token);
        nextTokens.push(token);
        nextStates[id] = createEmptyTokenState();
        addedCount += 1;
      }
    }

    await chrome.storage.local.set({
      [APIFY_TOKENS_KEY]: nextTokens,
      [APIFY_TOKEN_STATES_KEY]: nextStates
    });
    const refreshed = await readTokenPoolUnsafe();
    const summary = buildSanitizedPoolSummary(refreshed.entries);
    syncSetupPopupPayload(summary);
    return {
      ok: true,
      addedCount,
      ...summary
    };
  });
}

function removeTokenFromPool(tokenId) {
  const targetId = typeof tokenId === 'string' ? tokenId.trim() : '';
  return queueTokenPoolTask(async () => {
    const { entries, states } = await readTokenPoolUnsafe();
    const keptEntries = entries.filter(e => e.id !== targetId);
    const nextTokens = keptEntries.map(e => e.token);
    const nextStates = {};
    for (const entry of keptEntries) {
      nextStates[entry.id] = states[entry.id] || entry.state;
    }
    await chrome.storage.local.set({
      [APIFY_TOKENS_KEY]: nextTokens,
      [APIFY_TOKEN_STATES_KEY]: nextStates
    });
    const refreshed = await readTokenPoolUnsafe();
    const summary = buildSanitizedPoolSummary(refreshed.entries);
    syncSetupPopupPayload(summary);
    return {
      ok: true,
      ...summary
    };
  });
}

function clearTokenPool() {
  return queueTokenPoolTask(async () => {
    await chrome.storage.local.set({
      [APIFY_TOKENS_KEY]: [],
      [APIFY_TOKEN_STATES_KEY]: {}
    });
    const summary = buildSanitizedPoolSummary([]);
    syncSetupPopupPayload(summary);
    return {
      ok: true,
      ...summary
    };
  });
}

function getBaseEligibleEntries(entries) {
  const month = getUtcMonthKey();
  return entries.filter(e => !e.state.invalid && e.state.accountQuotaMonth !== month);
}

function sortByLru(entries) {
  return [...entries].sort((a, b) => (a.state.lastUsedAt || 0) - (b.state.lastUsedAt || 0) || a.index - b.index);
}

function isNewerPopupPayload(candidate, current) {
  if (!candidate) return false;
  if (!current) return true;
  if (candidate.jobId !== current.jobId) return candidate.jobId > current.jobId;
  return (candidate.seq || 0) >= (current.seq || 0);
}

function sendPhoneLookupMessageToTab(tabId, payload) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, {
        action: 'phone_lookup_popup_update',
        payload
      }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp || null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function presentFallbackLookupWindow(payload) {
  if (isNewerPopupPayload(payload, latestPhonePopupPayload)) {
    latestPhonePopupPayload = payload;
  }
  const activePayload = latestPhonePopupPayload || payload;
  if (fallbackLookupTabId != null) {
    const ack = await sendPhoneLookupMessageToTab(fallbackLookupTabId, activePayload);
    if (ack && ack.shown) return;
    const existingTab = await chrome.tabs.get(fallbackLookupTabId).catch(() => null);
    if (existingTab) {
      if (existingTab.windowId != null) {
        chrome.windows.update(existingTab.windowId, { focused: true }).catch(() => {});
      }
      return;
    }
    fallbackLookupWindowId = null;
    fallbackLookupTabId = null;
  }

  if (fallbackLookupCreatingPromise) {
    await fallbackLookupCreatingPromise;
    if (fallbackLookupTabId != null && latestPhonePopupPayload) {
      await sendPhoneLookupMessageToTab(fallbackLookupTabId, latestPhonePopupPayload);
    }
    return;
  }

  fallbackLookupCreatingPromise = (async () => {
    try {
      const win = await chrome.windows.create({
        url: chrome.runtime.getURL('phone-lookup-window.html'),
        type: 'popup',
        focused: true
      });
      fallbackLookupWindowId = win?.id ?? null;
      fallbackLookupTabId = win?.tabs?.[0]?.id ?? null;
      if (fallbackLookupTabId != null && latestPhonePopupPayload) {
        await sendPhoneLookupMessageToTab(fallbackLookupTabId, latestPhonePopupPayload);
      }
    } catch (err) {
      console.warn('Unified Toolkit: failed to open fallback lookup popup window:', err);
    } finally {
      fallbackLookupCreatingPromise = null;
    }
  })();

  await fallbackLookupCreatingPromise;
}

async function presentPhoneLookupPopup(targetTabId, payload) {
  const stamped = { ...payload, seq: ++phonePopupUpdateSeq };
  if (isNewerPopupPayload(stamped, latestPhonePopupPayload)) {
    latestPhonePopupPayload = stamped;
  }
  const toSend = (latestPhonePopupPayload && latestPhonePopupPayload.jobId === stamped.jobId)
    ? latestPhonePopupPayload
    : stamped;

  let tabId = targetTabId;
  if (tabId == null) {
    const activeTab = await getActiveTab();
    tabId = activeTab?.id ?? null;
  }
  if (tabId == null) {
    await presentFallbackLookupWindow(toSend);
    return;
  }

  try {
    const tab = await chrome.tabs.get(tabId);
    const rawUrl = tab?.url || tab?.pendingUrl || '';
    const isOurExtensionTab = rawUrl.startsWith(chrome.runtime.getURL(''));
    const isCustomNewTab = rawUrl === 'chrome://newtab/' || rawUrl === 'helium://newtab/' || rawUrl === 'about:newtab' || rawUrl.includes('newtab-page.html');
    const isWebPage = /^https?:\/\//i.test(rawUrl);

    if (!isOurExtensionTab && !isCustomNewTab && !isWebPage) {
      await presentFallbackLookupWindow(toSend);
      return;
    }

    if (isWebPage) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['phone-lookup-popup.js']
        });
      } catch (injectErr) {
        console.warn('Unified Toolkit: cannot inject lookup popup script, opening fallback window:', injectErr);
        await presentFallbackLookupWindow(toSend);
        return;
      }
    }

    const ack = await sendPhoneLookupMessageToTab(tabId, toSend);
    if (ack && ack.shown) {
      if (fallbackLookupWindowId != null && tabId !== fallbackLookupTabId) {
        chrome.windows.remove(fallbackLookupWindowId).catch(() => {});
        fallbackLookupWindowId = null;
        fallbackLookupTabId = null;
      }
      return;
    }

    await presentFallbackLookupWindow(toSend);
  } catch (err) {
    console.warn('Unified Toolkit: lookup popup presentation error:', err);
    await presentFallbackLookupWindow(toSend);
  }
}

function abortActivePhoneLookup(targetJobId = 0) {
  if (!activePhoneLookup) return;
  if (targetJobId && activePhoneLookup.jobId !== targetJobId) return;
  const current = activePhoneLookup;
  activePhoneLookup = null;
  try {
    current.controller.abort();
  } catch {}
}

function isActorFreePlanLimitText(text) {
  return /5\s*time|calendar month|free\s*plan\s*limit|free\s*plan.{0,40}started|hourly limit/i.test(String(text || '')) &&
    !/monthly usage limit/i.test(String(text || ''));
}

function extractApifyHttpError(status, bodyText) {
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {}
  const msg = (parsed?.error?.message || parsed?.message || bodyText || '').trim();
  const full = msg ? `HTTP ${status}: ${msg}` : `HTTP ${status}`;
  const isActorLimit = isActorFreePlanLimitText(full);
  const fatalAuthOrQuota = !isActorLimit && (
    status === 401 ||
    status === 402 ||
    (status === 403 && /monthly usage|usage limit|credit|token|disabled/i.test(full))
  );
  return { error: full, httpStatus: status, fatalAuthOrQuota, isActorLimit };
}

async function fetchLatestActorRun(actorId, token, signal, statusFilter = '') {
  const qs = statusFilter ? `desc=1&limit=1&status=${encodeURIComponent(statusFilter)}` : 'desc=1&limit=1';
  const runsRes = await fetch(`${APIFY_API_BASE}/acts/${actorId}/runs?${qs}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal
  });
  const runsText = await runsRes.text();
  if (!runsRes.ok) {
    const errInfo = extractApifyHttpError(runsRes.status, runsText);
    return { run: null, ...errInfo };
  }
  const parsed = JSON.parse(runsText);
  const newest = Array.isArray(parsed?.data?.items) ? parsed.data.items[0] : null;
  return { run: newest, httpStatus: runsRes.status, fatalAuthOrQuota: false, error: '' };
}

async function detectPhoneExpertActiveCooldown(token, onCooldownDetected, signal) {
  const now = Date.now();
  const cutoff = now - PHONE_EXPERT_COOLDOWN_MS;
  try {
    const { run: newest, fatalAuthOrQuota, httpStatus, error } = await fetchLatestActorRun(
      APIFY_ACTOR_PHONE_EXPERT,
      token,
      signal,
      'SUCCEEDED'
    );
    if (fatalAuthOrQuota) {
      return { active: false, fatalAuthOrQuota: true, httpStatus, error };
    }
    const startedAtMs = Date.parse(newest?.startedAt || '');
    if (!Number.isFinite(startedAtMs) || startedAtMs <= cutoff || !newest?.defaultDatasetId) {
      return { active: false };
    }

    const dsRes = await fetch(
      `${APIFY_API_BASE}/datasets/${encodeURIComponent(newest.defaultDatasetId)}/items?limit=1`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal
      }
    );
    if (dsRes.ok) {
      const dsItems = await dsRes.json().catch(() => null);
      const first = Array.isArray(dsItems) ? dsItems[0] : null;
      const untilMs = startedAtMs + PHONE_EXPERT_COOLDOWN_MS;
      if (first?.status === 'succeeded' || first?.status === 'skipped') {
        if (typeof onCooldownDetected === 'function') onCooldownDetected(untilMs);
        return { active: true, untilMs };
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
  }
  return { active: false };
}

async function detectNeuralvergeRemoteExhausted(token, onExhaustedDetected, signal) {
  try {
    const { run, fatalAuthOrQuota, httpStatus, error } = await fetchLatestActorRun(
      APIFY_ACTOR_NEURALVERGE,
      token,
      signal
    );
    if (fatalAuthOrQuota) {
      return { exhausted: false, fatalAuthOrQuota: true, httpStatus, error };
    }
    if (run && String(run.startedAt || '').slice(0, 7) === getUtcMonthKey()) {
      const msg = `${run.statusMessage || ''} ${run.exitMessage || ''}`;
      if (isActorFreePlanLimitText(msg)) {
        if (typeof onExhaustedDetected === 'function') onExhaustedDetected();
        return { exhausted: true };
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
  }
  return { exhausted: false };
}

async function runApifyActorSync(actorId, inputPayload, token, signal) {
  const startedAt = Date.now();
  let res;
  try {
    res = await fetch(
      `${APIFY_API_BASE}/acts/${actorId}/run-sync-get-dataset-items?timeout=${PHONE_LOOKUP_WAIT_SECONDS}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(inputPayload),
        signal
      }
    );
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return {
      ok: false,
      fatalAuthOrQuota: false,
      isActorLimit: false,
      elapsedMs: Date.now() - startedAt,
      error: err?.message || 'Network request failed.'
    };
  }

  const rawText = await res.text();
  if (!res.ok) {
    const errInfo = extractApifyHttpError(res.status, rawText);
    return { ok: false, httpStatus: res.status, elapsedMs: Date.now() - startedAt, ...errInfo };
  }

  let items = [];
  try {
    const parsedItems = JSON.parse(rawText);
    items = Array.isArray(parsedItems) ? parsedItems : [];
  } catch {
    return { ok: false, elapsedMs: Date.now() - startedAt, error: 'Invalid dataset JSON from Apify.' };
  }

  return { ok: true, items, elapsedMs: Date.now() - startedAt, httpStatus: res.status };
}

function formatPhoneExpertOutcome(item) {
  if (!item || typeof item !== 'object') {
    return { matched: false, reason: 'Number Lookup returned no dataset item.' };
  }
  if (item.status && item.status !== 'succeeded') {
    const reason = item.status === 'skipped'
      ? 'Number Lookup skipped (1/hr free plan limit or max charge reached)'
      : `Number Lookup status: ${item.status}${item.error ? ` (${item.error})` : ''}`;
    return { matched: false, reason };
  }

  const entry = Array.isArray(item.result) && item.result.length > 0 && item.result[0] ? item.result[0] : {};
  const primaryName = (item.name || entry.name || '').trim();
  const phoneMeta = Array.isArray(entry.phones) && entry.phones[0] ? entry.phones[0] : null;
  const addrMeta = Array.isArray(entry.addresses) && entry.addresses[0] ? entry.addresses[0] : null;
  const internetAddrs = Array.isArray(entry.internetAddresses) ? entry.internetAddresses : [];
  const tags = Array.isArray(entry.tags) ? entry.tags.filter(Boolean) : [];

  if (!item.found && !primaryName && !phoneMeta?.carrier && internetAddrs.length === 0) {
    return { matched: false, reason: 'No Number Lookup record found' };
  }

  const lines = [];
  if (primaryName) lines.push(`Name: ${primaryName}`);
  if (phoneMeta?.carrier || phoneMeta?.numberType) {
    const parts = [phoneMeta.carrier, phoneMeta.numberType].filter(Boolean);
    lines.push(`Carrier: ${parts.join(' | ')}`);
  }
  if (addrMeta) {
    const locParts = [];
    for (const part of [addrMeta.city, addrMeta.area, addrMeta.address, addrMeta.countryCode]) {
      const clean = typeof part === 'string' ? part.trim() : '';
      if (clean && !locParts.includes(clean)) locParts.push(clean);
    }
    if (locParts.length > 0) lines.push(`Location: ${locParts.join(', ')}`);
  }
  if (internetAddrs.length > 0) {
    const formatted = internetAddrs
      .filter(a => a && a.id)
      .map(a => a.service ? `${a.service}: ${a.id}` : a.id);
    if (formatted.length > 0) lines.push(`Linked: ${formatted.join(', ')}`);
  }
  if (tags.length > 0) lines.push(`Tags: ${tags.join(', ')}`);
  if (entry.about) lines.push(`About: ${entry.about}`);
  if (entry.gender && entry.gender !== 'UNKNOWN') lines.push(`Gender: ${entry.gender}`);
  if (entry.isFraud || (typeof phoneMeta?.spamScore === 'number' && phoneMeta.spamScore > 0)) {
    const spamInfo = [
      entry.isFraud ? 'Fraud flagged' : null,
      typeof phoneMeta?.spamScore === 'number' ? `Spam score ${phoneMeta.spamScore}` : null,
      phoneMeta?.spamType || null
    ].filter(Boolean);
    lines.push(`Spam: ${spamInfo.join(' | ')}`);
  }
  if (typeof entry.score === 'number') {
    lines.push(`Confidence: ${entry.score}`);
  }
  lines.push(`Source: ${item.cached ? 'Number Lookup (cached)' : 'Number Lookup (live)'}`);

  return { matched: lines.length > 1 || Boolean(primaryName), text: lines.join('\n') };
}

function formatNeuralvergeOutcome(item, failoverReason) {
  if (!item || typeof item !== 'object' || item.found === false) {
    const msg = item?.message ? `NeuralVerge: ${item.message}` : 'NeuralVerge found no match.';
    return {
      matched: false,
      error: failoverReason ? `${failoverReason}. ${msg}` : msg
    };
  }

  const lines = [];
  const names = Array.isArray(item.full_names) ? item.full_names.filter(Boolean) : [];
  if (names.length > 0) lines.push(`Name: ${names.join(' / ')}`);

  if (item.company || item.position) {
    const work = item.position && item.company
      ? `${item.position} at ${item.company}`
      : (item.company || item.position);
    lines.push(`Work: ${work}`);
  }
  if (item.operator) lines.push(`Operator: ${item.operator}`);

  const locs = Array.isArray(item.locations) ? item.locations : [];
  if (locs.length > 0) {
    const locStrings = locs
      .map(l => [l?.city, l?.state, l?.country].filter(Boolean).join(', '))
      .filter(Boolean);
    if (locStrings.length > 0) lines.push(`Location: ${locStrings.join(' | ')}`);
  }

  const emails = Array.isArray(item.emails) ? item.emails.filter(Boolean) : [];
  if (emails.length > 0) lines.push(`Emails: ${emails.join(', ')}`);

  const socials = [
    item.linkedin_profile ? `LinkedIn: ${item.linkedin_profile}` : '',
    item.x_profile ? `X: ${item.x_profile}` : '',
    item.telegram_username ? `Telegram: @${String(item.telegram_username).replace(/^@/, '')}` : ''
  ].filter(Boolean);
  if (socials.length > 0) lines.push(...socials);

  if (item.gender) lines.push(`Gender: ${item.gender}`);
  if (item.date_of_birth) lines.push(`DOB: ${item.date_of_birth}`);

  const hasIdentity = names.length > 0 || Boolean(item.company) || Boolean(item.operator) || emails.length > 0 || socials.length > 0 || locs.length > 0;
  if (!hasIdentity) {
    return {
      matched: false,
      error: failoverReason ? `${failoverReason}. NeuralVerge found no caller details.` : 'NeuralVerge found no caller details.'
    };
  }

  lines.push('Source: NeuralVerge');
  return { matched: true, text: lines.join('\n') };
}

function formatWhatsappOutcome(item) {
  if (!item || typeof item !== 'object') {
    return { hasIdentity: false, hasPartial: false, lines: [], reason: 'WhatsApp returned no data.' };
  }
  const verified = String(item.verifiedName || '').trim();
  const bizName = String(item.businessName || '').trim();
  const dispName = String(item.displayName || '').trim();
  const primaryName = verified || bizName || dispName;

  const lines = [];
  if (primaryName) {
    lines.push(item.isBusiness ? `Business: ${primaryName}` : `Name: ${primaryName}`);
    if (bizName && bizName.toLowerCase() !== primaryName.toLowerCase()) {
      lines.push(`Business Name: ${bizName}`);
    }
    if (dispName && dispName.toLowerCase() !== primaryName.toLowerCase() && dispName.toLowerCase() !== bizName.toLowerCase()) {
      lines.push(`Display Name: ${dispName}`);
    }
  }
  if (item.businessCategory) lines.push(`Category: ${String(item.businessCategory).trim()}`);

  const onWa = item.onWhatsApp === true ? 'Registered' : (item.onWhatsApp === false ? 'Not registered' : '');
  const waLabel = item.isBusiness ? `${onWa ? onWa + ' ' : ''}(Business)` : onWa;
  if (waLabel) lines.push(`WhatsApp: ${waLabel.trim()}`);

  const about = String(item.about || '').trim();
  if (about) lines.push(`About: ${about}`);

  if (item.businessEmail) lines.push(`Email: ${String(item.businessEmail).trim()}`);
  if (item.businessWebsite) lines.push(`Website: ${String(item.businessWebsite).trim()}`);
  if (item.businessAddress) lines.push(`Address: ${String(item.businessAddress).trim()}`);

  const carrierParts = [
    item.carrier ? String(item.carrier).trim() : '',
    item.lineType ? String(item.lineType).trim() : '',
    item.country ? String(item.country).trim() : ''
  ].filter(Boolean);
  if (carrierParts.length > 0) lines.push(`Carrier: ${carrierParts.join(' | ')}`);
  if (item.profilePhotoUrl) lines.push(`Photo: ${String(item.profilePhotoUrl).trim()}`);

  return {
    hasIdentity: Boolean(primaryName),
    hasPartial: lines.length > 0,
    lines,
    reason: item.onWhatsApp === false ? 'Not on WhatsApp' : 'No WhatsApp business name'
  };
}

function formatTelegramOutcome(item) {
  if (!item || typeof item !== 'object' || item.status === 'not_found') {
    return { matched: false, lines: [], reason: 'No public Telegram profile found' };
  }
  const fullName = [item.first_name, item.last_name]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(' ') || String(item.title || '').trim();
  const rawUser = String(item.username || (Array.isArray(item.usernames) ? item.usernames[0] : '') || '').trim();
  const handle = rawUser ? `@${rawUser.replace(/^@/, '')}` : '';
  const bio = String(item.description || '').trim();
  const flags = Array.isArray(item.flags) ? item.flags.filter(Boolean) : [];
  const lastSeen = String(item.last_seen || '').trim();

  if (!fullName && !handle && !bio && item.status !== 'success') {
    return { matched: false, lines: [], reason: 'Telegram privacy restricts phone lookup' };
  }

  const lines = [];
  if (fullName) lines.push(`Name: ${fullName}`);
  if (handle) lines.push(`Telegram: ${handle}${lastSeen ? ` (${lastSeen})` : ''}`);
  else if (lastSeen) lines.push(`Telegram Last Seen: ${lastSeen}`);
  if (bio) lines.push(`Bio: ${bio}`);
  if (flags.length > 0) lines.push(`Flags: ${flags.join(', ')}`);
  if (item.photo_url) lines.push(`Telegram Photo: ${String(item.photo_url).trim()}`);

  const matched = Boolean(fullName || handle || bio);
  return {
    matched,
    lines,
    reason: matched ? '' : 'Telegram privacy restricts phone lookup'
  };
}

function formatWebBusinessOutcome(item) {
  if (!item || typeof item !== 'object') {
    return { matched: false, lines: [], reason: 'No public web business match' };
  }
  const status = String(item.lookupStatus || '').trim();
  if (status !== 'matched' && status !== 'possible_match') {
    return {
      matched: false,
      lines: [],
      reason: status === 'error'
        ? (item.errorMessage || 'Web directory search error')
        : 'No public web business match'
    };
  }

  const bizName = String(item.businessName || '').trim();
  const srcTitle = String(item.sourceTitle || '').trim();
  const lines = [];
  if (bizName) {
    lines.push(`Business: ${bizName}`);
  } else if (srcTitle) {
    lines.push(`Web Match: ${srcTitle}`);
  }
  if (item.category) lines.push(`Category: ${String(item.category).trim()}`);
  if (item.website) lines.push(`Website: ${String(item.website).trim()}`);
  if (item.address) lines.push(`Address: ${String(item.address).trim()}`);
  if (item.sourceUrl && (!item.website || String(item.sourceUrl).trim() !== String(item.website).trim())) {
    lines.push(`Web Link: ${String(item.sourceUrl).trim()}`);
  }
  if (typeof item.confidence === 'number') {
    lines.push(`Confidence: ${item.confidence.toFixed(2)}`);
  }

  const matched = lines.length > 0;
  return {
    matched,
    lines,
    reason: matched ? '' : 'No public web business match'
  };
}

function buildCombinedFallbackResult(tgOutcome, webOutcome, waOutcome) {
  const combinedLines = [];
  const sources = [];
  if (tgOutcome.matched) {
    combinedLines.push(...tgOutcome.lines);
    sources.push('Telegram');
  }
  if (webOutcome.matched) {
    combinedLines.push(...webOutcome.lines);
    sources.push('Web Directory');
  }
  if (waOutcome.hasPartial) {
    combinedLines.push(...waOutcome.lines);
    sources.push('WhatsApp');
  }
  if (combinedLines.length === 0) {
    return null;
  }
  combinedLines.push(`Source: ${sources.join(' + ')}`);
  return {
    sourceLabel: sources.join(' + '),
    text: combinedLines.join('\n')
  };
}

async function runActorWithPoolFailover(actorId, inputPayload, candidates, signal, markUsed, markFatal) {
  let lastFatalErr = '';
  for (const entry of candidates) {
    if (getBaseEligibleEntries([entry]).length === 0) continue;
    markUsed(entry);
    const run = await runApifyActorSync(actorId, inputPayload, entry.token, signal);
    if (run.ok) {
      return { run, allFatalAuthOrQuota: false, fatalError: '' };
    }
    if (run.fatalAuthOrQuota) {
      markFatal(entry, run);
      lastFatalErr = run.error;
      continue;
    }
    return { run, allFatalAuthOrQuota: false, fatalError: '' };
  }
  return {
    run: { ok: false, fatalAuthOrQuota: true, error: lastFatalErr || 'No valid Apify tokens remain.' },
    allFatalAuthOrQuota: true,
    fatalError: lastFatalErr || 'No valid Apify tokens remain.'
  };
}

function isWhatsappSubstantiveExtra(item, waOutcome, isExtraInfo) {
  if (waOutcome.hasIdentity) return true;
  if (!isExtraInfo || !item || typeof item !== 'object') return false;
  return item.onWhatsApp === true || Boolean(
    item.about ||
    item.businessEmail ||
    item.businessWebsite ||
    item.businessAddress ||
    item.profilePhotoUrl
  );
}

async function executePhoneLookupSession(session, targetTabId, isExtraInfo) {
  session.rawResponses = (session.rawResponses && typeof session.rawResponses === 'object')
    ? session.rawResponses
    : {};
  const suppressPopup = Boolean(session.suppressPopup);
  const pool = await loadTokenPool();
  const entries = pool.entries;
  const initialSummary = buildSanitizedPoolSummary(entries);
  const initialEligible = getBaseEligibleEntries(entries);
  const retryAction = isExtraInfo
    ? 'phone_lookup_extra_info'
    : (session.isRevalidate ? 'phone_lookup_revalidate' : 'phone_lookup_start');
  const buildAccumulatedText = () => session.sections.join('\n\n');

  const emitPopup = (payload) => {
    if (suppressPopup) return Promise.resolve();
    return presentPhoneLookupPopup(targetTabId, payload);
  };

  if (initialEligible.length === 0) {
    const errMsg = initialSummary.configured
      ? 'All stored Apify tokens are invalid or quota-exhausted. Add a valid key below.'
      : 'Paste one or more Apify API tokens below (from console.apify.com > Settings > API & Integrations).';
    await emitPopup({
      jobId: session.jobId,
      e164: session.e164,
      phone: session.displayPhone,
      status: 'setup',
      needsSetup: true,
      manageOnly: false,
      retryAction,
      hasMoreInfo: false,
      preservedText: buildAccumulatedText(),
      tokenPool: initialSummary,
      tokenConfigured: initialSummary.configured,
      tokenSuffix: initialSummary.suffix,
      meta: initialSummary.configured ? 'Keys exhausted' : 'Token required',
      error: errMsg
    });
    return { ok: false, status: 'setup', error: errMsg };
  }

  abortActivePhoneLookup();
  const controller = new AbortController();
  activePhoneLookup = { jobId: session.jobId, controller };
  const stepStartedAt = Date.now();

  const isStale = () => controller.signal.aborted || activePhoneLookup?.jobId !== session.jobId;

  const markEntryUsed = (entry) => {
    const now = Date.now();
    entry.state.lastUsedAt = now;
    patchTokenStateById(entry.id, { lastUsedAt: now });
  };
  const markEntryTcCooldown = (entry, untilMs) => {
    if (!untilMs || untilMs <= Date.now()) return;
    entry.state.tcCooldownUntilMs = untilMs;
    patchTokenStateById(entry.id, { tcCooldownUntilMs: untilMs });
  };
  const markEntryNvExhausted = (entry) => {
    const month = getUtcMonthKey();
    entry.state.nvExhaustedMonth = month;
    patchTokenStateById(entry.id, { nvExhaustedMonth: month });
  };
  const markEntryFatalAuthOrQuota = (entry, errInfo) => {
    const msg = String(errInfo?.error || '');
    const isInvalid = errInfo?.httpStatus === 401 ||
      (errInfo?.httpStatus === 403 && /token.*invalid|unauthorized|disabled/i.test(msg));
    if (isInvalid) {
      entry.state.invalid = true;
      patchTokenStateById(entry.id, { invalid: true });
    } else {
      const month = getUtcMonthKey();
      entry.state.accountQuotaMonth = month;
      patchTokenStateById(entry.id, { accountQuotaMonth: month });
    }
  };

  const pushLoading = (meta, stageMsg) => {
    if (suppressPopup) return;
    const preservedText = buildAccumulatedText();
    const text = preservedText ? `${preservedText}\n\n[${stageMsg}]` : stageMsg;
    presentPhoneLookupPopup(targetTabId, {
      jobId: session.jobId,
      e164: session.e164,
      phone: session.displayPhone,
      status: 'loading',
      hasMoreInfo: false,
      preservedText,
      meta,
      text
    }).catch(() => {});
  };

  const pushStageSuccess = async (secStr) => {
    const hasMoreInfo = session.nextStageIndex < LOOKUP_STAGE_LABELS.length;
    const nextSourceLabel = hasMoreInfo ? LOOKUP_STAGE_LABELS[session.nextStageIndex] : '';
    const sourceSummary = session.sources.join(' + ');
    const meta = (!isExtraInfo && session.tcHitFreeCap && sourceSummary === 'NeuralVerge')
      ? `NeuralVerge (Lookup 1/hr cap) | ${secStr}s`
      : `${sourceSummary} | ${secStr}s`;
    const saved = await savePhoneLookupHistoryRecord(session, 'success', meta, '');
    const historySaveError = saved.ok ? '' : (saved.error || 'Save failed');
    await emitPopup({
      jobId: session.jobId,
      e164: session.e164,
      phone: session.displayPhone,
      status: 'success',
      fetchMode: 'live',
      cachedAt: saved.entry?.updatedAt || Date.now(),
      createdAt: saved.entry?.createdAt || Date.now(),
      revalidatedCount: Number(saved.entry?.revalidatedCount) || 0,
      historySaveError,
      hasMoreInfo,
      nextSourceLabel,
      meta,
      text: buildAccumulatedText()
    });
    return {
      ok: true,
      status: 'success',
      entry: saved.entry || null,
      historySaveError
    };
  };

  const pushTokenError = async (sourceName, errMsg) => {
    await queueTokenPoolTask(() => Promise.resolve());
    const tokenPool = buildSanitizedPoolSummary(entries);
    const fullErr = `${sourceName} lookup failed (${errMsg}). Add or replace Apify token(s) below.`;
    await emitPopup({
      jobId: session.jobId,
      e164: session.e164,
      phone: session.displayPhone,
      status: 'error',
      needsSetup: true,
      manageOnly: false,
      retryAction,
      hasMoreInfo: false,
      preservedText: buildAccumulatedText(),
      tokenPool,
      tokenConfigured: tokenPool.configured,
      tokenSuffix: tokenPool.suffix,
      meta: 'Keys exhausted',
      error: fullErr
    });
    return { ok: false, status: 'keys_exhausted', error: fullErr };
  };

  try {
    let lastFatalError = '';

    // Stage 0: Number Lookup (phone_expert, rotating across keys not in 1/hr cooldown)
    if (session.nextStageIndex <= 0) {
      const now = Date.now();
      const tcCandidates = sortByLru(
        getBaseEligibleEntries(entries).filter(e => !(e.state.tcCooldownUntilMs > now))
      );

      if (tcCandidates.length === 0) {
        session.tcHitFreeCap = true;
        session.missReasons.push('Number Lookup skipped (1/hr free plan limit on all pooled keys)');
        session.nextStageIndex = 1;
      } else {
        pushLoading('Querying Number Lookup...', 'Querying Number Lookup via Apify...');
        let tcCleanOutcome = false;

        for (let i = 0; i < tcCandidates.length; i += 1) {
          const entry = tcCandidates[i];
          if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

          const remoteCd = await detectPhoneExpertActiveCooldown(
            entry.token,
            untilMs => markEntryTcCooldown(entry, untilMs),
            controller.signal
          );
          if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

          if (remoteCd.fatalAuthOrQuota) {
            markEntryFatalAuthOrQuota(entry, remoteCd);
            lastFatalError = remoteCd.error;
            continue;
          }
          if (remoteCd.active) {
            session.tcHitFreeCap = true;
            continue;
          }

          markEntryUsed(entry);
          const tcRun = await runApifyActorSync(
            APIFY_ACTOR_PHONE_EXPERT,
            { phoneNumbers: [session.e164], maxWaitSeconds: PHONE_LOOKUP_WAIT_SECONDS },
            entry.token,
            controller.signal
          );
          if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

          if (tcRun.ok) {
            const firstItem = tcRun.items[0];
            if (firstItem && (firstItem.status === 'succeeded' || firstItem.status === 'skipped')) {
              markEntryTcCooldown(entry, Date.now() + PHONE_EXPERT_COOLDOWN_MS);
            }
            const outcome = formatPhoneExpertOutcome(firstItem);
            if (outcome.matched) {
              session.rawResponses.phoneExpert = {
                actorId: APIFY_ACTOR_PHONE_EXPERT,
                items: tcRun.items,
                httpStatus: tcRun.httpStatus ?? 200,
                elapsedMs: tcRun.elapsedMs,
                fetchedAt: Date.now(),
                matched: true
              };
              session.sections.push(outcome.text);
              session.sources.push('Number Lookup');
              session.nextStageIndex = 1;
              return await pushStageSuccess((tcRun.elapsedMs / 1000).toFixed(1));
            }
            const skippedByCap = firstItem?.status === 'skipped' || /1\/hr/i.test(outcome.reason);
            if (skippedByCap) {
              session.tcHitFreeCap = true;
              continue;
            }
            session.rawResponses.phoneExpert = {
              actorId: APIFY_ACTOR_PHONE_EXPERT,
              items: tcRun.items,
              httpStatus: tcRun.httpStatus ?? 200,
              elapsedMs: tcRun.elapsedMs,
              fetchedAt: Date.now(),
              matched: false
            };
            tcCleanOutcome = true;
            session.missReasons.push(outcome.reason);
            break;
          } else {
            if (tcRun.fatalAuthOrQuota) {
              markEntryFatalAuthOrQuota(entry, tcRun);
              lastFatalError = tcRun.error;
              continue;
            }
            tcCleanOutcome = true;
            session.missReasons.push(tcRun.error);
            break;
          }
        }

        if (getBaseEligibleEntries(entries).length === 0) {
          return await pushTokenError('Number Lookup', lastFatalError || 'All pooled keys exhausted.');
        }
        if (!tcCleanOutcome && session.tcHitFreeCap) {
          session.missReasons.push('Number Lookup skipped (1/hr free plan limit on all checked keys)');
        }
        session.nextStageIndex = 1;
      }
    }

    // Stage 1: NeuralVerge (5 runs/month Free plan limit, rotating across keys with monthly quota left)
    if (session.nextStageIndex <= 1) {
      if (getBaseEligibleEntries(entries).length === 0) {
        return await pushTokenError('NeuralVerge', lastFatalError || 'All pooled keys exhausted.');
      }

      const currentMonth = getUtcMonthKey();
      const nvCandidates = sortByLru(
        getBaseEligibleEntries(entries).filter(e => e.state.nvExhaustedMonth !== currentMonth)
      );

      if (nvCandidates.length === 0) {
        session.missReasons.push('NeuralVerge skipped (5/mo free plan limit on all pooled keys)');
        session.nextStageIndex = 2;
      } else {
        pushLoading(
          session.tcHitFreeCap && !isExtraInfo ? 'NeuralVerge (Lookup 1/hr cap)' : 'Querying NeuralVerge...',
          isExtraInfo
            ? 'Querying NeuralVerge for extra details...'
            : `${session.missReasons[session.missReasons.length - 1] || 'Trying fallback'}. Querying NeuralVerge...`
        );
        let nvSawCap = false;
        let nvCleanOutcome = false;

        for (let i = 0; i < nvCandidates.length; i += 1) {
          const entry = nvCandidates[i];
          if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

          const remoteNv = await detectNeuralvergeRemoteExhausted(
            entry.token,
            () => markEntryNvExhausted(entry),
            controller.signal
          );
          if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

          if (remoteNv.fatalAuthOrQuota) {
            markEntryFatalAuthOrQuota(entry, remoteNv);
            lastFatalError = remoteNv.error;
            continue;
          }
          if (remoteNv.exhausted) {
            nvSawCap = true;
            continue;
          }

          markEntryUsed(entry);
          const nvRun = await runApifyActorSync(
            APIFY_ACTOR_NEURALVERGE,
            { phone: session.e164 },
            entry.token,
            controller.signal
          );
          if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

          if (nvRun.ok) {
            const nvOutcome = formatNeuralvergeOutcome(nvRun.items[0], '');
            if (nvOutcome.matched) {
              session.rawResponses.neuralverge = {
                actorId: APIFY_ACTOR_NEURALVERGE,
                items: nvRun.items,
                httpStatus: nvRun.httpStatus ?? 200,
                elapsedMs: nvRun.elapsedMs,
                fetchedAt: Date.now(),
                matched: true
              };
              session.sections.push(nvOutcome.text);
              session.sources.push('NeuralVerge');
              session.nextStageIndex = 2;
              return await pushStageSuccess((nvRun.elapsedMs / 1000).toFixed(1));
            }
            if (isActorFreePlanLimitText(nvOutcome.error)) {
              markEntryNvExhausted(entry);
              nvSawCap = true;
              continue;
            }
            if (nvRun.items.length === 0) {
              const postNv = await detectNeuralvergeRemoteExhausted(
                entry.token,
                () => markEntryNvExhausted(entry),
                controller.signal
              );
              if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };
              if (postNv.exhausted) {
                nvSawCap = true;
                continue;
              }
            }
            session.rawResponses.neuralverge = {
              actorId: APIFY_ACTOR_NEURALVERGE,
              items: nvRun.items,
              httpStatus: nvRun.httpStatus ?? 200,
              elapsedMs: nvRun.elapsedMs,
              fetchedAt: Date.now(),
              matched: false
            };
            nvCleanOutcome = true;
            session.missReasons.push(nvOutcome.error);
            break;
          } else {
            if (nvRun.fatalAuthOrQuota) {
              markEntryFatalAuthOrQuota(entry, nvRun);
              lastFatalError = nvRun.error;
              continue;
            }
            if (nvRun.isActorLimit || isActorFreePlanLimitText(nvRun.error)) {
              markEntryNvExhausted(entry);
              nvSawCap = true;
              continue;
            }
            nvCleanOutcome = true;
            session.missReasons.push(`NeuralVerge: ${nvRun.error}`);
            break;
          }
        }

        if (getBaseEligibleEntries(entries).length === 0) {
          return await pushTokenError('NeuralVerge', `${session.missReasons.join('; ')} | ${lastFatalError || 'All pooled keys exhausted.'}`);
        }
        if (!nvCleanOutcome && nvSawCap) {
          session.missReasons.push('NeuralVerge (5/mo free plan limit on all checked keys)');
        }
        session.nextStageIndex = 2;
      }
    }

    // Stage 2: WhatsApp Business + Status + Carrier (apivault_labs, LRU across pool)
    if (session.nextStageIndex <= 2) {
      const tier3Candidates = sortByLru(getBaseEligibleEntries(entries));
      if (tier3Candidates.length === 0) {
        return await pushTokenError('WhatsApp', lastFatalError || 'All pooled keys exhausted.');
      }

      pushLoading('Querying WhatsApp...', 'Checking WhatsApp & carrier...');
      const waAttempt = await runActorWithPoolFailover(
        APIFY_ACTOR_WHATSAPP,
        { phoneNumbers: [session.e164], businessEnrichment: true, concurrency: 1 },
        tier3Candidates,
        controller.signal,
        markEntryUsed,
        markEntryFatalAuthOrQuota
      );
      if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

      if (waAttempt.allFatalAuthOrQuota || getBaseEligibleEntries(entries).length === 0) {
        return await pushTokenError('WhatsApp', waAttempt.fatalError || waAttempt.run.error);
      }

      const waRun = waAttempt.run;
      session.stage2Ok = Boolean(waRun.ok);
      const waOutcome = waRun.ok
        ? formatWhatsappOutcome(waRun.items[0])
        : { hasIdentity: false, hasPartial: false, lines: [], reason: `WhatsApp: ${waRun.error}` };

      if (waRun.ok) {
        session.rawResponses.whatsapp = {
          actorId: APIFY_ACTOR_WHATSAPP,
          items: waRun.items,
          httpStatus: waRun.httpStatus ?? 200,
          elapsedMs: waRun.elapsedMs,
          fetchedAt: Date.now(),
          hasIdentity: Boolean(waOutcome.hasIdentity),
          hasPartial: Boolean(waOutcome.hasPartial)
        };
      }

      session.nextStageIndex = 3;
      if (isWhatsappSubstantiveExtra(waRun.items?.[0], waOutcome, isExtraInfo)) {
        session.sections.push([...waOutcome.lines, 'Source: WhatsApp'].join('\n'));
        session.sources.push('WhatsApp');
        session.waOutcome = null;
        return await pushStageSuccess(((Date.now() - stepStartedAt) / 1000).toFixed(1));
      }
      session.waOutcome = waOutcome;
    }

    // Stage 3: Parallel Telegram (agentx) + Web Business Index (automation-lab)
    if (session.nextStageIndex <= 3) {
      const tier3bCandidates = sortByLru(getBaseEligibleEntries(entries));
      if (tier3bCandidates.length === 0) {
        return await pushTokenError('Telegram/Web', lastFatalError || 'All pooled keys exhausted.');
      }

      pushLoading('Querying Telegram + Web...', 'Checking Telegram profile & public web directories...');
      const webCandidates = tier3bCandidates.length > 1
        ? [...tier3bCandidates.slice(1), tier3bCandidates[0]]
        : tier3bCandidates;

      const [tgAttempt, webAttempt] = await Promise.all([
        runActorWithPoolFailover(
          APIFY_ACTOR_TELEGRAM,
          { telegram_url: [session.e164] },
          tier3bCandidates,
          controller.signal,
          markEntryUsed,
          markEntryFatalAuthOrQuota
        ),
        runActorWithPoolFailover(
          APIFY_ACTOR_WEB_BUSINESS,
          { phoneNumbers: [session.e164], maxItems: 1, maxCandidatesPerPhone: 3 },
          webCandidates,
          controller.signal,
          markEntryUsed,
          markEntryFatalAuthOrQuota
        )
      ]);
      if (isStale()) return { ok: false, status: 'aborted', error: 'Lookup aborted.' };

      if (
        tgAttempt.allFatalAuthOrQuota ||
        webAttempt.allFatalAuthOrQuota ||
        getBaseEligibleEntries(entries).length === 0
      ) {
        const authErr = tgAttempt.fatalError || webAttempt.fatalError || lastFatalError || 'All pooled keys exhausted.';
        return await pushTokenError('Telegram/Web', authErr);
      }

      const tgRun = tgAttempt.run;
      const webRun = webAttempt.run;
      const tgOutcome = tgRun.ok
        ? formatTelegramOutcome(tgRun.items[0])
        : { matched: false, lines: [], reason: `Telegram: ${tgRun.error}` };
      const webOutcome = webRun.ok
        ? formatWebBusinessOutcome(webRun.items[0])
        : { matched: false, lines: [], reason: `Web Directory: ${webRun.error}` };

      if (tgRun.ok) {
        session.rawResponses.telegram = {
          actorId: APIFY_ACTOR_TELEGRAM,
          items: tgRun.items,
          httpStatus: tgRun.httpStatus ?? 200,
          elapsedMs: tgRun.elapsedMs,
          fetchedAt: Date.now(),
          matched: Boolean(tgOutcome.matched)
        };
      }
      if (webRun.ok) {
        session.rawResponses.webBusiness = {
          actorId: APIFY_ACTOR_WEB_BUSINESS,
          items: webRun.items,
          httpStatus: webRun.httpStatus ?? 200,
          elapsedMs: webRun.elapsedMs,
          fetchedAt: Date.now(),
          matched: Boolean(webOutcome.matched)
        };
      }

      const priorWaOutcome = session.waOutcome || { hasPartial: false, lines: [] };
      const merged = buildCombinedFallbackResult(tgOutcome, webOutcome, priorWaOutcome);
      session.nextStageIndex = 4;
      session.waOutcome = null;

      if (merged) {
        session.sections.push(merged.text);
        for (const srcName of merged.sourceLabel.split(' + ')) {
          if (srcName && !session.sources.includes(srcName)) {
            session.sources.push(srcName);
          }
        }
        return await pushStageSuccess(((Date.now() - stepStartedAt) / 1000).toFixed(1));
      }

      session.missReasons.push(priorWaOutcome.reason, tgOutcome.reason, webOutcome.reason);
      if (session.sections.length > 0) {
        const sec = ((Date.now() - stepStartedAt) / 1000).toFixed(1);
        const meta = `${session.sources.join(' + ')} | No extra match (${sec}s)`;
        const saved = await savePhoneLookupHistoryRecord(session, 'success', meta, '');
        const historySaveError = saved.ok ? '' : (saved.error || 'Save failed');
        await emitPopup({
          jobId: session.jobId,
          e164: session.e164,
          phone: session.displayPhone,
          status: 'success',
          fetchMode: 'live',
          cachedAt: saved.entry?.updatedAt || Date.now(),
          createdAt: saved.entry?.createdAt || Date.now(),
          revalidatedCount: Number(saved.entry?.revalidatedCount) || 0,
          historySaveError,
          hasMoreInfo: false,
          nextSourceLabel: '',
          meta,
          text: buildAccumulatedText()
        });
        return {
          ok: true,
          status: 'success',
          entry: saved.entry || null,
          historySaveError
        };
      }

      const missError = session.missReasons.filter(Boolean).join('\n');
      const allFinalOk = (session.stage2Ok !== false) && tgRun.ok && webRun.ok;
      let saved = { ok: false, entry: null, error: 'Partial error - not cached' };
      if (allFinalOk) {
        saved = await savePhoneLookupHistoryRecord(session, 'no_match', 'No match', missError);
      }
      const historySaveError = saved.ok ? '' : (saved.error || 'Save failed');
      await emitPopup({
        jobId: session.jobId,
        e164: session.e164,
        phone: session.displayPhone,
        status: 'error',
        fetchMode: 'live',
        cachedAt: saved.entry?.updatedAt || Date.now(),
        createdAt: saved.entry?.createdAt || Date.now(),
        revalidatedCount: Number(saved.entry?.revalidatedCount) || 0,
        historySaveError,
        hasMoreInfo: false,
        meta: 'No match',
        error: missError
      });
      return {
        ok: allFinalOk,
        status: 'no_match',
        entry: saved.entry || null,
        error: allFinalOk ? '' : missError,
        historySaveError
      };
    }
    return { ok: false, status: 'error', error: 'No runnable lookup stages left.' };
  } catch (err) {
    if (err?.name === 'AbortError' || isStale()) {
      return { ok: false, status: 'aborted', error: 'Lookup aborted.' };
    }
    if (session.sections.length > 0) {
      const hasMoreInfo = session.nextStageIndex < LOOKUP_STAGE_LABELS.length;
      await emitPopup({
        jobId: session.jobId,
        e164: session.e164,
        phone: session.displayPhone,
        status: 'success',
        hasMoreInfo,
        nextSourceLabel: hasMoreInfo ? LOOKUP_STAGE_LABELS[session.nextStageIndex] : '',
        meta: `${session.sources.join(' + ')} | Extra info failed`,
        text: buildAccumulatedText()
      });
      return { ok: false, status: 'error', error: err?.message || 'Extra info failed.' };
    }
    await emitPopup({
      jobId: session.jobId,
      e164: session.e164,
      phone: session.displayPhone,
      status: 'error',
      hasMoreInfo: false,
      meta: 'Network error',
      error: err?.message || 'Lookup request failed.'
    });
    return { ok: false, status: 'error', error: err?.message || 'Lookup request failed.' };
  } finally {
    if (activePhoneLookup?.jobId === session.jobId) {
      activePhoneLookup = null;
    }
  }
}

async function startPhoneLookup(rawQuery, targetTabId, options = {}) {
  const forceLive = Boolean(options?.forceLive);
  const suppressPopup = Boolean(options?.suppressPopup);
  const jobId = ++phoneLookupSeq;
  if (!suppressPopup && isTokenManagerQuery(rawQuery)) {
    abortActivePhoneLookup();
    latestPhoneLookupSession = null;
    const pool = await loadTokenPool();
    const tokenPool = buildSanitizedPoolSummary(pool.entries);
    await presentPhoneLookupPopup(targetTabId, {
      jobId,
      phone: 'Keys',
      status: 'setup',
      needsSetup: true,
      manageOnly: true,
      hasMoreInfo: false,
      tokenPool,
      tokenConfigured: tokenPool.configured,
      tokenSuffix: tokenPool.suffix,
      meta: `${tokenPool.activeCount}/${tokenPool.totalCount} active`,
      error: tokenPool.configured
        ? 'Manage pooled Apify tokens below. Paste key(s) or remove exhausted accounts.'
        : 'Paste one or more Apify API tokens below (from console.apify.com > Settings > API & Integrations).'
    });
    return { ok: true, status: 'setup' };
  }

  const e164 = formatLookupPhoneQuery(rawQuery);
  if (!e164) {
    if (!suppressPopup) {
      latestPhoneLookupSession = null;
      await presentPhoneLookupPopup(targetTabId, {
        jobId,
        phone: String(rawQuery || '').trim() || 'Invalid',
        status: 'error',
        hasMoreInfo: false,
        meta: 'Invalid input',
        error: 'Enter a valid phone number after t (e.g. t 9876543210 or t +12025550100).'
      });
    }
    return { ok: false, status: 'invalid', error: 'Invalid phone number.' };
  }

  if (!forceLive) {
    const cached = await getPhoneLookupHistoryEntry(e164);
    if (cached) {
      abortActivePhoneLookup();
      const cachedSections = Array.isArray(cached.sections) && cached.sections.length > 0
        ? [...cached.sections]
        : (cached.text ? [cached.text] : []);
      const cachedSources = Array.isArray(cached.sources) ? [...cached.sources] : [];
      const cachedNextStageIndex = Number.isFinite(Number(cached.nextStageIndex))
        ? Number(cached.nextStageIndex)
        : LOOKUP_STAGE_LABELS.length;
      const isNoMatch = cached.status === 'no_match';
      const session = {
        jobId,
        e164,
        displayPhone: cached.displayPhone || formatDisplayPhoneNumber(e164),
        targetTabId,
        nextStageIndex: isNoMatch ? LOOKUP_STAGE_LABELS.length : cachedNextStageIndex,
        sections: cachedSections,
        sources: cachedSources,
        missReasons: Array.isArray(cached.missReasons) ? [...cached.missReasons] : [],
        tcHitFreeCap: Boolean(cached.tcHitFreeCap),
        waOutcome: null,
        rawResponses: (cached.rawResponses && typeof cached.rawResponses === 'object') ? { ...cached.rawResponses } : {},
        previousEntry: cached,
        isRevalidate: false,
        suppressPopup: false,
        stage2Ok: true
      };
      if (!suppressPopup) {
        latestPhoneLookupSession = session;
        const hasMoreInfo = !isNoMatch && session.nextStageIndex < LOOKUP_STAGE_LABELS.length;
        const nextSourceLabel = hasMoreInfo ? LOOKUP_STAGE_LABELS[session.nextStageIndex] : '';
        await presentPhoneLookupPopup(targetTabId, {
          jobId,
          e164,
          phone: session.displayPhone,
          status: isNoMatch ? 'error' : 'success',
          fetchMode: 'cache',
          cachedAt: Number(cached.updatedAt) || Number(cached.createdAt) || 0,
          createdAt: Number(cached.createdAt) || 0,
          revalidatedCount: Number(cached.revalidatedCount) || 0,
          hasMoreInfo,
          nextSourceLabel,
          meta: cached.lastMeta || (isNoMatch ? 'No match' : (cachedSources.join(' + ') || 'Cached')),
          text: isNoMatch ? '' : (cached.text || cachedSections.join('\n\n')),
          error: isNoMatch ? (cached.errorText || session.missReasons.filter(Boolean).join('\n') || 'No match found.') : ''
        });
      }
      return { ok: true, status: isNoMatch ? 'no_match' : 'success', cached: true, entry: cached };
    }
  }

  const previousEntry = await getPhoneLookupHistoryEntry(e164);
  const session = {
    jobId,
    e164,
    displayPhone: formatDisplayPhoneNumber(e164),
    targetTabId,
    nextStageIndex: 0,
    sections: [],
    sources: [],
    missReasons: [],
    tcHitFreeCap: false,
    waOutcome: null,
    rawResponses: {},
    previousEntry,
    isRevalidate: forceLive && Boolean(previousEntry),
    suppressPopup,
    stage2Ok: true
  };
  if (!suppressPopup) {
    latestPhoneLookupSession = session;
  }
  return await executePhoneLookupSession(session, targetTabId, false);
}

async function startPhoneLookupExtraInfo(requestedJobId, senderTabId) {
  const session = latestPhoneLookupSession;
  if (!session) return;
  if (requestedJobId && session.jobId !== requestedJobId) return;
  if (session.nextStageIndex >= LOOKUP_STAGE_LABELS.length) return;
  const targetTabId = senderTabId ?? session.targetTabId ?? null;
  session.targetTabId = targetTabId;
  session.isRevalidate = false;
  session.suppressPopup = false;
  await executePhoneLookupSession(session, targetTabId, true);
}

if (chrome.omnibox) {
  try {
    chrome.omnibox.setDefaultSuggestion({
      description: 'Caller Lookup via Apify (Number Lookup + NeuralVerge + WhatsApp + Telegram + Web)'
    });
  } catch {}
  chrome.omnibox.onInputEntered.addListener(async (text) => {
    const activeTab = await getActiveTab();
    startPhoneLookup(text, activeTab?.id ?? null);
  });
}

function resolvePasteUrl(input) {
  if (!input) return null;
  const str = input.trim();
  if (!str) return null;

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(str)) {
    return str;
  }
  if (/^localhost(:\d+)?(\/.*)?$/i.test(str)) {
    return `http://${str}`;
  }
  if (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(str)) {
    return `http://${str}`;
  }
  if (!/\s/.test(str) && /^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(:\d+)?(\/.*)?$/i.test(str)) {
    return `https://${str}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(str)}`;
}

async function showPillToast(tabId, message, durationMs = 1200) {
  if (!tabId) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || !/^https?:\/\//i.test(tab.url)) return;
    chrome.scripting.executeScript({
      target: { tabId },
      func: (text, duration) => {
        const existing = document.getElementById('toolkit-pill-toast');
        if (existing) existing.remove();
        const toast = document.createElement('div');
        toast.id = 'toolkit-pill-toast';
        toast.style.cssText = `
          position: fixed !important;
          top: 16px !important;
          left: 50% !important;
          transform: translateX(-50%) translateY(-6px) !important;
          background: rgba(18, 18, 22, 0.9) !important;
          backdrop-filter: blur(10px) !important;
          -webkit-backdrop-filter: blur(10px) !important;
          color: #e2e8f0 !important;
          border: 1px solid rgba(255, 255, 255, 0.1) !important;
          border-radius: 9999px !important;
          padding: 6px 14px !important;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
          font-size: 12px !important;
          font-weight: 500 !important;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4) !important;
          z-index: 2147483647 !important;
          display: flex !important;
          align-items: center !important;
          opacity: 0 !important;
          transition: all 0.18s ease-out !important;
          pointer-events: none !important;
        `;
        toast.textContent = text;
        (document.body || document.documentElement).appendChild(toast);
        requestAnimationFrame(() => {
          toast.style.opacity = '1';
          toast.style.transform = 'translateX(-50%) translateY(0)';
        });
        setTimeout(() => {
          toast.style.opacity = '0';
          toast.style.transform = 'translateX(-50%) translateY(-6px)';
          setTimeout(() => toast.remove(), 200);
        }, duration);
      },
      args: [message, durationMs]
    }).catch((err) => {
      console.warn('Unified Toolkit: showPillToast executeScript failed:', err);
    });
  } catch {}
}

function setupContextMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'copy_raw_link',
      title: 'Copy raw link address',
      contexts: ['link']
    }, () => {
      if (chrome.runtime.lastError) {}
    });
    chrome.contextMenus.create({
      id: 'scan_link_virustotal',
      title: 'Scan link with VirusTotal',
      contexts: ['link']
    }, () => {
      if (chrome.runtime.lastError) {}
    });
  });
}

chrome.runtime.onInstalled.addListener(setupContextMenu);
chrome.runtime.onStartup.addListener(setupContextMenu);

async function readClipboardViaOffscreen() {
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'CLIPBOARD_READ'
    });
    refreshOffscreenIdleTimer();
    if (res?.success && typeof res.text === 'string') {
      return res.text;
    }
  } catch {}
  return null;
}

async function readClipboardImageViaOffscreen() {
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'CLIPBOARD_READ_IMAGE'
    });
    refreshOffscreenIdleTimer();
    if (res?.success && res.hasImage && typeof res.dataUrl === 'string' && res.dataUrl.startsWith('data:image/')) {
      return {
        dataUrl: res.dataUrl,
        mimeType: typeof res.mimeType === 'string' && res.mimeType.startsWith('image/')
          ? res.mimeType
          : 'image/png'
      };
    }
  } catch {}
  return null;
}

function getImageExtension(mimeType) {
  const normalized = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const map = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'image/avif': 'avif',
    'image/tiff': 'tiff',
    'image/svg+xml': 'svg'
  };
  return map[normalized] || 'png';
}

function dataUrlToBlob(dataUrl, fallbackMimeType = 'image/png') {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:(image\/[^;,]+)/i);
  const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : fallbackMimeType;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function isAllowedGoogleSearchUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'google.com' || host.endsWith('.google.com');
  } catch {
    return false;
  }
}

function extractGoogleLensRedirectUrl(html) {
  if (typeof html !== 'string' || !html) return null;
  const metaMatch = html.match(/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i);
  if (metaMatch && metaMatch[1]) {
    const candidate = metaMatch[1].replace(/&amp;/gi, '&');
    if (isAllowedGoogleSearchUrl(candidate)) return candidate;
  }
  const urlMatch = html.match(/https:\/\/(?:www|lens)\.google\.com\/search\?[^"'<>\s]+/i);
  if (urlMatch && urlMatch[0]) {
    const candidate = urlMatch[0].replace(/&amp;/gi, '&');
    if (isAllowedGoogleSearchUrl(candidate)) return candidate;
  }
  return null;
}

const LENS_UPLOAD_DNR_RULE_ID = 91001;
let lensDnrRefCount = 0;

async function withLensOriginStripped(fn) {
  const dnr = chrome.declarativeNetRequest;
  const canUseDnr = Boolean(dnr && typeof dnr.updateSessionRules === 'function');
  if (canUseDnr) {
    lensDnrRefCount++;
    if (lensDnrRefCount === 1) {
      try {
        await dnr.updateSessionRules({
          removeRuleIds: [LENS_UPLOAD_DNR_RULE_ID],
          addRules: [{
            id: LENS_UPLOAD_DNR_RULE_ID,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [
                { header: 'origin', operation: 'remove' }
              ]
            },
            condition: {
              urlFilter: '|https://lens.google.com/v3/upload*',
              requestMethods: ['post'],
              resourceTypes: ['xmlhttprequest'],
              tabIds: [chrome.tabs?.TAB_ID_NONE ?? -1]
            }
          }]
        });
      } catch (err) {
        console.warn('Unified Toolkit: failed to register Lens DNR rule:', err);
      }
    }
  }

  try {
    return await fn();
  } finally {
    if (canUseDnr && lensDnrRefCount > 0) {
      lensDnrRefCount--;
      if (lensDnrRefCount === 0) {
        try {
          await dnr.updateSessionRules({ removeRuleIds: [LENS_UPLOAD_DNR_RULE_ID] });
        } catch {}
      }
    }
  }
}

async function readClipboardImageViaActiveTab(tab) {
  if (!tab?.id) return null;
  const rawUrl = tab.url || tab.pendingUrl || '';
  const isInjectable = /^https?:\/\//i.test(rawUrl) || rawUrl.startsWith(chrome.runtime.getURL(''));
  if (!isInjectable) return null;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        if (!navigator.clipboard?.read) return null;
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imageType = item.types.find((t) => typeof t === 'string' && t.startsWith('image/'));
            if (!imageType) continue;
            const blob = await item.getType(imageType);
            if (!blob || blob.size === 0) continue;
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
              reader.readAsDataURL(blob);
            });
            if (dataUrl.startsWith('data:image/')) {
              return { dataUrl, mimeType: blob.type || imageType };
            }
          }
        } catch {}
        return null;
      }
    });
    const res = results?.[0]?.result;
    if (res && typeof res.dataUrl === 'string' && res.dataUrl.startsWith('data:image/')) {
      return {
        dataUrl: res.dataUrl,
        mimeType: typeof res.mimeType === 'string' && res.mimeType.startsWith('image/')
          ? res.mimeType
          : 'image/png'
      };
    }
  } catch {}
  return null;
}

async function reverseGoogleImageSearchFromClipboard(tab) {
  let clipImg = await readClipboardImageViaOffscreen();
  if (!clipImg) {
    clipImg = await readClipboardImageViaActiveTab(tab);
  }
  if (!clipImg) return;

  let blob = null;
  try {
    blob = dataUrlToBlob(clipImg.dataUrl, clipImg.mimeType);
  } catch {
    return;
  }
  if (!blob || blob.size === 0) return;

  const uploadEndpoint = 'https://lens.google.com/v3/upload';
  const ext = getImageExtension(blob.type || clipImg.mimeType);
  const formData = new FormData();
  formData.append('encoded_image', blob, `image.${ext}`);

  let res;
  try {
    res = await withLensOriginStripped(() => fetch(uploadEndpoint, {
      method: 'POST',
      body: formData,
      redirect: 'follow',
      credentials: 'include'
    }));
  } catch (err) {
    console.warn('Reverse image search upload failed:', err);
    return;
  }

  let targetUrl = null;
  if (res.url && isAllowedGoogleSearchUrl(res.url)) {
    try {
      const parsed = new URL(res.url);
      if (parsed.pathname !== '/v3/upload') {
        targetUrl = res.url;
      }
    } catch {}
  }

  if (!targetUrl) {
    const contentType = res.headers?.get('content-type') || '';
    if (contentType.includes('text/html')) {
      try {
        const html = await res.text();
        targetUrl = extractGoogleLensRedirectUrl(html);
      } catch {}
    }
  }

  if (!targetUrl) {
    console.warn('Reverse image search did not yield a results URL:', res.status, res.url);
    return;
  }

  const createOpts = { url: targetUrl, active: true };
  if (tab && typeof tab.windowId === 'number') {
    createOpts.windowId = tab.windowId;
  }
  if (tab && typeof tab.index === 'number') {
    createOpts.index = tab.index + 1;
  }
  await chrome.tabs.create(createOpts);
}

const DEFAULT_SIGNUP_EMAIL_DOMAIN = '';
const SIGNUP_EMAIL_DOMAIN_STORAGE_KEY = 'signupEmailDomain';
const SIGNUP_COMBOS_STORAGE_KEY = 'signupCombos';
const ACTIVE_SIGNUP_FLOW_STORAGE_KEY = 'activeSignupFlow';
const SIGNUP_EMAIL_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const SIGNUP_EMAIL_LOCAL_LENGTH = 12;
const SIGNUP_PASSWORD_LENGTH = 15;
const SIGNUP_PASSWORD_MIN_DIGITS = 2;
const SIGNUP_PASSWORD_MIN_SPECIALS = 2;
const SIGNUP_PASSWORD_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SIGNUP_PASSWORD_LOWER = 'abcdefghijklmnopqrstuvwxyz';
const SIGNUP_PASSWORD_DIGITS = '0123456789';
const SIGNUP_PASSWORD_SPECIALS = '!@#$%';
const SIGNUP_EMAIL_CHARSET = SIGNUP_PASSWORD_LOWER + SIGNUP_PASSWORD_DIGITS;
const SIGNUP_WILDCARD_ESCAPE_CHARSETS = {
  d: SIGNUP_PASSWORD_DIGITS,
  D: SIGNUP_PASSWORD_LOWER + SIGNUP_PASSWORD_UPPER,
  w: SIGNUP_PASSWORD_LOWER + SIGNUP_PASSWORD_DIGITS + '_',
  W: '._-'
};
const SIGNUP_EMAIL_LOCAL_SPECIAL_OK = new Set("!#$%&'*+-/=?^_`{|}~.".split(''));
const SIGNUP_PASSWORD_ALL = SIGNUP_PASSWORD_UPPER + SIGNUP_PASSWORD_LOWER + SIGNUP_PASSWORD_DIGITS + SIGNUP_PASSWORD_SPECIALS;
const SIGNUP_MAIL_WATCH_TIMEOUT_MS = 25000;

let signupMailWatchToken = 0;
let signupCombosWriteQueue = Promise.resolve();
let signupTriggerInFlight = false;

function extractOriginFromUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    return new URL(s).origin;
  } catch {
    try {
      return new URL(`https://${s}`).origin;
    } catch {
      return '';
    }
  }
}

function normalizeSignupCombo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const email = typeof raw.email === 'string' ? raw.email.trim() : '';
  const password = typeof raw.password === 'string' ? raw.password : '';
  if (!email && !password) return null;
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const origin = (typeof raw.origin === 'string' && raw.origin.trim())
    ? raw.origin.trim()
    : extractOriginFromUrl(url);
  const createdAt = (typeof raw.createdAt === 'string' && raw.createdAt.trim())
    ? raw.createdAt.trim()
    : new Date().toISOString();
  const updatedAt = (typeof raw.updatedAt === 'string' && raw.updatedAt.trim())
    ? raw.updatedAt.trim()
    : createdAt;
  const id = (typeof raw.id === 'string' && raw.id.trim())
    ? raw.id.trim()
    : (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `combo_${Date.now()}_${cryptoRandomInt(1e9)}`);
  return { id, email, password, origin, url, createdAt, updatedAt };
}

function normalizeActiveSignupFlow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const comboId = typeof raw.comboId === 'string' ? raw.comboId.trim() : '';
  const origin = typeof raw.origin === 'string' ? raw.origin.trim() : '';
  if (!comboId || !origin) return null;
  return {
    comboId,
    origin,
    emailFilled: Boolean(raw.emailFilled),
    passwordFilled: Boolean(raw.passwordFilled),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
      ? raw.updatedAt.trim()
      : new Date().toISOString()
  };
}

async function getActiveSignupFlow() {
  try {
    const stored = await chrome.storage.local.get({ [ACTIVE_SIGNUP_FLOW_STORAGE_KEY]: null });
    return normalizeActiveSignupFlow(stored?.[ACTIVE_SIGNUP_FLOW_STORAGE_KEY]);
  } catch {
    return null;
  }
}

async function setActiveSignupFlow(flow) {
  const clean = normalizeActiveSignupFlow(flow);
  if (!clean) {
    await chrome.storage.local.remove(ACTIVE_SIGNUP_FLOW_STORAGE_KEY);
    return null;
  }
  await chrome.storage.local.set({ [ACTIVE_SIGNUP_FLOW_STORAGE_KEY]: clean });
  return clean;
}

async function clearActiveSignupFlow() {
  await chrome.storage.local.remove(ACTIVE_SIGNUP_FLOW_STORAGE_KEY);
}

async function listSignupCombos() {
  const stored = await chrome.storage.local.get({ [SIGNUP_COMBOS_STORAGE_KEY]: [] });
  const rawList = Array.isArray(stored?.[SIGNUP_COMBOS_STORAGE_KEY]) ? stored[SIGNUP_COMBOS_STORAGE_KEY] : [];
  const normalized = [];
  for (const item of rawList) {
    const clean = normalizeSignupCombo(item);
    if (clean) normalized.push(clean);
  }
  return normalized;
}

function mutateSignupCombos(mutator) {
  const nextOp = signupCombosWriteQueue.then(async () => {
    const current = await listSignupCombos();
    const { combos, result } = await mutator(current);
    await chrome.storage.local.set({ [SIGNUP_COMBOS_STORAGE_KEY]: combos });
    return result;
  });
  signupCombosWriteQueue = nextOp.catch(() => {});
  return nextOp;
}

async function saveSignupCombo({ email, password, url, origin }) {
  const nowIso = new Date().toISOString();
  const cleanUrl = String(url || '').trim();
  const cleanOrigin = String(origin || '').trim() || extractOriginFromUrl(cleanUrl);
  const entry = normalizeSignupCombo({
    id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `combo_${Date.now()}_${cryptoRandomInt(1e9)}`,
    email,
    password,
    url: cleanUrl,
    origin: cleanOrigin,
    createdAt: nowIso,
    updatedAt: nowIso
  });
  if (!entry) {
    throw new Error('Invalid signup combo.');
  }
  return mutateSignupCombos((combos) => {
    const next = [entry, ...combos];
    return { combos: next, result: entry };
  });
}

async function updateSignupCombo({ id, email, password, url }) {
  const targetId = String(id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'Missing combo ID.' };
  }
  const cleanEmail = String(email || '').trim();
  const cleanPassword = String(password || '');
  if (!cleanEmail || !cleanPassword) {
    return { ok: false, error: 'Email and password are required.' };
  }
  const cleanUrl = String(url || '').trim();
  return mutateSignupCombos((combos) => {
    const idx = combos.findIndex((c) => c.id === targetId);
    if (idx === -1) {
      return { combos, result: { ok: false, error: 'Combo not found.' } };
    }
    const existing = combos[idx];
    const nextUrl = cleanUrl || existing.url;
    const nextOrigin = extractOriginFromUrl(nextUrl) || existing.origin;
    const updated = {
      ...existing,
      email: cleanEmail,
      password: cleanPassword,
      url: nextUrl,
      origin: nextOrigin,
      updatedAt: new Date().toISOString()
    };
    const next = combos.slice();
    next[idx] = updated;
    return { combos: next, result: { ok: true, combo: updated, combos: next } };
  });
}

async function deleteSignupCombo(id) {
  const targetId = String(id || '').trim();
  if (!targetId) {
    return { ok: false, error: 'Missing combo ID.' };
  }
  const res = await mutateSignupCombos((combos) => {
    const next = combos.filter((c) => c.id !== targetId);
    if (next.length === combos.length) {
      return { combos, result: { ok: false, error: 'Combo not found.' } };
    }
    return { combos: next, result: { ok: true, combos: next } };
  });
  if (res.ok) {
    const active = await getActiveSignupFlow();
    if (active && active.comboId === targetId) {
      await clearActiveSignupFlow();
    }
  }
  return res;
}

function isValidSignupLocalLiteralChar(ch) {
  if (!ch || /\s/.test(ch) || ch === '@') return false;
  return /[a-zA-Z0-9]/.test(ch) || SIGNUP_EMAIL_LOCAL_SPECIAL_OK.has(ch);
}

function dedupeCharset(chars) {
  return [...new Set(chars)].join('');
}

function parseSignupCharClass(str, startIdx) {
  let i = startIdx + 1;
  if (i >= str.length) return { error: 'Unclosed character class.' };
  const negated = str[i] === '^';
  if (negated) i++;

  const collected = [];
  const readClassUnit = () => {
    if (i >= str.length) return { error: 'Unclosed character class.' };
    if (str[i] === '\\') {
      i++;
      if (i >= str.length) return { error: 'Trailing backslash in character class.' };
      const esc = str[i++];
      if (SIGNUP_WILDCARD_ESCAPE_CHARSETS[esc]) {
        return { chars: SIGNUP_WILDCARD_ESCAPE_CHARSETS[esc], isRangeEndpoint: false };
      }
      return { chars: esc, isRangeEndpoint: true };
    }
    const ch = str[i++];
    return { chars: ch, isRangeEndpoint: true };
  };

  while (i < str.length && str[i] !== ']') {
    const unit = readClassUnit();
    if (unit.error) return unit;

    if (unit.isRangeEndpoint && i + 1 < str.length && str[i] === '-' && str[i + 1] !== ']') {
      i++; // consume '-'
      const endUnit = readClassUnit();
      if (endUnit.error) return endUnit;
      if (!endUnit.isRangeEndpoint) {
        return { error: 'Invalid character range.' };
      }
      const startCode = unit.chars.charCodeAt(0);
      const endCode = endUnit.chars.charCodeAt(0);
      if (endCode < startCode) {
        return { error: 'Character range out of order.' };
      }
      for (let code = startCode; code <= endCode; code++) {
        const ch = String.fromCharCode(code);
        if (isValidSignupLocalLiteralChar(ch)) collected.push(ch);
      }
    } else {
      for (const ch of unit.chars) {
        if (isValidSignupLocalLiteralChar(ch)) collected.push(ch);
      }
    }
  }

  if (i >= str.length || str[i] !== ']') {
    return { error: 'Unclosed character class.' };
  }
  i++; // consume ']'

  let charset = '';
  if (negated) {
    const excluded = new Set(collected);
    charset = [...SIGNUP_EMAIL_CHARSET].filter((c) => !excluded.has(c)).join('');
  } else {
    charset = dedupeCharset(collected);
  }
  if (!charset) {
    return { error: 'Character class matches no valid email characters.' };
  }

  return { token: { kind: 'charset', charset }, nextIdx: i };
}

function parseSignupQuantifier(str, startIdx, allowSimpleQuantifiers) {
  if (startIdx >= str.length) return null;
  const ch = str[startIdx];
  if (allowSimpleQuantifiers && (ch === '*' || ch === '+')) {
    return { min: SIGNUP_EMAIL_LOCAL_LENGTH, max: SIGNUP_EMAIL_LOCAL_LENGTH, nextIdx: startIdx + 1 };
  }
  if (allowSimpleQuantifiers && ch === '?') {
    return { min: 0, max: 1, nextIdx: startIdx + 1 };
  }
  if (ch === '{') {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(str.slice(startIdx));
    if (!match) return { error: 'Invalid quantifier syntax.' };
    const min = Number(match[1]);
    if (!Number.isInteger(min) || min < 0) return { error: 'Invalid quantifier value.' };
    let max = min;
    if (match[2] !== undefined) {
      if (match[2] === '') {
        max = min + SIGNUP_EMAIL_LOCAL_LENGTH;
      } else {
        max = Number(match[2]);
        if (!Number.isInteger(max) || max < min) return { error: 'Invalid quantifier range.' };
      }
    }
    return { min, max, nextIdx: startIdx + match[0].length };
  }
  return null;
}

function parseSignupLocalSequence(str, startIdx, stopAtParen, depth = 0) {
  if (depth > 8) return { error: 'Pattern nesting too deep.' };
  const tokens = [];
  let hasWildcard = false;
  let i = startIdx;

  while (i < str.length) {
    const ch = str[i];
    if (stopAtParen && (ch === '|' || ch === ')')) {
      break;
    }

    let token = null;
    let isRegexAtom = false;

    if (ch === '\\') {
      if (i + 1 >= str.length) return { error: 'Trailing backslash in pattern.' };
      const esc = str[i + 1];
      i += 2;
      if (SIGNUP_WILDCARD_ESCAPE_CHARSETS[esc]) {
        token = { kind: 'charset', charset: SIGNUP_WILDCARD_ESCAPE_CHARSETS[esc] };
        isRegexAtom = true;
        hasWildcard = true;
      } else if (isValidSignupLocalLiteralChar(esc)) {
        token = { kind: 'literal', value: esc };
      } else {
        return { error: `Invalid escaped character: \\${esc}` };
      }
    } else if (ch === '[') {
      const cls = parseSignupCharClass(str, i);
      if (cls.error) return cls;
      token = cls.token;
      i = cls.nextIdx;
      isRegexAtom = true;
      hasWildcard = true;
    } else if (ch === '(') {
      i++;
      if (str.slice(i, i + 2) === '?:') i += 2;
      const branches = [];
      while (true) {
        const branch = parseSignupLocalSequence(str, i, true, depth + 1);
        if (branch.error) return branch;
        branches.push(branch.tokens);
        i = branch.nextIdx;
        if (i >= str.length) return { error: 'Unclosed group in pattern.' };
        if (str[i] === '|') {
          i++;
          continue;
        }
        if (str[i] === ')') {
          i++;
          break;
        }
      }
      token = { kind: 'group', branches };
      isRegexAtom = true;
      hasWildcard = true;
    } else if (ch === ')') {
      return { error: 'Unmatched closing parenthesis.' };
    } else if (ch === '}') {
      return { error: 'Unmatched closing brace.' };
    } else if (ch === '{') {
      return { error: 'Quantifier has no preceding character.' };
    } else if (ch === '*') {
      token = { kind: 'charset', charset: SIGNUP_EMAIL_CHARSET, min: SIGNUP_EMAIL_LOCAL_LENGTH, max: SIGNUP_EMAIL_LOCAL_LENGTH };
      i++;
      hasWildcard = true;
      tokens.push(token);
      continue;
    } else if (ch === '.' && i + 1 < str.length && '*+?{'.includes(str[i + 1])) {
      token = { kind: 'charset', charset: SIGNUP_EMAIL_CHARSET };
      i++;
      isRegexAtom = true;
      hasWildcard = true;
    } else if (isValidSignupLocalLiteralChar(ch)) {
      token = { kind: 'literal', value: ch };
      i++;
    } else {
      return { error: `Invalid character in email local part: ${ch}` };
    }

    const quant = parseSignupQuantifier(str, i, isRegexAtom);
    if (quant && quant.error) return quant;
    if (quant) {
      token.min = quant.min;
      token.max = quant.max;
      i = quant.nextIdx;
      hasWildcard = true;
    } else {
      token.min = 1;
      token.max = 1;
    }

    tokens.push(token);
  }

  return { tokens, nextIdx: i, hasWildcard };
}

function expandSignupLocalTokens(tokens) {
  let out = '';
  for (const token of tokens) {
    const min = token.min ?? 1;
    const max = token.max ?? 1;
    const count = max > min ? (min + cryptoRandomInt(max - min + 1)) : min;
    for (let n = 0; n < count; n++) {
      if (token.kind === 'literal') {
        out += token.value;
      } else if (token.kind === 'charset') {
        out += cryptoPickChar(token.charset);
      } else if (token.kind === 'group') {
        const branch = token.branches[cryptoRandomInt(token.branches.length)];
        out += expandSignupLocalTokens(branch);
      }
    }
  }
  return out;
}

function parseSignupEmailDomainInput(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: true, mode: 'empty', value: '' };
  }

  // Bare domain (with optional leading @, e.g. work.example.com or @work.example.com)
  const atIdx = trimmed.lastIndexOf('@');
  if (atIdx === -1 || /^@+[^@]+$/.test(trimmed)) {
    const domain = trimmed.replace(/^@+/, '').replace(/\.+$/, '').toLowerCase();
    if (!domain || !SIGNUP_EMAIL_DOMAIN_RE.test(domain)) {
      return { valid: false, error: 'Enter a valid domain, email, or regex pattern (e.g. example.com, user@example.com, or user+\\d{4}@example.com).' };
    }
    return { valid: true, mode: 'domain', value: domain, domain, hasWildcard: false };
  }

  // Full email or wildcard pattern (local@domain)
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1).replace(/\.+$/, '').toLowerCase();
  if (!local || !domain || !SIGNUP_EMAIL_DOMAIN_RE.test(domain)) {
    return { valid: false, error: 'Enter a valid domain, email, or regex pattern (e.g. example.com, user@example.com, or user+\\d{4}@example.com).' };
  }

  const parsedLocal = parseSignupLocalSequence(local, 0, false, 0);
  if (parsedLocal.error) {
    return { valid: false, error: parsedLocal.error };
  }

  return {
    valid: true,
    mode: parsedLocal.hasWildcard ? 'pattern' : 'email',
    value: `${local}@${domain}`,
    local,
    domain,
    hasWildcard: parsedLocal.hasWildcard,
    tokens: parsedLocal.tokens
  };
}

function normalizeSignupEmailDomain(raw) {
  const parsed = parseSignupEmailDomainInput(raw);
  return parsed.valid ? parsed.value : DEFAULT_SIGNUP_EMAIL_DOMAIN;
}

async function getSignupEmailDomain() {
  try {
    const stored = await chrome.storage.local.get({ [SIGNUP_EMAIL_DOMAIN_STORAGE_KEY]: DEFAULT_SIGNUP_EMAIL_DOMAIN });
    return normalizeSignupEmailDomain(stored?.[SIGNUP_EMAIL_DOMAIN_STORAGE_KEY]);
  } catch {
    return DEFAULT_SIGNUP_EMAIL_DOMAIN;
  }
}

function cryptoRandomInt(max) {
  if (!Number.isInteger(max) || max <= 0) {
    throw new RangeError('max must be a positive integer');
  }
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let value;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % max;
}

function cryptoPickChar(charset) {
  return charset[cryptoRandomInt(charset.length)];
}

function generateRandomSignupEmail(domain = DEFAULT_SIGNUP_EMAIL_DOMAIN) {
  const parsed = parseSignupEmailDomainInput(domain);
  if (!parsed.valid || parsed.mode === 'empty') {
    return '';
  }
  if (parsed.mode === 'email') {
    return `${parsed.local}@${parsed.domain}`;
  }
  if (parsed.mode === 'pattern') {
    let expanded = expandSignupLocalTokens(parsed.tokens);
    if (!expanded) {
      for (let i = 0; i < SIGNUP_EMAIL_LOCAL_LENGTH; i++) {
        expanded += cryptoPickChar(SIGNUP_EMAIL_CHARSET);
      }
    }
    return `${expanded}@${parsed.domain}`;
  }
  let local = '';
  for (let i = 0; i < SIGNUP_EMAIL_LOCAL_LENGTH; i++) {
    local += cryptoPickChar(SIGNUP_EMAIL_CHARSET);
  }
  return `${local}@${parsed.domain}`;
}

function generateSignupPassword() {
  const chars = [];
  for (let i = 0; i < SIGNUP_PASSWORD_MIN_DIGITS; i++) {
    chars.push(cryptoPickChar(SIGNUP_PASSWORD_DIGITS));
  }
  for (let i = 0; i < SIGNUP_PASSWORD_MIN_SPECIALS; i++) {
    chars.push(cryptoPickChar(SIGNUP_PASSWORD_SPECIALS));
  }
  chars.push(cryptoPickChar(SIGNUP_PASSWORD_UPPER));
  chars.push(cryptoPickChar(SIGNUP_PASSWORD_LOWER));

  while (chars.length < SIGNUP_PASSWORD_LENGTH) {
    chars.push(cryptoPickChar(SIGNUP_PASSWORD_ALL));
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = cryptoRandomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

function decodeBasicHtmlEntities(raw) {
  return String(raw || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function stripHtmlToText(html) {
  if (typeof html !== 'string' || !html) return '';
  const withoutBlocks = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeBasicHtmlEntities(withoutBlocks);
}

function extractVerificationOtp(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const parts = [
    msg.subject,
    msg.text,
    msg.extracted_text,
    stripHtmlToText(msg.html)
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);
  const combined = parts.join('\n');
  if (!combined) return null;

  const isDisallowedOtp = (candidate, hasStrongLabel) => {
    if (!candidate) return true;
    const upper = candidate.toUpperCase();
    if (!/\d/.test(upper)) return true;
    if (!hasStrongLabel && /^(199\d|20[0-3]\d)$/.test(upper)) return true;
    if (/^(0000|00000|000000)$/.test(upper)) return true;
    return false;
  };

  const strongPatterns = [
    /(?:verification|security|one[- ]?time|login|sign[- ]?in|auth(?:entication)?|confirmation|access|pass)\s*(?:code|otp|pin|passcode)(?:\s+is\b\s*[:#-]?\s*|\s*[:#-]\s*|\s+)([0-9]{4,8}|(?=[A-Z0-9]*[0-9])[A-Z0-9]{6,8})\b/i,
    /\b(?:otp|pin|passcode)(?:\s+is\b\s*[:#-]?\s*|\s*[:#-]\s*)([0-9]{4,8}|(?=[A-Z0-9]*[0-9])[A-Z0-9]{6,8})\b/i,
    /\b([0-9]{4,8})\s+is\s+your\s+(?:verification|security|one[- ]?time|login|sign[- ]?in|confirmation|auth(?:entication)?)?\s*(?:code|otp|pin|passcode)\b/i
  ];
  for (const re of strongPatterns) {
    const m = combined.match(re);
    if (m && m[1] && !isDisallowedOtp(m[1], true)) {
      return m[1].trim();
    }
  }

  const contextPatterns = [
    /\b(?:use|enter)\s+(?:the\s+)?(?:code\s+)?([0-9]{4,8})\s+to\s+(?:verify|confirm|sign\s*in|log\s*in|activate|continue)/i,
    /(?:^|[\s:])(?<!#)\bcode(?:\s+is\b\s*[:#-]?\s*|\s*:\s*)([0-9]{4,8}|(?=[A-Z0-9]*[0-9])[A-Z0-9]{6,8})\b/i
  ];
  for (const re of contextPatterns) {
    const m = combined.match(re);
    if (m && m[1] && !isDisallowedOtp(m[1], false)) {
      return m[1].trim();
    }
  }

  const standaloneLines = combined.match(/^\s*([0-9]{6})\s*$/gm);
  if (standaloneLines && standaloneLines.length > 0) {
    const candidate = standaloneLines[0].trim();
    if (!isDisallowedOtp(candidate, false)) {
      return candidate;
    }
  }

  return null;
}

function scoreVerificationUrl(rawUrl, anchorText = '') {
  if (typeof rawUrl !== 'string' || !rawUrl) return -1;
  const decoded = decodeBasicHtmlEntities(rawUrl.trim()).replace(/[),.!?]+$/, '');
  let parsed;
  try {
    parsed = new URL(decoded);
  } catch {
    return -1;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return -1;

  const lowerUrl = decoded.toLowerCase();
  const lowerPath = (parsed.pathname + parsed.search).toLowerCase();
  const lowerAnchor = String(anchorText || '').toLowerCase();

  if (/\.(?:png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|eot|pdf)(?:$|\?)/i.test(lowerPath)) {
    return -1;
  }
  if (/(?:unsubscribe|opt[-_]?out|privacy|terms|policy|cookie|legal|support|help|faq|feedback|status|twitter\.com|x\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|discord\.gg|apple\.com\/app|play\.google\.com)/i.test(lowerUrl)) {
    return -1;
  }
  if (parsed.pathname === '/' && !parsed.search) {
    return -1;
  }

  let score = 0;
  if (parsed.protocol === 'https:') score += 1;

  const strongUrlRe = /(?:verify|verification|confirm|activate|activation|validate|magic[-_]?link|magic|one[-_]?time|auth(?:enticate)?|complete[-_]?(?:signup|registration)|email[-_]?confirm)/i;
  const paramRe = /[?&](?:token|code|key|sig|signature|nonce|otp|verify|confirm|secret|t|c)=/i;
  const actionUrlRe = /(?:sign[-_]?in|log[-_]?in|signup|register|accept|invite|welcome|click|track|redirect|links?)/i;
  const strongAnchorRe = /(?:verify|confirm|activate|validate|complete\s+(?:your\s+)?(?:sign\s*up|account|registration)|click\s+here\s+to\s+(?:verify|confirm)|sign\s*in|log\s*in|magic\s+link|get\s+started|accept\s+invite)/i;

  if (strongUrlRe.test(lowerPath)) score += 6;
  if (paramRe.test(parsed.search)) score += 4;
  if (actionUrlRe.test(lowerPath)) score += 1;
  if (strongAnchorRe.test(lowerAnchor)) score += 6;

  if (score <= 1) return -1;
  return score;
}

function extractVerificationLink(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const candidates = [];
  const seen = new Set();

  const pushCandidate = (url, anchorText = '') => {
    const clean = decodeBasicHtmlEntities(String(url || '').trim()).replace(/[),.!?]+$/, '');
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    const score = scoreVerificationUrl(clean, anchorText);
    if (score > 0) {
      candidates.push({ url: clean, score });
    }
  };

  if (typeof msg.html === 'string' && msg.html) {
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(msg.html)) !== null) {
      const href = m[1] || m[2] || m[3] || '';
      const text = stripHtmlToText(m[4] || '').replace(/\s+/g, ' ').trim();
      pushCandidate(href, text);
    }
  }

  const plainSources = [msg.text, msg.extracted_text].filter((s) => typeof s === 'string' && s);
  for (const src of plainSources) {
    const urlRe = /https?:\/\/[^\s"'<>]+/gi;
    let m;
    while ((m = urlRe.exec(src)) !== null) {
      pushCandidate(m[0], '');
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
}

async function autofillSignupCredentialsInTab(tabId, email, password) {
  const fillFunc = (fillEmail, fillPassword) => {
    const isVisible = (el) => {
      if (!el || el.disabled || el.readOnly) return false;
      const type = String(el.type || 'text').toLowerCase();
      if (['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'image', 'search', 'color', 'date', 'range', 'time', 'datetime-local', 'month', 'week'].includes(type)) {
        return false;
      }
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const collectVisibleInputs = (root) => {
      const found = [];
      const stack = [root];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node.querySelectorAll !== 'function') continue;
        const localInputs = node.querySelectorAll('input');
        for (const el of localInputs) {
          if (isVisible(el)) found.push(el);
        }
        const allEls = node.querySelectorAll('*');
        for (const el of allEls) {
          if (el.shadowRoot) stack.push(el.shadowRoot);
        }
      }
      return found;
    };

    const getDeepActiveElement = () => {
      let active = document.activeElement;
      while (active && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      return active;
    };

    const dispatchInputEvt = (el, type, val) => {
      try {
        el.dispatchEvent(new InputEvent(type, {
          bubbles: true,
          cancelable: type === 'beforeinput',
          composed: true,
          inputType: 'insertText',
          data: val
        }));
      } catch {
        el.dispatchEvent(new Event(type, { bubbles: true, cancelable: type === 'beforeinput', composed: true }));
      }
    };

    const setValueForPasswordManagers = (el, val) => {
      const text = String(val ?? '');
      try {
        el.focus({ preventScroll: true });
      } catch {
        try { el.focus(); } catch {}
      }
      el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
      el.dispatchEvent(new FocusEvent('focus', { bubbles: false, composed: true }));

      let usedExecCommand = false;
      try {
        if (typeof el.select === 'function') el.select();
        usedExecCommand = document.execCommand('insertText', false, text);
      } catch {
        usedExecCommand = false;
      }

      if (!usedExecCommand || el.value !== text) {
        const tracker = el._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') {
          try { tracker.setValue(el.value === text ? '' : el.value); } catch {}
        }
        dispatchInputEvt(el, 'beforeinput', text);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) {
          setter.call(el, text);
        } else {
          el.value = text;
        }
        dispatchInputEvt(el, 'input', text);
      }

      const lastChar = text.length > 0 ? text[text.length - 1] : '';
      if (lastChar) {
        try {
          el.dispatchEvent(new KeyboardEvent('keydown', { key: lastChar, bubbles: true, composed: true }));
          el.dispatchEvent(new KeyboardEvent('keyup', { key: lastChar, bubbles: true, composed: true }));
        } catch {}
      }

      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      try { el.blur(); } catch {}
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    };

    const inputs = collectVisibleInputs(document);
    const allPasswordInputs = inputs.filter((el) => String(el.type || '').toLowerCase() === 'password');
    const activeEl = getDeepActiveElement();

    // Group password inputs by owning <form> so we don't clobber a separate login form on the same page
    let targetForm = null;
    let passwordInputs = allPasswordInputs;
    const formsWithPw = [];
    for (const pw of allPasswordInputs) {
      if (pw.form && !formsWithPw.includes(pw.form)) {
        formsWithPw.push(pw.form);
      }
    }
    if (formsWithPw.length === 1) {
      targetForm = formsWithPw[0];
      passwordInputs = allPasswordInputs.filter((pw) => pw.form === targetForm);
    } else if (formsWithPw.length > 1) {
      const activeForm = activeEl && activeEl.form && formsWithPw.includes(activeEl.form)
        ? activeEl.form
        : null;
      const signupForm = formsWithPw.find((form) => {
        const fPws = allPasswordInputs.filter((pw) => pw.form === form);
        return fPws.length >= 2 || fPws.some((pw) => String(pw.getAttribute('autocomplete') || '').toLowerCase().includes('new-password'));
      });
      targetForm = activeForm || signupForm || formsWithPw[0];
      passwordInputs = allPasswordInputs.filter((pw) => pw.form === targetForm);
    }

    const getHints = (el) => [
      el.name,
      el.id,
      el.placeholder,
      el.getAttribute('aria-label'),
      el.getAttribute('autocomplete')
    ].filter(Boolean).join(' ').toLowerCase();

    const emailExcludeRe = /\b(?:search|query|coupon|promo|discount|phone|tel|mobile|otp|pin|code|card|zip|postal|city|country)\b/i;
    const emailMatchRe = /e[-_]?mail|user[-_]?name|\buser\b|\blogin\b/i;

    const isEmailCandidate = (el) => {
      const type = String(el.type || 'text').toLowerCase();
      if (type === 'password') return false;
      if (type === 'email') return true;
      const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('email') || ac.includes('username')) return true;
      const hints = getHints(el);
      if (emailExcludeRe.test(hints)) return false;
      return emailMatchRe.test(hints);
    };

    const allEmailCandidates = inputs.filter(isEmailCandidate);
    const scopedEmailCandidates = targetForm
      ? allEmailCandidates.filter((el) => el.form === targetForm)
      : [];
    const emailCandidates = scopedEmailCandidates.length > 0 ? scopedEmailCandidates : allEmailCandidates;

    let filledEmail = false;
    let filledPasswordCount = 0;
    let focusTarget = null;

    if (emailCandidates.length > 0) {
      const preferred = emailCandidates.find((el) => String(el.type || '').toLowerCase() === 'email')
        || emailCandidates.find((el) => String(el.getAttribute('autocomplete') || '').toLowerCase().includes('email'))
        || emailCandidates[0];
      setValueForPasswordManagers(preferred, fillEmail);
      filledEmail = true;
      focusTarget = preferred;
    }

    for (const pwEl of passwordInputs) {
      setValueForPasswordManagers(pwEl, fillPassword);
      filledPasswordCount++;
      focusTarget = pwEl;
    }

    if (focusTarget) {
      try {
        focusTarget.focus({ preventScroll: true });
      } catch {
        try { focusTarget.focus(); } catch {}
      }
    }

    return { filledEmail, filledPasswordCount };
  };

  try {
    const topRes = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: fillFunc,
      args: [email, password]
    });
    const top = topRes?.[0]?.result;
    if (top && (top.filledEmail || top.filledPasswordCount > 0)) {
      return top;
    }
  } catch {
    return { filledEmail: false, filledPasswordCount: 0 };
  }

  try {
    const frameRes = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: fillFunc,
      args: [email, password]
    });
    let filledEmail = false;
    let filledPasswordCount = 0;
    for (const entry of frameRes || []) {
      if (entry?.result?.filledEmail) filledEmail = true;
      filledPasswordCount += entry?.result?.filledPasswordCount || 0;
    }
    return { filledEmail, filledPasswordCount };
  } catch {
    return { filledEmail: false, filledPasswordCount: 0 };
  }
}

async function autofillOtpInTab(tabId, otp) {
  const fillOtpFunc = (code) => {
    const isVisible = (el) => {
      if (!el || el.disabled || el.readOnly) return false;
      const type = String(el.type || 'text').toLowerCase();
      if (!['text', 'tel', 'number', 'password', ''].includes(type)) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const setNativeValue = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) {
        setter.call(el, val);
      } else {
        el.value = val;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const inputs = Array.from(document.querySelectorAll('input')).filter(isVisible);

    // Split single-character OTP boxes (e.g. 4/6/8 inputs with maxlength="1")
    const singleCharInputs = inputs.filter((el) => {
      if (el.maxLength !== 1) return false;
      const type = String(el.type || 'text').toLowerCase();
      return type !== 'password' || /otp|code|pin|verif/i.test(`${el.name} ${el.id} ${el.getAttribute('aria-label') || ''}`);
    });
    if (singleCharInputs.length === code.length) {
      for (let i = 0; i < code.length; i++) {
        setNativeValue(singleCharInputs[i], code[i]);
      }
      return true;
    }

    const getHints = (el) => [
      el.name,
      el.id,
      el.placeholder,
      el.getAttribute('aria-label'),
      el.getAttribute('autocomplete'),
      el.getAttribute('inputmode')
    ].filter(Boolean).join(' ').toLowerCase();

    const otpRe = /one[-_ ]?time|\botp\b|verif|auth[-_ ]?code|passcode|security[-_ ]?code|confirm[-_ ]?code|\btoken\b|\bpin\b|\bcode\b/i;
    const otpExcludeRe = /zip|postal|coupon|promo|discount|referral|country|phone|tel|search|email|user|pass(?!code)/i;

    const match = inputs.find((el) => String(el.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code')
      || inputs.find((el) => {
        const hints = getHints(el);
        return otpRe.test(hints) && !otpExcludeRe.test(hints);
      })
      || inputs.find((el) => String(el.getAttribute('inputmode') || '').toLowerCase() === 'numeric' && !el.value && !otpExcludeRe.test(getHints(el)));

    if (match) {
      setNativeValue(match, code);
      return true;
    }

    const active = document.activeElement;
    if (active && active.tagName === 'INPUT' && isVisible(active) && !active.value && !otpExcludeRe.test(getHints(active))) {
      setNativeValue(active, code);
      return true;
    }

    return false;
  };

  try {
    const topRes = await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: fillOtpFunc,
      args: [otp]
    });
    if (topRes?.[0]?.result) return true;
  } catch {
    return false;
  }

  try {
    const frameRes = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: fillOtpFunc,
      args: [otp]
    });
    return (frameRes || []).some((entry) => Boolean(entry?.result));
  } catch {
    return false;
  }
}

async function watchMailForVerification(tab, generatedEmail, watchToken) {
  if (!tab?.id) return;
  const deadline = Date.now() + SIGNUP_MAIL_WATCH_TIMEOUT_MS;
  const listFilters = {
    includeSpam: true,
    includeTrash: false,
    includeBlocked: true,
    includeUnauthenticated: true
  };

  let inboxes = [];
  try {
    const inboxRes = await agentMailListInboxes();
    if (!inboxRes?.ok || !Array.isArray(inboxRes.inboxes) || inboxRes.inboxes.length === 0) {
      return;
    }
    inboxes = inboxRes.inboxes;
  } catch {
    return;
  }

  if (watchToken !== signupMailWatchToken) return;

  const getInboxKey = (inbox) => `${inbox.keyId || ''}::${inbox.inbox_id || inbox.email || ''}`;
  const baselineByInbox = new Map();
  const seenNewIdsByInbox = new Map();

  await Promise.allSettled(inboxes.map(async (inbox) => {
    const inboxId = inbox.inbox_id || inbox.email || '';
    if (!inboxId) return;
    const key = getInboxKey(inbox);
    const idSet = new Set();
    try {
      const msgRes = await agentMailListMessages(inboxId, listFilters, inbox.keyId || '');
      if (msgRes?.ok && Array.isArray(msgRes.messages)) {
        for (const m of msgRes.messages) {
          if (m?.message_id) idSet.add(m.message_id);
        }
      }
    } catch {}
    baselineByInbox.set(key, idSet);
    seenNewIdsByInbox.set(key, new Set());
  }));

  let pendingOtp = null;
  const lowerEmail = String(generatedEmail || '').toLowerCase();

  while (watchToken === signupMailWatchToken && Date.now() < deadline) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(AGENT_MAIL_DELETE_POLL_INTERVAL_MS, remainingMs)));
    if (watchToken !== signupMailWatchToken) return;

    if (pendingOtp) {
      const filled = await autofillOtpInTab(tab.id, pendingOtp);
      if (filled) {
        showPillToast(tab.id, 'OTP filled', 1500);
        return;
      }
    }

    const pollResults = await Promise.allSettled(inboxes.map(async (inbox) => {
      const inboxId = inbox.inbox_id || inbox.email || '';
      if (!inboxId) return [];
      const key = getInboxKey(inbox);
      const baseline = baselineByInbox.get(key) || new Set();
      const alreadyChecked = seenNewIdsByInbox.get(key) || new Set();
      const msgRes = await agentMailListMessages(inboxId, listFilters, inbox.keyId || '');
      if (!msgRes?.ok || !Array.isArray(msgRes.messages)) return [];

      const fresh = [];
      for (const m of msgRes.messages) {
        const msgId = m?.message_id;
        if (!msgId || baseline.has(msgId) || alreadyChecked.has(msgId)) continue;
        alreadyChecked.add(msgId);
        fresh.push({ inbox, msg: m });
      }
      return fresh;
    }));

    if (watchToken !== signupMailWatchToken) return;

    const freshCandidates = [];
    for (const result of pollResults) {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) {
        freshCandidates.push(...result.value);
      }
    }

    freshCandidates.sort((a, b) => {
      const ra = lowerEmail && JSON.stringify(a.msg.to || a.msg.recipients || '').toLowerCase().includes(lowerEmail) ? 1 : 0;
      const rb = lowerEmail && JSON.stringify(b.msg.to || b.msg.recipients || '').toLowerCase().includes(lowerEmail) ? 1 : 0;
      if (ra !== rb) return rb - ra;
      const ta = Date.parse(a.msg.timestamp || a.msg.created_at || 0) || 0;
      const tb = Date.parse(b.msg.timestamp || b.msg.created_at || 0) || 0;
      return tb - ta;
    });

    for (const { inbox, msg } of freshCandidates) {
      if (watchToken !== signupMailWatchToken) return;
      const inboxId = inbox.inbox_id || inbox.email || '';
      let fullMsg = msg;
      try {
        const detailRes = await agentMailGetMessage(inboxId, msg.message_id, inbox.keyId || '');
        if (detailRes?.ok && detailRes.message) {
          fullMsg = detailRes.message;
        }
      } catch {}

      const otp = extractVerificationOtp(fullMsg);
      const verifyLink = extractVerificationLink(fullMsg);

      if (otp) {
        const filled = await autofillOtpInTab(tab.id, otp);
        if (filled) {
          showPillToast(tab.id, 'OTP filled', 1500);
          return;
        }
        pendingOtp = otp;
      }

      if (verifyLink) {
        const createOpts = { url: verifyLink, active: true };
        if (typeof tab.windowId === 'number') {
          createOpts.windowId = tab.windowId;
        }
        if (typeof tab.index === 'number') {
          createOpts.index = tab.index + 1;
        }
        await chrome.tabs.create(createOpts);
        showPillToast(tab.id, 'Verification link opened', 1500);
        return;
      }
    }
  }

  if (pendingOtp && watchToken === signupMailWatchToken) {
    const filled = await autofillOtpInTab(tab.id, pendingOtp);
    if (filled) {
      showPillToast(tab.id, 'OTP filled', 1500);
    } else {
      showPillToast(tab.id, `OTP: ${pendingOtp}`, 3000);
    }
  }
}

async function resolveSignupFlowCombo(tab, domain) {
  const currentOrigin = extractOriginFromUrl(tab.url);
  const [activeFlow, combos] = await Promise.all([
    getActiveSignupFlow(),
    listSignupCombos()
  ]);

  if (activeFlow && currentOrigin && activeFlow.origin === currentOrigin) {
    const isComplete = Boolean(activeFlow.emailFilled && activeFlow.passwordFilled);
    if (!isComplete) {
      const existingCombo = combos.find((c) => c.id === activeFlow.comboId);
      if (existingCombo) {
        return {
          reused: true,
          savedLocally: true,
          combo: existingCombo,
          flow: activeFlow
        };
      }
    }
  }

  const email = generateRandomSignupEmail(domain);
  const password = generateSignupPassword();
  let combo = { id: '', email, password, origin: currentOrigin, url: tab.url };
  let savedLocally = false;
  try {
    combo = await saveSignupCombo({
      email,
      password,
      url: tab.url,
      origin: currentOrigin
    });
    savedLocally = true;
  } catch (err) {
    console.error('Failed to save signup combo locally:', err);
  }

  const flow = {
    comboId: combo.id,
    origin: currentOrigin,
    emailFilled: false,
    passwordFilled: false,
    updatedAt: new Date().toISOString()
  };

  if (savedLocally && combo.id && currentOrigin) {
    await setActiveSignupFlow(flow);
  } else {
    await clearActiveSignupFlow();
  }

  return { reused: false, savedLocally, combo, flow };
}

async function handleGenerateSignupCredentials(tab) {
  if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
  if (signupTriggerInFlight) return;
  signupTriggerInFlight = true;
  try {
    const domain = await getSignupEmailDomain();
    if (!domain) {
      showPillToast(tab.id, 'Set signup domain in AgentMail setup', 2500);
      return;
    }

    const { reused, savedLocally, combo, flow } = await resolveSignupFlowCombo(tab, domain);
    const fillResult = await autofillSignupCredentialsInTab(tab.id, combo.email, combo.password);
    const filledEmailNow = Boolean(fillResult.filledEmail);
    const filledPasswordNow = Boolean((fillResult.filledPasswordCount || 0) > 0);
    const nextEmailFilled = Boolean(flow.emailFilled || filledEmailNow);
    const nextPasswordFilled = Boolean(flow.passwordFilled || filledPasswordNow);

    if (savedLocally && combo.id && flow.origin) {
      if (nextEmailFilled && nextPasswordFilled) {
        await clearActiveSignupFlow();
      } else if (filledEmailNow || filledPasswordNow || !reused) {
        await setActiveSignupFlow({
          comboId: combo.id,
          origin: flow.origin,
          emailFilled: nextEmailFilled,
          passwordFilled: nextPasswordFilled,
          updatedAt: new Date().toISOString()
        });
      }
    }

    if (filledEmailNow && filledPasswordNow) {
      showPillToast(
        tab.id,
        reused ? 'Credentials filled (matched login)' : (savedLocally ? 'Credentials saved & filled' : 'Credentials filled (save failed)'),
        1800
      );
    } else if (filledEmailNow) {
      showPillToast(
        tab.id,
        reused ? 'Email filled (matched login)' : (savedLocally ? 'Email saved & filled' : 'Email filled (save failed)'),
        1800
      );
    } else if (filledPasswordNow) {
      showPillToast(
        tab.id,
        reused ? 'Password filled (matched login)' : (savedLocally ? 'Password saved & filled' : 'Password filled (save failed)'),
        1800
      );
    } else if (savedLocally) {
      showPillToast(tab.id, reused ? 'No matching fields (active login kept)' : 'Credentials saved locally', 1800);
    }

    const watchToken = ++signupMailWatchToken;
    watchMailForVerification(tab, combo.email, watchToken).catch(() => {});
  } finally {
    signupTriggerInFlight = false;
  }
}

async function writeClipboardViaOffscreen(text) {
  const payload = String(text ?? '');
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload);
      return true;
    }
  } catch {}
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'CLIPBOARD_WRITE',
      text: payload
    });
    refreshOffscreenIdleTimer();
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

async function copyTextToTabClipboard(tabId, frameId, text) {
  if (await writeClipboardViaOffscreen(text)) {
    return true;
  }

  const func = (t) => {
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    (document.body || document.documentElement).appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  };

  try {
    const target = { tabId };
    if (typeof frameId === 'number' && frameId > 0) {
      target.frameIds = [frameId];
    }
    const res = await chrome.scripting.executeScript({
      target,
      func,
      args: [text]
    });
    if (res?.[0]?.result) return true;
  } catch {}

  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func,
      args: [text]
    });
    return Boolean(res?.[0]?.result);
  } catch {
    return false;
  }
}

async function handleCopyRawLink(info, tab) {
  if (!tab?.id || !info?.linkUrl) return;

  let rawUrl = null;
  try {
    const sendOptions = typeof info.frameId === 'number' && info.frameId > 0 ? { frameId: info.frameId } : {};
    const res = await chrome.tabs.sendMessage(tab.id, { action: 'get_raw_link', linkUrl: info.linkUrl }, sendOptions);
    if (res?.rawUrl) {
      rawUrl = res.rawUrl;
    }
  } catch {}

  if (!rawUrl && info.linkUrl) {
    await ensureUnshortenCacheInitialized();
    rawUrl = reverseUnshortenCache.get(info.linkUrl) || null;
  }

  if (!rawUrl) {
    rawUrl = info.linkUrl;
  }

  const copied = await copyTextToTabClipboard(tab.id, info.frameId, rawUrl);
  if (copied) {
    showPillToast(tab.id, 'Raw link copied', 1200);
  }
}

function buildVirusTotalScanUrl(targetUrl) {
  return `https://www.virustotal.com/gui/search/${encodeURIComponent(encodeURIComponent(targetUrl))}`;
}

function resolveCachedUnshortenedUrlSync(linkUrl) {
  let current = linkUrl;
  const seen = new Set();
  while (current && !seen.has(current) && unshortenCache.has(current)) {
    seen.add(current);
    const next = unshortenCache.get(current);
    if (!next || typeof next !== 'string' || !/^https?:\/\//i.test(next)) break;
    current = next;
  }
  return current;
}

function handleScanLinkWithVirusTotal(info, tab) {
  if (!tab?.id || !info?.linkUrl || !/^https?:\/\//i.test(info.linkUrl)) return;
  const targetUrl = resolveCachedUnshortenedUrlSync(info.linkUrl);
  const vtUrl = buildVirusTotalScanUrl(targetUrl);

  const createOpts = { url: vtUrl, active: true };
  if (typeof tab.windowId === 'number') {
    createOpts.windowId = tab.windowId;
  }
  if (typeof tab.index === 'number') {
    createOpts.index = tab.index + 1;
  }
  chrome.tabs.create(createOpts);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'copy_raw_link') {
    handleCopyRawLink(info, tab);
  } else if (info.menuItemId === 'scan_link_virustotal') {
    handleScanLinkWithVirusTotal(info, tab);
  }
});

const DEFAULT_PERSISTED_ORIGINS = [
  'https://web.whatsapp.com',
  'https://whatsapp.com',
  'https://www.whatsapp.com',
  'https://discord.com',
  'https://ptb.discord.com',
  'https://canary.discord.com',
  'https://discordapp.com',
  'https://status.discord.com',
  'https://web.telegram.org',
  'https://k.telegram.org',
  'https://z.telegram.org',
  'https://a.telegram.org',
  'https://telegram.org',
  'https://open.spotify.com',
  'https://spotify.com',
  'https://accounts.spotify.com',
  'https://api.spotify.com',
  'https://gae2-spclient.spotify.com',
  'https://app.notesnook.com',
  'https://notesnook.com',
  'https://auth.notesnook.com',
  'https://api.notesnook.com',
  'https://app.slack.com',
  'https://slack.com',
  'https://www.notion.so',
  'https://notion.so',
  'https://vault.bitwarden.com',
  'https://hausemasterz.github.io'
];
const DEFAULT_PERSISTED_SET = new Set(DEFAULT_PERSISTED_ORIGINS);

function isNewTabUrl(url) {
  return !url || url.includes('newtab-page.html') || url === 'chrome://newtab/' || url === 'helium://newtab/' || url === 'about:blank' || url === 'about:newtab';
}

async function snapActiveTabToMonitor(direction) {
  const tab = await getActiveTab();
  if (!tab?.id || !tab.windowId) return;

  const displays = await chrome.system.display.getInfo().catch(() => []);
  if (!Array.isArray(displays) || displays.length < 2) return;

  const correlator = globalThis.CToolkitDisplayCorrelator;
  const sourceWin = await chrome.windows.get(tab.windowId).catch(() => null);
  if (!sourceWin) return;

  const currentDisplay = correlator.findDisplayForWindow(sourceWin, displays);
  const targetDisplay = correlator.findAdjacentDisplay(currentDisplay, direction, displays);
  if (!targetDisplay) return;

  const isIncognito = Boolean(sourceWin.incognito);
  const allWindows = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
  const targetWin = allWindows.find((w) => {
    if (!w || w.id === sourceWin.id) return false;
    if (Boolean(w.incognito) !== isIncognito) return false;
    if (w.state === 'minimized') return false;
    const winDisplay = correlator.findDisplayForWindow(w, displays);
    return Boolean(winDisplay && targetDisplay.id && winDisplay.id === targetDisplay.id);
  });

  if (targetWin?.id) {
    await chrome.tabs.move(tab.id, { windowId: targetWin.id, index: -1 });
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(targetWin.id, { focused: true });
    return;
  }

  // Create in normal state positioned on target workArea first (Chromium forbids combining state + bounds)
  const wa = targetDisplay.workArea || targetDisplay.bounds;
  const hasWa = Boolean(wa && wa.width > 0 && wa.height > 0);
  const waLeft = hasWa ? Math.round(wa.left) : 0;
  const waTop = hasWa ? Math.round(wa.top) : 0;
  const waWidth = hasWa ? Math.round(wa.width) : 0;
  const waHeight = hasWa ? Math.round(wa.height) : 0;
  const shouldMaximize = sourceWin.state === 'maximized' || sourceWin.state === 'fullscreen';

  const createOpts = {
    tabId: tab.id,
    incognito: isIncognito,
    focused: true
  };
  if (hasWa) {
    createOpts.left = waLeft;
    createOpts.top = waTop;
    if (!shouldMaximize) {
      if (Number.isFinite(sourceWin.width) && sourceWin.width > 0) {
        createOpts.width = Math.min(Math.round(sourceWin.width), waWidth);
      }
      if (Number.isFinite(sourceWin.height) && sourceWin.height > 0) {
        createOpts.height = Math.min(Math.round(sourceWin.height), waHeight);
      }
    }
  }

  const newWin = await chrome.windows.create(createOpts);
  if (!newWin?.id) return;
  let winState = newWin.state || 'normal';

  if (hasWa) {
    const actualW = Number.isFinite(newWin.width) && newWin.width > 0 ? Math.round(newWin.width) : 0;
    const actualH = Number.isFinite(newWin.height) && newWin.height > 0 ? Math.round(newWin.height) : 0;
    const onTarget = correlator.findDisplayForWindow(newWin, displays)?.id === targetDisplay.id;
    const fitsWa = actualW > 0 && actualH > 0 && actualW <= waWidth && actualH <= waHeight;

    if (!onTarget || (!fitsWa && winState !== 'maximized')) {
      if (winState !== 'normal') {
        await chrome.windows.update(newWin.id, { state: 'normal' });
        winState = 'normal';
      }
      await chrome.windows.update(newWin.id, {
        left: waLeft,
        top: waTop,
        width: Math.min(actualW || waWidth, waWidth),
        height: Math.min(actualH || waHeight, waHeight)
      });
    }
  }

  if (shouldMaximize) {
    if (winState !== 'maximized') {
      await chrome.windows.update(newWin.id, { state: 'maximized', focused: true });
    } else {
      await chrome.windows.update(newWin.id, { focused: true });
    }
  }
}

chrome.commands.onCommand.addListener(async (c, commandTab) => {
  if (c === 'snap_tab_left' || c === 'snap_tab_right') {
    await snapActiveTabToMonitor(c === 'snap_tab_left' ? 'left' : 'right');
    return;
  }

  const tab = commandTab?.id != null ? commandTab : await getActiveTab();

  if (c === 'open_agent_mail') {
    await presentAgentMailPopup(tab?.id ?? null);
    return;
  }

  if (c === 'reverse_image_search') {
    await reverseGoogleImageSearchFromClipboard(tab);
    return;
  }

  if (c === 'generate_signup_credentials') {
    await handleGenerateSignupCredentials(tab);
    return;
  }

  if (c === 'duplicate_tab') {
    if (tab?.id) chrome.tabs.duplicate(tab.id);
    return;
  }
  
  if (c === 'toggle_dark_mode') {
    if (tab?.id) toggleDarkMode(tab.id);
    return;
  }
  
  if (c === 'close_other_tabs') {
    if (!tab) return;
    const allTabs = await chrome.tabs.query({});
    const windows = {};
    for (const t of allTabs) {
      (windows[t.windowId] = windows[t.windowId] || []).push(t.id);
    }

    for (const [winIdStr, tabIds] of Object.entries(windows)) {
      const winId = Number(winIdStr);
      if (winId === tab.windowId) {
        const toRemove = tabIds.filter(id => id !== tab.id);
        if (toRemove.length) await chrome.tabs.remove(toRemove);
      } else {
        await chrome.tabs.create({ windowId: winId });
        await chrome.tabs.remove(tabIds);
      }
    }
    return;
  }

  if (c === 'close_all_windows') {
    // Show immediate visual loading hint on the active tab
    if (tab?.id) {
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          if (document.getElementById('toolkit-cleaning-overlay')) return;
          const overlay = document.createElement('div');
          overlay.id = 'toolkit-cleaning-overlay';
          overlay.style.cssText = `
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            background: rgba(10, 10, 15, 0.75) !important;
            backdrop-filter: blur(12px) !important;
            -webkit-backdrop-filter: blur(12px) !important;
            z-index: 2147483647 !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            opacity: 0 !important;
            transition: opacity 0.15s ease-out !important;
            pointer-events: all !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
          `;

          overlay.innerHTML = `
            <div style="
              background: #1e1e24;
              border: 1px solid rgba(255, 255, 255, 0.12);
              box-shadow: 0 16px 40px rgba(0, 0, 0, 0.6);
              border-radius: 20px;
              padding: 24px 32px;
              display: flex;
              flex-direction: column;
              align-items: center;
              gap: 14px;
              color: #f1f3f5;
              transform: scale(0.92);
              transition: transform 0.18s cubic-bezier(0.1, 0.9, 0.2, 1);
            " id="toolkit-cleaning-card">
              <div style="
                width: 32px;
                height: 32px;
                border: 3.5px solid rgba(59, 130, 246, 0.2);
                border-top-color: #3b82f6;
                border-radius: 50%;
                animation: toolkitSpin 0.75s linear infinite;
              "></div>
              <div style="text-align: center;">
                <div style="font-size: 14.5px; font-weight: 600; letter-spacing: -0.2px;">Clearing Data &amp; Closing...</div>
                <div style="font-size: 11.5px; color: #9ca3af; margin-top: 3px;">Flushing caches &amp; preserving persistent sessions</div>
              </div>
            </div>
            <style>
              @keyframes toolkitSpin { to { transform: rotate(360deg); } }
            </style>
          `;

          (document.body || document.documentElement).appendChild(overlay);
          requestAnimationFrame(() => {
            overlay.style.opacity = '1';
            const card = document.getElementById('toolkit-cleaning-card');
            if (card) card.style.transform = 'scale(1)';
          });
        }
      }).catch(() => {});
    }

    const { persisted_origins = [] } = await chrome.storage.local.get('persisted_origins');
    const dynamicPersistedSet = new Set(DEFAULT_PERSISTED_ORIGINS);
    for (let i = 0; i < persisted_origins.length; i++) {
      dynamicPersistedSet.add(persisted_origins[i]);
    }

    const allTabs = await chrome.tabs.query({});
    const probePromises = allTabs.map(async (t) => {
      if (!t.url || !t.url.startsWith('http') || !t.id) return;
      let origin;
      try {
        origin = new URL(t.url).origin;
      } catch {
        return;
      }

      // If tab is discarded/sleeping, we cannot run executeScript without triggering an expensive reload.
      // But if its origin matches a known persistent app or is already tracked, ensure it is preserved.
      if (t.discarded) {
        if (DEFAULT_PERSISTED_SET.has(origin) || dynamicPersistedSet.has(origin)) {
          dynamicPersistedSet.add(origin);
        }
        return;
      }

      try {
        const probeTask = chrome.scripting.executeScript({
          target: { tabId: t.id },
          func: async () => {
            const detectedOrigins = [];
            let isCritical = false;

            try {
              // Method 1: In-Memory CORS Resource Timing Harvest
              const entries = performance.getEntriesByType('resource') || [];
              for (const entry of entries) {
                if (!entry.name || !entry.name.startsWith('http')) continue;
                try {
                  const url = new URL(entry.name);
                  if (url.origin !== window.location.origin) {
                    if (/(accounts|auth|login|oauth|idp|sso|session|token|api)\./i.test(url.hostname) ||
                        /(oauth|token|auth|session|rotatecookies)/i.test(url.pathname)) {
                      detectedOrigins.push(url.origin);
                    }
                  }
                } catch {}
              }

              // Tier 1 (Synchronous & Instant): Valid Cryptographic JWT / Auth Token Inspection
              const jwtRegex = /^[A-Za-z0-9-_=]{15,}\.[A-Za-z0-9-_=]{15,}\.?[A-Za-z0-9-_.+/=]*$/;
              const authKeyPattern = /(token|auth|session|master_key|cipher|credentials|supabase\.auth|firebase:authUser|fingerprint|wa-|last-wid|signal|matrix)/i;
              const analyticsPattern = /^(_ga|_gid|amp|criteo|ajs_|cookie|theme|volume|banner|popup|sidebar)/i;

              for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (!key || analyticsPattern.test(key)) continue;
                const val = localStorage.getItem(key);
                if (!val || val.length < 20) continue;

                if (jwtRegex.test(val) || (authKeyPattern.test(key) && val.length >= 24)) {
                  isCritical = true;
                  break;
                }
              }

              if (!isCritical) {
                for (let i = 0; i < sessionStorage.length; i++) {
                  const key = sessionStorage.key(i);
                  if (!key || analyticsPattern.test(key)) continue;
                  const val = sessionStorage.getItem(key);
                  if (!val || val.length < 20) continue;

                  if (jwtRegex.test(val) || (authKeyPattern.test(key) && val.length >= 24)) {
                    isCritical = true;
                    break;
                  }
                }
              }

              // Tier 2: Substantial Named Databases (IndexedDB)
              if (!isCritical && window.indexedDB?.databases) {
                const dbs = await window.indexedDB.databases();
                const realDbs = dbs.filter(d => d.name && !/^(_ga|firebase-heartbeat|google-analytics)/i.test(d.name));
                if (realDbs.length >= 2 || realDbs.some(d => /(wawc|model-storage|signal-protocol-store|whatsapp|notesnook|discord|slack|notion|vault|state|auth|session|localforage|matrix|rxdb|keyval-store)/i.test(d.name))) {
                  isCritical = true;
                }
              }

              // Tier 3: Persistent Storage Flag
              if (!isCritical && navigator.storage?.persisted && await navigator.storage.persisted()) {
                isCritical = true;
              }
            } catch {}

            return { isCritical, corsOrigins: detectedOrigins };
          }
        });

        let timerId = null;
        const timeoutPromise = new Promise(resolve => {
          timerId = setTimeout(() => resolve(null), 2000);
        });
        let probeRes = null;
        try {
          probeRes = await Promise.race([probeTask, timeoutPromise]);
        } finally {
          if (timerId) clearTimeout(timerId);
        }
        const res = probeRes?.[0]?.result;

        if (res?.isCritical) {
          dynamicPersistedSet.add(origin);
        }
        if (res?.corsOrigins?.length) {
          for (const co of res.corsOrigins) {
            dynamicPersistedSet.add(co);
          }
        }
      } catch {}
    });

    await Promise.allSettled(probePromises);
    const finalExcludedList = Array.from(dynamicPersistedSet);
    await chrome.storage.local.set({ persisted_origins: finalExcludedList });

    await Promise.all([
      new Promise(resolve => {
        chrome.browsingData.remove({ since: 0 }, {
          history: true,
          downloads: true,
          formData: true
        }, resolve);
      }),
      new Promise(resolve => {
        const removalOptions = { since: 0 };
        if (finalExcludedList.length > 0) {
          removalOptions.excludeOrigins = finalExcludedList;
        }
        chrome.browsingData.remove(removalOptions, {
          cache: true,
          cacheStorage: true,
          fileSystems: true,
          indexedDB: true,
          localStorage: true,
          serviceWorkers: true,
          webSQL: true,
          pluginData: true
        }, resolve);
      })
    ]);

    const windows = await chrome.windows.getAll();
    for (const w of windows) chrome.windows.remove(w.id);
    return;
  }

  if (c === 'copy_clean_url') {
    if (tab?.id && tab.url && /^https?:\/\//i.test(tab.url)) {
      try {
        const cleanUrl = clearUrlsData ? cleanUrlWithClearUrls(tab.url, clearUrlsData) : tab.url;
        const copied = await copyTextToTabClipboard(tab.id, null, cleanUrl);
        if (copied) {
          showPillToast(tab.id, 'Clean URL copied', 1200);
        }
      } catch {}
    }
    return;
  }

  if (c === 'discard_background_tabs') {
    const allTabs = await chrome.tabs.query({});
    
    // Group tabs by windowId in single pass
    const windowsMap = new Map();
    for (let i = 0; i < allTabs.length; i++) {
      const t = allTabs[i];
      let list = windowsMap.get(t.windowId);
      if (!list) {
        list = [];
        windowsMap.set(t.windowId, list);
      }
      list.push(t);
    }

    // For every window whose active view is NOT an empty new tab and NOT playing media:
    // If an existing new tab is already open in that window, focus it; otherwise create one.
    for (const [winId, wTabs] of windowsMap) {
      const activeTab = wTabs.find(t => t.active);
      if (!activeTab || isNewTabUrl(activeTab.url) || activeTab.audible) continue;

      const existingNewTab = wTabs.find(t => isNewTabUrl(t.url));
      if (existingNewTab?.id) {
        try {
          await chrome.tabs.update(existingNewTab.id, { active: true });
        } catch {}
      } else {
        try {
          await chrome.tabs.create({ windowId: winId, active: true });
        } catch {}
      }
    }

    // Full sweep discard across all windows and monitors, skipping active, sleeping, new tab, and media/audible tabs
    const refreshedTabs = await chrome.tabs.query({});
    const tabsToDiscard = [];
    for (let i = 0; i < refreshedTabs.length; i++) {
      const t = refreshedTabs[i];
      if (t.id && !t.active && !t.discarded && !isNewTabUrl(t.url) && !t.audible) {
        tabsToDiscard.push(t.id);
      }
    }

    const discardResults = await Promise.allSettled(
      tabsToDiscard.map(id => chrome.tabs.discard(id))
    );

    const discardedCount = discardResults.filter(r => r.status === 'fulfilled' && r.value && r.value.discarded).length;
    showPillToast(tab?.id, discardedCount > 0 ? `Slept ${discardedCount} tab${discardedCount === 1 ? '' : 's'}` : 'Background tabs already asleep', 1500);
    return;
  }

  if (c === 'price_history') {
    if (tab?.id && tab.url && /^https?:\/\//i.test(tab.url)) {
      const cleanUrl = clearUrlsData ? cleanUrlWithClearUrls(tab.url, clearUrlsData) : tab.url;
      try {
        await copyTextToTabClipboard(tab.id, null, cleanUrl);
      } catch {}

      const buyhatkeUrl = `https://buyhatke.com/${cleanUrl}`;
      const priceHistoryUrl = `https://pricehistory.app/?search=${encodeURIComponent(cleanUrl)}`;

      await chrome.tabs.create({ url: buyhatkeUrl, index: tab.index + 1 });
      await chrome.tabs.create({ url: priceHistoryUrl, index: tab.index + 2 });
    }
    return;
  }

  if (c === 'restore_last_closed_window') {
    try {
      const recentlyClosed = await chrome.sessions.getRecentlyClosed({ maxResults: 25 });
      const lastClosedWindow = recentlyClosed.find(s => s.window);
      if (lastClosedWindow?.window?.sessionId) {
        await chrome.sessions.restore(lastClosedWindow.window.sessionId);
      } else {
        await chrome.sessions.restore();
      }
    } catch (e) {
      console.error('Failed to restore window:', e);
    }
    return;
  }

  if (c === 'reddit_history') {
    await handleRedditHistoryCommand(tab);
    return;
  }

  if (!['run', 'run_yt', 'run_incognito'].includes(c) || !tab?.id) return;
  const { featurePasteGo = true } = await chrome.storage.local.get('featurePasteGo');
  if (!featurePasteGo) return;
  
  try {
    const isExtensionPage = Boolean(tab.url && (tab.url.startsWith('chrome-extension://') || tab.url.startsWith('chrome://') || tab.url.startsWith('about:') || tab.url.startsWith('edge://')));
    let result = await readClipboardViaOffscreen();

    if (!result) return;
    result = result.trim();

    if (c === 'run') {
      const finalUrl = resolvePasteUrl(result);
      openTarget(finalUrl, isExtensionPage, tab.id);
    } else if (c === 'run_yt') {
      if (/^https?:\/\/(www\.)?(youtube\.com|youtu\.be)/i.test(result)) {
        openTarget(result, isExtensionPage, tab.id);
      } else {
        openTarget(`https://www.youtube.com/results?search_query=${encodeURIComponent(result)}`, isExtensionPage, tab.id);
      }
    } else if (c === 'run_incognito') {
      const targetUrl = resolvePasteUrl(result);
      const windows = await chrome.windows.getAll();
      const incognitoWin = windows.find(w => w.incognito);
      if (incognitoWin) {
        chrome.tabs.create({ windowId: incognitoWin.id, url: targetUrl });
        chrome.windows.update(incognitoWin.id, { focused: true });
      } else {
        chrome.windows.create({ url: targetUrl, incognito: true });
      }
    }
  } catch {}
});

// Dynamic Script Registration Helper with Mutex Lock
let scriptSyncLock = Promise.resolve();

function syncContentScripts(id, enabled, configs) {
  const ids = Array.isArray(id) ? id : [id];
  scriptSyncLock = scriptSyncLock.then(async () => {
    try {
      const existing = await chrome.scripting.getRegisteredContentScripts();
      const registeredIds = new Set(existing.map(s => s.id));
      const toRemove = ids.filter(sId => registeredIds.has(sId));
      if (toRemove.length > 0) {
        await chrome.scripting.unregisterContentScripts({ ids: toRemove });
      }
      if (enabled && configs?.length) {
        await chrome.scripting.registerContentScripts(configs);
      }
    } catch (e) {
      console.error(`Script registration failed [${ids.join(',')}]:`, e);
    }
  });
  return scriptSyncLock;
}

const updateYtMusicScript = (enabled) => syncContentScripts('yt-music-audio', enabled, [{
  id: 'yt-music-audio',
  matches: ['*://music.youtube.com/*'],
  js: ['yt-music-audio.js'],
  runAt: 'document_idle',
  world: 'MAIN'
}]);

const updateYtFloatSearchScript = (enabled) => syncContentScripts('yt-float-search', enabled, [{
  id: 'yt-float-search',
  matches: ['https://www.youtube.com/*', 'https://m.youtube.com/*'],
  js: ['yt-float-search.js'],
  css: ['yt-float-search.css'],
  runAt: 'document_idle'
}]);

async function syncOpenYouTubeFloatTabs(enabled) {
  try {
    const tabs = await chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://m.youtube.com/*'] });
    await Promise.all(tabs.map(async (t) => {
      if (!t?.id) return;
      try {
        await chrome.tabs.sendMessage(t.id, { action: 'setYtFloatSearchEnabled', enabled: Boolean(enabled) });
      } catch {
        if (!enabled) return;
        try {
          await chrome.scripting.insertCSS({
            target: { tabId: t.id },
            files: ['yt-float-search.css']
          });
          await chrome.scripting.executeScript({
            target: { tabId: t.id },
            files: ['yt-float-search.js']
          });
        } catch {}
      }
    }));
  } catch {}
}

const updateWhatsappScript = (enabled) => syncContentScripts(['whatsapp-virtual-camera', 'whatsapp-wide-style'], enabled, [
  {
    id: 'whatsapp-virtual-camera',
    matches: ['*://web.whatsapp.com/*', 'https://web.whatsapp.com/*'],
    js: ['whatsapp-virtual-camera.js'],
    runAt: 'document_idle',
    world: 'MAIN'
  },
  {
    id: 'whatsapp-wide-style',
    matches: ['*://web.whatsapp.com/*', 'https://web.whatsapp.com/*'],
    js: ['whatsapp-wide-style.js'],
    runAt: 'document_idle'
  }
]);

function rehydrateFeatureScripts() {
  chrome.storage.local.get({
    featureYtMusic: true,
    featureYtFloatSearch: true,
    featureWhatsapp: true,
    darkmode_domains: []
  }, (res) => {
    updateYtMusicScript(res.featureYtMusic);
    updateYtFloatSearchScript(res.featureYtFloatSearch);
    updateWhatsappScript(res.featureWhatsapp);
    if (res?.darkmode_domains) {
      updateRegisteredDarkModeScript(res.darkmode_domains);
    }
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details?.reason === 'install') {
    vcpFeatureMasks = {};
    colorPresetCaps = {};
    inputSourceCaps = {};
    try {
      chrome.storage?.local?.remove(['vcpFeatureMasks', 'colorPresetCaps', 'inputSourceCaps'])?.catch?.(() => {});
      chrome.storage?.session?.remove(['vcpFeatureMasks', 'colorPresetCaps', 'inputSourceCaps'])?.catch?.(() => {});
    } catch {}
  }

  rehydrateFeatureScripts();
});

chrome.runtime.onStartup.addListener(() => {
  rehydrateFeatureScripts();
});


const queuedNativeMessages = [];

function coalesceQueuedNativeMessage(payload) {
  if (!payload) return;
  if (payload.action === 'set_panel_control' && payload.control) {
    const targetKey = String(payload.pnpId || payload.monitorId || payload.gdiDevice || '').toLowerCase();
    const ctrlKey = String(payload.control).replace(/_/g, '').toLowerCase();
    for (let i = queuedNativeMessages.length - 1; i >= 0; i--) {
      const existing = queuedNativeMessages[i];
      if (!existing || existing.action !== 'set_panel_control' || !existing.control) continue;
      const existingTarget = String(existing.pnpId || existing.monitorId || existing.gdiDevice || '').toLowerCase();
      const existingCtrl = String(existing.control).replace(/_/g, '').toLowerCase();
      if (existingTarget === targetKey && existingCtrl === ctrlKey) {
        queuedNativeMessages[i] = payload;
        return;
      }
    }
  }
  queuedNativeMessages.push(payload);
}

function dispatchNativeHostMessage(payload) {
  cancelHostTeardown();
  if (!isTelemetryStorageHydrated) {
    coalesceQueuedNativeMessage(payload);
    ensureTelemetryStorageHydrated().then(() => {
      if (!nativeTelemetryPort) {
        startNativeTelemetry();
      } else {
        while (queuedNativeMessages.length > 0) {
          const queued = queuedNativeMessages.shift();
          try {
            nativeTelemetryPort.postMessage(queued);
          } catch (e) {
            console.error('Failed to post message to native host:', e);
          }
        }
      }
      if (telemetryClients.size === 0) {
        scheduleHostTeardown();
      }
    });
    return;
  }
  if (!nativeTelemetryPort) {
    startNativeTelemetry();
  }
  if (nativeTelemetryPort) {
    try {
      nativeTelemetryPort.postMessage(payload);
    } catch (e) {
      console.error('Failed to post message to native host:', e);
    }
  }
  if (telemetryClients.size === 0) {
    scheduleHostTeardown();
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.action) {
    case 'updateYtMusicScript':
      updateYtMusicScript(msg.enabled);
      break;
    case 'updateYtFloatSearchScript':
      updateYtFloatSearchScript(msg.enabled);
      syncOpenYouTubeFloatTabs(msg.enabled);
      break;
    case 'fetchYtSuggestions': {
      const query = (typeof msg.query === 'string') ? msg.query.trim().slice(0, 200) : '';
      const token = msg.token;
      if (!query) {
        try {
          sendResponse({ success: true, suggestions: [], query: '', token });
        } catch {}
        return false;
      }

      const tabKey = sender?.tab?.id ?? 'global';
      const prevController = ytSuggestControllers.get(tabKey);
      if (prevController) {
        try { prevController.abort(); } catch {}
      }

      const controller = new AbortController();
      ytSuggestControllers.set(tabKey, controller);

      const timeoutId = setTimeout(() => {
        try { controller.abort(); } catch {}
      }, 5000);

      const suggestUrl = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(query)}`;
      fetch(suggestUrl, { signal: controller.signal })
        .then(res => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then(data => {
          const suggestions = (Array.isArray(data) && Array.isArray(data[1]))
            ? data[1].filter(s => typeof s === 'string').slice(0, 8)
            : [];
          try {
            sendResponse({ success: true, suggestions, query, token });
          } catch {}
        })
        .catch(err => {
          const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
          try {
            sendResponse({ success: false, aborted: isAbort, suggestions: [], query, token });
          } catch {}
        })
        .finally(() => {
          clearTimeout(timeoutId);
          if (ytSuggestControllers.get(tabKey) === controller) {
            ytSuggestControllers.delete(tabKey);
          }
        });
      return true;
    }
    case 'updateWhatsappScript':
      updateWhatsappScript(msg.enabled);
      break;
    case 'toggleDarkMode':
      if (msg.tabId) toggleDarkMode(msg.tabId);
      break;
    case 'set_panel_control':
      recordInternalDisplaySetting(msg);
      dispatchNativeHostMessage({
        action: 'set_panel_control',
        monitorId: msg.monitorId,
        pnpId: msg.pnpId,
        gdiDevice: msg.gdiDevice,
        control: msg.control,
        value: Number(msg.value),
        isInternal: Boolean(msg.isInternal)
      });
      sendResponse({ success: true });
      return false;
    case 'probe_monitors':
      dispatchNativeHostMessage({
        action: 'probe_monitors',
        probeId: msg.probeId || 0,
        contrast: internalDisplaySettings.contrast,
        gainR: internalDisplaySettings.gainR,
        gainG: internalDisplaySettings.gainG,
        gainB: internalDisplaySettings.gainB
      });
      sendResponse({ success: true });
      return false;
    case 'read_clipboard_offscreen':
      readClipboardViaOffscreen().then((text) => {
        sendResponse({ success: typeof text === 'string', text: text || '' });
      });
      return true;
    case 'pasteAndGo':
      if (msg.url) {
        const targetUrl = resolvePasteUrl(msg.url);
        const createProps = { url: targetUrl, active: true };
        if (sender.tab?.id) {
          createProps.index = sender.tab.index + 1;
          createProps.openerTabId = sender.tab.id;
        }
        chrome.tabs.create(createProps);
        sendResponse({ success: true });
      }
      return false;
    case 'fetchCSS':
      if (!msg.url || !/^https?:\/\//i.test(msg.url)) {
        sendResponse({ text: '' });
        return false;
      }
      if (cssMemoryCache.has(msg.url)) {
        sendResponse({ text: cssMemoryCache.get(msg.url) });
        return false;
      }
      fetch(msg.url, { cache: 'force-cache' })
        .then(res => res.ok ? res.text() : '')
        .then(text => {
          if (text && text.length < 1000000) {
            if (cssMemoryCache.size > 250) cssMemoryCache.delete(cssMemoryCache.keys().next().value);
            cssMemoryCache.set(msg.url, text);
          }
          sendResponse({ text: text || '' });
        })
        .catch(() => sendResponse({ text: '' }));
      return true;
    case 'unshortenUrl':
      if (!msg.url) {
        sendResponse({ success: false });
        return false;
      }
      resolveAndCleanShortUrl(msg.url).then(cleanUrl => {
        sendResponse({ success: Boolean(cleanUrl), cleanUrl: cleanUrl || msg.url });
      }).catch(() => sendResponse({ success: false, cleanUrl: msg.url }));
      return true;
    case 'openUnshortenedTab':
      if (!msg.url) {
        sendResponse({ success: false });
        return false;
      }
      resolveAndCleanShortUrl(msg.url).then(cleanUrl => {
        const urlToOpen = cleanUrl || msg.url;
        const createProps = { url: urlToOpen, active: false };
        if (sender.tab?.id) {
          createProps.index = sender.tab.index + 1;
          createProps.openerTabId = sender.tab.id;
        }
        chrome.tabs.create(createProps);
        sendResponse({ success: true, cleanUrl: urlToOpen });
      }).catch(() => {
        chrome.tabs.create({ url: msg.url, active: false });
        sendResponse({ success: false });
      });
      return true;
    case 'refresh_weather':
      syncWeather(false).then(weather => {
        try {
          sendResponse({ success: Boolean(weather), weather });
        } catch {}
      }).catch(() => {
        try {
          sendResponse({ success: false });
        } catch {}
      });
      return true;
    case 'open_tab_group':
      openTabGroup(msg, sender)
        .then(() => {
          try { sendResponse({ success: true }); } catch {}
        })
        .catch(() => {
          try { sendResponse({ success: false }); } catch {}
        });
      return true;
    case 'stop_telemetry_immediate':
      cancelHostTeardown();
      for (const client of telemetryClients) {
        try { client.disconnect(); } catch {}
      }
      telemetryClients.clear();
      stopNativeTelemetry();
      sendResponse({ success: true });
      break;
    case 'phone_lookup_start':
      startPhoneLookup(msg.rawQuery, sender?.tab?.id ?? null);
      sendResponse({ ok: true });
      return false;
    case 'phone_lookup_extra_info':
      startPhoneLookupExtraInfo(Number(msg.jobId || 0), sender?.tab?.id ?? null);
      sendResponse({ ok: true });
      return false;
    case 'phone_lookup_abort':
      abortActivePhoneLookup(Number(msg.jobId || 0));
      sendResponse({ ok: true });
      return false;
    case 'phone_lookup_get_latest':
      sendResponse({ payload: latestPhonePopupPayload });
      return false;
    case 'get_apify_token_status':
      loadTokenPool()
        .then((pool) => {
          try { sendResponse({ ok: true, ...buildSanitizedPoolSummary(pool.entries) }); } catch {}
        })
        .catch(() => {
          try { sendResponse({ ok: false, configured: false, totalCount: 0, activeCount: 0, tokens: [] }); } catch {}
        });
      return true;
    case 'add_apify_tokens':
    case 'set_apify_token':
      addTokensToPool(msg.rawTokens ?? msg.token ?? '')
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Storage write failed.' }); } catch {}
        });
      return true;
    case 'remove_apify_token':
      removeTokenFromPool(msg.tokenId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Token removal failed.' }); } catch {}
        });
      return true;
    case 'clear_apify_tokens':
    case 'clear_apify_token':
      clearTokenPool()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch(() => {
          try { sendResponse({ ok: false, configured: false, totalCount: 0, activeCount: 0, tokens: [] }); } catch {}
        });
      return true;
    case 'agent_mail_open':
      presentAgentMailPopup(sender?.tab?.id ?? null)
        .then(() => {
          try { sendResponse({ ok: true }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to open AgentMail popup.' }); } catch {}
        });
      return true;
    case 'tokens_open':
      presentTokensPopup(sender?.tab?.id ?? null)
        .then(() => {
          try { sendResponse({ ok: true }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to open Tokens popup.' }); } catch {}
        });
      return true;
    case 'phone_lookup_revalidate':
      startPhoneLookup(msg.rawQuery, sender?.tab?.id ?? null, { forceLive: true });
      sendResponse({ ok: true });
      return false;
    case 'phone_lookup_history_list':
      listPhoneLookupHistorySummaries()
        .then((entries) => {
          try { sendResponse({ ok: true, entries }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, entries: [], error: err?.message || 'Failed to read lookup history.' }); } catch {}
        });
      return true;
    case 'phone_lookup_history_get':
      getPhoneLookupHistoryEntry(msg.e164)
        .then((entry) => {
          try { sendResponse({ ok: Boolean(entry), entry: entry || null }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, entry: null, error: err?.message || 'Failed to read lookup entry.' }); } catch {}
        });
      return true;
    case 'phone_lookup_history_delete':
      deletePhoneLookupHistoryEntry(msg.e164)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, entries: [], error: err?.message || 'Failed to delete lookup entry.' }); } catch {}
        });
      return true;
    case 'phone_lookup_history_clear':
      clearPhoneLookupHistory()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, entries: [], error: err?.message || 'Failed to clear lookup history.' }); } catch {}
        });
      return true;
    case 'phone_lookup_history_revalidate': {
      const targetE164 = formatLookupPhoneQuery(msg.e164 || msg.rawQuery || '');
      if (!targetE164) {
        sendResponse({ ok: false, status: 'invalid', error: 'Invalid phone number.' });
        return false;
      }
      startPhoneLookup(targetE164, sender?.tab?.id ?? null, { forceLive: true, suppressPopup: true })
        .then((result) => {
          try { sendResponse(result || { ok: false, error: 'Revalidation failed.' }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Revalidation failed.' }); } catch {}
        });
      return true;
    }
    case 'lookup_history_open':
      presentLookupHistoryPopup(sender?.tab?.id ?? null)
        .then(() => {
          try { sendResponse({ ok: true }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to open Lookups popup.' }); } catch {}
        });
      return true;
    case 'signup_email_domain_get':
      getSignupEmailDomain()
        .then((domain) => {
          try {
            const parsed = parseSignupEmailDomainInput(domain);
            sendResponse({
              ok: true,
              domain,
              mode: parsed.mode || 'empty',
              hasWildcard: Boolean(parsed.hasWildcard),
              defaultDomain: DEFAULT_SIGNUP_EMAIL_DOMAIN,
              isDefault: domain === DEFAULT_SIGNUP_EMAIL_DOMAIN
            });
          } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to read signup domain.' }); } catch {}
        });
      return true;
    case 'signup_email_domain_set':
      (async () => {
        const raw = typeof msg.domain === 'string' ? msg.domain : '';
        const parsed = parseSignupEmailDomainInput(raw);
        if (!parsed.valid) {
          return { ok: false, error: parsed.error || 'Enter a valid domain, email, or regex pattern.' };
        }
        const nextDomain = parsed.value || DEFAULT_SIGNUP_EMAIL_DOMAIN;
        await chrome.storage.local.set({ [SIGNUP_EMAIL_DOMAIN_STORAGE_KEY]: nextDomain });
        return {
          ok: true,
          domain: nextDomain,
          mode: parsed.mode,
          hasWildcard: Boolean(parsed.hasWildcard),
          defaultDomain: DEFAULT_SIGNUP_EMAIL_DOMAIN,
          isDefault: nextDomain === DEFAULT_SIGNUP_EMAIL_DOMAIN
        };
      })()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to save signup domain.' }); } catch {}
        });
      return true;
    case 'signup_combos_list':
      listSignupCombos()
        .then((combos) => {
          try { sendResponse({ ok: true, combos }); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, combos: [], error: err?.message || 'Failed to load saved combos.' }); } catch {}
        });
      return true;
    case 'signup_combos_update':
      updateSignupCombo({
        id: msg.id,
        email: msg.email,
        password: msg.password,
        url: msg.url
      })
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to update combo.' }); } catch {}
        });
      return true;
    case 'signup_combos_delete':
      deleteSignupCombo(msg.id)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to delete combo.' }); } catch {}
        });
      return true;
    case 'agent_mail_get_key_status':
      getAgentMailKeyStatus()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, configured: false, error: err?.message || 'Failed to read key status.' }); } catch {}
        });
      return true;
    case 'agent_mail_set_key':
    case 'agent_mail_add_keys':
      addAgentMailKeys(msg.apiKeys ?? msg.apiKey)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to save API key.' }); } catch {}
        });
      return true;
    case 'agent_mail_remove_key':
      removeAgentMailKey(msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to remove API key.' }); } catch {}
        });
      return true;
    case 'agent_mail_clear_key':
    case 'agent_mail_clear_keys':
      clearAgentMailKeys()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to clear API keys.' }); } catch {}
        });
      return true;
    case 'agent_mail_fetch_key_identities':
      fetchAgentMailKeyIdentities(msg.keyId || '')
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_list_inboxes':
      agentMailListInboxes()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_create_inbox':
      agentMailCreateInbox(msg.options)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_update_inbox':
      agentMailUpdateInbox(msg.inboxId, msg.patch, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_delete_inbox':
      agentMailDeleteInbox(msg.inboxId, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_list_messages':
      agentMailListMessages(msg.inboxId, msg.filters, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_search_messages':
      agentMailSearchMessages(msg.inboxId, msg.query, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_get_message':
      agentMailGetMessage(msg.inboxId, msg.messageId, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_delete_message':
      agentMailDeleteMessage(msg.inboxId, msg.messageId, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_delete_thread':
      agentMailDeleteThread(msg.inboxId, msg.threadId, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_send_message':
      agentMailSendMessage(msg.inboxId, msg.payload, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_reply_message':
      agentMailReplyMessage(msg.inboxId, msg.messageId, msg.payload, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'agent_mail_download_attachment':
      agentMailDownloadAttachment(msg.inboxId, msg.messageId, msg.attachmentId, msg.mode, msg.keyId)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse(formatAgentMailError(err)); } catch {}
        });
      return true;
    case 'reddit_history_fetch':
      proxyRedditArchiveFetch(msg.url, {
        requestId: typeof msg.requestId === 'string' ? msg.requestId : '',
        runId: Number.isFinite(Number(msg.runId)) ? Number(msg.runId) : 0,
        tabId: sender?.tab?.id ?? null
      })
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          const aborted = err?.name === 'AbortError';
          try {
            sendResponse({
              ok: false,
              aborted,
              status: 0,
              retryAfterMs: 0,
              cfCacheStatus: '',
              contentType: '',
              json: null,
              error: aborted ? 'Aborted' : (err?.message || 'Archive fetch failed')
            });
          } catch {}
        });
      return true;
    case 'reddit_history_abort':
      abortRedditHistoryRequests(
        sender?.tab?.id ?? null,
        Number.isFinite(Number(msg.runId)) ? Number(msg.runId) : null
      );
      try { sendResponse({ ok: true }); } catch {}
      return false;
    case 'trigger_reddit_history':
      if (sender?.tab?.id == null) {
        console.warn('Unified Toolkit: trigger_reddit_history missing tab context', sender);
        try { sendResponse({ ok: false, error: 'Missing tab context' }); } catch {}
        return false;
      }
      handleRedditHistoryCommand(sender.tab)
        .then((result) => {
          try { sendResponse(result || { ok: false, error: 'Empty trigger result' }); } catch {}
        })
        .catch((err) => {
          console.warn('Unified Toolkit: trigger_reddit_history failed:', err);
          try { sendResponse({ ok: false, error: err?.message || 'Trigger failed' }); } catch {}
        });
      return true;
    case 'reddit_postrewind_fetch':
      proxyPostRewindFetch(msg.username, msg.mode, {
        requestId: typeof msg.requestId === 'string' ? msg.requestId : '',
        runId: Number.isFinite(Number(msg.runId)) ? Number(msg.runId) : 0,
        tabId: sender?.tab?.id ?? null
      })
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          const aborted = err?.name === 'AbortError';
          try {
            sendResponse({
              ok: false,
              aborted,
              status: 0,
              retryAfterMs: 0,
              contentType: '',
              json: null,
              error: aborted ? 'Aborted' : (err?.message || 'PostRewind fetch failed')
            });
          } catch {}
        });
      return true;
    case 'get_reddit_websearch_config':
      getRedditWebSearchConfig()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try {
            sendResponse({
              ok: false,
              configured: false,
              provider: 'exa',
              exaConfigured: false,
              exaSuffix: '',
              tavilyConfigured: false,
              tavilySuffix: '',
              error: err?.message || 'Failed to read search config'
            });
          } catch {}
        });
      return true;
    case 'save_reddit_websearch_key':
      saveRedditWebSearchKey(msg.provider, msg.apiKey)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to save key' }); } catch {}
        });
      return true;
    case 'add_reddit_websearch_keys':
      addRedditWebSearchKeys(msg.provider, msg.rawTokens ?? msg.apiKeys ?? msg.apiKey ?? '')
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to add keys' }); } catch {}
        });
      return true;
    case 'remove_reddit_websearch_key':
      removeRedditWebSearchKey(msg.provider, msg.tokenId ?? msg.keyId ?? '')
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to remove key' }); } catch {}
        });
      return true;
    case 'clear_reddit_websearch_key':
    case 'clear_reddit_websearch_keys':
      clearRedditWebSearchKey(msg.provider)
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to clear key' }); } catch {}
        });
      return true;
    case 'reddit_websearch_fetch':
      proxyRedditWebSearchFetch(msg.username, msg.provider, {
        requestId: typeof msg.requestId === 'string' ? msg.requestId : '',
        runId: Number.isFinite(Number(msg.runId)) ? Number(msg.runId) : 0,
        tabId: sender?.tab?.id ?? null
      })
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          const aborted = err?.name === 'AbortError';
          try {
            sendResponse({
              ok: false,
              aborted,
              status: 0,
              retryAfterMs: 0,
              provider: msg.provider === 'tavily' ? 'tavily' : 'exa',
              json: null,
              error: aborted ? 'Aborted' : (err?.message || 'Web search failed')
            });
          } catch {}
        });
      return true;
    case 'get_treg_token_status':
      getTregTokenStatus()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, configured: false, totalCount: 0, activeCount: 0, suffix: '', tokens: [], error: err?.message || 'Failed to read Treg tokens' }); } catch {}
        });
      return true;
    case 'add_treg_tokens':
      addTregTokens(msg.rawTokens ?? msg.tokens ?? msg.token ?? '')
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to save Treg token(s)' }); } catch {}
        });
      return true;
    case 'remove_treg_token':
      removeTregToken(msg.tokenId ?? msg.keyId ?? '')
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, error: err?.message || 'Failed to remove Treg token' }); } catch {}
        });
      return true;
    case 'clear_treg_tokens':
      clearTregTokens()
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          try { sendResponse({ ok: false, configured: false, totalCount: 0, activeCount: 0, suffix: '', tokens: [], error: err?.message || 'Failed to clear Treg tokens' }); } catch {}
        });
      return true;
    case 'reddit_treg_fetch':
      proxyRedditTregFetch(msg.username, msg.mode, {
        requestId: typeof msg.requestId === 'string' ? msg.requestId : '',
        runId: Number.isFinite(Number(msg.runId)) ? Number(msg.runId) : 0,
        tabId: sender?.tab?.id ?? null
      })
        .then((result) => {
          try { sendResponse(result); } catch {}
        })
        .catch((err) => {
          const aborted = err?.name === 'AbortError';
          try {
            sendResponse({
              ok: false,
              aborted,
              status: 0,
              code: '',
              retryAfterMs: 0,
              mode: msg.mode === 'web-search' ? 'web-search' : 'reddit-posts',
              servedBy: '',
              costMicro: '',
              resultState: '',
              json: null,
              error: aborted ? 'Aborted' : (err?.message || 'Treg fetch failed')
            });
          } catch {}
        });
      return true;
  }
});

const REDDIT_MODERN_HOSTS = new Set(['www.reddit.com', 'reddit.com', 'sh.reddit.com']);
const REDDIT_ARCHIVE_ALLOWLIST = [
  { origin: 'https://arctic-shift.photon-reddit.com', pathPrefix: '/api/' },
  { origin: 'https://api.pullpush.io', pathPrefix: '/reddit/search/' },
  { origin: 'https://api.reddit.com', pathPrefix: '/search' },
  { origin: 'https://api.reddit.com', pathPrefix: '/r/' }
];
const REDDIT_WEBSEARCH_KEYS_STORAGE = 'redditWebSearchKeys';
const POSTREWIND_API_URL = 'https://postrewind.com/api/search/reddit';
const EXA_SEARCH_API_URL = 'https://api.exa.ai/search';
const TAVILY_SEARCH_API_URL = 'https://api.tavily.com/search';
const TREG_API_BASE = 'https://treg.to/call';
const TREG_KEYS_STORAGE = 'tregApiKeys';
const TREG_KEY_STATES_STORAGE = 'tregApiKeyStates';
const redditHistoryRequests = new Map();

function abortRedditHistoryRequests(tabId, runId = null) {
  for (const [reqId, entry] of redditHistoryRequests.entries()) {
    const matchTab = tabId === null || entry.tabId === tabId;
    const matchRun = runId === null || entry.runId === runId;
    if (matchTab && matchRun) {
      redditHistoryRequests.delete(reqId);
      try { entry.controller.abort(); } catch {}
    }
  }
}

function parseModernRedditUserUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!REDDIT_MODERN_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const match = parsed.pathname.match(/^\/(?:user|u)\/([^/]+)(?:\/|$)/i);
    if (!match) return null;
    const username = decodeURIComponent(match[1]).trim();
    if (!username || !/^[A-Za-z0-9_-]+$/.test(username)) return null;
    return username;
  } catch {
    return null;
  }
}

async function handleRedditHistoryCommand(tab) {
  let targetTab = tab;
  if (targetTab?.id != null && !targetTab.url) {
    try {
      targetTab = await chrome.tabs.get(targetTab.id);
    } catch (err) {
      console.warn('Unified Toolkit: chrome.tabs.get failed for reddit history:', err);
    }
  }

  const username = parseModernRedditUserUrl(targetTab?.url || targetTab?.pendingUrl || '');
  if (!targetTab?.id || !username) {
    console.warn('Unified Toolkit: reddit history triggered on non-user URL:', targetTab?.url || targetTab?.pendingUrl || '(empty)');
    if (targetTab?.id) {
      await showPillToast(targetTab.id, 'Not user page', 1500);
    }
    return { ok: false, error: 'Not user page' };
  }

  try {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: (u) => {
        if (typeof window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__ === 'function') {
          return window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__(u);
        }
        return null;
      },
      args: [username]
    });
    if (probe?.result?.handled === true) {
      return { ok: true, handled: true };
    }
  } catch (err) {
    console.warn('Unified Toolkit: reddit history probe failed:', err);
    await showPillToast(targetTab.id, `Reddit history failed: ${err?.message || 'probe error'}`, 3000);
    return { ok: false, error: err?.message || 'probe error' };
  }

  try {
    await chrome.scripting.insertCSS({ target: { tabId: targetTab.id }, files: ['reddit-history-dump.css'] });
    await chrome.scripting.executeScript({ target: { tabId: targetTab.id }, files: ['reddit-history-dump.js'] });
    const [run] = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: (u) => {
        if (typeof window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__ === 'function') {
          return window.__TOOLKIT_REDDIT_HISTORY_TOGGLE__(u);
        }
        return { ok: false, handled: false, reason: 'missing_entrypoint' };
      },
      args: [username]
    });
    if (!run?.result?.handled) {
      console.warn('Unified Toolkit: reddit history failed to initialize:', run);
      await showPillToast(targetTab.id, 'Reddit history failed to initialize', 3000);
      return { ok: false, error: run?.result?.reason || 'init failed' };
    }
    return { ok: true, handled: true };
  } catch (err) {
    console.warn('Failed to inject Reddit history script:', err);
    await showPillToast(targetTab.id, `Reddit history failed: ${err?.message || 'injection error'}`, 3000);
    return { ok: false, error: err?.message || 'injection error' };
  }
}

function parseRetryAfterHeaderMs(headerValue) {
  if (!headerValue) return 0;
  const trimmed = String(headerValue).trim();
  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return Math.round(numericSeconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return 0;
}

function isAllowedRedditArchiveUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return REDDIT_ARCHIVE_ALLOWLIST.some(
      (entry) => parsed.origin === entry.origin && parsed.pathname.startsWith(entry.pathPrefix)
    );
  } catch {
    return false;
  }
}

async function proxyRedditArchiveFetch(rawUrl, meta = {}) {
  if (!isAllowedRedditArchiveUrl(rawUrl)) {
    return {
      ok: false,
      aborted: false,
      status: 0,
      retryAfterMs: 0,
      cfCacheStatus: '',
      contentType: '',
      json: null,
      error: 'Disallowed archive URL'
    };
  }

  const controller = new AbortController();
  const reqId = meta.requestId || '';
  if (reqId) {
    redditHistoryRequests.set(reqId, {
      controller,
      tabId: meta.tabId ?? null,
      runId: Number.isFinite(Number(meta.runId)) ? Number(meta.runId) : 0
    });
  }

  try {
    const res = await fetch(rawUrl, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    const retryAfterMs = parseRetryAfterHeaderMs(res.headers.get('retry-after'));
    const cfCacheStatus = String(res.headers.get('cf-cache-status') || '').toUpperCase();
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();

    if (!res.ok) {
      return {
        ok: false,
        aborted: false,
        status: res.status,
        retryAfterMs,
        cfCacheStatus,
        contentType,
        json: null,
        error: `HTTP ${res.status}`
      };
    }

    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        aborted: false,
        status: res.status,
        retryAfterMs,
        cfCacheStatus,
        contentType,
        json: null,
        error: `Unexpected content-type: ${contentType || 'unknown'}`
      };
    }

    const json = await res.json();
    return {
      ok: true,
      aborted: false,
      status: res.status,
      retryAfterMs,
      cfCacheStatus,
      contentType,
      json,
      error: ''
    };
  } catch (err) {
    const aborted = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      ok: false,
      aborted,
      status: 0,
      retryAfterMs: 0,
      cfCacheStatus: '',
      contentType: '',
      json: null,
      error: aborted ? 'Aborted' : (err?.message || 'Archive fetch failed')
    };
  } finally {
    if (reqId) {
      redditHistoryRequests.delete(reqId);
    }
  }
}

async function proxyPostRewindFetch(rawUsername, rawMode, meta = {}) {
  const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  const mode = rawMode === 'posts' || rawMode === 'comments' ? rawMode : '';
  if (!username || !/^[A-Za-z0-9_-]+$/.test(username) || !mode) {
    return {
      ok: false,
      aborted: false,
      status: 0,
      retryAfterMs: 0,
      contentType: '',
      json: null,
      error: 'Invalid PostRewind parameters'
    };
  }

  const controller = new AbortController();
  const reqId = meta.requestId || '';
  if (reqId) {
    redditHistoryRequests.set(reqId, {
      controller,
      tabId: meta.tabId ?? null,
      runId: Number.isFinite(Number(meta.runId)) ? Number(meta.runId) : 0
    });
  }

  try {
    const res = await fetch(POSTREWIND_API_URL, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://postrewind.com',
        Referer: 'https://postrewind.com/reddit'
      },
      body: JSON.stringify({
        query: {
          platform: 'reddit',
          target: { kind: 'author', name: username },
          mode,
          display: { removedOnly: false }
        },
        cursor: null
      }),
      signal: controller.signal
    });
    const retryAfterMs = parseRetryAfterHeaderMs(res.headers.get('retry-after'));
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();

    if (!res.ok) {
      return {
        ok: false,
        aborted: false,
        status: res.status,
        retryAfterMs,
        contentType,
        json: null,
        error: `HTTP ${res.status}`
      };
    }

    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        aborted: false,
        status: res.status,
        retryAfterMs,
        contentType,
        json: null,
        error: `Unexpected content-type: ${contentType || 'unknown'}`
      };
    }

    const json = await res.json();
    return {
      ok: true,
      aborted: false,
      status: res.status,
      retryAfterMs,
      contentType,
      json,
      error: ''
    };
  } catch (err) {
    const aborted = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      ok: false,
      aborted,
      status: 0,
      retryAfterMs: 0,
      contentType: '',
      json: null,
      error: aborted ? 'Aborted' : (err?.message || 'PostRewind fetch failed')
    };
  } finally {
    if (reqId) {
      redditHistoryRequests.delete(reqId);
    }
  }
}

function normalizeWebSearchProvider(raw) {
  return raw === 'tavily' ? 'tavily' : 'exa';
}

function maskApiKeySuffix(key) {
  if (typeof key !== 'string') return '';
  const trimmed = key.trim();
  return trimmed.length >= 4 ? trimmed.slice(-4) : (trimmed ? trimmed : '');
}

function parseGenericTokenBatch(rawInput) {
  if (Array.isArray(rawInput)) {
    return [...new Set(rawInput.map((v) => String(v || '').trim()).filter(Boolean))];
  }
  return [...new Set(
    String(rawInput || '')
      .split(/[\s,]+/)
      .map((part) => part.trim())
      .filter(Boolean)
  )];
}

function normalizeGenericKeyState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    invalid: Boolean(src.invalid),
    lastError: typeof src.lastError === 'string' ? src.lastError : '',
    lastCheckedAt: Number(src.lastCheckedAt) || 0,
    lastUsedAt: Number(src.lastUsedAt) || 0
  };
}

function buildGenericPoolSummary(entries) {
  const tokens = entries.map((entry) => {
    const st = entry.state || normalizeGenericKeyState(null);
    const invalid = Boolean(st.invalid);
    const hasQuotaErr = !invalid && (st.lastError === 'HTTP 402' || st.lastError === 'HTTP 429');
    let stateKind = 'ok';
    let stateLabel = 'Ready';
    if (invalid) {
      stateKind = 'error';
      stateLabel = st.lastError || 'Invalid';
    } else if (hasQuotaErr) {
      stateKind = 'warn';
      stateLabel = st.lastError === 'HTTP 402' ? 'Quota / Billing (402)' : 'Rate limited (429)';
    }
    return {
      id: entry.id,
      index: entry.index,
      suffix: entry.suffix,
      invalid,
      stateKind,
      stateLabel,
      lastError: st.lastError,
      lastCheckedAt: st.lastCheckedAt,
      lastUsedAt: st.lastUsedAt
    };
  });
  const activeCount = tokens.filter((t) => !t.invalid).length;
  return {
    configured: tokens.length > 0,
    totalCount: tokens.length,
    activeCount,
    suffix: tokens[0]?.suffix || '',
    tokens
  };
}

let webSearchStorageQueue = Promise.resolve();

function queueWebSearchTask(taskFn) {
  const next = webSearchStorageQueue.then(taskFn, taskFn);
  webSearchStorageQueue = next.catch(() => {});
  return next;
}

async function hydrateKeyEntries(keys, rawStates) {
  const states = (rawStates && typeof rawStates === 'object') ? { ...rawStates } : {};
  const deduped = [...new Set(
    (Array.isArray(keys) ? keys : [])
      .map((k) => (typeof k === 'string' ? k.trim() : ''))
      .filter(Boolean)
  )];
  const entries = await Promise.all(deduped.map(async (token, idx) => {
    const id = await computeTokenId(token);
    return {
      token,
      id,
      index: idx + 1,
      suffix: maskApiKeySuffix(token),
      state: normalizeGenericKeyState(states[id])
    };
  }));
  return { keys: deduped, states, entries };
}

function selectActiveMirrorKey(entries) {
  const preferred = entries.find((e) => !e.state.invalid) || entries[0] || null;
  return preferred ? preferred.token : '';
}

async function readRedditWebSearchStoreUnsafe() {
  const res = await chrome.storage.local.get({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: null });
  const raw = res?.[REDDIT_WEBSEARCH_KEYS_STORAGE] || {};
  const legacyExa = typeof raw.exaKey === 'string' ? raw.exaKey.trim() : '';
  const legacyTavily = typeof raw.tavilyKey === 'string' ? raw.tavilyKey.trim() : '';

  let exaRawKeys = Array.isArray(raw.exaKeys) ? raw.exaKeys : [];
  let tavilyRawKeys = Array.isArray(raw.tavilyKeys) ? raw.tavilyKeys : [];
  let migrated = false;

  if (exaRawKeys.length === 0 && legacyExa) {
    exaRawKeys = [legacyExa];
    migrated = true;
  }
  if (tavilyRawKeys.length === 0 && legacyTavily) {
    tavilyRawKeys = [legacyTavily];
    migrated = true;
  }

  const exa = await hydrateKeyEntries(exaRawKeys, raw.exaStates);
  const tavily = await hydrateKeyEntries(tavilyRawKeys, raw.tavilyStates);
  const provider = normalizeWebSearchProvider(raw.provider);
  const nextObj = {
    provider,
    exaKey: selectActiveMirrorKey(exa.entries),
    tavilyKey: selectActiveMirrorKey(tavily.entries),
    exaKeys: exa.keys,
    tavilyKeys: tavily.keys,
    exaStates: exa.states,
    tavilyStates: tavily.states
  };

  if (migrated) {
    await chrome.storage.local.set({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: nextObj });
  }

  return {
    provider,
    exaKey: nextObj.exaKey,
    tavilyKey: nextObj.tavilyKey,
    exa,
    tavily
  };
}

function readRedditWebSearchStore() {
  return queueWebSearchTask(() => readRedditWebSearchStoreUnsafe());
}

function formatWebSearchConfig(store) {
  const exaSummary = buildGenericPoolSummary(store.exa?.entries || []);
  const tavilySummary = buildGenericPoolSummary(store.tavily?.entries || []);
  const activeSummary = store.provider === 'tavily' ? tavilySummary : exaSummary;
  return {
    ok: true,
    configured: activeSummary.configured,
    provider: store.provider,
    exaConfigured: exaSummary.configured,
    exaSuffix: exaSummary.suffix,
    exaTotalCount: exaSummary.totalCount,
    exaActiveCount: exaSummary.activeCount,
    exaTokens: exaSummary.tokens,
    tavilyConfigured: tavilySummary.configured,
    tavilySuffix: tavilySummary.suffix,
    tavilyTotalCount: tavilySummary.totalCount,
    tavilyActiveCount: tavilySummary.activeCount,
    tavilyTokens: tavilySummary.tokens
  };
}

function patchWebSearchKeyStateById(provider, keyId, patch) {
  if (!keyId || !patch || typeof patch !== 'object') return Promise.resolve();
  return queueWebSearchTask(async () => {
    const store = await readRedditWebSearchStoreUnsafe();
    const bucket = provider === 'tavily' ? store.tavily : store.exa;
    const target = bucket.entries.find((e) => e.id === keyId);
    if (!target) return;
    bucket.states[keyId] = {
      ...target.state,
      ...patch
    };
    const nextStore = {
      provider: store.provider,
      exaKey: provider === 'tavily' ? store.exaKey : selectActiveMirrorKey(store.exa.entries.map((e) => e.id === keyId ? { ...e, state: bucket.states[keyId] } : e)),
      tavilyKey: provider === 'tavily' ? selectActiveMirrorKey(store.tavily.entries.map((e) => e.id === keyId ? { ...e, state: bucket.states[keyId] } : e)) : store.tavilyKey,
      exaKeys: store.exa.keys,
      tavilyKeys: store.tavily.keys,
      exaStates: store.exa.states,
      tavilyStates: store.tavily.states
    };
    await chrome.storage.local.set({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: nextStore });
  }).catch(() => {});
}

async function getRedditWebSearchConfig() {
  const store = await readRedditWebSearchStore();
  return formatWebSearchConfig(store);
}

async function addRedditWebSearchKeys(rawProvider, rawInput, updateActiveProvider = false) {
  if (rawProvider !== 'exa' && rawProvider !== 'tavily') {
    return { ok: false, error: 'Unsupported search provider' };
  }
  const parsed = parseGenericTokenBatch(rawInput);
  if (parsed.length === 0) {
    return { ok: false, error: 'Enter one or more API keys.' };
  }
  for (const key of parsed) {
    if (/\s/.test(key)) {
      return { ok: false, error: 'API keys must not contain whitespace.' };
    }
  }

  return queueWebSearchTask(async () => {
    const store = await readRedditWebSearchStoreUnsafe();
    const bucket = rawProvider === 'tavily' ? store.tavily : store.exa;
    const existingSet = new Set(bucket.keys);
    const nextKeys = [...bucket.keys];
    const nextStates = { ...bucket.states };
    let addedCount = 0;

    for (const key of parsed) {
      const id = await computeTokenId(key);
      if (existingSet.has(key)) {
        nextStates[id] = {
          ...normalizeGenericKeyState(nextStates[id]),
          invalid: false,
          lastError: '',
          lastCheckedAt: Date.now()
        };
      } else {
        existingSet.add(key);
        nextKeys.push(key);
        nextStates[id] = normalizeGenericKeyState({ lastCheckedAt: Date.now() });
        addedCount += 1;
      }
    }

    const updatedBucket = await hydrateKeyEntries(nextKeys, nextStates);
    const nextProvider = updateActiveProvider ? rawProvider : store.provider;
    const nextExa = rawProvider === 'exa' ? updatedBucket : store.exa;
    const nextTavily = rawProvider === 'tavily' ? updatedBucket : store.tavily;
    const persisted = {
      provider: nextProvider,
      exaKey: selectActiveMirrorKey(nextExa.entries),
      tavilyKey: selectActiveMirrorKey(nextTavily.entries),
      exaKeys: nextExa.keys,
      tavilyKeys: nextTavily.keys,
      exaStates: nextExa.states,
      tavilyStates: nextTavily.states
    };
    await chrome.storage.local.set({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: persisted });
    return {
      ...formatWebSearchConfig({
        provider: nextProvider,
        exaKey: persisted.exaKey,
        tavilyKey: persisted.tavilyKey,
        exa: nextExa,
        tavily: nextTavily
      }),
      addedCount
    };
  });
}

async function removeRedditWebSearchKey(rawProvider, rawTokenId) {
  if (rawProvider !== 'exa' && rawProvider !== 'tavily') {
    return { ok: false, error: 'Unsupported search provider' };
  }
  const targetId = typeof rawTokenId === 'string' ? rawTokenId.trim() : '';
  return queueWebSearchTask(async () => {
    const store = await readRedditWebSearchStoreUnsafe();
    const bucket = rawProvider === 'tavily' ? store.tavily : store.exa;
    const keptEntries = bucket.entries.filter((e) => e.id !== targetId);
    const nextKeys = keptEntries.map((e) => e.token);
    const nextStates = {};
    for (const entry of keptEntries) {
      nextStates[entry.id] = bucket.states[entry.id] || entry.state;
    }
    const updatedBucket = await hydrateKeyEntries(nextKeys, nextStates);
    const nextExa = rawProvider === 'exa' ? updatedBucket : store.exa;
    const nextTavily = rawProvider === 'tavily' ? updatedBucket : store.tavily;
    const persisted = {
      provider: store.provider,
      exaKey: selectActiveMirrorKey(nextExa.entries),
      tavilyKey: selectActiveMirrorKey(nextTavily.entries),
      exaKeys: nextExa.keys,
      tavilyKeys: nextTavily.keys,
      exaStates: nextExa.states,
      tavilyStates: nextTavily.states
    };
    await chrome.storage.local.set({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: persisted });
    return formatWebSearchConfig({
      provider: store.provider,
      exaKey: persisted.exaKey,
      tavilyKey: persisted.tavilyKey,
      exa: nextExa,
      tavily: nextTavily
    });
  });
}

async function saveRedditWebSearchKey(rawProvider, rawKey) {
  if (rawProvider !== 'exa' && rawProvider !== 'tavily') {
    return { ok: false, error: 'Unsupported search provider' };
  }
  if (typeof rawKey === 'string') {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      return { ok: false, error: 'Enter an API key' };
    }
    return addRedditWebSearchKeys(rawProvider, trimmed, true);
  }
  return queueWebSearchTask(async () => {
    const store = await readRedditWebSearchStoreUnsafe();
    const persisted = {
      provider: rawProvider,
      exaKey: store.exaKey,
      tavilyKey: store.tavilyKey,
      exaKeys: store.exa.keys,
      tavilyKeys: store.tavily.keys,
      exaStates: store.exa.states,
      tavilyStates: store.tavily.states
    };
    await chrome.storage.local.set({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: persisted });
    return formatWebSearchConfig({
      ...store,
      provider: rawProvider
    });
  });
}

async function clearRedditWebSearchKey(rawProvider) {
  return queueWebSearchTask(async () => {
    const store = await readRedditWebSearchStoreUnsafe();
    const clearExa = rawProvider === 'exa' || (rawProvider !== 'tavily');
    const clearTavily = rawProvider === 'tavily' || (rawProvider !== 'exa');
    const nextExa = clearExa ? { keys: [], states: {}, entries: [] } : store.exa;
    const nextTavily = clearTavily ? { keys: [], states: {}, entries: [] } : store.tavily;
    const persisted = {
      provider: store.provider,
      exaKey: selectActiveMirrorKey(nextExa.entries),
      tavilyKey: selectActiveMirrorKey(nextTavily.entries),
      exaKeys: nextExa.keys,
      tavilyKeys: nextTavily.keys,
      exaStates: nextExa.states,
      tavilyStates: nextTavily.states
    };
    await chrome.storage.local.set({ [REDDIT_WEBSEARCH_KEYS_STORAGE]: persisted });
    return formatWebSearchConfig({
      provider: store.provider,
      exaKey: persisted.exaKey,
      tavilyKey: persisted.tavilyKey,
      exa: nextExa,
      tavily: nextTavily
    });
  });
}

async function proxyRedditWebSearchFetch(rawUsername, rawProvider, meta = {}) {
  const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  if (!username || !/^[A-Za-z0-9_-]+$/.test(username)) {
    return {
      ok: false,
      aborted: false,
      status: 0,
      retryAfterMs: 0,
      provider: normalizeWebSearchProvider(rawProvider),
      json: null,
      error: 'Invalid username'
    };
  }

  const store = await readRedditWebSearchStore();
  const provider = rawProvider === 'exa' || rawProvider === 'tavily' ? rawProvider : store.provider;
  const bucket = provider === 'tavily' ? store.tavily : store.exa;
  const candidates = bucket.entries.filter((e) => !e.state.invalid);
  if (candidates.length === 0) {
    return {
      ok: false,
      aborted: false,
      status: bucket.entries.length > 0 ? 401 : 0,
      retryAfterMs: 0,
      provider,
      json: null,
      error: bucket.entries.length > 0
        ? `All ${provider === 'tavily' ? 'Tavily' : 'Exa'} API keys are marked invalid`
        : `No ${provider === 'tavily' ? 'Tavily' : 'Exa'} API key configured`
    };
  }

  const controller = new AbortController();
  const reqId = meta.requestId || '';
  if (reqId) {
    redditHistoryRequests.set(reqId, {
      controller,
      tabId: meta.tabId ?? null,
      runId: Number.isFinite(Number(meta.runId)) ? Number(meta.runId) : 0
    });
  }

  try {
    const endpoint = provider === 'tavily' ? TAVILY_SEARCH_API_URL : EXA_SEARCH_API_URL;
    // Exa rejects includeDomains on type "lite"; omit type to use default "auto".
    const body = provider === 'tavily'
      ? JSON.stringify({
          query: `"${username}"`,
          include_domains: ['reddit.com'],
          search_depth: 'basic'
        })
      : JSON.stringify({
          query: `site:reddit.com "${username}"`,
          includeDomains: ['reddit.com'],
          contents: { highlights: true }
        });

    let lastFailure = null;
    for (const entry of candidates) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          aborted: true,
          status: 0,
          retryAfterMs: 0,
          provider,
          json: null,
          error: 'Aborted'
        };
      }
      const headers = provider === 'tavily'
        ? {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${entry.token}`
          }
        : {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'x-api-key': entry.token
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers,
        body,
        signal: controller.signal
      });
      const retryAfterMs = parseRetryAfterHeaderMs(res.headers.get('retry-after'));
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();

      if (!res.ok) {
        const errLabel = `HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) {
          await patchWebSearchKeyStateById(provider, entry.id, {
            invalid: true,
            lastError: errLabel,
            lastCheckedAt: Date.now()
          });
          lastFailure = {
            ok: false,
            aborted: false,
            status: res.status,
            retryAfterMs,
            provider,
            json: null,
            error: errLabel
          };
          continue;
        }
        if (res.status === 402 || res.status === 429) {
          await patchWebSearchKeyStateById(provider, entry.id, {
            lastError: errLabel,
            lastUsedAt: Date.now()
          });
          lastFailure = {
            ok: false,
            aborted: false,
            status: res.status,
            retryAfterMs,
            provider,
            json: null,
            error: errLabel
          };
          continue;
        }
        return {
          ok: false,
          aborted: false,
          status: res.status,
          retryAfterMs,
          provider,
          json: null,
          error: errLabel
        };
      }

      if (!contentType.includes('application/json')) {
        return {
          ok: false,
          aborted: false,
          status: res.status,
          retryAfterMs,
          provider,
          json: null,
          error: `Unexpected content-type: ${contentType || 'unknown'}`
        };
      }

      const json = await res.json();
      await patchWebSearchKeyStateById(provider, entry.id, {
        invalid: false,
        lastError: '',
        lastUsedAt: Date.now()
      });
      return {
        ok: true,
        aborted: false,
        status: res.status,
        retryAfterMs,
        provider,
        json,
        error: ''
      };
    }

    return lastFailure || {
      ok: false,
      aborted: false,
      status: 0,
      retryAfterMs: 0,
      provider,
      json: null,
      error: 'All API keys failed'
    };
  } catch (err) {
    const aborted = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      ok: false,
      aborted,
      status: 0,
      retryAfterMs: 0,
      provider,
      json: null,
      error: aborted ? 'Aborted' : (err?.message || 'Web search failed')
    };
  } finally {
    if (reqId) {
      redditHistoryRequests.delete(reqId);
    }
  }
}

let tregStorageQueue = Promise.resolve();

function queueTregTask(taskFn) {
  const next = tregStorageQueue.then(taskFn, taskFn);
  tregStorageQueue = next.catch(() => {});
  return next;
}

async function readTregPoolUnsafe() {
  const res = await chrome.storage.local.get({
    [TREG_KEYS_STORAGE]: [],
    [TREG_KEY_STATES_STORAGE]: {}
  });
  return hydrateKeyEntries(res[TREG_KEYS_STORAGE], res[TREG_KEY_STATES_STORAGE]);
}

function loadTregPool() {
  return queueTregTask(() => readTregPoolUnsafe());
}

function patchTregKeyStateById(keyId, patch) {
  if (!keyId || !patch || typeof patch !== 'object') return Promise.resolve();
  return queueTregTask(async () => {
    const { entries, states } = await readTregPoolUnsafe();
    const target = entries.find((e) => e.id === keyId);
    if (!target) return;
    states[keyId] = {
      ...target.state,
      ...patch
    };
    await chrome.storage.local.set({ [TREG_KEY_STATES_STORAGE]: states });
  }).catch(() => {});
}

async function getTregTokenStatus() {
  const { entries } = await loadTregPool();
  return { ok: true, ...buildGenericPoolSummary(entries) };
}

async function addTregTokens(rawInput) {
  const parsed = parseGenericTokenBatch(rawInput);
  if (parsed.length === 0) {
    return { ok: false, error: 'Enter one or more Treg tokens.' };
  }
  for (const token of parsed) {
    if (/\s/.test(token)) {
      return { ok: false, error: 'Treg tokens must not contain whitespace.' };
    }
  }

  return queueTregTask(async () => {
    const { keys, states } = await readTregPoolUnsafe();
    const existingSet = new Set(keys);
    const nextKeys = [...keys];
    const nextStates = { ...states };
    let addedCount = 0;

    for (const token of parsed) {
      const id = await computeTokenId(token);
      if (existingSet.has(token)) {
        nextStates[id] = {
          ...normalizeGenericKeyState(nextStates[id]),
          invalid: false,
          lastError: '',
          lastCheckedAt: Date.now()
        };
      } else {
        existingSet.add(token);
        nextKeys.push(token);
        nextStates[id] = normalizeGenericKeyState({ lastCheckedAt: Date.now() });
        addedCount += 1;
      }
    }

    await chrome.storage.local.set({
      [TREG_KEYS_STORAGE]: nextKeys,
      [TREG_KEY_STATES_STORAGE]: nextStates
    });
    const refreshed = await readTregPoolUnsafe();
    return {
      ok: true,
      addedCount,
      ...buildGenericPoolSummary(refreshed.entries)
    };
  });
}

async function removeTregToken(rawTokenId) {
  const targetId = typeof rawTokenId === 'string' ? rawTokenId.trim() : '';
  return queueTregTask(async () => {
    const { entries, states } = await readTregPoolUnsafe();
    const keptEntries = entries.filter((e) => e.id !== targetId);
    const nextKeys = keptEntries.map((e) => e.token);
    const nextStates = {};
    for (const entry of keptEntries) {
      nextStates[entry.id] = states[entry.id] || entry.state;
    }
    await chrome.storage.local.set({
      [TREG_KEYS_STORAGE]: nextKeys,
      [TREG_KEY_STATES_STORAGE]: nextStates
    });
    const refreshed = await readTregPoolUnsafe();
    return {
      ok: true,
      ...buildGenericPoolSummary(refreshed.entries)
    };
  });
}

async function clearTregTokens() {
  return queueTregTask(async () => {
    await chrome.storage.local.set({
      [TREG_KEYS_STORAGE]: [],
      [TREG_KEY_STATES_STORAGE]: {}
    });
    return {
      ok: true,
      ...buildGenericPoolSummary([])
    };
  });
}

async function proxyRedditTregFetch(rawUsername, rawMode, meta = {}) {
  const mode = rawMode === 'web-search' ? 'web-search' : 'reddit-posts';
  const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  if (!username || !/^[A-Za-z0-9_-]+$/.test(username)) {
    return {
      ok: false,
      aborted: false,
      status: 0,
      code: 'invalid_username',
      retryAfterMs: 0,
      mode,
      servedBy: '',
      costMicro: '',
      resultState: '',
      json: null,
      error: 'Invalid username'
    };
  }

  const { entries } = await loadTregPool();
  if (entries.length === 0) {
    return {
      ok: false,
      aborted: false,
      status: 401,
      code: 'missing_treg_token',
      retryAfterMs: 0,
      mode,
      servedBy: '',
      costMicro: '',
      resultState: '',
      json: null,
      error: 'No Treg token — set in Tokens window'
    };
  }
  const candidates = entries.filter((e) => !e.state.invalid);
  if (candidates.length === 0) {
    return {
      ok: false,
      aborted: false,
      status: 401,
      code: 'invalid_treg_token',
      retryAfterMs: 0,
      mode,
      servedBy: '',
      costMicro: '',
      resultState: '',
      json: null,
      error: 'All Treg tokens are marked invalid'
    };
  }

  const controller = new AbortController();
  const reqId = meta.requestId || '';
  if (reqId) {
    redditHistoryRequests.set(reqId, {
      controller,
      tabId: meta.tabId ?? null,
      runId: Number.isFinite(Number(meta.runId)) ? Number(meta.runId) : 0
    });
  }

  try {
    const endpointId = mode === 'web-search' ? 'treg.web.search:free' : 'treg.reddit.search.posts:free';
    const url = `${TREG_API_BASE}/${endpointId}`;
    const body = mode === 'web-search'
      ? JSON.stringify({ q: `site:reddit.com "${username}"`, contents: true })
      : JSON.stringify({ q: `author:${username}`, sort: 'new' });

    let lastFailure = null;
    for (const entry of candidates) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          aborted: true,
          status: 0,
          code: '',
          retryAfterMs: 0,
          mode,
          servedBy: '',
          costMicro: '',
          resultState: '',
          json: null,
          error: 'Aborted'
        };
      }

      const res = await fetch(url, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Treg-Token': entry.token
        },
        body,
        signal: controller.signal
      });
      const retryAfterMs = parseRetryAfterHeaderMs(res.headers.get('retry-after'));
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const servedBy = String(res.headers.get('x-treg-served-by') || '');
      const costMicro = String(res.headers.get('x-treg-cost-micro') || '');
      const resultState = String(res.headers.get('x-treg-result-state') || '');

      if (!res.ok) {
        const errLabel = `HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) {
          await patchTregKeyStateById(entry.id, {
            invalid: true,
            lastError: errLabel,
            lastCheckedAt: Date.now()
          });
          lastFailure = {
            ok: false,
            aborted: false,
            status: res.status,
            code: 'invalid_treg_token',
            retryAfterMs,
            mode,
            servedBy,
            costMicro,
            resultState,
            json: null,
            error: errLabel
          };
          continue;
        }
        if (res.status === 402 || res.status === 429) {
          await patchTregKeyStateById(entry.id, {
            lastError: errLabel,
            lastUsedAt: Date.now()
          });
          lastFailure = {
            ok: false,
            aborted: false,
            status: res.status,
            code: res.status === 402 ? 'quota_exhausted' : 'rate_limited',
            retryAfterMs,
            mode,
            servedBy,
            costMicro,
            resultState,
            json: null,
            error: errLabel
          };
          continue;
        }
        return {
          ok: false,
          aborted: false,
          status: res.status,
          code: '',
          retryAfterMs,
          mode,
          servedBy,
          costMicro,
          resultState,
          json: null,
          error: errLabel
        };
      }

      if (resultState === 'empty' && !contentType.includes('application/json')) {
        await patchTregKeyStateById(entry.id, {
          invalid: false,
          lastError: '',
          lastUsedAt: Date.now()
        });
        return {
          ok: true,
          aborted: false,
          status: res.status,
          code: '',
          retryAfterMs,
          mode,
          servedBy,
          costMicro,
          resultState,
          json: { output: [] },
          error: ''
        };
      }

      if (!contentType.includes('application/json')) {
        return {
          ok: false,
          aborted: false,
          status: res.status,
          code: '',
          retryAfterMs,
          mode,
          servedBy,
          costMicro,
          resultState,
          json: null,
          error: `Unexpected content-type: ${contentType || 'unknown'}`
        };
      }

      const json = await res.json();
      await patchTregKeyStateById(entry.id, {
        invalid: false,
        lastError: '',
        lastUsedAt: Date.now()
      });
      return {
        ok: true,
        aborted: false,
        status: res.status,
        code: '',
        retryAfterMs,
        mode,
        servedBy,
        costMicro,
        resultState,
        json,
        error: ''
      };
    }

    return lastFailure || {
      ok: false,
      aborted: false,
      status: 0,
      code: '',
      retryAfterMs: 0,
      mode,
      servedBy: '',
      costMicro: '',
      resultState: '',
      json: null,
      error: 'All Treg tokens failed'
    };
  } catch (err) {
    const aborted = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      ok: false,
      aborted,
      status: 0,
      code: '',
      retryAfterMs: 0,
      mode,
      servedBy: '',
      costMicro: '',
      resultState: '',
      json: null,
      error: aborted ? 'Aborted' : (err?.message || 'Treg fetch failed')
    };
  } finally {
    if (reqId) {
      redditHistoryRequests.delete(reqId);
    }
  }
}

let tokensWindowId = null;
let tokensTabId = null;
let tokensCreatingPromise = null;

if (chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === tokensWindowId) {
      tokensWindowId = null;
      tokensTabId = null;
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === tokensTabId) {
      tokensTabId = null;
      tokensWindowId = null;
    }
  });
}

function sendTokensMessageToTab(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { action: 'tokens_popup_show' }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp || null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function presentFallbackTokensWindow(preferredWindowId = null, insertIndex = null) {
  const pageUrl = chrome.runtime.getURL('tokens-window.html');

  const activateTab = async (tabObj) => {
    tokensTabId = tabObj.id ?? null;
    tokensWindowId = tabObj.windowId ?? null;
    if (tabObj.id != null) {
      await chrome.tabs.update(tabObj.id, { active: true }).catch(() => {});
      await sendTokensMessageToTab(tabObj.id);
    }
    if (tabObj.windowId != null) {
      await chrome.windows.update(tabObj.windowId, { focused: true }).catch(() => {});
    }
  };

  if (tokensTabId != null) {
    const existingTab = await chrome.tabs.get(tokensTabId).catch(() => null);
    if (existingTab) {
      await activateTab(existingTab);
      return;
    }
    tokensTabId = null;
    tokensWindowId = null;
  }

  try {
    const existingTabs = await chrome.tabs.query({ url: pageUrl });
    if (existingTabs && existingTabs.length > 0) {
      await activateTab(existingTabs[0]);
      return;
    }
  } catch {}

  if (tokensCreatingPromise) {
    await tokensCreatingPromise;
    return;
  }

  tokensCreatingPromise = (async () => {
    try {
      const createOpts = { url: pageUrl, active: true };
      if (preferredWindowId != null) createOpts.windowId = preferredWindowId;
      if (typeof insertIndex === 'number') createOpts.index = insertIndex;
      const createdTab = await chrome.tabs.create(createOpts);
      tokensTabId = createdTab?.id ?? null;
      tokensWindowId = createdTab?.windowId ?? null;
    } finally {
      tokensCreatingPromise = null;
    }
  })();

  await tokensCreatingPromise;
}

async function presentTokensPopup(targetTabId = null) {
  let tabId = targetTabId;
  if (tabId == null) {
    const activeTab = await getActiveTab();
    tabId = activeTab?.id ?? null;
  }
  if (tabId == null) {
    await presentFallbackTokensWindow();
    return;
  }

  let preferredWindowId = null;
  let insertIndex = null;

  try {
    const tab = await chrome.tabs.get(tabId);
    preferredWindowId = tab?.windowId ?? null;
    insertIndex = typeof tab?.index === 'number' ? tab.index + 1 : null;

    const rawUrl = tab?.url || tab?.pendingUrl || '';
    const isOurExtensionTab = rawUrl.startsWith(chrome.runtime.getURL(''));
    const isCustomNewTab = rawUrl === 'chrome://newtab/' || rawUrl === 'helium://newtab/' || rawUrl === 'about:newtab' || rawUrl.includes('newtab-page.html');
    const isWebPage = /^https?:\/\//i.test(rawUrl);

    if (!isOurExtensionTab && !isCustomNewTab && !isWebPage) {
      await presentFallbackTokensWindow(preferredWindowId, insertIndex);
      return;
    }

    let ack = await sendTokensMessageToTab(tabId);
    if ((!ack || !ack.shown) && isWebPage) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['tokens-popup.js']
        });
        ack = await sendTokensMessageToTab(tabId);
      } catch (injectErr) {
        console.debug('Unified Toolkit: cannot inject Tokens popup script, opening in tab:', injectErr);
        await presentFallbackTokensWindow(preferredWindowId, insertIndex);
        return;
      }
    }

    if (ack && ack.shown) {
      if (tokensTabId != null && tabId !== tokensTabId) {
        chrome.tabs.remove(tokensTabId).catch(() => {});
        tokensWindowId = null;
        tokensTabId = null;
      }
      return;
    }

    await presentFallbackTokensWindow(preferredWindowId, insertIndex);
  } catch (err) {
    console.debug('Unified Toolkit: Tokens popup presentation error:', err);
    await presentFallbackTokensWindow(preferredWindowId, insertIndex);
  }
}

let lookupHistoryWindowId = null;
let lookupHistoryTabId = null;
let lookupHistoryCreatingPromise = null;

if (chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === lookupHistoryWindowId) {
      lookupHistoryWindowId = null;
      lookupHistoryTabId = null;
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === lookupHistoryTabId) {
      lookupHistoryTabId = null;
      lookupHistoryWindowId = null;
    }
  });
}

function sendLookupHistoryMessageToTab(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { action: 'lookup_history_popup_show' }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp || null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function presentFallbackLookupHistoryWindow(preferredWindowId = null, insertIndex = null) {
  const pageUrl = chrome.runtime.getURL('lookup-history-window.html');

  const activateTab = async (tabObj) => {
    lookupHistoryTabId = tabObj.id ?? null;
    lookupHistoryWindowId = tabObj.windowId ?? null;
    if (tabObj.id != null) {
      await chrome.tabs.update(tabObj.id, { active: true }).catch(() => {});
      await sendLookupHistoryMessageToTab(tabObj.id);
    }
    if (tabObj.windowId != null) {
      await chrome.windows.update(tabObj.windowId, { focused: true }).catch(() => {});
    }
  };

  if (lookupHistoryTabId != null) {
    const existingTab = await chrome.tabs.get(lookupHistoryTabId).catch(() => null);
    if (existingTab) {
      await activateTab(existingTab);
      return;
    }
    lookupHistoryTabId = null;
    lookupHistoryWindowId = null;
  }

  try {
    const existingTabs = await chrome.tabs.query({ url: pageUrl });
    if (existingTabs && existingTabs.length > 0) {
      await activateTab(existingTabs[0]);
      return;
    }
  } catch {}

  if (lookupHistoryCreatingPromise) {
    await lookupHistoryCreatingPromise;
    return;
  }

  lookupHistoryCreatingPromise = (async () => {
    try {
      const createOpts = { url: pageUrl, active: true };
      if (preferredWindowId != null) createOpts.windowId = preferredWindowId;
      if (typeof insertIndex === 'number') createOpts.index = insertIndex;
      const createdTab = await chrome.tabs.create(createOpts);
      lookupHistoryTabId = createdTab?.id ?? null;
      lookupHistoryWindowId = createdTab?.windowId ?? null;
    } finally {
      lookupHistoryCreatingPromise = null;
    }
  })();

  await lookupHistoryCreatingPromise;
}

async function presentLookupHistoryPopup(targetTabId = null) {
  let tabId = targetTabId;
  if (tabId == null) {
    const activeTab = await getActiveTab();
    tabId = activeTab?.id ?? null;
  }
  if (tabId == null) {
    await presentFallbackLookupHistoryWindow();
    return;
  }

  let preferredWindowId = null;
  let insertIndex = null;

  try {
    const tab = await chrome.tabs.get(tabId);
    preferredWindowId = tab?.windowId ?? null;
    insertIndex = typeof tab?.index === 'number' ? tab.index + 1 : null;

    const rawUrl = tab?.url || tab?.pendingUrl || '';
    const isOurExtensionTab = rawUrl.startsWith(chrome.runtime.getURL(''));
    const isCustomNewTab = rawUrl === 'chrome://newtab/' || rawUrl === 'helium://newtab/' || rawUrl === 'about:newtab' || rawUrl.includes('newtab-page.html');
    const isWebPage = /^https?:\/\//i.test(rawUrl);

    if (!isOurExtensionTab && !isCustomNewTab && !isWebPage) {
      await presentFallbackLookupHistoryWindow(preferredWindowId, insertIndex);
      return;
    }

    let ack = await sendLookupHistoryMessageToTab(tabId);
    if ((!ack || !ack.shown) && isWebPage) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['lookup-history-popup.js']
        });
        ack = await sendLookupHistoryMessageToTab(tabId);
      } catch (injectErr) {
        console.debug('Unified Toolkit: cannot inject Lookups popup script, opening in tab:', injectErr);
        await presentFallbackLookupHistoryWindow(preferredWindowId, insertIndex);
        return;
      }
    }

    if (ack && ack.shown) {
      if (lookupHistoryTabId != null && tabId !== lookupHistoryTabId) {
        chrome.tabs.remove(lookupHistoryTabId).catch(() => {});
        lookupHistoryWindowId = null;
        lookupHistoryTabId = null;
      }
      return;
    }

    await presentFallbackLookupHistoryWindow(preferredWindowId, insertIndex);
  } catch (err) {
    console.debug('Unified Toolkit: Lookups popup presentation error:', err);
    await presentFallbackLookupHistoryWindow(preferredWindowId, insertIndex);
  }
}

// Track newly created background tabs awaiting URL commit before immediate discard
const pendingSleepTabIds = new Set();

function isCommittedSleepCandidate(tab) {
  return (
    Boolean(tab) &&
    !tab.active &&
    !tab.discarded &&
    !tab.pendingUrl &&
    typeof tab.url === 'string' &&
    /^https?:\/\//i.test(tab.url)
  );
}

async function openTabGroup(message, sender) {
  const focusUrl = typeof message?.focusUrl === 'string' ? message.focusUrl : '';
  const entries = Array.isArray(message?.tabs) ? message.tabs : [];
  const senderTabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
  const senderTab = senderTabId != null
    ? await chrome.tabs.get(senderTabId).catch(() => sender.tab)
    : null;
  const windowId = senderTab && senderTab.windowId != null ? senderTab.windowId : undefined;
  let fallbackIndex = senderTab && typeof senderTab.index === 'number' ? senderTab.index : null;

  const plannedTabs = [];
  if (focusUrl) {
    plannedTabs.push({ url: focusUrl, active: true, sleep: false });
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.url !== 'string' || !entry.url) continue;
    plannedTabs.push({
      url: entry.url,
      active: false,
      sleep: Boolean(entry.sleep)
    });
  }

  for (let i = 0; i < plannedTabs.length; i++) {
    const item = plannedTabs[i];
    const createProps = { url: item.url, active: item.active };
    if (windowId !== undefined) createProps.windowId = windowId;
    if (senderTabId != null) {
      const currentSender = await chrome.tabs.get(senderTabId).catch(() => null);
      if (currentSender && typeof currentSender.index === 'number') {
        createProps.index = currentSender.index;
        fallbackIndex = currentSender.index + 1;
      } else if (fallbackIndex !== null) {
        createProps.index = fallbackIndex;
        fallbackIndex += 1;
      }
    }

    const created = await chrome.tabs.create(createProps);
    if (item.sleep && created && created.id != null) {
      pendingSleepTabIds.add(created.id);
      const latest = await chrome.tabs.get(created.id).catch(() => created);
      if (isCommittedSleepCandidate(latest)) {
        pendingSleepTabIds.delete(created.id);
        chrome.tabs.discard(created.id).catch(() => {});
      }
    }
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!pendingSleepTabIds.has(tabId)) return;
  if (tab && tab.active) {
    pendingSleepTabIds.delete(tabId);
    return;
  }
  if (isCommittedSleepCandidate(tab)) {
    pendingSleepTabIds.delete(tabId);
    chrome.tabs.discard(tabId).catch(() => {});
    return;
  }
  if (changeInfo && changeInfo.status === 'complete') {
    pendingSleepTabIds.delete(tabId);
  }
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  if (activeInfo && activeInfo.tabId != null) {
    pendingSleepTabIds.delete(activeInfo.tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  pendingSleepTabIds.delete(tabId);
  abortRedditHistoryRequests(tabId, null);
});

const GATEWAY_PARAM_NAMES = ['q', 'url', 'dest', 'destination', 'target', 'u', 'redirect_uri', 'r', 'z', 'link'];

function unwrapGatewayUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  if (!rawUrl.includes('?') && !rawUrl.includes('&')) return null;
  if (!rawUrl.includes('http')) return null;
  try {
    const parsed = new URL(rawUrl);
    for (let i = 0; i < GATEWAY_PARAM_NAMES.length; i++) {
      const val = parsed.searchParams.get(GATEWAY_PARAM_NAMES[i]);
      if (val && /^https?:\/\//i.test(val)) {
        return val;
      }
    }
  } catch {}
  return null;
}

const forbiddenFetchHosts = new Set([
  'chromewebstore.google.com',
  'chrome.google.com',
  'clients2.google.com',
  'microsoftedge.microsoft.com',
  'accounts.google.com',
  'myaccount.google.com',
  'support.google.com',
  'mail.google.com',
  'login.microsoftonline.com',
  'account.microsoft.com',
  'appleid.apple.com'
]);

const KNOWN_SHORTENERS = new Set([
  'bit.ly', 't.co', 'tinyurl.com', 'is.gd', 'v.gd', 'amzn.to', 'buff.ly', 'ow.ly',
  'goo.gl', 'qr.ae', 'cutt.ly', 'rb.gy', 'shorturl.at', 'ift.tt', 'trib.al',
  'rebrand.ly', 'lnkd.in', 'linktr.ee', 'rotf.lol', 'tiny.cc', 'lmg.gg', 'redd.it',
  'spoti.fi', 'apple.co', 'w.wiki', 'wapo.st', 'nyti.ms', 'bit.do', 'shorte.st',
  'geni.us', 'a.co', 'snip.ly', 'snip.li', 't.ly', 'dub.sh', 'snip.to', 's.id'
]);

const SHORT_TLDS_REGEX = /\.(gg|ly|to|co|is|gd|cc|link|me|click|fi|ms|it|st|app|bio|us|sh|io|so|at|am|ws|nu|ee|ai|xyz|site)$/i;
const SHORT_SLUG_REGEX = /^\/[a-zA-Z0-9_\-\.]{1,25}\/?$/;

function isShortenerUrl(urlStr) {
  try {
    const url = new URL(urlStr);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = url.pathname;

    // Never fetch forbidden / internal / store / auth domains
    if (forbiddenFetchHosts.has(host)) return false;
    if (host.endsWith('.google.com') && host !== 'goo.gl') return false;
    if (host.endsWith('.microsoft.com') && host !== 'msft.it') return false;
    if (host.endsWith('.apple.com') && host !== 'apple.co') return false;

    if (shortenersSet.has(host)) return true;
    if (KNOWN_SHORTENERS.has(host)) return true;

    if (host.length <= 14 && SHORT_TLDS_REGEX.test(host) && SHORT_SLUG_REGEX.test(pathname)) {
      return true;
    }
  } catch {}
  return false;
}

async function resolveAndCleanShortUrl(rawUrl) {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
  await ensureUnshortenCacheInitialized();
  if (unshortenCache.has(rawUrl)) {
    const cachedClean = unshortenCache.get(rawUrl);
    unshortenCache.delete(rawUrl);
    unshortenCache.set(rawUrl, cachedClean);
    if (reverseUnshortenCache.has(cachedClean)) {
      reverseUnshortenCache.delete(cachedClean);
      reverseUnshortenCache.set(cachedClean, rawUrl);
    }
    return cachedClean;
  }

  try {
    let currentUrl = rawUrl;
    
    // Step 1: Unwrap outer platform gateway (YouTube, Google, Reddit, etc.)
    const unwrapped = unwrapGatewayUrl(currentUrl);
    if (unwrapped) currentUrl = unwrapped;

    let finalUrl = currentUrl;

    // Step 2: Only perform network resolution if the URL is an actual shortener (skips standard URLs, Web Store, etc.)
    if (isShortenerUrl(currentUrl)) {
      const requestHeaders = {
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'cross-site'
      };

      const headController = new AbortController();
      const headTimeoutId = setTimeout(() => headController.abort(), 2000);

      try {
        let res = await fetch(currentUrl, {
          method: 'HEAD',
          redirect: 'follow',
          headers: requestHeaders,
          signal: headController.signal
        });
        clearTimeout(headTimeoutId);
        
        if (res.url && res.url !== currentUrl) {
          finalUrl = res.url;
        } else if (!res.ok && res.status !== 404) {
          const getController = new AbortController();
          const getTimeoutId = setTimeout(() => getController.abort(), 2000);
          res = await fetch(currentUrl, {
            method: 'GET',
            redirect: 'follow',
            headers: requestHeaders,
            signal: getController.signal
          });
          clearTimeout(getTimeoutId);
          finalUrl = res.url || currentUrl;
          try { if (res.body?.cancel) res.body.cancel(); } catch {}
        } else {
          finalUrl = res.url || currentUrl;
        }
      } catch {
        clearTimeout(headTimeoutId);
        finalUrl = currentUrl;
      }

      // Check for nested inner gateway
      const secondUnwrap = unwrapGatewayUrl(finalUrl);
      if (secondUnwrap) finalUrl = secondUnwrap;
    }

    // Step 3: Sanitize through ClearURLs engine
    const cleanUrl = typeof cleanUrlWithClearUrls === 'function' ? cleanUrlWithClearUrls(finalUrl, clearUrlsData) : finalUrl;

    if (unshortenCache.size > 1000) {
      const oldestKey = unshortenCache.keys().next().value;
      const oldestVal = unshortenCache.get(oldestKey);
      unshortenCache.delete(oldestKey);
      if (oldestVal) reverseUnshortenCache.delete(oldestVal);
    }
    if (reverseUnshortenCache.size > 1000) {
      reverseUnshortenCache.delete(reverseUnshortenCache.keys().next().value);
    }
    unshortenCache.set(rawUrl, cleanUrl);
    reverseUnshortenCache.set(cleanUrl, rawUrl);
    persistUnshortenCache();

    return cleanUrl;
  } catch (e) {
    return rawUrl;
  }
}

async function toggleDarkMode(tabId) {
  if (!tabId) return;

  chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__DARK_MODE_INJECTED__
  }).then(async results => {
    if (results?.[0]?.result) {
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => window.__DARK_MODE_TOGGLE__()
      });
      if (res?.[0]) updateDomainMemory(tabId, res[0].result);
    } else {
      injectDarkMode(tabId);
      updateDomainMemory(tabId, true);
    }
  }).catch(console.error);
}

async function injectDarkMode(tabId) {
  chrome.scripting.insertCSS({ target: { tabId }, files: ['fast-inject.css'] });
  chrome.scripting.executeScript({ target: { tabId }, files: ['darkreader.js', 'autodark-init.js'] });
}

async function updateDomainMemory(tabId, isEnabled) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || tab.url.startsWith('chrome://') || tab.url.startsWith('https://chrome.google.com/webstore')) return;
    const hostname = new URL(tab.url).hostname.toLowerCase();
    if (!hostname) return;

    let { darkmode_domains = [] } = await chrome.storage.local.get('darkmode_domains');
    let changed = false;

    if (isEnabled) {
      if (!darkmode_domains.includes(hostname)) {
        darkmode_domains.push(hostname);
        changed = true;
      }
    } else {
      // When disabling dark mode on a domain/subdomain, remove exact match AND any matching parent domain
      const beforeLen = darkmode_domains.length;
      darkmode_domains = darkmode_domains.filter(d => {
        const lowerD = d.toLowerCase();
        return lowerD !== hostname && !hostname.endsWith('.' + lowerD) && !lowerD.endsWith('.' + hostname);
      });
      if (darkmode_domains.length !== beforeLen) {
        changed = true;
      }
    }

    if (changed) {
      await chrome.storage.local.set({ darkmode_domains });
      updateRegisteredDarkModeScript(darkmode_domains);
    }
  } catch {}
}

let darkScriptLock = Promise.resolve();

function updateRegisteredDarkModeScript(domains) {
  darkScriptLock = darkScriptLock.then(async () => {
    try {
      const existing = await chrome.scripting.getRegisteredContentScripts();
      const targetIds = ['dynamic-dark-mode', 'dynamic-dark-mode-css', 'dynamic-dark-mode-js'];
      const toUnregister = existing.map(s => s.id).filter(id => targetIds.includes(id));
      if (toUnregister.length) {
        await chrome.scripting.unregisterContentScripts({ ids: toUnregister });
      }
    } catch {}

    const validDomains = Array.isArray(domains) ? domains : [];
    if (validDomains.length) {
      const matches = validDomains.flatMap(d => {
        const base = d.replace(/^www\./, '');
        return [`*://${base}/*`, `*://*.${base}/*`];
      });

      try {
        await chrome.scripting.registerContentScripts([
          {
            id: 'dynamic-dark-mode-css',
            matches,
            css: ['fast-inject.css'],
            runAt: 'document_start'
          },
          {
            id: 'dynamic-dark-mode-js',
            matches,
            js: ['darkreader.js', 'autodark-init.js'],
            runAt: 'document_idle'
          }
        ]);
      } catch (e) {
        console.error('Failed to register dynamic dark mode script:', e);
      }
    }
  });
  return darkScriptLock;
}

// ============================================================================
// Hardware Telemetry Native Host Multiplexer (Singleton)
// ============================================================================
let nativeTelemetryPort = null;
const telemetryClients = new Set();
let lastTelemetryData = null;
let hostTeardownTimer = null;

globalThis.onDisplayTopologyChanged = () => {
  if (!nativeTelemetryPort || telemetryClients.size === 0) return;
  lastTelemetryData = null;
  dispatchNativeHostMessage({
    action: 'refresh_monitors',
    probeId: 0,
    contrast: internalDisplaySettings.contrast,
    gainR: internalDisplaySettings.gainR,
    gainG: internalDisplaySettings.gainG,
    gainB: internalDisplaySettings.gainB
  });
};

function cancelHostTeardown() {
  if (hostTeardownTimer) {
    clearTimeout(hostTeardownTimer);
    hostTeardownTimer = null;
  }
  try {
    chrome.alarms.clear('host_idle_teardown_alarm');
  } catch {}
}

function scheduleHostTeardown() {
  if (hostTeardownTimer || !nativeTelemetryPort) return;
  hostTeardownTimer = setTimeout(() => {
    if (telemetryClients.size === 0) {
      stopNativeTelemetry();
    }
    hostTeardownTimer = null;
  }, 10000);

  try {
    chrome.alarms.create('host_idle_teardown_alarm', {
      when: Date.now() + 10000
    });
  } catch {}
}

const internalDisplaySettings = {
  contrast: 50,
  gainR: 50,
  gainG: 50,
  gainB: 50
};
let vcpFeatureMasks = {};
let colorPresetCaps = {};
let inputSourceCaps = {};
let isInternalStorageHydrated = false;
let isVcpCacheHydrated = false;
let isTelemetryStorageHydrated = false;
let telemetryStorageReadyPromise = null;

function ensureTelemetryStorageHydrated() {
  if (isTelemetryStorageHydrated) return Promise.resolve();
  if (telemetryStorageReadyPromise) return telemetryStorageReadyPromise;

  const localPromise = new Promise((resolve) => {
    try {
      chrome.storage.local.get({
        internalContrast: 50,
        internalGainR: 50,
        internalGainG: 50,
        internalGainB: 50
      }, (res) => {
        if (!chrome.runtime.lastError && res) {
          if (typeof res.internalContrast === 'number') internalDisplaySettings.contrast = res.internalContrast;
          if (typeof res.internalGainR === 'number') internalDisplaySettings.gainR = res.internalGainR;
          if (typeof res.internalGainG === 'number') internalDisplaySettings.gainG = res.internalGainG;
          if (typeof res.internalGainB === 'number') internalDisplaySettings.gainB = res.internalGainB;
        }
        isInternalStorageHydrated = true;
        resolve();
      });
    } catch {
      isInternalStorageHydrated = true;
      resolve();
    }
  });

  const sessionPromise = new Promise((resolve) => {
    try {
      if (!chrome.storage?.local?.get) {
        isVcpCacheHydrated = true;
        resolve();
        return;
      }
      chrome.storage.local.get({ vcpFeatureMasks: {}, colorPresetCaps: {}, inputSourceCaps: {} }, (res) => {
        if (!chrome.runtime.lastError && res) {
          if (res.vcpFeatureMasks && typeof res.vcpFeatureMasks === 'object') {
            const clean = {};
            for (const [k, v] of Object.entries(res.vcpFeatureMasks)) {
              if (typeof k === 'string' && typeof v === 'number' && v >= 0) {
                clean[k] = v;
              }
            }
            vcpFeatureMasks = clean;
          }
          if (res.colorPresetCaps && typeof res.colorPresetCaps === 'object') {
            const cleanCaps = {};
            for (const [k, v] of Object.entries(res.colorPresetCaps)) {
              if (typeof k === 'string' && Array.isArray(v) && v.length > 0) {
                const nums = v.map(Number).filter(n => !isNaN(n) && n >= 0);
                if (nums.length > 0) cleanCaps[k] = nums;
              }
            }
            colorPresetCaps = cleanCaps;
          }
          if (res.inputSourceCaps && typeof res.inputSourceCaps === 'object') {
            const cleanInputs = {};
            for (const [k, v] of Object.entries(res.inputSourceCaps)) {
              if (typeof k === 'string' && Array.isArray(v) && v.length > 0) {
                const nums = v.map(Number).filter(n => !isNaN(n) && n >= 0);
                if (nums.length > 0) cleanInputs[k] = nums;
              }
            }
            inputSourceCaps = cleanInputs;
          }
        }
        isVcpCacheHydrated = true;
        resolve();
      });
    } catch {
      isVcpCacheHydrated = true;
      resolve();
    }
  });

  telemetryStorageReadyPromise = Promise.all([localPromise, sessionPromise]).then(() => {
    isTelemetryStorageHydrated = true;
  });
  return telemetryStorageReadyPromise;
}

ensureTelemetryStorageHydrated();

function recordInternalDisplaySetting(msg) {
  if (!msg || msg.action !== 'set_panel_control') return;
  const ctrl = String(msg.control || '').toLowerCase().replace(/_/g, '');
  const val = Number(msg.value);
  if (isNaN(val)) return;

  if (lastTelemetryData?.monitors) {
    const target = lastTelemetryData.monitors.find(m => m.id === msg.monitorId || m.pnpId === msg.monitorId || (msg.pnpId && m.pnpId === msg.pnpId));
    if (target && msg.control) {
      target[msg.control] = val;
    }
  }

  const isInternal = Boolean(
    msg.isInternal ||
    (lastTelemetryData?.monitors?.find(m => m.id === msg.monitorId || m.pnpId === msg.monitorId || (msg.pnpId && m.pnpId === msg.pnpId))?.isInternal)
  );

  if (!isInternal) return;

  const clamped = Math.max(0, Math.min(100, val));
  if (ctrl === 'contrast') {
    internalDisplaySettings.contrast = clamped;
    chrome.storage.local.set({ internalContrast: clamped });
  } else if (ctrl === 'gainr') {
    internalDisplaySettings.gainR = clamped;
    chrome.storage.local.set({ internalGainR: clamped });
  } else if (ctrl === 'gaing') {
    internalDisplaySettings.gainG = clamped;
    chrome.storage.local.set({ internalGainG: clamped });
  } else if (ctrl === 'gainb') {
    internalDisplaySettings.gainB = clamped;
    chrome.storage.local.set({ internalGainB: clamped });
  }
}

chrome.runtime.onConnect.addListener((clientPort) => {
  if (clientPort.name !== 'telemetry') return;

  cancelHostTeardown();
  telemetryClients.add(clientPort);

  clientPort.onMessage.addListener((msg) => {
    cancelHostTeardown();
    if (msg) {
      recordInternalDisplaySetting(msg);
      if (msg.action === 'probe_monitors' || msg.action === 'refresh_monitors') {
        if (typeof msg.contrast !== 'number') msg.contrast = internalDisplaySettings.contrast;
        if (typeof msg.gainR !== 'number') msg.gainR = internalDisplaySettings.gainR;
        if (typeof msg.gainG !== 'number') msg.gainG = internalDisplaySettings.gainG;
        if (typeof msg.gainB !== 'number') msg.gainB = internalDisplaySettings.gainB;
      }
      dispatchNativeHostMessage(msg);
    }
  });

  clientPort.onDisconnect.addListener(() => {
    telemetryClients.delete(clientPort);
    if (telemetryClients.size === 0) {
      scheduleHostTeardown();
    }
  });

  // Signal whether the native host is already warm and probed (within 10s teardown cooldown)
  // so clients skip flashing "Loading data..." when live telemetry wakes immediately.
  const isHostWarmAndProbed = Boolean(
    nativeTelemetryPort &&
    lastTelemetryData &&
    lastTelemetryData.hasProbed === true &&
    !lastTelemetryData.isProbing
  );
  const knownNativeHid = lastTelemetryData ? (lastTelemetryData.nativeHid === true) : null;
  try {
    clientPort.postMessage({
      telemetryStatus: isHostWarmAndProbed ? 'warm' : 'cold',
      nativeHid: knownNativeHid
    });
  } catch (e) {}

  // If host is active and warm, wake it immediately; otherwise wait for session/local hydration (~1ms on SW boot) before launch
  if (nativeTelemetryPort) {
    dispatchNativeHostMessage({ action: 'wake' });
  } else if (isTelemetryStorageHydrated) {
    startNativeTelemetry();
  } else {
    ensureTelemetryStorageHydrated().then(() => {
      if (telemetryClients.size > 0 && !nativeTelemetryPort) {
        startNativeTelemetry();
      } else if (telemetryClients.size > 0 && nativeTelemetryPort) {
        dispatchNativeHostMessage({ action: 'wake' });
      }
    });
  }
});

function startNativeTelemetry() {
  if (nativeTelemetryPort) return;

  try {
    nativeTelemetryPort = chrome.runtime.connectNative('com.gpu.telemetry');

    try {
      nativeTelemetryPort.postMessage({
        action: 'init_internal_display',
        contrast: internalDisplaySettings.contrast,
        gainR: internalDisplaySettings.gainR,
        gainG: internalDisplaySettings.gainG,
        gainB: internalDisplaySettings.gainB,
        vcpMasks: vcpFeatureMasks,
        colorPresetsMap: colorPresetCaps,
        inputSourcesMap: inputSourceCaps
      });
    } catch (e) {}

    while (queuedNativeMessages.length > 0) {
      const queued = queuedNativeMessages.shift();
      try {
        nativeTelemetryPort.postMessage(queued);
      } catch (e) {}
    }

    nativeTelemetryPort.onMessage.addListener((data) => {
      if (data && data.hidResponse) {
        for (const client of telemetryClients) {
          try {
            client.postMessage(data);
          } catch (e) {
            telemetryClients.delete(client);
          }
        }
        if (telemetryClients.size === 0) {
          scheduleHostTeardown();
        }
        return;
      }
      if (data && !data.error) {
        lastTelemetryData = data;
        if (data.hasProbed && !data.isProbing && Array.isArray(data.monitors)) {
          let maskChanged = false;
          let capsChanged = false;
          let inputsChanged = false;
          for (const m of data.monitors) {
            if (!m) continue;
            const key = m.pnpId || m.id;
            if (!key) continue;
            if (typeof m.vcpMask === 'number' && m.vcpMask >= 0 && vcpFeatureMasks[key] !== m.vcpMask) {
              vcpFeatureMasks[key] = m.vcpMask;
              maskChanged = true;
            }
            if (Array.isArray(m.colorPresets) && m.colorPresets.length > 0) {
              const prev = colorPresetCaps[key];
              const isSame = Array.isArray(prev) && prev.length === m.colorPresets.length && prev.every((v, idx) => v === m.colorPresets[idx]);
              if (!isSame) {
                colorPresetCaps[key] = [...m.colorPresets];
                capsChanged = true;
              }
            }
            if (Array.isArray(m.inputSources) && m.inputSources.length > 0) {
              const prev = inputSourceCaps[key];
              const isSame = Array.isArray(prev) && prev.length === m.inputSources.length && prev.every((v, idx) => v === m.inputSources[idx]);
              if (!isSame) {
                inputSourceCaps[key] = [...m.inputSources];
                inputsChanged = true;
              }
            }
          }
          if (maskChanged || capsChanged || inputsChanged) {
            const cacheUpdate = {};
            if (maskChanged) cacheUpdate.vcpFeatureMasks = { ...vcpFeatureMasks };
            if (capsChanged) cacheUpdate.colorPresetCaps = { ...colorPresetCaps };
            if (inputsChanged) cacheUpdate.inputSourceCaps = { ...inputSourceCaps };
            try {
              chrome.storage?.local?.set(cacheUpdate)?.catch?.(() => {});
            } catch {}
          }
        }
      }

      // Live dispatches remain immediate at 0ms latency
      for (const client of telemetryClients) {
        try {
          client.postMessage(data);
        } catch (e) {
          telemetryClients.delete(client);
        }
      }

      if (telemetryClients.size === 0) {
        scheduleHostTeardown();
      }
    });

    nativeTelemetryPort.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Host Disconnected';
      nativeTelemetryPort = null;
      lastTelemetryData = null;
      for (const client of telemetryClients) {
        try {
          client.postMessage({ error: true, message: err });
        } catch (e) {
          telemetryClients.delete(client);
        }
      }
    });

    if (telemetryClients.size === 0) {
      scheduleHostTeardown();
    }
  } catch (e) {
    nativeTelemetryPort = null;
    lastTelemetryData = null;
    for (const client of telemetryClients) {
      try {
        client.postMessage({ error: true, message: e.message || 'Host Launch Failed' });
      } catch (err) {}
    }
  }
}

function stopNativeTelemetry() {
  cancelHostTeardown();
  if (nativeTelemetryPort) {
    try {
      nativeTelemetryPort.disconnect();
    } catch (e) {}
    nativeTelemetryPort = null;
  }
  lastTelemetryData = null;
}

// ============================================================================
// AgentMail API v0 Orchestrator (US Production, Local Multi-Key Pool)
// ============================================================================
const AGENT_MAIL_API_BASE = 'https://api.agentmail.to/v0';
const AGENT_MAIL_KEY_STORAGE = 'agentMailApiKey';
const AGENT_MAIL_KEY_STATE_STORAGE = 'agentMailApiKeyState';
const AGENT_MAIL_KEYS_STORAGE = 'agentMailApiKeys';
const AGENT_MAIL_KEY_STATES_STORAGE = 'agentMailApiKeyStates';
const AGENT_MAIL_DELETE_POLL_INTERVAL_MS = 1000;
const AGENT_MAIL_DELETE_POLL_MAX_ATTEMPTS = 5;
const AGENT_MAIL_MAX_429_RETRIES = 3;

let fallbackAgentMailWindowId = null;
let fallbackAgentMailTabId = null;
let fallbackAgentMailCreatingPromise = null;
let agentMailStorageQueue = Promise.resolve();

if (chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === fallbackAgentMailWindowId) {
      fallbackAgentMailWindowId = null;
      fallbackAgentMailTabId = null;
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === fallbackAgentMailTabId) {
      fallbackAgentMailTabId = null;
      fallbackAgentMailWindowId = null;
    }
  });
}

function queueAgentMailTask(taskFn) {
  const next = agentMailStorageQueue.then(taskFn, taskFn);
  agentMailStorageQueue = next.catch(() => {});
  return next;
}

function getAgentMailKeySuffix(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  return k.length >= 4 ? k.slice(-4) : '';
}

function parseAgentMailKeyBatch(rawInput) {
  if (Array.isArray(rawInput)) {
    return [...new Set(rawInput.map((v) => String(v || '').trim()).filter(Boolean))];
  }
  return [...new Set(
    String(rawInput || '')
      .split(/[\s,]+/)
      .map((part) => part.trim())
      .filter(Boolean)
  )];
}

function normalizeAgentMailKeyState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    invalid: Boolean(src.invalid),
    lastError: typeof src.lastError === 'string' ? src.lastError : '',
    lastCheckedAt: Number(src.lastCheckedAt) || 0,
    username: typeof src.username === 'string' ? src.username.trim() : '',
    organizationId: typeof src.organizationId === 'string' ? src.organizationId.trim() : '',
    scopeType: typeof src.scopeType === 'string' ? src.scopeType.trim() : '',
    scopeId: typeof src.scopeId === 'string' ? src.scopeId.trim() : '',
    apiKeyId: typeof src.apiKeyId === 'string' ? src.apiKeyId.trim() : '',
    podId: typeof src.podId === 'string' ? src.podId.trim() : '',
    inboxId: typeof src.inboxId === 'string' ? src.inboxId.trim() : '',
    identitySource: typeof src.identitySource === 'string' ? src.identitySource : '',
    identityError: typeof src.identityError === 'string' ? src.identityError : '',
    identityFetchedAt: Number(src.identityFetchedAt) || 0
  };
}

function getAgentMailEntryDisplayName(entry) {
  const st = entry?.state || {};
  if (st.username) return st.username;
  if (st.inboxId) return st.inboxId;
  if (st.organizationId) return st.organizationId;
  return entry?.suffix ? `key-...${entry.suffix}` : 'AgentMail Key';
}

function buildAgentMailPoolSummary(entries) {
  const keys = entries.map((entry) => {
    const st = entry.state || normalizeAgentMailKeyState(null);
    const invalid = Boolean(st.invalid);
    const stateKind = invalid ? 'error' : 'ok';
    const stateLabel = invalid ? (st.lastError || 'Invalid key') : 'Ready';
    return {
      id: entry.id,
      index: entry.index,
      suffix: entry.suffix,
      username: getAgentMailEntryDisplayName(entry),
      organizationId: st.organizationId,
      scopeType: st.scopeType,
      scopeId: st.scopeId,
      apiKeyId: st.apiKeyId,
      podId: st.podId,
      inboxId: st.inboxId,
      identitySource: st.identitySource,
      identityError: st.identityError,
      identityFetchedAt: st.identityFetchedAt,
      invalid,
      stateKind,
      stateLabel,
      lastError: st.lastError,
      lastCheckedAt: st.lastCheckedAt
    };
  });

  const configured = keys.length > 0;
  const activeCount = keys.filter((k) => !k.invalid).length;
  const firstKey = keys[0] || null;
  let stateKind = 'ok';
  let stateLabel = 'Ready';
  if (!configured) {
    stateKind = 'warn';
    stateLabel = 'Not configured';
  } else if (activeCount === 0) {
    stateKind = 'error';
    stateLabel = firstKey?.lastError || 'All keys invalid';
  }

  return {
    ok: true,
    configured,
    totalCount: keys.length,
    activeCount,
    suffix: firstKey?.suffix || '',
    invalid: configured && activeCount === 0,
    stateKind,
    stateLabel,
    lastError: firstKey?.lastError || '',
    lastCheckedAt: firstKey?.lastCheckedAt || 0,
    keys
  };
}

function createAgentMailError(status, code, message, fix = '') {
  const err = new Error(message || `AgentMail API error (${status})`);
  err.isAgentMailError = true;
  err.status = status;
  err.code = code || '';
  err.fix = fix || '';
  return err;
}

function formatAgentMailError(err) {
  if (err && err.isAgentMailError) {
    return {
      ok: false,
      status: err.status || 0,
      code: err.code || '',
      error: err.message || 'AgentMail request failed.',
      fix: err.fix || ''
    };
  }
  return {
    ok: false,
    status: 0,
    code: '',
    error: err?.message || 'AgentMail request failed.',
    fix: ''
  };
}

async function readAgentMailPoolUnsafe() {
  const res = await chrome.storage.local.get({
    [AGENT_MAIL_KEYS_STORAGE]: [],
    [AGENT_MAIL_KEY_STATES_STORAGE]: {},
    [AGENT_MAIL_KEY_STORAGE]: '',
    [AGENT_MAIL_KEY_STATE_STORAGE]: {}
  });

  let keys = Array.isArray(res[AGENT_MAIL_KEYS_STORAGE])
    ? [...new Set(res[AGENT_MAIL_KEYS_STORAGE].map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean))]
    : [];
  const states = (res[AGENT_MAIL_KEY_STATES_STORAGE] && typeof res[AGENT_MAIL_KEY_STATES_STORAGE] === 'object')
    ? { ...res[AGENT_MAIL_KEY_STATES_STORAGE] }
    : {};

  // Seamless one-time migration from legacy single-key storage
  const legacyKey = typeof res[AGENT_MAIL_KEY_STORAGE] === 'string' ? res[AGENT_MAIL_KEY_STORAGE].trim() : '';
  if (keys.length === 0 && legacyKey) {
    const legacyState = normalizeAgentMailKeyState(res[AGENT_MAIL_KEY_STATE_STORAGE]);
    const legacyId = await computeTokenId(legacyKey);
    keys = [legacyKey];
    states[legacyId] = legacyState;
    await chrome.storage.local.set({
      [AGENT_MAIL_KEYS_STORAGE]: keys,
      [AGENT_MAIL_KEY_STATES_STORAGE]: states,
      [AGENT_MAIL_KEY_STORAGE]: '',
      [AGENT_MAIL_KEY_STATE_STORAGE]: {}
    });
  }

  const entries = await Promise.all(keys.map(async (key, idx) => {
    const id = await computeTokenId(key);
    return {
      token: key,
      id,
      index: idx + 1,
      suffix: getAgentMailKeySuffix(key),
      state: normalizeAgentMailKeyState(states[id])
    };
  }));

  return { keys, entries, states };
}

function loadAgentMailPool() {
  return queueAgentMailTask(() => readAgentMailPoolUnsafe());
}

function patchAgentMailKeyStateById(keyId, patch) {
  if (!keyId || !patch || typeof patch !== 'object') return Promise.resolve();
  return queueAgentMailTask(async () => {
    const { entries, states } = await readAgentMailPoolUnsafe();
    const target = entries.find((e) => e.id === keyId);
    if (!target) return;
    states[keyId] = {
      ...target.state,
      ...patch
    };
    await chrome.storage.local.set({ [AGENT_MAIL_KEY_STATES_STORAGE]: states });
  }).catch(() => {});
}

async function getAgentMailKeyStatus() {
  const { entries } = await loadAgentMailPool();
  return buildAgentMailPoolSummary(entries);
}

async function resolveAgentMailEntry(keyId = '') {
  const { entries } = await loadAgentMailPool();
  if (entries.length === 0) {
    throw createAgentMailError(401, 'missing_api_key', 'AgentMail API key is not configured.');
  }
  const wantedId = typeof keyId === 'string' ? keyId.trim() : '';
  if (wantedId) {
    const matched = entries.find((e) => e.id === wantedId);
    if (!matched) {
      throw createAgentMailError(404, 'missing_api_key', 'Selected API key is no longer in the pool.');
    }
    return matched;
  }
  return entries.find((e) => !e.state.invalid) || entries[0];
}

async function agentMailRequest(path, options = {}, keyOverride = null) {
  let apiKey = '';
  let resolvedKeyId = '';
  if (keyOverride != null) {
    apiKey = typeof keyOverride === 'string' ? keyOverride.trim() : '';
  } else {
    const entry = await resolveAgentMailEntry(options.keyId || '');
    apiKey = entry.token;
    resolvedKeyId = entry.id;
  }
  if (!apiKey) {
    throw createAgentMailError(401, 'missing_api_key', 'AgentMail API key is not configured.');
  }
  if (/\s/.test(apiKey)) {
    throw createAgentMailError(401, 'invalid_api_key', 'API key must not contain whitespace.');
  }

  const method = (options.method || 'GET').toUpperCase();
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json'
  };
  let body;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const url = `${AGENT_MAIL_API_BASE}${path}`;
  for (let attempt = 0; ; attempt++) {
    const resp = await fetch(url, { method, headers, body });

    if (resp.status === 429 && attempt < AGENT_MAIL_MAX_429_RETRIES) {
      const retryHeader = resp.headers.get('retry-after');
      const retrySec = Math.max(1, parseInt(retryHeader || '1', 10) || 1);
      await new Promise((resolve) => setTimeout(resolve, retrySec * 1000 * (2 ** attempt)));
      continue;
    }

    if (resp.status === 202 || resp.status === 204) {
      return { status: resp.status, data: null };
    }

    const contentType = resp.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const rawBody = await resp.text();
    let parsed = null;
    if (isJson && rawBody) {
      try {
        parsed = JSON.parse(rawBody);
      } catch {}
    }

    if (!resp.ok) {
      const code = parsed?.code || parsed?.name || parsed?.error?.code || '';
      const message = parsed?.message || parsed?.error?.message || `HTTP ${resp.status}`;
      const fix = parsed?.fix || parsed?.error?.fix || '';
      if (resp.status === 401 && resolvedKeyId) {
        await patchAgentMailKeyStateById(resolvedKeyId, {
          invalid: true,
          lastError: message,
          lastCheckedAt: Date.now()
        });
      }
      throw createAgentMailError(resp.status, code, message, fix);
    }

    return { status: resp.status, data: parsed };
  }
}

async function fetchAgentMailKeyIdentity(apiKey) {
  let organizationId = '';
  let scopeType = '';
  let scopeId = '';
  let apiKeyId = '';
  let podId = '';
  let inboxId = '';
  let username = '';
  let identitySource = '';
  let identityError = '';

  // 1. Who Am I endpoint: discovers scope, organization_id, and api_key_id
  try {
    const { data } = await agentMailRequest('/auth/me', { method: 'GET' }, apiKey);
    if (data && typeof data === 'object') {
      organizationId = typeof data.organization_id === 'string' ? data.organization_id.trim() : '';
      scopeType = typeof data.scope_type === 'string' ? data.scope_type.trim() : '';
      scopeId = typeof data.scope_id === 'string' ? data.scope_id.trim() : '';
      apiKeyId = typeof data.api_key_id === 'string' ? data.api_key_id.trim() : '';
      podId = typeof data.pod_id === 'string' ? data.pod_id.trim() : '';
      inboxId = typeof data.inbox_id === 'string' ? data.inbox_id.trim() : '';
    }
  } catch (err) {
    identityError = err?.message || 'Unable to query /auth/me';
  }

  // 2. Fetch the API key's human-readable name via GET /v0/api-keys/:api_key_id
  if (apiKeyId) {
    try {
      const { data } = await agentMailRequest(`/api-keys/${encodeURIComponent(apiKeyId)}`, { method: 'GET' }, apiKey);
      const keyName = typeof data?.name === 'string' ? data.name.trim() : '';
      if (keyName) {
        username = keyName;
        identitySource = 'api_key';
      }
    } catch (err) {
      if (!identityError) {
        identityError = err?.message || 'Unable to query API key name';
      }
    }
  }

  // 3. Fallback when /auth/me omitted api_key_id: match prefix against GET /v0/api-keys
  if (!username && !apiKeyId) {
    try {
      const { data } = await agentMailRequest('/api-keys?limit=100', { method: 'GET' }, apiKey);
      const list = Array.isArray(data?.api_keys) ? data.api_keys : [];
      const matched = list.find((item) => {
        const prefix = typeof item?.prefix === 'string' ? item.prefix.trim() : '';
        return prefix && apiKey.startsWith(prefix);
      });
      if (matched) {
        apiKeyId = typeof matched.api_key_id === 'string' ? matched.api_key_id.trim() : apiKeyId;
        const matchedName = typeof matched.name === 'string' ? matched.name.trim() : '';
        if (matchedName) {
          username = matchedName;
          identitySource = 'api_key_list';
        }
      }
    } catch (err) {
      if (!identityError) {
        identityError = err?.message || '';
      }
    }
  }

  // 4. Fallback chain for granular keys without api_key_read permission
  if (!username) {
    if (inboxId) {
      username = inboxId;
      identitySource = 'inbox_id';
    } else if (organizationId) {
      username = organizationId;
      identitySource = 'organization_id';
    } else {
      const suffix = getAgentMailKeySuffix(apiKey);
      username = suffix ? `key-...${suffix}` : 'AgentMail Key';
      identitySource = 'suffix';
    }
  }

  return {
    username,
    organizationId,
    scopeType,
    scopeId,
    apiKeyId,
    podId,
    inboxId,
    identitySource,
    identityError: (identitySource === 'api_key' || identitySource === 'api_key_list') ? '' : identityError,
    identityFetchedAt: Date.now()
  };
}

async function fetchAgentMailKeyIdentities(targetKeyId = '') {
  const { entries } = await loadAgentMailPool();
  if (entries.length === 0) {
    return buildAgentMailPoolSummary([]);
  }
  const filterId = typeof targetKeyId === 'string' ? targetKeyId.trim() : '';
  const targets = filterId ? entries.filter((e) => e.id === filterId) : entries;
  if (targets.length === 0) {
    return { ok: false, error: 'Selected API key not found in pool.' };
  }

  await Promise.allSettled(targets.map(async (entry) => {
    const identity = await fetchAgentMailKeyIdentity(entry.token);
    await patchAgentMailKeyStateById(entry.id, identity);
  }));

  const refreshed = await loadAgentMailPool();
  return buildAgentMailPoolSummary(refreshed.entries);
}

async function addAgentMailKeys(rawInput) {
  const parsed = parseAgentMailKeyBatch(rawInput);
  if (parsed.length === 0) {
    return { ok: false, error: 'Enter one or more AgentMail API keys.' };
  }

  const validResults = [];
  const failedResults = [];

  for (const apiKey of parsed) {
    const suffix = getAgentMailKeySuffix(apiKey);
    if (/\s/.test(apiKey)) {
      failedResults.push({ suffix, error: 'API key must not contain whitespace.' });
      continue;
    }
    try {
      await agentMailRequest('/inboxes?limit=1', { method: 'GET' }, apiKey);
      const identity = await fetchAgentMailKeyIdentity(apiKey);
      validResults.push({ apiKey, identity });
    } catch (err) {
      failedResults.push({
        suffix,
        status: err?.status || 0,
        code: err?.code || '',
        error: err?.message || 'Validation failed.'
      });
    }
  }

  if (validResults.length === 0) {
    const firstErr = failedResults[0];
    return {
      ok: false,
      status: firstErr?.status || 0,
      code: firstErr?.code || '',
      error: firstErr?.error || 'No valid AgentMail API keys provided.',
      failedKeys: failedResults
    };
  }

  const summary = await queueAgentMailTask(async () => {
    const { keys, states } = await readAgentMailPoolUnsafe();
    const existingSet = new Set(keys);
    const nextKeys = [...keys];
    const nextStates = { ...states };
    let addedCount = 0;
    let updatedCount = 0;

    for (const item of validResults) {
      const id = await computeTokenId(item.apiKey);
      const nextState = {
        ...normalizeAgentMailKeyState(nextStates[id]),
        ...item.identity,
        invalid: false,
        lastError: '',
        lastCheckedAt: Date.now()
      };
      nextStates[id] = nextState;
      if (existingSet.has(item.apiKey)) {
        updatedCount += 1;
      } else {
        existingSet.add(item.apiKey);
        nextKeys.push(item.apiKey);
        addedCount += 1;
      }
    }

    await chrome.storage.local.set({
      [AGENT_MAIL_KEYS_STORAGE]: nextKeys,
      [AGENT_MAIL_KEY_STATES_STORAGE]: nextStates
    });
    const refreshed = await readAgentMailPoolUnsafe();
    return {
      ...buildAgentMailPoolSummary(refreshed.entries),
      addedCount,
      updatedCount,
      failedKeys: failedResults
    };
  });

  return summary;
}

async function removeAgentMailKey(keyId) {
  const targetId = typeof keyId === 'string' ? keyId.trim() : '';
  return queueAgentMailTask(async () => {
    const { entries, states } = await readAgentMailPoolUnsafe();
    const keptEntries = entries.filter((e) => e.id !== targetId);
    const nextKeys = keptEntries.map((e) => e.token);
    const nextStates = {};
    for (const entry of keptEntries) {
      nextStates[entry.id] = states[entry.id] || entry.state;
    }
    await chrome.storage.local.set({
      [AGENT_MAIL_KEYS_STORAGE]: nextKeys,
      [AGENT_MAIL_KEY_STATES_STORAGE]: nextStates
    });
    const refreshed = await readAgentMailPoolUnsafe();
    return buildAgentMailPoolSummary(refreshed.entries);
  });
}

async function clearAgentMailKeys() {
  return queueAgentMailTask(async () => {
    await chrome.storage.local.set({
      [AGENT_MAIL_KEYS_STORAGE]: [],
      [AGENT_MAIL_KEY_STATES_STORAGE]: {},
      [AGENT_MAIL_KEY_STORAGE]: '',
      [AGENT_MAIL_KEY_STATE_STORAGE]: {}
    });
    return buildAgentMailPoolSummary([]);
  });
}

function sendAgentMailMessageToTab(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { action: 'agent_mail_popup_show' }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp || null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function presentFallbackAgentMailWindow(preferredWindowId = null, insertIndex = null) {
  const pageUrl = chrome.runtime.getURL('agent-mail-window.html');

  const activateTab = async (tabObj) => {
    fallbackAgentMailTabId = tabObj.id ?? null;
    fallbackAgentMailWindowId = tabObj.windowId ?? null;
    if (tabObj.id != null) {
      await chrome.tabs.update(tabObj.id, { active: true }).catch(() => {});
      await sendAgentMailMessageToTab(tabObj.id);
    }
    if (tabObj.windowId != null) {
      await chrome.windows.update(tabObj.windowId, { focused: true }).catch(() => {});
    }
  };

  if (fallbackAgentMailTabId != null) {
    const existingTab = await chrome.tabs.get(fallbackAgentMailTabId).catch(() => null);
    if (existingTab) {
      await activateTab(existingTab);
      return;
    }
    fallbackAgentMailWindowId = null;
    fallbackAgentMailTabId = null;
  }

  try {
    const existingTabs = await chrome.tabs.query({ url: pageUrl });
    if (existingTabs && existingTabs.length > 0) {
      await activateTab(existingTabs[0]);
      return;
    }
  } catch {}

  if (fallbackAgentMailCreatingPromise) {
    await fallbackAgentMailCreatingPromise;
    return;
  }

  fallbackAgentMailCreatingPromise = (async () => {
    try {
      const createOpts = { url: pageUrl, active: true };
      if (preferredWindowId != null) {
        createOpts.windowId = preferredWindowId;
      }
      if (typeof insertIndex === 'number') {
        createOpts.index = insertIndex;
      }
      const createdTab = await chrome.tabs.create(createOpts);
      fallbackAgentMailTabId = createdTab?.id ?? null;
      fallbackAgentMailWindowId = createdTab?.windowId ?? null;
    } catch (err) {
      console.warn('Unified Toolkit: failed to open AgentMail tab:', err);
    } finally {
      fallbackAgentMailCreatingPromise = null;
    }
  })();

  await fallbackAgentMailCreatingPromise;
}

async function presentAgentMailPopup(targetTabId = null) {
  let tabId = targetTabId;
  if (tabId == null) {
    const activeTab = await getActiveTab();
    tabId = activeTab?.id ?? null;
  }
  if (tabId == null) {
    await presentFallbackAgentMailWindow();
    return;
  }

  let preferredWindowId = null;
  let insertIndex = null;

  try {
    const tab = await chrome.tabs.get(tabId);
    preferredWindowId = tab?.windowId ?? null;
    insertIndex = typeof tab?.index === 'number' ? tab.index + 1 : null;

    const rawUrl = tab?.url || tab?.pendingUrl || '';
    const isOurExtensionTab = rawUrl.startsWith(chrome.runtime.getURL(''));
    const isCustomNewTab = rawUrl === 'chrome://newtab/' || rawUrl === 'helium://newtab/' || rawUrl === 'about:newtab' || rawUrl.includes('newtab-page.html');
    const isWebPage = /^https?:\/\//i.test(rawUrl);

    if (!isOurExtensionTab && !isCustomNewTab && !isWebPage) {
      await presentFallbackAgentMailWindow(preferredWindowId, insertIndex);
      return;
    }

    let ack = await sendAgentMailMessageToTab(tabId);
    if ((!ack || !ack.shown) && isWebPage) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['agent-mail-popup.js']
        });
        ack = await sendAgentMailMessageToTab(tabId);
      } catch (injectErr) {
        console.warn('Unified Toolkit: cannot inject AgentMail popup script, opening in tab:', injectErr);
        await presentFallbackAgentMailWindow(preferredWindowId, insertIndex);
        return;
      }
    }

    if (ack && ack.shown) {
      if (fallbackAgentMailTabId != null && tabId !== fallbackAgentMailTabId) {
        chrome.tabs.remove(fallbackAgentMailTabId).catch(() => {});
        fallbackAgentMailWindowId = null;
        fallbackAgentMailTabId = null;
      }
      return;
    }

    await presentFallbackAgentMailWindow(preferredWindowId, insertIndex);
  } catch (err) {
    console.warn('Unified Toolkit: AgentMail popup presentation error:', err);
    await presentFallbackAgentMailWindow(preferredWindowId, insertIndex);
  }
}

async function agentMailListInboxesForEntry(entry) {
  const inboxes = [];
  let pageToken = '';

  do {
    const qs = new URLSearchParams();
    qs.set('limit', '100');
    if (pageToken) qs.set('page_token', pageToken);
    const { data } = await agentMailRequest(`/inboxes?${qs.toString()}`, { method: 'GET' }, entry.token);
    if (Array.isArray(data?.inboxes)) {
      inboxes.push(...data.inboxes);
    }
    pageToken = typeof data?.next_page_token === 'string' && data.next_page_token ? data.next_page_token : '';
  } while (pageToken);

  return inboxes;
}

async function agentMailListInboxes() {
  const { entries } = await loadAgentMailPool();
  if (entries.length === 0) {
    throw createAgentMailError(401, 'missing_api_key', 'AgentMail API key is not configured.');
  }

  const results = await Promise.all(entries.map(async (entry) => {
    let statePatch = {};
    let identity = null;
    if (!entry.state.username || !entry.state.identityFetchedAt) {
      identity = await fetchAgentMailKeyIdentity(entry.token);
      statePatch = { ...identity };
    }

    try {
      const rawInboxes = await agentMailListInboxesForEntry(entry);
      const nextState = {
        ...entry.state,
        ...statePatch,
        invalid: false,
        lastError: '',
        lastCheckedAt: Date.now()
      };
      await patchAgentMailKeyStateById(entry.id, nextState);

      const displayName = getAgentMailEntryDisplayName({ ...entry, state: nextState });
      const annotatedInboxes = rawInboxes.map((inbox) => ({
        ...inbox,
        keyId: entry.id,
        keySuffix: entry.suffix,
        keyUsername: displayName
      }));

      return {
        ok: true,
        keyId: entry.id,
        index: entry.index,
        suffix: entry.suffix,
        username: displayName,
        organizationId: nextState.organizationId,
        scopeType: nextState.scopeType,
        identitySource: nextState.identitySource,
        identityError: nextState.identityError,
        invalid: false,
        error: '',
        inboxes: annotatedInboxes
      };
    } catch (err) {
      const errMsg = err?.message || 'Failed to load inboxes.';
      const isAuthErr = err?.status === 401;
      const nextState = {
        ...entry.state,
        ...statePatch,
        ...(isAuthErr ? { invalid: true } : {}),
        lastError: errMsg,
        lastCheckedAt: Date.now()
      };
      await patchAgentMailKeyStateById(entry.id, nextState);

      return {
        ok: false,
        keyId: entry.id,
        index: entry.index,
        suffix: entry.suffix,
        username: getAgentMailEntryDisplayName({ ...entry, state: nextState }),
        organizationId: nextState.organizationId,
        scopeType: nextState.scopeType,
        identitySource: nextState.identitySource,
        identityError: nextState.identityError,
        invalid: Boolean(nextState.invalid),
        status: err?.status || 0,
        error: errMsg,
        inboxes: []
      };
    }
  }));

  const allInboxes = results.flatMap((group) => group.inboxes);
  const keyErrors = results
    .filter((group) => !group.ok)
    .map((group) => ({
      keyId: group.keyId,
      username: group.username,
      suffix: group.suffix,
      status: group.status || 0,
      error: group.error
    }));
  const refreshedPool = await getAgentMailKeyStatus();

  if (results.every((group) => !group.ok)) {
    return {
      ok: false,
      status: keyErrors[0]?.status || 0,
      error: keyErrors.map((e) => `${e.username} (...${e.suffix}): ${e.error}`).join(' | ') || 'Failed to load inboxes.',
      inboxes: [],
      keyGroups: results,
      keyErrors,
      pool: refreshedPool
    };
  }

  return {
    ok: true,
    inboxes: allInboxes,
    keyGroups: results,
    keyErrors,
    pool: refreshedPool
  };
}

async function agentMailCreateInbox(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const body = {};
  const username = typeof opts.username === 'string' ? opts.username.trim() : '';
  const displayName = typeof opts.displayName === 'string' ? opts.displayName.trim() : '';
  const pauseAt = typeof opts.pauseAt === 'string' ? opts.pauseAt.trim() : '';
  const keyId = typeof opts.keyId === 'string' ? opts.keyId.trim() : '';

  if (username) body.username = username;
  if (displayName) body.display_name = displayName;
  if (pauseAt) {
    const parsedDate = new Date(pauseAt);
    if (Number.isNaN(parsedDate.getTime())) {
      return { ok: false, error: 'Invalid pause_at date/time.' };
    }
    body.pause_at = parsedDate.toISOString();
  }

  const entry = await resolveAgentMailEntry(keyId);
  const { data } = await agentMailRequest('/inboxes', { method: 'POST', body }, entry.token);
  return {
    ok: true,
    inbox: {
      ...data,
      keyId: entry.id,
      keySuffix: entry.suffix,
      keyUsername: getAgentMailEntryDisplayName(entry)
    }
  };
}

async function agentMailUpdateInbox(inboxId, patch = {}, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  if (!id) return { ok: false, error: 'Missing inbox ID.' };
  const p = patch && typeof patch === 'object' ? patch : {};
  const body = {};

  if (p.status === 'active' || p.status === 'paused') {
    body.status = p.status;
  }
  if (typeof p.displayName === 'string') {
    body.display_name = p.displayName.trim();
  }
  if (p.pauseAt === null) {
    body.pause_at = null;
  } else if (typeof p.pauseAt === 'string' && p.pauseAt.trim()) {
    const parsedDate = new Date(p.pauseAt.trim());
    if (Number.isNaN(parsedDate.getTime())) {
      return { ok: false, error: 'Invalid pause_at date/time.' };
    }
    body.pause_at = parsedDate.toISOString();
  }

  if (Object.keys(body).length === 0) {
    return { ok: false, error: 'No update fields provided.' };
  }

  const { data } = await agentMailRequest(`/inboxes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body,
    keyId
  });
  return { ok: true, inbox: data };
}

async function agentMailDeleteInbox(inboxId, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  if (!id) return { ok: false, error: 'Missing inbox ID.' };

  const encodedId = encodeURIComponent(id);
  const { status } = await agentMailRequest(`/inboxes/${encodedId}`, { method: 'DELETE', keyId });

  if (status === 202) {
    // Poll GET /v0/inboxes/:inbox_id until 404 (max 5 attempts, 5s total)
    for (let attempt = 1; attempt <= AGENT_MAIL_DELETE_POLL_MAX_ATTEMPTS; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, AGENT_MAIL_DELETE_POLL_INTERVAL_MS));
      try {
        await agentMailRequest(`/inboxes/${encodedId}`, { method: 'GET', keyId });
      } catch (err) {
        if (err && err.isAgentMailError && err.status === 404) {
          return { ok: true, deleted: true, inboxId: id };
        }
        if (err && err.isAgentMailError && err.code === 'resource_deleting') {
          continue;
        }
        throw err;
      }
    }
    return { ok: true, deleted: false, status: 'deleting', inboxId: id };
  }

  return { ok: true, deleted: true, inboxId: id };
}

async function agentMailListMessages(inboxId, filters = {}, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  if (!id) return { ok: false, error: 'Missing inbox ID.' };
  const f = filters && typeof filters === 'object' ? filters : {};
  const messages = [];
  let pageToken = '';

  do {
    const qs = new URLSearchParams();
    qs.set('limit', '100');
    if (f.includeSpam) qs.set('include_spam', 'true');
    if (f.includeTrash) qs.set('include_trash', 'true');
    if (f.includeBlocked) qs.set('include_blocked', 'true');
    if (f.includeUnauthenticated) qs.set('include_unauthenticated', 'true');
    if (pageToken) qs.set('page_token', pageToken);

    const { data } = await agentMailRequest(`/inboxes/${encodeURIComponent(id)}/messages?${qs.toString()}`, { keyId });
    if (Array.isArray(data?.messages)) {
      messages.push(...data.messages);
    }
    pageToken = typeof data?.next_page_token === 'string' && data.next_page_token ? data.next_page_token : '';
  } while (pageToken);

  return { ok: true, messages };
}

async function agentMailSearchMessages(inboxId, query, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  const q = typeof query === 'string' ? query.trim() : '';
  if (!id) return { ok: false, error: 'Missing inbox ID.' };
  if (!q) return agentMailListMessages(id, {}, keyId);

  const messages = [];
  let pageToken = '';

  do {
    const qs = new URLSearchParams();
    qs.set('q', q);
    qs.set('limit', '100');
    if (pageToken) qs.set('page_token', pageToken);

    const { data } = await agentMailRequest(`/inboxes/${encodeURIComponent(id)}/messages/search?${qs.toString()}`, { keyId });
    if (Array.isArray(data?.messages)) {
      messages.push(...data.messages);
    }
    pageToken = typeof data?.next_page_token === 'string' && data.next_page_token ? data.next_page_token : '';
  } while (pageToken);

  return { ok: true, messages };
}

async function agentMailGetMessage(inboxId, messageId, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  const msgId = typeof messageId === 'string' ? messageId.trim() : '';
  if (!id || !msgId) return { ok: false, error: 'Missing inbox or message ID.' };

  const { data } = await agentMailRequest(
    `/inboxes/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}`,
    { keyId }
  );
  return { ok: true, message: data };
}

async function agentMailDeleteMessage(inboxId, messageId, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  const msgId = typeof messageId === 'string' ? messageId.trim() : '';
  if (!id || !msgId) return { ok: false, error: 'Missing inbox or message ID.' };

  await agentMailRequest(
    `/inboxes/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'DELETE', keyId }
  );
  return { ok: true, messageId: msgId };
}

async function agentMailDeleteThread(inboxId, threadId, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  const thrId = typeof threadId === 'string' ? threadId.trim() : '';
  if (!id || !thrId) return { ok: false, error: 'Missing inbox or thread ID.' };

  await agentMailRequest(
    `/inboxes/${encodeURIComponent(id)}/threads/${encodeURIComponent(thrId)}`,
    { method: 'DELETE', keyId }
  );
  return { ok: true, threadId: thrId };
}

function parseAgentMailAddressList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s || '').trim()).filter(Boolean);
  }
  return String(raw || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function agentMailSendMessage(inboxId, payload = {}, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  if (!id) return { ok: false, error: 'Missing inbox ID.' };
  const p = payload && typeof payload === 'object' ? payload : {};
  const to = parseAgentMailAddressList(p.to);
  if (to.length === 0) return { ok: false, error: 'Enter at least one recipient address.' };

  const body = { to: to.length === 1 ? to[0] : to };
  const cc = parseAgentMailAddressList(p.cc);
  const bcc = parseAgentMailAddressList(p.bcc);
  if (cc.length > 0) body.cc = cc.length === 1 ? cc[0] : cc;
  if (bcc.length > 0) body.bcc = bcc.length === 1 ? bcc[0] : bcc;
  if (typeof p.subject === 'string' && p.subject.trim()) body.subject = p.subject.trim();
  if (typeof p.text === 'string' && p.text.length > 0) body.text = p.text;
  if (typeof p.html === 'string' && p.html.length > 0) body.html = p.html;

  const { data } = await agentMailRequest(
    `/inboxes/${encodeURIComponent(id)}/messages/send`,
    { method: 'POST', body, keyId }
  );
  return { ok: true, result: data };
}

async function agentMailReplyMessage(inboxId, messageId, payload = {}, keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  const msgId = typeof messageId === 'string' ? messageId.trim() : '';
  if (!id || !msgId) return { ok: false, error: 'Missing inbox or message ID.' };
  const p = payload && typeof payload === 'object' ? payload : {};
  const body = {};

  const to = parseAgentMailAddressList(p.to);
  const cc = parseAgentMailAddressList(p.cc);
  const bcc = parseAgentMailAddressList(p.bcc);
  if (to.length > 0) body.to = to.length === 1 ? to[0] : to;
  if (cc.length > 0) body.cc = cc.length === 1 ? cc[0] : cc;
  if (bcc.length > 0) body.bcc = bcc.length === 1 ? bcc[0] : bcc;
  if (typeof p.replyAll === 'boolean') body.reply_all = p.replyAll;
  if (typeof p.text === 'string' && p.text.length > 0) body.text = p.text;
  if (typeof p.html === 'string' && p.html.length > 0) body.html = p.html;

  if (!body.text && !body.html) {
    return { ok: false, error: 'Reply body cannot be empty.' };
  }

  const { data } = await agentMailRequest(
    `/inboxes/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}/reply`,
    { method: 'POST', body, keyId }
  );
  return { ok: true, result: data };
}

async function agentMailDownloadAttachment(inboxId, messageId, attachmentId, mode = 'file', keyId = '') {
  const id = typeof inboxId === 'string' ? inboxId.trim() : '';
  const msgId = typeof messageId === 'string' ? messageId.trim() : '';
  const attId = typeof attachmentId === 'string' ? attachmentId.trim() : '';
  if (!id || !msgId || !attId) return { ok: false, error: 'Missing attachment identifiers.' };

  const { data } = await agentMailRequest(
    `/inboxes/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}/attachments/${encodeURIComponent(attId)}`,
    { keyId }
  );

  const rawUrl = mode === 'text' ? data?.text_url : data?.download_url;
  if (typeof rawUrl !== 'string' || !rawUrl) {
    return { ok: false, error: mode === 'text' ? 'No extracted text available.' : 'Attachment download URL missing.' };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Invalid attachment URL returned.' };
  }
  if (parsedUrl.protocol !== 'https:') {
    return { ok: false, error: 'Refused non-HTTPS attachment URL.' };
  }

  await chrome.tabs.create({ url: parsedUrl.href, active: false });
  return { ok: true, filename: data?.filename || '', expiresAt: data?.expires_at || '' };
}

