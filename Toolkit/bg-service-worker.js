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

  const REMOTE_URL = 'https://raw.githubusercontent.com/HauseMasterZ/chromium-extensions-toolkit/main/Toolkit/clearurls-rules.json';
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

  const REPO_URL = 'https://raw.githubusercontent.com/HauseMasterZ/chromium-extensions-toolkit/main/Toolkit/shorteners-rules.json';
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
    url: 'ocr-offscreen.html',
    reasons: ['WORKERS', 'BLOBS', 'CLIPBOARD'],
    justification: 'Run offline Tesseract.js WASM OCR engine and clipboard operations'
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

let phoneLookupSeq = 0;
let phonePopupUpdateSeq = 0;
let activePhoneLookup = null;
let latestPhonePopupPayload = null;
let latestPhoneLookupSession = null;
let fallbackLookupWindowId = null;
let fallbackLookupTabId = null;
let fallbackLookupCreatingPromise = null;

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

  return { ok: true, items, elapsedMs: Date.now() - startedAt };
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
  const pool = await loadTokenPool();
  const entries = pool.entries;
  const initialSummary = buildSanitizedPoolSummary(entries);
  const initialEligible = getBaseEligibleEntries(entries);
  const retryAction = isExtraInfo ? 'phone_lookup_extra_info' : 'phone_lookup_start';
  const buildAccumulatedText = () => session.sections.join('\n\n');

  if (initialEligible.length === 0) {
    await presentPhoneLookupPopup(targetTabId, {
      jobId: session.jobId,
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
      error: initialSummary.configured
        ? 'All stored Apify tokens are invalid or quota-exhausted. Add a valid key below.'
        : 'Paste one or more Apify API tokens below (from console.apify.com > Settings > API & Integrations).'
    });
    return;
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
    const preservedText = buildAccumulatedText();
    const text = preservedText ? `${preservedText}\n\n[${stageMsg}]` : stageMsg;
    presentPhoneLookupPopup(targetTabId, {
      jobId: session.jobId,
      phone: session.displayPhone,
      status: 'loading',
      hasMoreInfo: false,
      preservedText,
      meta,
      text
    }).catch(() => {});
  };

  const pushStageSuccess = (secStr) => {
    const hasMoreInfo = session.nextStageIndex < LOOKUP_STAGE_LABELS.length;
    const nextSourceLabel = hasMoreInfo ? LOOKUP_STAGE_LABELS[session.nextStageIndex] : '';
    const sourceSummary = session.sources.join(' + ');
    const meta = (!isExtraInfo && session.tcHitFreeCap && sourceSummary === 'NeuralVerge')
      ? `NeuralVerge (Lookup 1/hr cap) | ${secStr}s`
      : `${sourceSummary} | ${secStr}s`;
    return presentPhoneLookupPopup(targetTabId, {
      jobId: session.jobId,
      phone: session.displayPhone,
      status: 'success',
      hasMoreInfo,
      nextSourceLabel,
      meta,
      text: buildAccumulatedText()
    });
  };

  const pushTokenError = async (sourceName, errMsg) => {
    await queueTokenPoolTask(() => Promise.resolve());
    const tokenPool = buildSanitizedPoolSummary(entries);
    return presentPhoneLookupPopup(targetTabId, {
      jobId: session.jobId,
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
      error: `${sourceName} lookup failed (${errMsg}). Add or replace Apify token(s) below.`
    });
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
          if (isStale()) return;

          const remoteCd = await detectPhoneExpertActiveCooldown(
            entry.token,
            untilMs => markEntryTcCooldown(entry, untilMs),
            controller.signal
          );
          if (isStale()) return;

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
          if (isStale()) return;

          if (tcRun.ok) {
            const firstItem = tcRun.items[0];
            if (firstItem && (firstItem.status === 'succeeded' || firstItem.status === 'skipped')) {
              markEntryTcCooldown(entry, Date.now() + PHONE_EXPERT_COOLDOWN_MS);
            }
            const outcome = formatPhoneExpertOutcome(firstItem);
            if (outcome.matched) {
              session.sections.push(outcome.text);
              session.sources.push('Number Lookup');
              session.nextStageIndex = 1;
              await pushStageSuccess((tcRun.elapsedMs / 1000).toFixed(1));
              return;
            }
            const skippedByCap = firstItem?.status === 'skipped' || /1\/hr/i.test(outcome.reason);
            if (skippedByCap) {
              session.tcHitFreeCap = true;
              continue;
            }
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
          await pushTokenError('Number Lookup', lastFatalError || 'All pooled keys exhausted.');
          return;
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
        await pushTokenError('NeuralVerge', lastFatalError || 'All pooled keys exhausted.');
        return;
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
          if (isStale()) return;

          const remoteNv = await detectNeuralvergeRemoteExhausted(
            entry.token,
            () => markEntryNvExhausted(entry),
            controller.signal
          );
          if (isStale()) return;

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
          if (isStale()) return;

          if (nvRun.ok) {
            const nvOutcome = formatNeuralvergeOutcome(nvRun.items[0], '');
            if (nvOutcome.matched) {
              session.sections.push(nvOutcome.text);
              session.sources.push('NeuralVerge');
              session.nextStageIndex = 2;
              await pushStageSuccess((nvRun.elapsedMs / 1000).toFixed(1));
              return;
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
              if (isStale()) return;
              if (postNv.exhausted) {
                nvSawCap = true;
                continue;
              }
            }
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
          await pushTokenError('NeuralVerge', `${session.missReasons.join('; ')} | ${lastFatalError || 'All pooled keys exhausted.'}`);
          return;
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
        await pushTokenError('WhatsApp', lastFatalError || 'All pooled keys exhausted.');
        return;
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
      if (isStale()) return;

      if (waAttempt.allFatalAuthOrQuota || getBaseEligibleEntries(entries).length === 0) {
        await pushTokenError('WhatsApp', waAttempt.fatalError || waAttempt.run.error);
        return;
      }

      const waRun = waAttempt.run;
      const waOutcome = waRun.ok
        ? formatWhatsappOutcome(waRun.items[0])
        : { hasIdentity: false, hasPartial: false, lines: [], reason: `WhatsApp: ${waRun.error}` };

      session.nextStageIndex = 3;
      if (isWhatsappSubstantiveExtra(waRun.items?.[0], waOutcome, isExtraInfo)) {
        session.sections.push([...waOutcome.lines, 'Source: WhatsApp'].join('\n'));
        session.sources.push('WhatsApp');
        session.waOutcome = null;
        await pushStageSuccess(((Date.now() - stepStartedAt) / 1000).toFixed(1));
        return;
      }
      session.waOutcome = waOutcome;
    }

    // Stage 3: Parallel Telegram (agentx) + Web Business Index (automation-lab)
    if (session.nextStageIndex <= 3) {
      const tier3bCandidates = sortByLru(getBaseEligibleEntries(entries));
      if (tier3bCandidates.length === 0) {
        await pushTokenError('Telegram/Web', lastFatalError || 'All pooled keys exhausted.');
        return;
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
      if (isStale()) return;

      if (
        tgAttempt.allFatalAuthOrQuota ||
        webAttempt.allFatalAuthOrQuota ||
        getBaseEligibleEntries(entries).length === 0
      ) {
        const authErr = tgAttempt.fatalError || webAttempt.fatalError || lastFatalError || 'All pooled keys exhausted.';
        await pushTokenError('Telegram/Web', authErr);
        return;
      }

      const tgRun = tgAttempt.run;
      const webRun = webAttempt.run;
      const tgOutcome = tgRun.ok
        ? formatTelegramOutcome(tgRun.items[0])
        : { matched: false, lines: [], reason: `Telegram: ${tgRun.error}` };
      const webOutcome = webRun.ok
        ? formatWebBusinessOutcome(webRun.items[0])
        : { matched: false, lines: [], reason: `Web Directory: ${webRun.error}` };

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
        await pushStageSuccess(((Date.now() - stepStartedAt) / 1000).toFixed(1));
        return;
      }

      session.missReasons.push(priorWaOutcome.reason, tgOutcome.reason, webOutcome.reason);
      if (session.sections.length > 0) {
        const sec = ((Date.now() - stepStartedAt) / 1000).toFixed(1);
        await presentPhoneLookupPopup(targetTabId, {
          jobId: session.jobId,
          phone: session.displayPhone,
          status: 'success',
          hasMoreInfo: false,
          nextSourceLabel: '',
          meta: `${session.sources.join(' + ')} | No extra match (${sec}s)`,
          text: buildAccumulatedText()
        });
        return;
      }

      await presentPhoneLookupPopup(targetTabId, {
        jobId: session.jobId,
        phone: session.displayPhone,
        status: 'error',
        hasMoreInfo: false,
        meta: 'No match',
        error: session.missReasons.filter(Boolean).join('\n')
      });
    }
  } catch (err) {
    if (err?.name === 'AbortError' || isStale()) return;
    if (session.sections.length > 0) {
      const hasMoreInfo = session.nextStageIndex < LOOKUP_STAGE_LABELS.length;
      await presentPhoneLookupPopup(targetTabId, {
        jobId: session.jobId,
        phone: session.displayPhone,
        status: 'success',
        hasMoreInfo,
        nextSourceLabel: hasMoreInfo ? LOOKUP_STAGE_LABELS[session.nextStageIndex] : '',
        meta: `${session.sources.join(' + ')} | Extra info failed`,
        text: buildAccumulatedText()
      });
      return;
    }
    await presentPhoneLookupPopup(targetTabId, {
      jobId: session.jobId,
      phone: session.displayPhone,
      status: 'error',
      hasMoreInfo: false,
      meta: 'Network error',
      error: err?.message || 'Lookup request failed.'
    });
  } finally {
    if (activePhoneLookup?.jobId === session.jobId) {
      activePhoneLookup = null;
    }
  }
}

async function startPhoneLookup(rawQuery, targetTabId) {
  const jobId = ++phoneLookupSeq;
  if (isTokenManagerQuery(rawQuery)) {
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
    return;
  }

  const e164 = formatLookupPhoneQuery(rawQuery);
  if (!e164) {
    latestPhoneLookupSession = null;
    await presentPhoneLookupPopup(targetTabId, {
      jobId,
      phone: String(rawQuery || '').trim() || 'Invalid',
      status: 'error',
      hasMoreInfo: false,
      meta: 'Invalid input',
      error: 'Enter a valid phone number after t (e.g. t 9876543210 or t +12025550100).'
    });
    return;
  }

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
    waOutcome: null
  };
  latestPhoneLookupSession = session;
  await executePhoneLookupSession(session, targetTabId, false);
}

async function startPhoneLookupExtraInfo(requestedJobId, senderTabId) {
  const session = latestPhoneLookupSession;
  if (!session) return;
  if (requestedJobId && session.jobId !== requestedJobId) return;
  if (session.nextStageIndex >= LOOKUP_STAGE_LABELS.length) return;
  const targetTabId = senderTabId ?? session.targetTabId ?? null;
  session.targetTabId = targetTabId;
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
    }).catch(() => {});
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

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'copy_raw_link') {
    handleCopyRawLink(info, tab);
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

chrome.commands.onCommand.addListener(async c => {
  const tab = await getActiveTab();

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

  if (c === 'ocr_dom') {
    if (tab?.id && tab.url && /^https?:\/\//i.test(tab.url)) {
      try {
        await chrome.tabs.sendMessage(tab.id, { action: 'toggle_ocr' });
      } catch {
        try {
          await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['ocr-dom-overlay.css'] });
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['ocr-dom-overlay.js'] });
          setTimeout(() => {
            chrome.tabs.sendMessage(tab.id, { action: 'toggle_ocr' }).catch(() => {});
          }, 100);
        } catch {}
      }
    }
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
      const sanitized = res.darkmode_domains.filter(d => !isDarkModeBlacklisted(d));
      if (sanitized.length !== res.darkmode_domains.length) {
        chrome.storage.local.set({ darkmode_domains: sanitized });
      }
      updateRegisteredDarkModeScript(sanitized);
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  vcpFeatureMasks = {};
  colorPresetCaps = {};
  try {
    chrome.storage?.session?.remove(['vcpFeatureMasks', 'colorPresetCaps'])?.catch?.(() => {});
  } catch {}

  rehydrateFeatureScripts();
});

chrome.runtime.onStartup.addListener(() => {
  rehydrateFeatureScripts();
});


const queuedNativeMessages = [];

function dispatchNativeHostMessage(payload) {
  cancelHostTeardown();
  if (!isTelemetryStorageHydrated) {
    if (payload) queuedNativeMessages.push(payload);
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
    case 'ocrProcessImage':
      (async () => {
        try {
          await ensureOffscreenDocument();
          let dataUrl = msg.dataUrl;

          // If content script couldn't read cross-origin image pixels, fetch via background
          if (!dataUrl && msg.imgUrl && /^https?:\/\//i.test(msg.imgUrl)) {
            try {
              const res = await fetch(msg.imgUrl, { credentials: 'include' });
              if (res.ok) {
                const arrayBuffer = await res.arrayBuffer();
                const bytes = new Uint8Array(arrayBuffer);
                const len = bytes.byteLength;
                const chunkSize = 16384;
                const chunks = [];
                for (let i = 0; i < len; i += chunkSize) {
                  chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunkSize, len))));
                }
                const base64 = btoa(chunks.join(''));
                const contentType = res.headers.get('content-type') || 'image/png';
                dataUrl = `data:${contentType};base64,${base64}`;
              }
            } catch (fetchErr) {
              console.warn('Background image fetch failed for OCR:', fetchErr);
            }
          }

          if (!dataUrl) {
            sendResponse({ success: false, imageId: msg.imageId, error: 'No image data available' });
            return;
          }

          chrome.runtime.sendMessage({
            target: 'offscreen',
            action: 'OCR_RECOGNIZE',
            imageId: msg.imageId,
            dataUrl: dataUrl
          }, (ocrRes) => {
            refreshOffscreenIdleTimer();
            if (chrome.runtime.lastError) {
              sendResponse({ success: false, imageId: msg.imageId, error: chrome.runtime.lastError.message });
            } else {
              sendResponse(ocrRes || { success: false, imageId: msg.imageId, error: 'No OCR response' });
            }
          });
        } catch (err) {
          refreshOffscreenIdleTimer();
          sendResponse({ success: false, imageId: msg.imageId, error: err?.message || String(err) });
        }
      })();
      return true;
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
  }
});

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

const DARK_MODE_EXCLUDED_HOSTS = [
  'v3-hub.atk.store',
  'hub.atk.store',
  'atk.store',
  'www.mchose.com.cn',
  'mchose.com.cn'
];

function isDarkModeBlacklisted(urlOrHostname) {
  if (!urlOrHostname) return false;
  try {
    const raw = String(urlOrHostname).trim().toLowerCase();
    const hostname = raw.includes('://') ? new URL(raw).hostname.toLowerCase() : raw.split('/')[0].split(':')[0];
    return DARK_MODE_EXCLUDED_HOSTS.some(ex => hostname === ex || hostname.endsWith('.' + ex));
  } catch {
    return false;
  }
}

async function toggleDarkMode(tabId) {
  if (!tabId) return;

  let tab = null;
  try { tab = await chrome.tabs.get(tabId); } catch {}
  if (tab?.url && isDarkModeBlacklisted(tab.url)) {
    // Hardware web driver portals are strictly exempt from DarkReader injection
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          if (typeof DarkReader !== 'undefined' && DarkReader.disable) {
            DarkReader.disable();
          }
          document.documentElement.classList.add('darkreader--disabled');
          document.documentElement.classList.remove('darkreader-ready');
          window.__DARK_MODE_IS_ACTIVE__ = false;
        }
      });
    } catch {}
    updateDomainMemory(tabId, false);
    return;
  }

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
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.url && isDarkModeBlacklisted(tab.url)) return;
  } catch {}
  chrome.scripting.insertCSS({ target: { tabId }, files: ['fast-inject.css'] });
  chrome.scripting.executeScript({ target: { tabId }, files: ['darkreader.js', 'autodark-init.js'] });
}

async function updateDomainMemory(tabId, isEnabled) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || tab.url.startsWith('chrome://') || tab.url.startsWith('https://chrome.google.com/webstore')) return;
    const hostname = new URL(tab.url).hostname.toLowerCase();
    if (!hostname) return;

    if (isDarkModeBlacklisted(hostname)) {
      // Purge any accidental blacklisted entries or parent domains
      const { darkmode_domains = [] } = await chrome.storage.local.get('darkmode_domains');
      const filtered = darkmode_domains.filter(d => !isDarkModeBlacklisted(d));
      if (filtered.length !== darkmode_domains.length) {
        await chrome.storage.local.set({ darkmode_domains: filtered });
        updateRegisteredDarkModeScript(filtered);
      }
      return;
    }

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

    const validDomains = (domains || []).filter(d => !isDarkModeBlacklisted(d));
    if (validDomains.length) {
      const matches = validDomains.flatMap(d => {
        const base = d.replace(/^www\./, '');
        return [`*://${base}/*`, `*://*.${base}/*`];
      });

      const excludeMatches = [
        '*://v3-hub.atk.store/*',
        '*://*.atk.store/*',
        '*://atk.store/*',
        '*://www.mchose.com.cn/*',
        '*://*.mchose.com.cn/*',
        '*://mchose.com.cn/*'
      ];

      try {
        await chrome.scripting.registerContentScripts([
          {
            id: 'dynamic-dark-mode-css',
            matches,
            excludeMatches,
            css: ['fast-inject.css'],
            runAt: 'document_start'
          },
          {
            id: 'dynamic-dark-mode-js',
            matches,
            excludeMatches,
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
      if (!chrome.storage?.session?.get) {
        isVcpCacheHydrated = true;
        resolve();
        return;
      }
      chrome.storage.session.get({ vcpFeatureMasks: {}, colorPresetCaps: {} }, (res) => {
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
        colorPresetsMap: colorPresetCaps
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
          }
          if (maskChanged || capsChanged) {
            const sessionUpdate = {};
            if (maskChanged) sessionUpdate.vcpFeatureMasks = { ...vcpFeatureMasks };
            if (capsChanged) sessionUpdate.colorPresetCaps = { ...colorPresetCaps };
            try {
              chrome.storage?.session?.set(sessionUpdate)?.catch?.(() => {});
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
