(() => {
const openTabGroup = (focusUrl, tabs) => {
    chrome.runtime.sendMessage(
        { action: 'open_tab_group', focusUrl, tabs },
        () => {
            if (chrome.runtime.lastError) return;
        }
    );
};

document.getElementById('link-l').addEventListener('click', () => openTabGroup(
    'https://music.hausemaster.tech/',
    [
        { url: 'https://discord.com/channels/@me', sleep: true },
        { url: 'https://app.notesnook.com/notes', sleep: true },
        { url: 'https://web.whatsapp.com/', sleep: true },
        { url: 'https://web.telegram.org/', sleep: true }
    ]
));
document.getElementById('link-m').addEventListener('click', () => openTabGroup(
    'https://mail.google.com/mail/u/0/#inbox',
    [
        { url: 'https://mail.google.com/mail/u/2/#inbox', sleep: false },
        { url: 'https://github.com/HauseMasterZ?tab=repositories', sleep: true }
    ]
));
document.getElementById('link-r').addEventListener('click', () => openTabGroup(
    'https://antigravity.google.com/',
    [
        { url: 'https://gemini.google.com/', sleep: true },
        { url: 'https://chatgpt.com/', sleep: true }
    ]
));

let sharedHidProfile = null;
let sharedMonitorProfile = null;
const sharedProfilesReady = (async () => {
    try {
        const [hidRes, monRes] = await Promise.all([
            fetch(chrome.runtime.getURL('hid-profiles.json')),
            fetch(chrome.runtime.getURL('monitor-profiles.json'))
        ]);
        if (hidRes.ok) sharedHidProfile = await hidRes.json();
        if (monRes.ok) sharedMonitorProfile = await monRes.json();
    } catch (err) {
        console.warn('[CToolkit] Failed to load shared profile JSON:', err);
    }
})();

function getOmniboxKeywordRegex() {
    try {
        const kw = chrome.runtime.getManifest?.()?.omnibox?.keyword;
        if (typeof kw !== 'string' || !kw.trim()) return null;
        const escaped = kw.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`^${escaped}\\s+(.+)$`, 'i');
    } catch {
        return null;
    }
}

const lookupSearchFormEl = document.querySelector('.search-container');
const lookupSearchInputEl = lookupSearchFormEl ? lookupSearchFormEl.querySelector('input[name="q"]') : null;
if (lookupSearchFormEl && lookupSearchInputEl) {
    const omniboxPrefixRe = getOmniboxKeywordRegex();
    lookupSearchFormEl.addEventListener('submit', (e) => {
        if (!omniboxPrefixRe) return;
        const raw = (lookupSearchInputEl.value || '').trim();
        const match = omniboxPrefixRe.exec(raw);
        if (!match) return;
        e.preventDefault();
        const query = match[1].trim();
        if (!query) return;
        lookupSearchInputEl.value = '';
        chrome.runtime.sendMessage(
            { action: 'phone_lookup_start', rawQuery: query },
            () => {
                if (chrome.runtime.lastError) return;
            }
        );
    });
}

// Time and Weather Logic
const timeEl = document.getElementById('time');
const weatherEl = document.getElementById('weather');

function timeToWords(hours, minutes) {
    const nums = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
    const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty"];

    function numToWord(n) {
        if (n < 20) return nums[n];
        return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? " " + nums[n % 10] : "");
    }

    let h = hours % 12;
    if (h === 0) h = 12;
    
    let hourStr = nums[h];
    
    let minuteStr = "";
    if (minutes === 0) {
        minuteStr = "Oh clock";
    } else if (minutes < 10) {
        minuteStr = `Oh ${nums[minutes]}`;
    } else {
        minuteStr = numToWord(minutes);
    }
    
    return `<span class="time-its">It's</span> <span class="time-hour">${hourStr}</span> <span class="time-minute">${minuteStr}</span>`;
}

function updateTime() {
    const now = new Date();
    timeEl.innerHTML = timeToWords(now.getHours(), now.getMinutes());
    
    // Optimize: Schedule next update exactly when the minute changes with 50ms guard
    const msUntilNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
    setTimeout(updateTime, Math.max(50, msUntilNextMinute + 50));
}
updateTime();

// Instant synchronous hydration from localStorage cache to eliminate visual pop-in
const localCachedWeather = localStorage.getItem('weatherCache');
if (localCachedWeather) {
    weatherEl.innerHTML = localCachedWeather;
} else {
    weatherEl.textContent = 'Loading weather...';
}

// Hydrate from chrome.storage.local (centralized in background service worker)
try {
    chrome.storage.local.get(['weatherCache', 'weatherCacheTime'], (res) => {
        const now = Date.now();
        const cacheTime = parseInt(res?.weatherCacheTime, 10);
        const isStale = !res?.weatherCache || isNaN(cacheTime) || (now - cacheTime) >= 30 * 60 * 1000;

        if (res?.weatherCache) {
            weatherEl.innerHTML = res.weatherCache;
            try { localStorage.setItem('weatherCache', res.weatherCache); } catch {}
        }

        if (isStale) {
            chrome.runtime.sendMessage({ action: 'refresh_weather' }, (resp) => {
                if (chrome.runtime.lastError) return;
                if (resp?.weather) {
                    weatherEl.innerHTML = resp.weather;
                    try { localStorage.setItem('weatherCache', resp.weather); } catch {}
                }
            });
        }
    });
} catch {}

// Fallback to 'Weather unavailable' if no data resolves after 6 seconds
setTimeout(() => {
    if (weatherEl && weatherEl.textContent === 'Loading weather...') {
        weatherEl.textContent = 'Weather unavailable';
    }
}, 6000);

// Listen for background service worker weather updates via chrome.storage.onChanged
try {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.weatherCache?.newValue) {
            weatherEl.innerHTML = changes.weatherCache.newValue;
            try { localStorage.setItem('weatherCache', changes.weatherCache.newValue); } catch {}
        }
    });
} catch {}


// Hardware Telemetry & Info-Panel 3-State Cycle (Streaming 0.5Hz)
const hardwareEl = document.getElementById('hardware');
const panelControlsEl = document.getElementById('panel-controls');
const mouseControlsEl = document.getElementById('mouse-controls');

// =============================================================================
// INDIVIDUAL MONITOR CONFIGURATIONS & FEATURE FLAGS
// Each monitor has its own explicit profile listing all available hardware controls.
// Comment out or remove any feature object below to hide it for that monitor.
// =============================================================================

function getFeaturesForMonitor(m) {
    if (!sharedMonitorProfile) return [];
    return m?.isInternal
        ? (Array.isArray(sharedMonitorProfile.internalFeatures) ? sharedMonitorProfile.internalFeatures : [])
        : (Array.isArray(sharedMonitorProfile.externalFeatures) ? sharedMonitorProfile.externalFeatures : []);
}

function isFreeSyncReadOnly(m) {
    return Boolean(m?.freeSyncReadOnly);
}

function isFeatureReadOnlyForMonitor(f, m) {
    return Boolean(f && f.key === 'freeSync' && isFreeSyncReadOnly(m));
}

function formatReadOnlyFeatureValue(f, val) {
    const numVal = Number(val);
    if (Array.isArray(f?.options)) {
        const match = f.options.find(o => Number(o.value) === numVal);
        if (match) return match.text;
    }
    return (!isNaN(numVal) && numVal >= 0) ? `Mode ${numVal}` : '--';
}

const ColorPresetAdapter = {
    normalize(val) {
        const n = Number(val);
        if (n === 12) return 11;
        return isNaN(n) ? 5 : n;
    },
    isUserMode(val) {
        const n = Number(val);
        return n === 11 || n === 12;
    }
};

function getSupportedColorPresetsForMonitor(m) {
    if (!m || m.isInternal) return null;
    if (Array.isArray(m.colorPresets) && m.colorPresets.length > 0) {
        const cleaned = m.colorPresets
            .map(v => ColorPresetAdapter.normalize(v))
            .filter(v => !isNaN(v) && v >= 0);
        if (cleaned.length > 0) return [...new Set(cleaned)];
    }
    return null;
}

function getFilteredColorPresetOptions(baseOptions, m) {
    const supported = getSupportedColorPresetsForMonitor(m);
    if (!supported) return baseOptions;
    const allowed = new Set(supported);
    const filtered = baseOptions.filter(o => allowed.has(o.value));
    for (const code of allowed) {
        if (!filtered.some(o => o.value === code)) {
            filtered.push({ value: code, text: `Mode ${code}` });
        }
    }
    return filtered.length > 0 ? filtered : baseOptions;
}

function getSupportedInputSourcesForMonitor(m) {
    if (!m || m.isInternal) return null;
    if (Array.isArray(m.inputSources) && m.inputSources.length > 0) {
        const cleaned = m.inputSources
            .map(v => Number(v))
            .filter(v => !isNaN(v) && v >= 0);
        if (cleaned.length > 0) return [...new Set(cleaned)];
    }
    return null;
}

function getFilteredInputSourceOptions(baseOptions, m) {
    const supported = getSupportedInputSourcesForMonitor(m);
    if (!supported) return baseOptions;
    const allowed = new Set(supported);
    const filtered = baseOptions.filter(o => allowed.has(o.value));
    for (const code of allowed) {
        if (!filtered.some(o => o.value === code)) {
            filtered.push({ value: code, text: `Input ${code}` });
        }
    }
    return filtered.length > 0 ? filtered : baseOptions;
}

let infoState = 1; // Default is always State 1: Weather (1: Weather, 2: Empty, 3: Telemetry)

let telemetryPort = null;
let telemetryReconnectTimer = null;
let currentPanelTopologySignature = null;
let latestMonitors = [];
let latestTelemetry = null;
let clientProbeCounter = 0;
let waitingForProbeId = 0;
let probeTimeoutId = null;
const NATIVE_HID_TIMEOUT_MS = 4000;
let nativeHidSupported = null; // null = pending first host signal, true = native HID ready, false = fallback to WebHID
let nativeHidRequestCounter = 0;
const pendingNativeHidRequests = new Map();
let mouseTransport = null; // 'native' | 'webhid' | null
let keyboardTransport = null; // 'native' | 'webhid' | null

function rejectAllPendingNativeHid(reason) {
    for (const [reqId, entry] of pendingNativeHidRequests.entries()) {
        clearTimeout(entry.timer);
        pendingNativeHidRequests.delete(reqId);
        entry.reject(reason);
    }
}

function handleNativeHidMessage(data) {
    if (!data || !data.hidResponse) return false;
    nativeHidSupported = true;
    const reqId = Number(data.requestId || 0);
    const entry = pendingNativeHidRequests.get(reqId);
    if (entry) {
        clearTimeout(entry.timer);
        pendingNativeHidRequests.delete(reqId);
        entry.resolve(data);
    }
    return true;
}

function sendNativeHidRequest(payload, timeoutMs = NATIVE_HID_TIMEOUT_MS) {
    if (infoState !== 3) {
        return Promise.reject('not_in_state3');
    }
    if (nativeHidSupported === false) {
        return Promise.reject('native_unsupported');
    }
    if (!telemetryPort) {
        return Promise.reject('port_unavailable');
    }
    const requestId = ++nativeHidRequestCounter;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            if (pendingNativeHidRequests.has(requestId)) {
                pendingNativeHidRequests.delete(requestId);
                reject('native_timeout');
            }
        }, timeoutMs);
        pendingNativeHidRequests.set(requestId, { resolve, reject, timer });
        try {
            telemetryPort.postMessage({ ...payload, requestId });
        } catch (err) {
            clearTimeout(timer);
            pendingNativeHidRequests.delete(requestId);
            telemetryPort = null;
            nativeHidSupported = false;
            reject('port_post_failed');
        }
    });
}

// Explicit In-Flight Lease Manager to eliminate telemetry race conditions & rubber-banding
class InFlightLeaseManager {
    constructor() {
        this.leases = new Map();
        this.LEASE_DURATION_MS = 3500;
    }

    grant(mid, ctrl, targetValue) {
        const key = `${mid}_${ctrl}`;
        this.leases.set(key, {
            targetValue: Number(targetValue),
            leaseExpiryTimestamp: Date.now() + this.LEASE_DURATION_MS,
            status: 'pending'
        });
    }

    hasActiveLease(mid, ctrl) {
        const key = `${mid}_${ctrl}`;
        const lease = this.leases.get(key);
        if (!lease) return false;
        if (Date.now() > lease.leaseExpiryTimestamp) {
            this.leases.delete(key);
            return false;
        }
        return true;
    }

    reconcileIncoming(mid, ctrl, incomingValue) {
        const key = `${mid}_${ctrl}`;
        const lease = this.leases.get(key);
        const incomingNum = Number(incomingValue);
        if (!lease) {
            return { shouldUpdateUI: true, value: incomingNum };
        }
        const now = Date.now();

        // 1. Hardware confirmed target value
        if (incomingNum === lease.targetValue) {
            this.leases.delete(key);
            return { shouldUpdateUI: true, value: incomingNum, confirmed: true };
        }

        // 2. Hardware has not confirmed yet, but lease is still active -> suppress telemetry bounce
        if (now <= lease.leaseExpiryTimestamp) {
            return { shouldUpdateUI: false, value: lease.targetValue, suppressed: true };
        }

        // 3. Lease expired without hardware confirmation -> rollback to verified hardware state
        this.leases.delete(key);
        return { shouldUpdateUI: true, value: incomingNum, expired: true };
    }

    clear(mid, ctrl) {
        this.leases.delete(`${mid}_${ctrl}`);
    }
}

const leaseManager = new InFlightLeaseManager();

// Wheel Delta Physics Accumulator for smooth trackpads and notched wheels
const wheelAccumulators = new Map();
const WHEEL_PIXEL_THRESHOLD = 36;

function processWheelDelta(key, e) {
    const delta = e.deltaY;
    if (delta === 0) return 0;

    // Standard notched line scroll (mouse wheels)
    if (e.deltaMode === 1) {
        return delta < 0 ? 1 : -1;
    }
    // Page scroll mode
    if (e.deltaMode === 2) {
        return delta < 0 ? 3 : -3;
    }

    // High delta (traditional mouse wheel emitting 100 or 120 pixels per notch)
    if (Math.abs(delta) >= 80) {
        wheelAccumulators.delete(key);
        return delta < 0 ? 1 : -1;
    }

    // Micro-delta pixel mode (precision trackpad or free-spinning precision wheel)
    let accum = (wheelAccumulators.get(key) || 0) + delta;
    let steps = 0;
    if (Math.abs(accum) >= WHEEL_PIXEL_THRESHOLD) {
        steps = -Math.trunc(accum / WHEEL_PIXEL_THRESHOLD);
        accum = accum % WHEEL_PIXEL_THRESHOLD;
    }
    wheelAccumulators.set(key, accum);
    return steps;
}

// Coalescing Dispatch & Debounce Controller
const pendingDispatches = new Map();
const lastDispatchTimes = new Map();

function executeHardwareDispatch(mid, ctrl, numVal) {
    const targetMon = latestMonitors.find(m => m.id === mid || m.pnpId === mid);
    if (ctrl === 'colorPreset' && targetMon) {
        const supported = getSupportedColorPresetsForMonitor(targetMon);
        if (supported && !supported.includes(ColorPresetAdapter.normalize(numVal))) {
            return;
        }
    }
    if (ctrl === 'freeSync' && isFreeSyncReadOnly(targetMon)) {
        return;
    }
    if (targetMon) {
        targetMon[ctrl] = numVal;
    }
    const pnp = targetMon?.pnpId || mid;
    const gdi = targetMon?.gdiDevice;

    const payload = {
        action: 'set_panel_control',
        monitorId: mid,
        pnpId: pnp,
        gdiDevice: gdi,
        control: ctrl,
        value: numVal,
        isInternal: Boolean(targetMon?.isInternal)
    };

    let sent = false;
    if (telemetryPort) {
        try {
            telemetryPort.postMessage(payload);
            sent = true;
        } catch (e) {
            telemetryPort = null;
        }
    }

    if (!sent) {
        try {
            chrome.runtime.sendMessage(payload, () => {
                if (chrome.runtime.lastError) {}
            });
        } catch (e) {}
    }
}

function cancelPendingDispatch(key) {
    const pending = pendingDispatches.get(key);
    if (pending) {
        clearTimeout(pending.timerId);
        pendingDispatches.delete(key);
    }
}

// Leading-Edge Immediate Dispatch with Coalesced Trailing Throttle:
// First user interaction (wheel notch, arrow key) executes immediately with 0ms delay.
// Subsequent continuous rapid inputs are coalesced and rate-limited to throttleMs (~45ms)
// to prevent I2C bus flooding while giving immediate physical responsiveness.
function scheduleThrottledDispatch(mid, ctrl, value, throttleMs = 45) {
    const key = `${mid}_${ctrl}`;
    const numVal = Number(value);

    // Grant optimistic lease immediately to suppress telemetry rubber-banding
    leaseManager.grant(mid, ctrl, numVal);

    const now = Date.now();
    const timeSinceLast = now - (lastDispatchTimes.get(key) || 0);

    // Leading edge: If outside throttle interval and no trailing dispatch pending, fire immediately
    if (timeSinceLast >= throttleMs && !pendingDispatches.has(key)) {
        cancelPendingDispatch(key);
        executeHardwareDispatch(mid, ctrl, numVal);
        lastDispatchTimes.set(key, now);
        return;
    }

    // Trailing coalesce: If already pending, update the coalesced target value
    if (pendingDispatches.has(key)) {
        pendingDispatches.get(key).value = numVal;
    } else {
        const delay = Math.max(0, throttleMs - timeSinceLast);
        const timerId = setTimeout(() => {
            const pending = pendingDispatches.get(key);
            pendingDispatches.delete(key);
            if (pending) {
                executeHardwareDispatch(mid, ctrl, pending.value);
                lastDispatchTimes.set(key, Date.now());
            }
        }, delay);
        pendingDispatches.set(key, { timerId, value: numVal });
    }
}

// Pure Trailing Debounce for raw text input typing (prevents intermediate keystroke thrashing)
function scheduleDebouncedDispatch(mid, ctrl, value, delayMs = 120) {
    const key = `${mid}_${ctrl}`;
    const numVal = Number(value);

    leaseManager.grant(mid, ctrl, numVal);
    cancelPendingDispatch(key);

    const timerId = setTimeout(() => {
        pendingDispatches.delete(key);
        executeHardwareDispatch(mid, ctrl, numVal);
        lastDispatchTimes.set(key, Date.now());
    }, delayMs);

    pendingDispatches.set(key, { timerId, value: numVal });
}

function flushPendingDispatch(mid, ctrl, fallbackValue = null) {
    const key = `${mid}_${ctrl}`;
    const pending = pendingDispatches.get(key);
    cancelPendingDispatch(key);

    let targetVal = fallbackValue !== null ? Number(fallbackValue) : null;
    if (pending) {
        targetVal = pending.value;
    }

    if (targetVal !== null) {
        leaseManager.grant(mid, ctrl, targetVal);
        executeHardwareDispatch(mid, ctrl, targetVal);
        lastDispatchTimes.set(key, Date.now());
        return true;
    }
    return false;
}

const CANONICAL_FEATURE_LABELS = {
    brightness: 'Brightness',
    contrast: 'Contrast',
    colorPreset: 'Color Preset',
    gainR: 'Red Gain',
    gainG: 'Green Gain',
    gainB: 'Blue Gain',
    overdrive: 'Overdrive',
    strobing: 'VRB / MPRT',
    freeSync: 'FreeSync / VRR',
    dcr: 'DCR',
    inputSource: 'Input Source'
};

const ALLOWED_FEATURE_KEYS = [
    'brightness', 'contrast',
    'colorPreset', 'gainR', 'gainG', 'gainB',
    'overdrive', 'strobing', 'freeSync', 'dcr',
    'inputSource'
];

const panelElementsMap = new Map();
let panelGainRows = [];
let panelGainCells = [];
let lastUserModeKey = '';

function syncRgbGainVisibility(container) {
    const root = container || (panelControlsEl ? panelControlsEl.querySelector('.panel-controls-grid') : null);
    if (!root) return;

    for (let i = 0; i < latestMonitors.length; i++) {
        const m = latestMonitors[i];
        const mid = m.id;
        const pnp = m.pnpId;

        const selector = `.panel-cell[data-mid="${mid}"][data-ctrl="gainR"], .panel-cell[data-mid="${mid}"][data-ctrl="gainG"], .panel-cell[data-mid="${mid}"][data-ctrl="gainB"]` +
            (pnp && pnp !== mid ? `, .panel-cell[data-mid="${pnp}"][data-ctrl="gainR"], .panel-cell[data-mid="${pnp}"][data-ctrl="gainG"], .panel-cell[data-mid="${pnp}"][data-ctrl="gainB"]` : '');
        const gainCells = root.querySelectorAll(selector);
        if (!gainCells || gainCells.length === 0) continue;

        if (m.isInternal) {
            // Internal display gains are always available via GPU LUT ramp. Never hide them.
            gainCells.forEach(cell => {
                cell.style.display = '';
            });
        } else {
            // External monitors: gains are available if and only if this specific monitor is in User / Custom mode
            const sel = panelElementsMap.get(`${mid}_colorPreset`) || 
                        (pnp ? panelElementsMap.get(`${pnp}_colorPreset`) : null) || 
                        root.querySelector(`.panel-select[data-mid="${mid}"][data-ctrl="colorPreset"]`) ||
                        (pnp ? root.querySelector(`.panel-select[data-mid="${pnp}"][data-ctrl="colorPreset"]`) : null);
            const presetVal = sel ? sel.value : m.colorPreset;
            const isUserMode = ColorPresetAdapter.isUserMode(presetVal);

            gainCells.forEach(cell => {
                cell.style.display = isUserMode ? '' : 'none';
            });
        }
    }
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function renderPanelControls(monitors) {
    if (!panelControlsEl || !Array.isArray(monitors) || monitors.length === 0) {
        if (panelControlsEl && Array.isArray(monitors) && monitors.length === 0) {
            currentPanelTopologySignature = null;
            panelElementsMap.clear();
            panelGainRows = [];
            panelGainCells = [];
            lastUserModeKey = '';
            panelControlsEl.style.marginTop = '6px';
            panelControlsEl.textContent = 'No DDC/CI compatible monitors detected';
        }
        return;
    }

    panelControlsEl.style.marginTop = '6px';

    const correlator = globalThis.CToolkitDisplayCorrelator;
    const rawList = monitors.filter(Boolean);
    let activeMonitors;
    if (correlator && typeof correlator.correlateMonitorsWithDisplays === 'function' && typeof correlator.orderDisplaysForTelemetry === 'function') {
        const correlated = correlator.correlateMonitorsWithDisplays(rawList, telemetrySystemDisplays);
        const activeCorrelated = correlated.filter(m =>
            Boolean(m.isInternal || (m.bounds && m.bounds.width > 0 && m.bounds.height > 0) || m.brightness >= 0 || m.contrast >= 0)
        );
        activeMonitors = correlator.orderDisplaysForTelemetry(activeCorrelated);
    } else {
        activeMonitors = rawList.filter(m =>
            Boolean(m.isInternal || m.brightness >= 0 || m.contrast >= 0)
        );
    }

    latestMonitors = activeMonitors;

    // Topology signature includes monitor IDs, physical order, resolution, and feature support so rearrangements re-mount cleanly
    const topologySignature = activeMonitors.map((m, idx) => {
        const br = (typeof m.brightness === 'number' && m.brightness >= 0);
        const ct = (typeof m.contrast === 'number' && m.contrast >= 0);
        const od = (typeof m.overdrive === 'number' && m.overdrive >= 0);
        const str = (typeof m.strobing === 'number' && m.strobing >= 0);
        const fs = (typeof m.freeSync === 'number' && m.freeSync >= 0);
        const fsRo = isFreeSyncReadOnly(m) ? 1 : 0;
        const dcr = (typeof m.dcr === 'number' && m.dcr >= 0);
        const inp = (typeof m.inputSource === 'number' && m.inputSource >= 0);
        const cp = (typeof m.colorPreset === 'number' && m.colorPreset >= 0);
        const cpOpts = (getSupportedColorPresetsForMonitor(m) || []).join(',');
        return `${m.id}@${idx}:${m._displayResolution || ''}:br=${br}:ct=${ct}:od=${od}:str=${str}:fs=${fs}:fsRo=${fsRo}:dcr=${dcr}:inp=${inp}:cp=${cp}:cpOpts=${cpOpts}`;
    }).join('|');
    const existingGrid = panelControlsEl.querySelector('.panel-controls-grid');

    // Fine-grained in-place update if grid is already mounted for this topology
    if (existingGrid && currentPanelTopologySignature === topologySignature) {
        for (const m of activeMonitors) {
            const rawFeats = getFeaturesForMonitor(m);
            for (const f of rawFeats) {
                let el = panelElementsMap.get(`${m.id}_${f.key}`);
                if (!el) {
                    el = existingGrid.querySelector(`[data-mid="${m.id}"][data-ctrl="${f.key}"]`);
                    if (el) panelElementsMap.set(`${m.id}_${f.key}`, el);
                }
                if (!el) continue;

                // Reconcile incoming hardware telemetry via anti-rubber-banding lease manager
                let incomingRaw = m[f.key];
                if (f.key === 'colorPreset') incomingRaw = ColorPresetAdapter.normalize(incomingRaw);

                const { shouldUpdateUI, value } = leaseManager.reconcileIncoming(m.id, f.key, incomingRaw);
                if (!shouldUpdateUI) continue;

                // Never overwrite an input element that the user is actively typing into
                if (document.activeElement === el) continue;

                if (el.tagName === 'INPUT') {
                    if (!isNaN(value) && value >= 0) {
                        const strVal = String(value);
                        if (el.value !== strVal) el.value = strVal;
                    }
                } else if (el.tagName === 'SELECT') {
                    const numVal = Number(value);
                    if (Number(el.value) !== numVal) {
                        let opt = Array.from(el.options).find(o => Number(o.value) === numVal);
                        const supportedPresets = f.key === 'colorPreset' ? getSupportedColorPresetsForMonitor(m) : null;
                        const isBlockedGhost = supportedPresets !== null && !supportedPresets.includes(numVal);
                        if (!opt && !isBlockedGhost && !isNaN(numVal) && numVal >= 0) {
                            opt = document.createElement('option');
                            opt.value = numVal;
                            opt.textContent = `Mode ${numVal}`;
                            el.appendChild(opt);
                        }
                        if (opt) {
                            el.value = numVal;
                            if (f.key === 'colorPreset') {
                                syncRgbGainVisibility(existingGrid);
                            }
                        }
                    }
                } else if (el.classList.contains('panel-readonly')) {
                    const numVal = Number(value);
                    if (!isNaN(numVal) && numVal >= 0) {
                        const nextText = formatReadOnlyFeatureValue(f, numVal);
                        if (el.textContent !== nextText) el.textContent = nextText;
                    }
                }
            }
        }
        syncRgbGainVisibility(existingGrid);
        const firstCol = existingGrid.querySelector('.panel-column:first-child');
        if (firstCol && !firstCol.querySelector('#peripheral-dock')) {
            firstCol.insertAdjacentHTML('beforeend', renderPeripheralDockHtml());
            attachPeripheralDockListeners(firstCol);
        } else {
            updatePeripheralDockUI(existingGrid);
        }
        return;
    }

    // Full grid creation (only runs once per hardware topology change)
    currentPanelTopologySignature = topologySignature;

    const numMonitors = activeMonitors.length;
    const monitorColWidth = 250;
    const tableWidth = numMonitors * monitorColWidth;

    let html = `<div class="panel-controls-grid" style="display: flex; justify-content: center; align-items: flex-start; width: ${tableWidth}px; margin: 0 auto; padding-top: 6px; border-top: 1px solid rgba(255, 255, 255, 0.12); font-size: 13px; line-height: 1.35; color: #ccc; text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap;">`;

    for (let mIdx = 0; mIdx < numMonitors; mIdx++) {
        const m = activeMonitors[mIdx];
        const headerRes = m._displayResolution || m._displayTitleName || m.name || (m.isInternal ? 'Internal Display' : 'Display');
        const headerTitle = [
            m._displayTitleName || m.name || null,
            headerRes,
            m.isInternal ? 'Internal panel' : null,
            m.isPrimary ? 'Main display' : null
        ].filter(Boolean).join(' - ');

        const rawFeats = getFeaturesForMonitor(m);
        const feats = rawFeats.filter(f => {
            if (!ALLOWED_FEATURE_KEYS.includes(f.key)) return false;
            if (f.key === 'brightness') return true;
            if (f.key === 'contrast') return m.isInternal || (typeof m.contrast === 'number' && m.contrast >= 0);
            if (f.key === 'colorPreset') return !m.isInternal && m.colorPreset !== undefined && m.colorPreset !== -1;
            if (f.key === 'gainR' || f.key === 'gainG' || f.key === 'gainB') {
                return true;
            }
            const val = m[f.key];
            return typeof val === 'number' && val >= 0;
        });
        feats.sort((a, b) => {
            const idxA = ALLOWED_FEATURE_KEYS.indexOf(a.key);
            const idxB = ALLOWED_FEATURE_KEYS.indexOf(b.key);
            return (idxA >= 0 ? idxA : 999) - (idxB >= 0 ? idxB : 999);
        });

        html += `<div class="panel-column" style="width: ${monitorColWidth}px; flex: 0 0 ${monitorColWidth}px; align-self: flex-start; height: fit-content; box-sizing: border-box;">`;
        html += `<div title="${escapeHtml(headerTitle)}" style="padding: 2px 14px 3px 14px; font-weight: normal; color: #fff; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(headerRes)}</div>`;

        for (const f of feats) {
            let val = m[f.key];
            if (f.key === 'colorPreset') val = ColorPresetAdapter.normalize(val);
            const safeNumVal = (val !== undefined && val !== null && val !== -1) ? val : 50;

            let controlContent = '';
            let cellClass = 'panel-cell';
            let cellStyle = 'padding: 2px 14px;';

            if (isFeatureReadOnlyForMonitor(f, m)) {
                cellClass += ' panel-cell-na';
                controlContent = `<span class="panel-readonly" data-mid="${m.id}" data-ctrl="${f.key}" title="Read-only hardware status (change in monitor OSD)">${formatReadOnlyFeatureValue(f, val)}</span>`;
            } else if (f.key === 'gainR' || f.key === 'gainG' || f.key === 'gainB') {
                cellClass += ' panel-cell-numeric';
                controlContent = `<input type="text" class="panel-input" data-mid="${m.id}" data-ctrl="${f.key}" data-min="${f.min}" data-max="${f.max}" value="${safeNumVal}">`;
                if (!m.isInternal && !ColorPresetAdapter.isUserMode(m.colorPreset)) {
                    cellStyle += ' display: none;';
                }
            } else if (f.type === 'select') {
                cellClass += ' panel-cell-select';
                const effectiveOptions = f.key === 'colorPreset'
                    ? getFilteredColorPresetOptions(f.options, m)
                    : (f.key === 'inputSource'
                        ? getFilteredInputSourceOptions(f.options, m)
                        : f.options);
                const supportedPresets = f.key === 'colorPreset' ? getSupportedColorPresetsForMonitor(m) : null;
                const supportedInputs = f.key === 'inputSource' ? getSupportedInputSourcesForMonitor(m) : null;
                const isBlockedGhost = (supportedPresets !== null && !supportedPresets.includes(val)) ||
                    (supportedInputs !== null && !supportedInputs.includes(val));
                const hasMatch = effectiveOptions.some(o => o.value === val);
                const optsHtml = effectiveOptions.map(o => `<option value="${o.value}" ${o.value === val ? 'selected' : ''}>${o.text}</option>`).join('');
                const fallbackOpt = !hasMatch && !isBlockedGhost && val !== undefined && val !== -1 ? `<option value="${val}" selected>Mode ${val}</option>` : '';
                controlContent = `<select class="panel-select" data-mid="${m.id}" data-ctrl="${f.key}">${optsHtml}${fallbackOpt}</select>`;
            } else {
                cellClass += ' panel-cell-numeric';
                controlContent = `<input type="text" class="panel-input" data-mid="${m.id}" data-ctrl="${f.key}" data-min="${f.min}" data-max="${f.max}" value="${safeNumVal}">`;
            }

            const isUserModeRequired = !m.isInternal && (f.key === 'gainR' || f.key === 'gainG' || f.key === 'gainB');
            const trAttr = isUserModeRequired ? 'data-requires-user-mode="true"' : '';

            html += `
                <div class="${cellClass}" data-mid="${m.id}" data-ctrl="${f.key}" ${trAttr} style="${cellStyle}">
                    <div style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
                        <span style="color: #888; overflow: hidden; text-overflow: ellipsis; padding-right: 8px;">${f.label}</span>
                        <div>${controlContent}</div>
                    </div>
                </div>
            `;
        }

        if (mIdx === 0) {
            html += renderPeripheralDockHtml();
        }

        html += `</div>`;
    }

    html += `</div>`;
    panelControlsEl.innerHTML = html;
    attachPeripheralDockListeners(panelControlsEl);

    const newGrid = panelControlsEl.querySelector('.panel-controls-grid') || panelControlsEl;

    // Index inputs and gain rows in fast-path lookup maps
    panelElementsMap.clear();
    const inputsAndSelects = newGrid.querySelectorAll('.panel-input, .panel-select, .panel-readonly');
    inputsAndSelects.forEach(el => {
        const mid = el.getAttribute('data-mid');
        const ctrl = el.getAttribute('data-ctrl');
        if (mid && ctrl) {
            panelElementsMap.set(`${mid}_${ctrl}`, el);
        }
    });
    panelGainRows = Array.from(newGrid.querySelectorAll('[data-requires-user-mode="true"]'));
    panelGainCells = Array.from(newGrid.querySelectorAll('[data-ctrl="gainR"], [data-ctrl="gainG"], [data-ctrl="gainB"]'));

    syncRgbGainVisibility(newGrid);
    initPanelControlDelegation();
}

let isPanelDelegationInitialized = false;

function initPanelControlDelegation() {
    if (isPanelDelegationInitialized || !panelControlsEl) return;
    isPanelDelegationInitialized = true;

    // 1. Delegated Wheel Handler: Instant leading-edge scrolling on numeric cells & select dropdowns
    panelControlsEl.addEventListener('wheel', (e) => {
        const cell = e.target.closest('.panel-cell');
        if (!cell || cell.classList.contains('panel-cell-na') || cell.classList.contains('panel-cell-empty')) return;

        const mid = cell.getAttribute('data-mid');
        const ctrl = cell.getAttribute('data-ctrl');
        if (!mid || !ctrl) return;
        const cellKey = `${mid}_${ctrl}`;

        const targetEl = panelElementsMap.get(cellKey);
        const input = (targetEl && targetEl.tagName === 'INPUT') ? targetEl : (targetEl ? null : cell.querySelector('.panel-input'));
        const select = (targetEl && targetEl.tagName === 'SELECT') ? targetEl : (targetEl ? null : cell.querySelector('.panel-select'));
        if (!input && !select) return;

        e.preventDefault();

        const steps = processWheelDelta(cellKey, e);
        if (steps === 0) return;

        if (input) {
            const minVal = Number(input.getAttribute('data-min') !== null ? input.getAttribute('data-min') : 0);
            const maxVal = Number(input.getAttribute('data-max') !== null ? input.getAttribute('data-max') : 100);
            const defaultStep = ctrl === 'brightness' ? 2 : 1;
            const multiplier = e.shiftKey ? (ctrl === 'brightness' ? 10 : 5) : defaultStep;
            const current = Math.max(minVal, Math.min(maxVal, parseInt(input.value, 10) || 0));

            if ((steps > 0 && current >= maxVal) || (steps < 0 && current <= minVal)) {
                input.value = steps > 0 ? maxVal : minVal;
                return;
            }

            const next = Math.max(minVal, Math.min(maxVal, current + (steps * multiplier)));
            input.value = next;
            scheduleThrottledDispatch(mid, ctrl, next, 45);
        } else if (select) {
            if (select.options.length <= 1) return;
            const direction = -steps;
            const len = select.options.length;
            const currentIdx = select.selectedIndex >= 0 ? select.selectedIndex : 0;
            const nextIdx = ((currentIdx + direction) % len + len) % len;
            if (nextIdx !== select.selectedIndex) {
                select.selectedIndex = nextIdx;
                const numVal = Number(select.value);
                if (ctrl === 'colorPreset') {
                    syncRgbGainVisibility(panelControlsEl.querySelector('.panel-controls-grid'));
                }
                scheduleThrottledDispatch(mid, ctrl, numVal, 45);
            }
        }
    }, { passive: false });

    // 2. Delegated Click Handler: Clicking anywhere in a numeric cell focuses its input
    panelControlsEl.addEventListener('click', (e) => {
        const cell = e.target.closest('.panel-cell');
        if (!cell || cell.classList.contains('panel-cell-na') || cell.classList.contains('panel-cell-empty')) return;
        const mid = cell.getAttribute('data-mid');
        const ctrl = cell.getAttribute('data-ctrl');
        const input = (mid && ctrl) ? panelElementsMap.get(`${mid}_${ctrl}`) : cell.querySelector('.panel-input');
        if (input && input.tagName === 'INPUT' && e.target !== input) {
            input.focus();
            input.select();
        }
    });

    // 3. Delegated Keydown Handler: Arrow keys & Enter on numeric inputs
    panelControlsEl.addEventListener('keydown', (e) => {
        const input = e.target.closest('.panel-input');
        if (!input) return;

        const cell = input.closest('.panel-cell');
        const mid = input.getAttribute('data-mid');
        const ctrl = input.getAttribute('data-ctrl');
        if (!mid || !ctrl) return;

        const minVal = Number(input.getAttribute('data-min') !== null ? input.getAttribute('data-min') : 0);
        const maxVal = Number(input.getAttribute('data-max') !== null ? input.getAttribute('data-max') : 100);

        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const defaultStep = ctrl === 'brightness' ? 2 : 1;
            const step = e.shiftKey ? (ctrl === 'brightness' ? 10 : 5) : defaultStep;
            const current = Math.max(minVal, Math.min(maxVal, parseInt(input.value, 10) || 0));
            const direction = e.key === 'ArrowUp' ? 1 : -1;

            if ((direction > 0 && current >= maxVal) || (direction < 0 && current <= minVal)) {
                input.value = direction > 0 ? maxVal : minVal;
                return;
            }

            const next = Math.max(minVal, Math.min(maxVal, current + (direction * step)));
            input.value = next;
            scheduleThrottledDispatch(mid, ctrl, next, 45);
        } else if (e.key === 'Enter') {
            input.blur();
        }
    });

    // 4. Delegated Input Handler: Debounced text typing
    panelControlsEl.addEventListener('input', (e) => {
        const input = e.target.closest('.panel-input');
        if (!input) return;

        const mid = input.getAttribute('data-mid');
        const ctrl = input.getAttribute('data-ctrl');
        if (!mid || !ctrl) return;

        const minVal = Number(input.getAttribute('data-min') !== null ? input.getAttribute('data-min') : 0);
        const maxVal = Number(input.getAttribute('data-max') !== null ? input.getAttribute('data-max') : 100);

        const num = parseInt(input.value.replace(/[^0-9]/g, ''), 10);
        if (!isNaN(num)) {
            const clamped = Math.max(minVal, Math.min(maxVal, num));
            scheduleDebouncedDispatch(mid, ctrl, clamped, 120);
        }
    });

    // 5. Delegated Focusout Handler: Flushes pending input immediately on blur
    panelControlsEl.addEventListener('focusout', (e) => {
        const input = e.target.closest('.panel-input');
        if (!input) return;

        const mid = input.getAttribute('data-mid');
        const ctrl = input.getAttribute('data-ctrl');
        if (!mid || !ctrl) return;

        const minVal = Number(input.getAttribute('data-min') !== null ? input.getAttribute('data-min') : 0);
        const maxVal = Number(input.getAttribute('data-max') !== null ? input.getAttribute('data-max') : 100);

        let num = parseInt(input.value.replace(/[^0-9]/g, ''), 10);
        if (isNaN(num)) num = minVal;
        const clamped = Math.max(minVal, Math.min(maxVal, num));
        input.value = clamped;
        flushPendingDispatch(mid, ctrl, clamped);
    });

    // 6. Delegated Change Handler: Dropdown selection change
    panelControlsEl.addEventListener('change', (e) => {
        const select = e.target.closest('.panel-select');
        if (!select) return;

        const mid = select.getAttribute('data-mid');
        const ctrl = select.getAttribute('data-ctrl');
        if (!mid || !ctrl) return;

        const val = Number(select.value);
        if (ctrl === 'colorPreset') {
            syncRgbGainVisibility(panelControlsEl.querySelector('.panel-controls-grid'));
        }
        flushPendingDispatch(mid, ctrl, val);
    });
}

let telemetryCells = null;
let isStatsSynchronized = false;
let hasMonitorProbeCompleted = false;
let isPeripheralInitialSynced = false;
let isSystemDisplaySynced = false;
let telemetrySystemDisplays = [];
let systemDisplaySyncGeneration = 0;
let isDisplayChangeListenerBound = false;
let showTelemetryLoadingState = false;
let peripheralSyncGeneration = 0;
let activeMouseQueryPromise = null;

function ensureTelemetryDisplayChangeListener() {
    if (isDisplayChangeListenerBound || !chrome?.system?.display?.onDisplayChanged) return;
    isDisplayChangeListenerBound = true;
    chrome.system.display.onDisplayChanged.addListener(() => {
        if (infoState === 3 && !document.hidden) {
            refreshTelemetrySystemDisplays();
        }
    });
}

function refreshTelemetrySystemDisplays() {
    ensureTelemetryDisplayChangeListener();
    const syncGen = ++systemDisplaySyncGeneration;
    const finalizeDisplays = (displays) => {
        if (infoState !== 3 || systemDisplaySyncGeneration !== syncGen) return;
        telemetrySystemDisplays = Array.isArray(displays) ? displays : [];
        isSystemDisplaySynced = true;
        if (!isStatsSynchronized) {
            checkAndSynchronizeStatsDisplay();
        } else if (Array.isArray(latestMonitors) && latestMonitors.length > 0) {
            renderPanelControls(latestMonitors);
        }
    };

    const cachedFallback = () => {
        try {
            chrome.storage?.local?.get({ cachedDisplays: [] }, (res) => {
                if (!chrome.runtime.lastError && Array.isArray(res?.cachedDisplays) && res.cachedDisplays.length > 0) {
                    finalizeDisplays(res.cachedDisplays);
                } else {
                    finalizeDisplays([]);
                }
            });
        } catch {
            finalizeDisplays([]);
        }
    };

    if (chrome?.system?.display?.getInfo) {
        try {
            chrome.system.display.getInfo((displays) => {
                if (chrome.runtime.lastError || !Array.isArray(displays) || displays.length === 0) {
                    cachedFallback();
                    return;
                }
                finalizeDisplays(displays);
            });
            return;
        } catch {}
    }
    cachedFallback();
}

function startPeripheralsInitialSync() {
    isPeripheralInitialSynced = false;
    const syncGen = ++peripheralSyncGeneration;
    Promise.allSettled([
        checkAndQueryAtkMouseOnDemand(false),
        checkAndQueryKeyboardOnDemand(false)
    ]).then(() => {
        if (infoState === 3 && peripheralSyncGeneration === syncGen) {
            isPeripheralInitialSynced = true;
            checkAndSynchronizeStatsDisplay();
        }
    });
}

function ensureTelemetryTable() {
    if (telemetryCells && hardwareEl && hardwareEl.querySelector('table')) return;
    if (!hardwareEl) return;
    const existingTable = hardwareEl.querySelector('table');
    if (!existingTable) {
        hardwareEl.innerHTML = `
        <table style="table-layout: fixed; width: 750px; margin: 0 auto; border-collapse: collapse; font-size: 13px; line-height: 1.35; color: #ccc; text-align: left; font-variant-numeric: tabular-nums; white-space: nowrap;">
            <colgroup>
                <col style="width: 250px;">
                <col style="width: 250px;">
                <col style="width: 250px;">
            </colgroup>
            <thead>
                <tr style="color: #fff;">
                    <th style="padding: 2px 14px 3px 14px; font-weight: normal;">CPU</th>
                    <th style="padding: 2px 14px 3px 14px; font-weight: normal; border-left: 1px solid rgba(255, 255, 255, 0.12);">GPU</th>
                    <th style="padding: 2px 14px 3px 14px; font-weight: normal; border-left: 1px solid rgba(255, 255, 255, 0.12);">TJMax</th>
                </tr>
            </thead>
            <tbody>
                <tr>
                    <td id="tc-c1" style="padding: 2px 14px; overflow: hidden;">Load: --% &nbsp;|&nbsp; -- MHz</td>
                    <td id="tc-g1" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">Load: --% &nbsp;|&nbsp; Core clk: -- MHz</td>
                    <td id="tc-o1" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">P-State: --</td>
                </tr>
                <tr>
                    <td id="tc-c2" style="padding: 2px 14px; overflow: hidden;">P: -- GHz | E: -- GHz</td>
                    <td id="tc-g2" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">Mem clk: -- MHz &nbsp;|&nbsp; Temp: --&deg;C</td>
                    <td id="tc-o2" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">CPU Throttle: --</td>
                </tr>
                <tr>
                    <td id="tc-c3" style="padding: 2px 14px; overflow: hidden;">PKG: --W &nbsp;|&nbsp; Temp: --&deg;C</td>
                    <td id="tc-g3" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">iGPU: --W (--) &nbsp;|&nbsp; dGPU: --W</td>
                    <td id="tc-o3" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">GPU: -- &nbsp;|&nbsp; VRM: --</td>
                </tr>
                <tr>
                    <td id="tc-c4" style="padding: 2px 14px; overflow: hidden;">RAM: --</td>
                    <td id="tc-g4" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">VRAM: --</td>
                    <td id="tc-o4" style="padding: 2px 14px; border-left: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden;">Page: --</td>
                </tr>
            </tbody>
        </table>
    `;
    }
    telemetryCells = {
        c1: document.getElementById('tc-c1'),
        g1: document.getElementById('tc-g1'),
        o1: document.getElementById('tc-o1'),
        c2: document.getElementById('tc-c2'),
        g2: document.getElementById('tc-g2'),
        o2: document.getElementById('tc-o2'),
        c3: document.getElementById('tc-c3'),
        g3: document.getElementById('tc-g3'),
        o3: document.getElementById('tc-o3'),
        c4: document.getElementById('tc-c4'),
        g4: document.getElementById('tc-g4'),
        o4: document.getElementById('tc-o4')
    };
}

function updateTelemetryCells(response) {
    if (!telemetryCells || !response) return;
    if (response.cpuLoad === undefined || response.cpuClock === undefined) return;

    const cpuLimitVal = response.cpuLimit !== undefined ? Number(response.cpuLimit) : 100;
    const cpuThrottleText = cpuLimitVal < 100 ? `Yes (${cpuLimitVal}%)` : `No (${cpuLimitVal}%)`;
    const isGpuThrottleActive = String(response.hwThermal || '').trim().toLowerCase() === 'active';
    const isVrmActive = String(response.vrmBrake || '').trim().toLowerCase() === 'active';
    const gpuThrottleText = isGpuThrottleActive ? 'Yes' : 'No';
    const vrmThrottleText = isVrmActive ? 'Yes' : 'No';

    const setCell = (cell, text) => {
        if (cell && cell.textContent !== text) {
            cell.textContent = text;
        }
    };

    const formatPower = (val) => (typeof val === 'number' ? val.toFixed(1) : (val ?? '--'));

    setCell(telemetryCells.c1, `Load: ${response.cpuLoad}% \u00A0|\u00A0 ${response.cpuClock} MHz`);
    setCell(telemetryCells.g1, `Load: ${response.gpuLoad}% \u00A0|\u00A0 Core clk: ${response.coreClock} MHz`);
    setCell(telemetryCells.o1, `P-State: ${response.pState || '--'}`);

    setCell(telemetryCells.c2, response.peClock || '--');
    setCell(telemetryCells.g2, `Mem clk: ${response.memClock ?? '--'} MHz \u00A0|\u00A0 Temp: ${response.gpuTemp ?? '--'}°C`);
    setCell(telemetryCells.o2, `CPU Throttle: ${cpuThrottleText}`);

    setCell(telemetryCells.c3, `PKG: ${formatPower(response.cpuPower)}W \u00A0|\u00A0 Temp: ${response.cpuTemp ?? '--'}°C`);
    setCell(telemetryCells.g3, `iGPU: ${formatPower(response.igpuPower)}W (${response.igpuRam || '--'}) \u00A0|\u00A0 dGPU: ${formatPower(response.gpuPower)}W`);
    setCell(telemetryCells.o3, `GPU: ${gpuThrottleText} \u00A0|\u00A0 VRM: ${vrmThrottleText}`);

    setCell(telemetryCells.c4, `RAM: ${response.ramUsed || '--'}`);
    setCell(telemetryCells.g4, `VRAM: ${response.vramUsed || '--'}`);
    setCell(telemetryCells.o4, `Page: ${response.pageUsed || 'N/A'}`);
}

function checkAndSynchronizeStatsDisplay() {
    if (isStatsSynchronized || infoState !== 3) return;
    const isHwReady = Boolean(latestTelemetry && latestTelemetry.cpuLoad !== undefined && latestTelemetry.cpuClock !== undefined);
    const isPanelReady = Boolean(hasMonitorProbeCompleted && !latestTelemetry?.isProbing && waitingForProbeId === 0);
    const isPeripheralReady = isPeripheralInitialSynced;
    const isDisplayReady = isSystemDisplaySynced;

    if (!isHwReady || !isPanelReady || !isPeripheralReady || !isDisplayReady) {
        if (showTelemetryLoadingState && hardwareEl && !hardwareEl.querySelector('table')) {
            hardwareEl.textContent = 'Loading data...';
            hardwareEl.style.display = 'block';
        }
        if (panelControlsEl) {
            panelControlsEl.style.display = 'none';
        }
        return;
    }

    isStatsSynchronized = true;

    if (hardwareEl) {
        ensureTelemetryTable();
        if (latestTelemetry) {
            updateTelemetryCells(latestTelemetry);
        }
        hardwareEl.style.display = 'block';
    }

    if (panelControlsEl) {
        if (latestMonitors && latestMonitors.length > 0) {
            renderPanelControls(latestMonitors);
        } else {
            currentPanelTopologySignature = null;
            panelElementsMap.clear();
            panelGainRows = [];
            panelGainCells = [];
            lastUserModeKey = '';
            panelControlsEl.style.marginTop = '6px';
            panelControlsEl.textContent = 'No DDC/CI compatible monitors detected';
        }
        panelControlsEl.style.opacity = '1';
        panelControlsEl.style.display = 'block';
    }

    renderMouseControls();
}

function renderTelemetry(response) {
    if (handleNativeHidMessage(response)) {
        return;
    }
    if (!response || response.error) {
        nativeHidSupported = false;
        rejectAllPendingNativeHid('native_offline');
        if (infoState === 3) {
            const msg = (response && response.message) ? response.message : 'Host Offline';
            if (hardwareEl) {
                hardwareEl.textContent = `Host Offline (${msg})`;
                hardwareEl.style.display = 'block';
                telemetryCells = null;
            }
            if (panelControlsEl) {
                const hasExistingTable = panelControlsEl.querySelector('.panel-controls-grid');
                if (!hasExistingTable) {
                    panelControlsEl.textContent = `Host Offline (${msg})`;
                }
            }
        }
        return;
    }

    if (response.telemetryStatus) {
        if (response.nativeHid === true) {
            nativeHidSupported = true;
        } else if (response.nativeHid === false) {
            nativeHidSupported = false;
            rejectAllPendingNativeHid('native_unsupported');
        }
        if (infoState !== 3) return;
        if (response.telemetryStatus === 'cold' && !isStatsSynchronized) {
            showTelemetryLoadingState = true;
            if (hardwareEl && !hardwareEl.querySelector('table')) {
                hardwareEl.textContent = 'Loading data...';
                hardwareEl.style.display = 'block';
            }
        }
        return;
    }

    if (response.cpuLoad !== undefined) {
        nativeHidSupported = response.nativeHid === true;
        if (!nativeHidSupported) {
            rejectAllPendingNativeHid('native_unsupported');
        }
        latestTelemetry = response;
    } else if (response.monitors) {
        if (latestTelemetry) {
            latestTelemetry = { ...latestTelemetry, ...response };
        } else {
            latestTelemetry = response;
        }
    }

    if (infoState !== 3) return;

    if (waitingForProbeId > 0) {
        const respProbeId = Number(response.probeId || 0);
        if (respProbeId >= waitingForProbeId && !response.isProbing) {
            waitingForProbeId = 0;
            if (probeTimeoutId) {
                clearTimeout(probeTimeoutId);
                probeTimeoutId = null;
            }
        }
    }

    const isProbeInProgress = Boolean(response.isProbing) || waitingForProbeId > 0;
    if (response.hasProbed === true && !isProbeInProgress) {
        hasMonitorProbeCompleted = true;
        if (Array.isArray(response.monitors) && response.monitors.length > 0) {
            latestMonitors = response.monitors;
        } else if (Array.isArray(response.monitors) && response.monitors.length === 0) {
            latestMonitors = [];
        }
    } else if (response.hasProbed === false && !response.isProbing && !hasMonitorProbeCompleted && waitingForProbeId === 0) {
        requestEmpiricalMonitorProbe();
    }

    if (!isStatsSynchronized) {
        checkAndSynchronizeStatsDisplay();
        return;
    }

    if (latestMonitors && latestMonitors.length > 0) {
        panelControlsEl.style.display = 'block';
        renderPanelControls(latestMonitors);
    } else if (hasMonitorProbeCompleted && latestMonitors.length === 0) {
        currentPanelTopologySignature = null;
        panelElementsMap.clear();
        panelGainRows = [];
        panelGainCells = [];
        lastUserModeKey = '';
        panelControlsEl.style.marginTop = '6px';
        panelControlsEl.style.display = 'block';
        panelControlsEl.textContent = 'No DDC/CI compatible monitors detected';
    }

    if (!hardwareEl) return;
    ensureTelemetryTable();
    if (!telemetryCells) return;

    if (response.cpuLoad !== undefined && response.cpuClock !== undefined) {
        updateTelemetryCells(response);
    }
}

function requestEmpiricalMonitorProbe() {
    const probeId = ++clientProbeCounter;
    waitingForProbeId = probeId;
    if (probeTimeoutId) {
        clearTimeout(probeTimeoutId);
    }
    probeTimeoutId = setTimeout(() => {
        if (waitingForProbeId === probeId) {
            waitingForProbeId = 0;
            hasMonitorProbeCompleted = true;
            if (panelControlsEl) panelControlsEl.style.opacity = '1';
            checkAndSynchronizeStatsDisplay();
            if (isStatsSynchronized && latestTelemetry && latestTelemetry.monitors && Array.isArray(latestTelemetry.monitors)) {
                renderPanelControls(latestTelemetry.monitors);
            }
        }
        probeTimeoutId = null;
    }, NATIVE_HID_TIMEOUT_MS);

    const probeMsg = { action: 'probe_monitors', probeId: probeId };
    if (telemetryPort) {
        try {
            telemetryPort.postMessage(probeMsg);
            return;
        } catch (e) {
            telemetryPort = null;
        }
    }
    try {
        chrome.runtime.sendMessage(probeMsg, () => {
            if (chrome.runtime.lastError) return;
        });
    } catch (e) {}
}

function startTelemetryStream() {
    if (telemetryReconnectTimer) {
        clearTimeout(telemetryReconnectTimer);
        telemetryReconnectTimer = null;
    }
    if (telemetryPort || document.hidden || infoState !== 3) return;

    const shouldInitialSyncPeripherals = !isStatsSynchronized;
    if (shouldInitialSyncPeripherals) {
        showTelemetryLoadingState = false;
        if (hardwareEl) {
            hardwareEl.style.display = 'none';
            hardwareEl.textContent = '';
            telemetryCells = null;
        }
        if (panelControlsEl) {
            panelControlsEl.style.display = 'none';
            panelControlsEl.innerHTML = '';
        }
    }

    try {
        nativeHidSupported = null;
        telemetryPort = chrome.runtime.connect({ name: 'telemetry' });

        telemetryPort.onMessage.addListener((data) => {
            renderTelemetry(data);
        });

        telemetryPort.onDisconnect.addListener(() => {
            telemetryPort = null;
            nativeHidSupported = false;
            rejectAllPendingNativeHid('port_disconnected');
            isStatsSynchronized = false;
            hasMonitorProbeCompleted = false;
            isPeripheralInitialSynced = false;
            isSystemDisplaySynced = false;
            telemetrySystemDisplays = [];
            systemDisplaySyncGeneration++;
            showTelemetryLoadingState = false;
            peripheralSyncGeneration++;
            latestTelemetry = null;
            latestMonitors = [];
            currentPanelTopologySignature = null;
            panelElementsMap.clear();
            panelGainRows = [];
            panelGainCells = [];
            lastUserModeKey = '';
            if (infoState === 3 && !document.hidden) {
                if (telemetryReconnectTimer) clearTimeout(telemetryReconnectTimer);
                telemetryReconnectTimer = setTimeout(() => {
                    telemetryReconnectTimer = null;
                    if (infoState === 3 && !document.hidden && !telemetryPort) {
                        startTelemetryStream();
                    }
                }, 1000);
            }
        });
    } catch (e) {
        telemetryPort = null;
        nativeHidSupported = false;
        rejectAllPendingNativeHid('port_connect_failed');
        if (infoState === 3) {
            if (hardwareEl) {
                hardwareEl.textContent = 'Connection Error';
                hardwareEl.style.display = 'block';
            }
            if (panelControlsEl) panelControlsEl.style.display = 'none';
        }
    }
    if (shouldInitialSyncPeripherals) {
        startPeripheralsInitialSync();
    }
    if (shouldInitialSyncPeripherals || !isSystemDisplaySynced) {
        refreshTelemetrySystemDisplays();
    }
}

function stopTelemetryStream() {
    rejectAllPendingNativeHid('stream_stopped');
    nativeHidSupported = null;
    if (telemetryReconnectTimer) {
        clearTimeout(telemetryReconnectTimer);
        telemetryReconnectTimer = null;
    }
    if (probeTimeoutId) {
        clearTimeout(probeTimeoutId);
        probeTimeoutId = null;
    }
    if (telemetryPort) {
        try {
            telemetryPort.disconnect();
        } catch (e) {}
        telemetryPort = null;
    }
    isStatsSynchronized = false;
    hasMonitorProbeCompleted = false;
    isPeripheralInitialSynced = false;
    isSystemDisplaySynced = false;
    telemetrySystemDisplays = [];
    systemDisplaySyncGeneration++;
    showTelemetryLoadingState = false;
    peripheralSyncGeneration++;
    waitingForProbeId = 0;
    latestTelemetry = null;
    latestMonitors = [];
    currentPanelTopologySignature = null;
    panelElementsMap.clear();
    panelGainRows = [];
    panelGainCells = [];
    lastUserModeKey = '';
}

function setInfoState(state) {
    infoState = state;
    if (infoState !== 3) {
        cancelPendingFarDistanceRetry();
        isPeripheralInitialSynced = false;
        peripheralSyncGeneration++;
        if (waitingForProbeId > 0) {
            waitingForProbeId = 0;
            if (probeTimeoutId) {
                clearTimeout(probeTimeoutId);
                probeTimeoutId = null;
            }
        }
        if (panelControlsEl) panelControlsEl.style.opacity = '1';
    }
    if (infoState === 1) {
        // State 1: Weather (Default)
        stopTelemetryStream();
        if (weatherEl) {
            weatherEl.style.display = 'block';
            weatherEl.style.visibility = 'visible';
        }
        if (mouseControlsEl) {
            mouseControlsEl.style.display = 'none';
            mouseControlsEl.innerHTML = '';
        }
        if (hardwareEl) hardwareEl.style.display = 'none';
        if (panelControlsEl) panelControlsEl.style.display = 'none';
    } else if (infoState === 2) {
        // State 2: Empty (Show Nothing)
        stopTelemetryStream();
        if (weatherEl) weatherEl.style.display = 'none';
        if (mouseControlsEl) {
            mouseControlsEl.style.display = 'none';
            mouseControlsEl.innerHTML = '';
        }
        if (hardwareEl) hardwareEl.style.display = 'none';
        if (panelControlsEl) panelControlsEl.style.display = 'none';
    } else if (infoState === 3) {
        // State 3: Telemetry (Combined Hardware Telemetry Spec & Monitor Panel Spec)
        if (weatherEl) weatherEl.style.display = 'none';
        if (mouseControlsEl) {
            mouseControlsEl.style.display = 'none';
            mouseControlsEl.innerHTML = '';
        }

        isStatsSynchronized = false;
        hasMonitorProbeCompleted = false;
        isPeripheralInitialSynced = false;
        isSystemDisplaySynced = false;
        telemetrySystemDisplays = [];
        systemDisplaySyncGeneration++;
        showTelemetryLoadingState = false;
        latestTelemetry = null;
        latestMonitors = [];

        if (hardwareEl) {
            hardwareEl.style.display = 'none';
            hardwareEl.textContent = '';
            telemetryCells = null;
        }
        if (panelControlsEl) {
            panelControlsEl.style.display = 'none';
            panelControlsEl.innerHTML = '';
        }

        // Leading-edge immediate stream connection (0ms latency dispatch)
        if (!telemetryPort) {
            startTelemetryStream();
        } else {
            startPeripheralsInitialSync();
            refreshTelemetrySystemDisplays();
            try {
                telemetryPort.postMessage({ action: 'wake' });
            } catch (e) {
                telemetryPort = null;
                startTelemetryStream();
            }
        }
    }
}

// Pitch Black Overlay & Telemetry Disable on Logo Right-Click
let isBlackoutActive = false;
let telemetryWasActiveBeforeBlackout = false;
const blackoutOverlayEl = document.getElementById('blackout-overlay');

function triggerBlackout() {
    if (isBlackoutActive) return;
    isBlackoutActive = true;
    telemetryWasActiveBeforeBlackout = (infoState === 3);

    // Instantly strip cooldown timer to reset and remove all background daemons
    lastMouseQueryTime = 0;
    lastKeyboardQueryTime = 0;

    if (window.__ctoolkitPhoneLookupPopup?.close) {
        window.__ctoolkitPhoneLookupPopup.close();
    }

    stopTelemetryStream();

    try {
        chrome.runtime.sendMessage({ action: 'stop_telemetry_immediate' }, () => {
            if (chrome.runtime.lastError) return;
        });
    } catch {}

    if (telemetryWasActiveBeforeBlackout) {
        setInfoState(2);
    }
    if (blackoutOverlayEl) {
        blackoutOverlayEl.classList.add('active');
    }
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
    }
}

function undoBlackout() {
    if (!isBlackoutActive) return;
    isBlackoutActive = false;
    if (blackoutOverlayEl) {
        blackoutOverlayEl.classList.remove('active');
    }

    // Instantly strip cooldown timer on restore
    lastMouseQueryTime = 0;
    lastKeyboardQueryTime = 0;

    if (telemetryWasActiveBeforeBlackout) {
        setInfoState(3);
    }
    telemetryWasActiveBeforeBlackout = false;
}

if (blackoutOverlayEl) {
    blackoutOverlayEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        undoBlackout();
    });
    blackoutOverlayEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        undoBlackout();
    });
}

const logoEl = document.querySelector('.logo');
if (logoEl) {
    logoEl.addEventListener('click', () => {
        if (isBlackoutActive) return;
        const nextState = (infoState % 3) + 1;
        setInfoState(nextState);
    });
}

document.addEventListener('contextmenu', (e) => {
    if (isBlackoutActive) {
        e.preventDefault();
        e.stopPropagation();
        undoBlackout();
        return;
    }
    if (logoEl) {
        const rect = logoEl.getBoundingClientRect();
        const isInsideLogo = (e.target === logoEl) || (
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
        );
        if (isInsideLogo) {
            e.preventDefault();
            e.stopPropagation();
            triggerBlackout();
        }
    }
}, true);

document.addEventListener('click', (e) => {
    if (isBlackoutActive) {
        e.preventDefault();
        e.stopPropagation();
        undoBlackout();
    }
}, true);

document.addEventListener('keydown', (e) => {
    if (isBlackoutActive && e.key === 'Escape') {
        e.preventDefault();
        undoBlackout();
    }
});

// Pause/disconnect telemetry when tab is hidden or minimized; resume when visible
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        stopTelemetryStream();
    } else {
        updateTime();
        if (infoState === 3) {
            if (!telemetryPort) {
                startTelemetryStream();
            } else {
                refreshTelemetrySystemDisplays();
                try {
                    telemetryPort.postMessage({ action: 'wake' });
                } catch (e) {
                    telemetryPort = null;
                    startTelemetryStream();
                }
            }
        }
    }
});

// Clean up OS pipe on tab close or navigation
window.addEventListener('beforeunload', () => {
    stopTelemetryStream();
});

// =============================================================================
// PERIPHERAL DOCK (LAYOUT 4) & SAFE READ-ONLY WEBHID TELEMETRY
// =============================================================================
let isMouseQuerying = false;
let lastMouseQueryTime = 0;
const ATK_MOUSE_QUERY_COOLDOWN_MS = 10000;
let pairedAtkDevice = null;
let pendingTargetConfig = null;
let farDistanceRetryTimer = null;
let farDistanceSyncGen = 0;
let isFarDistanceRetryRunning = false;

let isKeyboardQuerying = false;
let lastKeyboardQueryTime = 0;
const KEYBOARD_QUERY_COOLDOWN_MS = 10000;
let pairedKeyboardDevice = null;
let activeMouseOnDemandPromise = null;
let lastMouseNativeFallbackEligible = false;
let lastKeyboardNativeFallbackEligible = false;

function getAtkProfile() {
    return sharedHidProfile?.atk || null;
}

function getMchoseProfile() {
    return sharedHidProfile?.mchose || null;
}

function shouldFallbackToWebHid(err, res) {
    if (err !== null && err !== undefined) {
        return err !== 'stream_stopped' && err !== 'not_in_state3';
    }
    if (!res) return true;
    return res.nativeOk !== true || res.openFailed === true;
}

async function tryNativeHidCommand(payload) {
    if (nativeHidSupported === false) {
        return { ok: false, fallbackEligible: true, aborted: false, res: null };
    }
    try {
        const res = await sendNativeHidRequest(payload, NATIVE_HID_TIMEOUT_MS);
        if (!shouldFallbackToWebHid(null, res)) {
            return { ok: true, fallbackEligible: false, aborted: false, res };
        }
        return { ok: false, fallbackEligible: true, aborted: false, res };
    } catch (err) {
        const aborted = (err === 'stream_stopped' || err === 'not_in_state3');
        return { ok: false, fallbackEligible: !aborted && shouldFallbackToWebHid(err, null), aborted, res: null };
    }
}

function resetMouseTelemetryState() {
    mouseState.isPaired = false;
    mouseState.name = null;
    mouseState.sensor = null;
    mouseState.battery = null;
    mouseState.voltage = null;
    mouseState.pollingRate = null;
    mouseState.dpi = null;
    mouseState.stage = null;
    mouseState.debounce = null;
    mouseState.motionSync = null;
    mouseState.farDistance = null;
    mouseState.firmware = null;
    mouseState.connection = null;
}

function resetKeyboardTelemetryState() {
    keyboardState.isPaired = false;
    keyboardState.name = 'Keyboard';
    keyboardState.layout = null;
    keyboardState.connection = null;
    keyboardState.battery = null;
    keyboardState.voltage = null;
    keyboardState.pollingRate = null;
    keyboardState.latency = null;
    keyboardState.debounce = null;
    keyboardState.firmware = null;
    keyboardState.rgbMode = null;
}

function applyNativeMouseSnapshot(res, syncConfigAndFar = true) {
    if (!res) return;
    if (typeof res.name === 'string' && res.name) mouseState.name = res.name;
    if (typeof res.sensor === 'string' && res.sensor) mouseState.sensor = res.sensor;
    if (typeof res.battery === 'number') mouseState.battery = res.battery;
    if (typeof res.voltage === 'string' && res.voltage) mouseState.voltage = res.voltage;
    if (typeof res.firmware === 'string' && res.firmware) mouseState.firmware = res.firmware;
    if (typeof res.pollingRate === 'string' && res.pollingRate) mouseState.pollingRate = res.pollingRate;
    if (typeof res.stage === 'string' && res.stage) mouseState.stage = res.stage;
    if (typeof res.debounce === 'string' && res.debounce) mouseState.debounce = res.debounce;
    if (typeof res.motionSync === 'boolean') mouseState.motionSync = res.motionSync;
    if (typeof res.dpi === 'string' && res.dpi) mouseState.dpi = res.dpi;
    if (typeof res.connection === 'string' && res.connection) mouseState.connection = res.connection;
    if (syncConfigAndFar && pendingTargetConfig === null) {
        if (typeof res.config === 'number') {
            mouseState.config = res.config;
            try { localStorage.setItem('atkMouseConfig', String(mouseState.config)); } catch {}
        }
        if (typeof res.farDistance === 'boolean') {
            mouseState.farDistance = res.farDistance;
        }
    }
}

const mouseState = {
    name: null,
    sensor: null,
    config: 0,
    battery: null,
    voltage: null,
    pollingRate: null,
    dpi: null,
    stage: null,
    debounce: null,
    motionSync: null,
    farDistance: null,
    firmware: null,
    connection: null,
    isPaired: false,
    configs: [
        { id: 0, label: 'Config 1' },
        { id: 1, label: 'Config 2' },
        { id: 2, label: 'Config 3' },
        { id: 3, label: 'Config 4' }
    ]
};

const keyboardState = {
    name: 'Keyboard',
    layout: null,
    config: 0,
    battery: null,
    voltage: null,
    pollingRate: null,
    latency: null,
    debounce: null,
    rgbMode: null,
    firmware: null,
    connection: null,
    isPaired: false,
    configs: [
        { id: 0, label: 'Config 1' },
        { id: 1, label: 'Config 2' },
        { id: 2, label: 'Config 3' },
        { id: 3, label: 'Config 4' }
    ]
};

try {
    const savedMouseCfg = localStorage.getItem('atkMouseConfig');
    if (savedMouseCfg !== null) {
        const parsed = parseInt(savedMouseCfg, 10);
        if (!isNaN(parsed) && parsed >= 0 && parsed <= 3) {
            mouseState.config = parsed;
        }
    }
} catch {}

try {
    const savedKbCfg = localStorage.getItem('keyboardConfig');
    if (savedKbCfg !== null) {
        const parsed = parseInt(savedKbCfg, 10);
        if (!isNaN(parsed) && parsed >= 0 && parsed <= 3) {
            keyboardState.config = parsed;
        }
    }
} catch {}


function calculateAtkChecksum(reportId, data15, checksumBase) {
    let sum = reportId;
    for (let i = 0; i < 15; i++) {
        sum += (data15[i] || 0);
    }
    return (checksumBase - (sum & 0xFF)) & 0xFF;
}

function buildAtkPacket(commandId, address = 0, dataLen = 0, payloadBytes = null) {
    const atk = getAtkProfile();
    const pktSize = atk?.packetSize || 16;
    const reportId = atk?.reportId ?? 0;
    const checksumBase = atk?.checksumBase ?? 0;
    const pkt = new Uint8Array(pktSize);
    pkt[0] = commandId;
    pkt[1] = 0;
    pkt[2] = (address >> 8) & 0xFF;
    pkt[3] = address & 0xFF;
    pkt[4] = dataLen;
    if (payloadBytes && payloadBytes.length > 0) {
        for (let i = 0; i < payloadBytes.length && i < 10; i++) {
            pkt[5 + i] = payloadBytes[i];
        }
    }
    pkt[pktSize - 1] = calculateAtkChecksum(reportId, pkt, checksumBase);
    return pkt;
}

function getExpectedAtkFarDistance(configId) {
    const gamingIdx = getAtkProfile()?.gamingConfigIndex ?? 1;
    return configId === gamingIdx ? 1 : 0;
}

function cancelPendingFarDistanceRetry(invalidate = true) {
    if (invalidate) {
        farDistanceSyncGen++;
    }
    if (farDistanceRetryTimer) {
        clearTimeout(farDistanceRetryTimer);
        farDistanceRetryTimer = null;
    }
}

async function readAtkFarDistance(device) {
    const atk = getAtkProfile();
    if (!atk) return null;
    try {
        const resp = await sendAtkHidCommand(
            device,
            atk.commands.getFarDistance,
            0,
            0,
            null,
            atk.timeouts.farDistanceReadMs
        );
        if (resp && resp.byteLength >= 6) {
            return resp.getUint8(5) === 1 ? 1 : 0;
        }
    } catch {}
    return null;
}

async function sendAtkFarDistanceCommand(device, targetVal) {
    const atk = getAtkProfile();
    if (!atk) return false;
    const val = targetVal ? 1 : 0;
    try {
        await sendAtkHidCommand(
            device,
            atk.commands.setFarDistance,
            0,
            atk.farDistanceLen,
            [val],
            atk.timeouts.farDistanceWriteMs
        );
        return true;
    } catch (err) {
        console.debug('[CToolkit] SetFarDistance timeout/error:', err);
        return false;
    }
}

async function writeAtkFarDistanceOnce(device, targetVal) {
    const val = targetVal ? 1 : 0;
    const writeOk = await sendAtkFarDistanceCommand(device, val);
    const actual = await readAtkFarDistance(device);
    if (actual !== null) {
        return { ok: actual === val, actual };
    }
    return { ok: writeOk, actual: writeOk ? val : null };
}

function scheduleAtkFarDistanceRetry(targetVal, attempt, syncGen) {
    const atk = getAtkProfile();
    const maxRetries = atk?.timeouts?.farDistanceMaxRetries ?? 0;
    const retryDelayMs = atk?.timeouts?.farDistanceRetryDelayMs ?? 0;
    if (!atk || syncGen !== farDistanceSyncGen || attempt > maxRetries || infoState !== 3) {
        return;
    }
    if (farDistanceRetryTimer) {
        clearTimeout(farDistanceRetryTimer);
    }
    farDistanceRetryTimer = setTimeout(async () => {
        farDistanceRetryTimer = null;
        if (syncGen !== farDistanceSyncGen || infoState !== 3 || pendingTargetConfig !== null) {
            return;
        }
        if (activeMouseQueryPromise) {
            try { await activeMouseQueryPromise; } catch {}
            if (syncGen !== farDistanceSyncGen || infoState !== 3 || pendingTargetConfig !== null) {
                return;
            }
        }
        if (isMouseQuerying || isFarDistanceRetryRunning) {
            if (attempt < maxRetries) {
                scheduleAtkFarDistanceRetry(targetVal, attempt + 1, syncGen);
            }
            return;
        }

        isFarDistanceRetryRunning = true;
        let res = { ok: false, actual: null };
        try {
            const nativeOutcome = (mouseTransport !== 'webhid')
                ? await tryNativeHidCommand({ action: 'hid_set_mouse_far_distance', value: targetVal ? 1 : 0 })
                : { ok: false, fallbackEligible: true, aborted: false, res: null };

            if (syncGen !== farDistanceSyncGen || infoState !== 3 || nativeOutcome.aborted) {
                return;
            }
            if (nativeOutcome.ok) {
                const nativeRes = nativeOutcome.res;
                if (nativeRes.paired && typeof nativeRes.actual === 'number' && nativeRes.actual >= 0) {
                    mouseState.farDistance = nativeRes.actual === 1;
                }
                res = {
                    ok: Boolean(nativeRes.ok),
                    actual: (typeof nativeRes.actual === 'number' && nativeRes.actual >= 0) ? nativeRes.actual : null
                };
            } else if (nativeOutcome.fallbackEligible && pairedAtkDevice) {
                if (!pairedAtkDevice.opened) {
                    await pairedAtkDevice.open();
                }
                if (syncGen === farDistanceSyncGen && infoState === 3) {
                    res = await writeAtkFarDistanceOnce(pairedAtkDevice, targetVal);
                    if (res.actual !== null && syncGen === farDistanceSyncGen) {
                        mouseState.farDistance = res.actual === 1;
                    }
                }
            }
        } catch (err) {
            console.debug('[CToolkit] SetFarDistance retry attempt failed:', err);
        } finally {
            if (pairedAtkDevice && pairedAtkDevice.opened) {
                try { await pairedAtkDevice.close(); } catch {}
            }
            isFarDistanceRetryRunning = false;
            updatePeripheralDockUI();
        }

        if (!res.ok && syncGen === farDistanceSyncGen && infoState === 3 && attempt < maxRetries) {
            scheduleAtkFarDistanceRetry(targetVal, attempt + 1, syncGen);
        }
    }, retryDelayMs);
}

function sendAtkHidCommand(device, commandId, address = 0, dataLen = 0, payloadBytes = null, timeoutMs = 800) {
    return new Promise((resolve, reject) => {
        const atk = getAtkProfile();
        if (!atk || !device || !device.opened) {
            return reject(new Error('Device not open'));
        }
        const reportId = atk.reportId;

        let isSettled = false;
        const timer = setTimeout(() => {
            cleanup();
            if (!isSettled) {
                isSettled = true;
                reject(new Error(`Command ${commandId} timeout (${timeoutMs}ms)`));
            }
        }, timeoutMs);

        function onReport(event) {
            if (event.reportId !== reportId) return;
            const data = event.data;
            if (!data || data.byteLength < 6) return;
            if (data.getUint8(0) === commandId) {
                cleanup();
                if (!isSettled) {
                    isSettled = true;
                    resolve(data);
                }
            }
        }

        function cleanup() {
            clearTimeout(timer);
            try {
                device.removeEventListener('inputreport', onReport);
            } catch {}
        }

        device.addEventListener('inputreport', onReport);

        const packet = buildAtkPacket(commandId, address, dataLen, payloadBytes);
        device.sendReport(reportId, packet).catch(err => {
            cleanup();
            if (!isSettled) {
                isSettled = true;
                reject(err);
            }
        });
    });
}

function decodeAtkDpi(xDpi, yDpi, dpiEx, sensor = '') {
    const a = (dpiEx & 12) >> 2;
    const s = (dpiEx & 192) >> 6;
    const o = xDpi | (a << 8);
    const g = yDpi | (s << 8);

    let xVal;
    let yVal;

    const sensorUpper = String(sensor || '').toUpperCase();
    if (sensorUpper.includes('ULTRA')) {
        // PAW3950 Ultra (ya): <= 10000 uses 10 DPI steps; > 10000 uses 50 DPI steps + 10050 base
        const ze = 10050;
        const l = dpiEx & 2;
        const h = dpiEx & 32;
        xVal = l ? (o * 50 + ze) : ((o + 1) * 10);
        yVal = h ? (g * 50 + ze) : ((g + 1) * 10);
        if (dpiEx & 1) xVal *= 2;
        if (dpiEx & 16) yVal *= 2;
    } else if (sensorUpper.includes('CORE26K')) {
        const multX = (dpiEx & 2) ? 100 : 50;
        const multY = (dpiEx & 32) ? 100 : 50;
        xVal = (o + 1) * multX * ((dpiEx & 1) ? 2 : 1);
        yVal = (g + 1) * multY * ((dpiEx & 16) ? 2 : 1);
    } else {
        // PAW3950, PAW3395, PAW3395Ultra, PAW3950DM default (Pa): (o + 1) * 50
        xVal = (o + 1) * 50 * ((dpiEx & 1) ? 2 : 1);
        yVal = (g + 1) * 50 * ((dpiEx & 16) ? 2 : 1);
    }

    if (xVal > 0 && xVal < 50000) {
        if (yVal > 0 && yVal < 50000 && xVal !== yVal) {
            return `${xVal}x${yVal} DPI`;
        }
        return `${xVal} DPI`;
    }
    return '';
}

async function fetchAtkDpi(device, activeStage, sensor) {
    const atk = getAtkProfile();
    if (!atk || !device) return '';
    const isPaw3955 = Boolean(sensor && sensor.includes('3955'));

    if (isPaw3955) {
        try {
            const dpiAddr = atk.eeprom.dpi3955Addr + activeStage * 6;
            const dpiResp = await sendAtkHidCommand(device, atk.commands.eepromRead, dpiAddr, 6, null, atk.timeouts.queryMs);
            if (dpiResp && dpiResp.byteLength >= 11) {
                const t = dpiResp.getUint8(5);
                const a = dpiResp.getUint8(6);
                const s = dpiResp.getUint8(7);
                const o = dpiResp.getUint8(8);
                const g = dpiResp.getUint8(9);
                const m = t | (a << 8);
                const w = s | (o << 8);
                const b = (g & 1) !== 0 ? 2 : 1;
                const D = (g & 16) !== 0 ? 2 : 1;
                const xVal = (m + 1) * b;
                const yVal = (w + 1) * D;
                if (xVal > 0 && xVal < 50000) {
                    if (yVal > 0 && yVal < 50000 && xVal !== yVal) {
                        return `${xVal}x${yVal} DPI`;
                    }
                    return `${xVal} DPI`;
                }
            }
        } catch {}
    }

    try {
        const dpiEepromAddr = atk.eeprom.dpiClassicAddr + Math.floor(activeStage / 2) * 8;
        const dpiResp = await sendAtkHidCommand(device, atk.commands.eepromRead, dpiEepromAddr, 8, null, atk.timeouts.queryMs);
        if (dpiResp && dpiResp.byteLength >= 13) {
            const stageOffset = (activeStage % 2) * 4;
            const xDpi = dpiResp.getUint8(5 + stageOffset);
            const yDpi = dpiResp.getUint8(5 + stageOffset + 1);
            const dpiEx = dpiResp.getUint8(5 + stageOffset + 2);
            return decodeAtkDpi(xDpi, yDpi, dpiEx, sensor);
        }
    } catch {}

    return '';
}

function isAtkCommDevice(d) {
    const atk = getAtkProfile();
    if (!atk || !d || d.vendorId !== atk.vendorId) return false;
    if (Array.isArray(d.collections)) {
        for (const col of d.collections) {
            if (col.usagePage === atk.usagePage && col.usage === atk.usage) {
                return true;
            }
        }
    }
    return false;
}

async function getPairedAtkCommDevice() {
    await sharedProfilesReady;
    if (typeof navigator === 'undefined' || !navigator.hid) return null;
    try {
        const devices = await navigator.hid.getDevices();
        for (const dev of devices) {
            if (isAtkCommDevice(dev)) {
                return dev;
            }
        }
        return null;
    } catch {
        return null;
    }
}

function isMchoseKeyboardDevice(device) {
    const kb = getMchoseProfile();
    if (!kb || !device || device.vendorId !== kb.vendorId) return false;
    if (Array.isArray(device.collections)) {
        const matchCollection = (cols) => {
            for (const col of cols) {
                if (col.usagePage === kb.usagePage && col.usage === kb.usage) {
                    return true;
                }
                if (Array.isArray(col.children) && matchCollection(col.children)) {
                    return true;
                }
            }
            return false;
        };
        return matchCollection(device.collections);
    }
    return false;
}

async function getPairedKeyboardDevice() {
    await sharedProfilesReady;
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid) return null;
    try {
        const devices = await navigator.hid.getDevices();
        for (const dev of devices) {
            if (isMchoseKeyboardDevice(dev)) {
                return dev;
            }
        }
        return null;
    } catch {
        return null;
    }
}

async function queryAtkMouseState(device, force = false) {
    if (activeMouseQueryPromise) return activeMouseQueryPromise;
    if (!device || isMouseQuerying || (infoState !== 3 && pendingTargetConfig === null)) return;
    await sharedProfilesReady;
    const atk = getAtkProfile();
    if (!atk) return;
    const now = Date.now();

    if (!force && (now - lastMouseQueryTime < ATK_MOUSE_QUERY_COOLDOWN_MS) && mouseState.config !== null && mouseState.dpi && mouseState.farDistance !== null) {
        renderMouseControls();
        return;
    }

    isMouseQuerying = true;
    activeMouseQueryPromise = (async () => {
        let gotAnyResponse = false;
        try {
            if (!device.opened) {
                await device.open();
            }

            // 1. Fail-fast Reachability & Battery Level / Voltage before remaining queries
            try {
                const batResp = await sendAtkHidCommand(device, atk.commands.battery, 0, 0, null, atk.timeouts.queryMs);
                if (batResp && batResp.byteLength >= 6) {
                    gotAnyResponse = true;
                    mouseState.battery = batResp.getUint8(5);
                    if (batResp.byteLength >= 9) {
                        const mv = batResp.getUint16(7);
                        if (mv > 2000 && mv < 5000) {
                            mouseState.voltage = (mv / 1000.0).toFixed(2);
                        }
                    }
                }
            } catch {}

            // If wireless mouse is sleeping/unreachable on battery probe, bail immediately after 1 timeout
            if (!gotAnyResponse) {
                return;
            }

            // 2. Active Config
            try {
                const cfgResp = await sendAtkHidCommand(device, atk.commands.getConfig, 0, 0, null, atk.timeouts.queryMs);
                if (cfgResp && cfgResp.byteLength >= 6) {
                    if (pendingTargetConfig === null) {
                        mouseState.config = cfgResp.getUint8(5);
                        try { localStorage.setItem('atkMouseConfig', String(mouseState.config)); } catch {}
                    }
                }
            } catch {}

            // 2b. Ultra Long Range / FarDistanceMode
            try {
                const farVal = await readAtkFarDistance(device);
                if (farVal !== null && pendingTargetConfig === null) {
                    mouseState.farDistance = farVal === 1;
                }
            } catch {}

            // 3. Model & Sensor via CID/MID
            try {
                const cidResp = await sendAtkHidCommand(device, atk.commands.cidMid, 0, 0, null, atk.timeouts.queryMs);
                if (cidResp && cidResp.byteLength >= 7) {
                    const cid = cidResp.getUint8(5);
                    const mid = cidResp.getUint8(6);
                    const key = `${cid},${mid}`;
                    mouseState.name = device.productName || atk.defaultFallbackName || 'Mouse';
                    mouseState.sensor = atk.sensorMap[key] || 'Optical Sensor';
                }
            } catch {}

            if (!mouseState.name) {
                mouseState.name = device.productName || atk.defaultFallbackName || 'Mouse';
            }
            if (!mouseState.sensor) {
                mouseState.sensor = 'Optical Sensor';
            }

            // 4. Firmware Version
            try {
                const verResp = await sendAtkHidCommand(device, atk.commands.firmware, 0, 0, null, atk.timeouts.queryMs);
                if (verResp && verResp.byteLength >= 7) {
                    const major = verResp.getUint8(5);
                    const minor = verResp.getUint8(6);
                    mouseState.firmware = `v${major}.${minor.toString(16).padStart(2, '0')}`;
                }
            } catch {}

            // 5. Polling Rate & Active DPI Stage from EEPROM
            let activeStage = 0;
            try {
                const rateResp = await sendAtkHidCommand(device, atk.commands.eepromRead, atk.eeprom.rateAddr, atk.eeprom.rateLen, null, atk.timeouts.queryMs);
                if (rateResp && rateResp.byteLength >= 10) {
                    const rateCode = rateResp.getUint8(5);
                    mouseState.pollingRate = atk.rateMap[String(rateCode)] || `${rateCode}Hz`;
                    activeStage = rateResp.getUint8(9);
                    const maxDpi = rateResp.getUint8(7);
                    mouseState.stage = `Stage ${activeStage + 1} / ${maxDpi}`;
                }
            } catch {}

            // 6. Debounce & MotionSync from EEPROM
            try {
                const debResp = await sendAtkHidCommand(device, atk.commands.eepromRead, atk.eeprom.debounceAddr, atk.eeprom.debounceLen, null, atk.timeouts.queryMs);
                if (debResp && debResp.byteLength >= 8) {
                    mouseState.debounce = `${debResp.getUint8(5)}ms`;
                    mouseState.motionSync = debResp.getUint8(7) === 1;
                }
            } catch {}

            // 7. Exact DPI for active stage from EEPROM (cmd: 8)
            try {
                const dpiStr = await fetchAtkDpi(device, activeStage, mouseState.sensor);
                if (dpiStr) {
                    mouseState.dpi = dpiStr;
                }
            } catch {}

            if (!mouseState.connection) {
                if (device.productName && (device.productName.includes('Dongle') || device.productName.includes('Receiver'))) {
                    mouseState.connection = '2.4G Wireless';
                } else if (device.productName && device.productName.includes('Wireless')) {
                    mouseState.connection = '2.4G Wireless';
                } else {
                    mouseState.connection = 'USB / 2.4G';
                }
            }

            mouseState.isPaired = true;
            lastMouseQueryTime = Date.now();
        } catch (e) {
            console.warn('[CToolkit] Mouse WebHID query failed:', e);
        } finally {
            if (device && device.opened) {
                try { await device.close(); } catch {}
            }
            isMouseQuerying = false;
            activeMouseQueryPromise = null;
            renderMouseControls();
        }
    })();
    return activeMouseQueryPromise;
}

async function checkAndQueryAtkMouseOnDemand(force = false) {
    if (infoState !== 3) return;
    if (activeMouseOnDemandPromise) return activeMouseOnDemandPromise;
    if (activeMouseQueryPromise) return activeMouseQueryPromise;

    const now = Date.now();
    if (!force && lastMouseQueryTime && (now - lastMouseQueryTime < ATK_MOUSE_QUERY_COOLDOWN_MS) && mouseState.isPaired) {
        renderMouseControls();
        return;
    }

    activeMouseOnDemandPromise = (async () => {
        try {
            const nativeOutcome = await tryNativeHidCommand({ action: 'hid_query_mouse' });
            if (infoState !== 3 || nativeOutcome.aborted) return;

            if (nativeOutcome.ok) {
                lastMouseNativeFallbackEligible = false;
                mouseTransport = 'native';
                const nativeRes = nativeOutcome.res;
                if (nativeRes.paired) {
                    applyNativeMouseSnapshot(nativeRes, true);
                    mouseState.isPaired = true;
                    lastMouseQueryTime = Date.now();
                } else if (!nativeRes.interfacePresent) {
                    resetMouseTelemetryState();
                    lastMouseQueryTime = 0;
                }
                renderMouseControls();
                return;
            }

            lastMouseNativeFallbackEligible = nativeOutcome.fallbackEligible;
            if (nativeOutcome.fallbackEligible && infoState === 3 && !document.hidden && typeof navigator !== 'undefined' && navigator.hid) {
                if (!pairedAtkDevice) {
                    pairedAtkDevice = await getPairedAtkCommDevice();
                }
                if (pairedAtkDevice && (!lastMouseQueryTime || force || !mouseState.isPaired || Date.now() - lastMouseQueryTime > ATK_MOUSE_QUERY_COOLDOWN_MS)) {
                    mouseTransport = 'webhid';
                    await queryAtkMouseState(pairedAtkDevice, force);
                    return;
                }
            }
            renderMouseControls();
        } catch {
            renderMouseControls();
        } finally {
            activeMouseOnDemandPromise = null;
        }
    })();
    return activeMouseOnDemandPromise;
}

async function requestAtkDevicePairing() {
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid) {
        return;
    }
    await sharedProfilesReady;
    const atk = getAtkProfile();
    if (!atk) return;
    try {
        const selected = await navigator.hid.requestDevice({
            filters: [
                { vendorId: atk.vendorId, usagePage: atk.usagePage, usage: atk.usage }
            ]
        });
        const matched = selected.find(isAtkCommDevice) || (selected.length > 0 ? selected[0] : null);
        if (matched) {
            pairedAtkDevice = matched;
            mouseTransport = 'webhid';
            await queryAtkMouseState(matched, true);
        }
    } catch (e) {
        console.warn('[CToolkit] WebHID pairing cancelled or failed:', e);
    }
}

async function queryKeyboardState(device, force = false) {
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid || !device || isKeyboardQuerying) return;
    const now = Date.now();

    if (!force && (now - lastKeyboardQueryTime < KEYBOARD_QUERY_COOLDOWN_MS) && keyboardState.isPaired) {
        updatePeripheralDockUI();
        return;
    }

    isKeyboardQuerying = true;
    try {
        keyboardState.name = device.productName || 'USB Keyboard';
        keyboardState.layout = '60% ANSI (61 Keys)';
        keyboardState.connection = 'USB Wired';
        keyboardState.battery = 'Wired';
        keyboardState.voltage = null;
        keyboardState.isPaired = true;
        lastKeyboardQueryTime = Date.now();
    } finally {
        isKeyboardQuerying = false;
        updatePeripheralDockUI();
    }
}

async function checkAndQueryKeyboardOnDemand(force = false) {
    if (infoState !== 3) return;
    const now = Date.now();
    if (!force && lastKeyboardQueryTime && keyboardState.isPaired && (now - lastKeyboardQueryTime < KEYBOARD_QUERY_COOLDOWN_MS)) {
        updatePeripheralDockUI();
        return;
    }
    try {
        const nativeOutcome = await tryNativeHidCommand({ action: 'hid_query_keyboard' });
        if (infoState !== 3 || nativeOutcome.aborted) return;

        if (nativeOutcome.ok) {
            lastKeyboardNativeFallbackEligible = false;
            keyboardTransport = 'native';
            const nativeRes = nativeOutcome.res;
            if (nativeRes.paired) {
                keyboardState.name = nativeRes.name || 'USB Keyboard';
                keyboardState.layout = nativeRes.layout || '60% ANSI (61 Keys)';
                keyboardState.connection = nativeRes.connection || 'USB Wired';
                keyboardState.battery = nativeRes.battery || 'Wired';
                keyboardState.voltage = null;
                keyboardState.isPaired = true;
                lastKeyboardQueryTime = Date.now();
            } else {
                resetKeyboardTelemetryState();
                lastKeyboardQueryTime = 0;
            }
            updatePeripheralDockUI();
            return;
        }

        lastKeyboardNativeFallbackEligible = nativeOutcome.fallbackEligible;
        if (nativeOutcome.fallbackEligible && infoState === 3 && !document.hidden && typeof navigator !== 'undefined' && navigator.hid) {
            if (!pairedKeyboardDevice) {
                pairedKeyboardDevice = await getPairedKeyboardDevice();
            }
            if (pairedKeyboardDevice && (!lastKeyboardQueryTime || !keyboardState.isPaired || force || Date.now() - lastKeyboardQueryTime >= KEYBOARD_QUERY_COOLDOWN_MS)) {
                keyboardTransport = 'webhid';
                await queryKeyboardState(pairedKeyboardDevice, force);
                return;
            }
        }
        updatePeripheralDockUI();
    } catch {
        updatePeripheralDockUI();
    }
}

async function requestKeyboardDevicePairing() {
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid) {
        return;
    }
    await sharedProfilesReady;
    const kb = getMchoseProfile();
    if (!kb) return;
    try {
        const selected = await navigator.hid.requestDevice({
            filters: [
                { vendorId: kb.vendorId, usagePage: kb.usagePage, usage: kb.usage },
                { vendorId: kb.vendorId }
            ]
        });
        const matched = selected.find(isMchoseKeyboardDevice) || (await getPairedKeyboardDevice()) || (selected.length > 0 ? selected[0] : null);
        if (matched) {
            pairedKeyboardDevice = matched;
            keyboardTransport = 'webhid';
            await queryKeyboardState(matched, true);
        }
    } catch (e) {
        console.warn('[CToolkit] Keyboard WebHID pairing cancelled or failed:', e);
    }
}

async function switchAtkConfig(targetConfig) {
    if (typeof targetConfig !== 'number' || isNaN(targetConfig) || targetConfig < 0 || targetConfig > 3) return;
    if (infoState !== 3) return;

    cancelPendingFarDistanceRetry();
    pendingTargetConfig = targetConfig;
    mouseState.config = targetConfig;
    try { localStorage.setItem('atkMouseConfig', String(targetConfig)); } catch {}
    updatePeripheralDockUI();

    // Await active query completion or timeout to prevent bus collisions
    const startTime = Date.now();
    while (isMouseQuerying || isFarDistanceRetryRunning) {
        if (Date.now() - startTime > 1200) {
            isMouseQuerying = false;
            break;
        }
        await new Promise(r => setTimeout(r, 30));
        if (pendingTargetConfig !== targetConfig) {
            return;
        }
    }

    isMouseQuerying = true;
    const finalTarget = pendingTargetConfig;
    pendingTargetConfig = null;
    const targetFar = getExpectedAtkFarDistance(finalTarget);
    const syncGen = farDistanceSyncGen;
    let farVerified = true;

    try {
        mouseState.farDistance = targetFar === 1;
        updatePeripheralDockUI();

        const nativeOutcome = await tryNativeHidCommand({ action: 'hid_switch_mouse_config', config: finalTarget });
        if (nativeOutcome.aborted) return;

        if (nativeOutcome.ok) {
            lastMouseNativeFallbackEligible = false;
            mouseTransport = 'native';
            const nativeRes = nativeOutcome.res;
            if (nativeRes.paired) {
                applyNativeMouseSnapshot(nativeRes, false);
                mouseState.config = (typeof nativeRes.config === 'number') ? nativeRes.config : finalTarget;
                mouseState.farDistance = (typeof nativeRes.farDistance === 'boolean') ? nativeRes.farDistance : (targetFar === 1);
                mouseState.isPaired = true;
                lastMouseQueryTime = Date.now();
                try { localStorage.setItem('atkMouseConfig', String(mouseState.config)); } catch {}
                farVerified = Boolean(nativeRes.farOk);
            } else {
                mouseState.config = finalTarget;
                farVerified = false;
            }
        } else if (nativeOutcome.fallbackEligible) {
            lastMouseNativeFallbackEligible = true;
            if (!(await ensurePairedAtkDevice())) {
                return;
            }
            mouseTransport = 'webhid';

            await new Promise(r => setTimeout(r, 20));
            if (!pairedAtkDevice.opened) {
                await pairedAtkDevice.open();
            }

            await sharedProfilesReady;
            const atk = getAtkProfile();
            if (!atk) return;

            // Send SetCurrentConfig
            try {
                await sendAtkHidCommand(pairedAtkDevice, atk.commands.setConfig, 0, 1, [finalTarget], atk.timeouts.switchConfigMs);
            } catch (err) {
                console.debug('[CToolkit] SetCurrentConfig timeout/error:', err);
            }

            // Synchronous read-back verification lets profile/rate switch settle before FarDistance
            try {
                const cfgResp = await sendAtkHidCommand(pairedAtkDevice, atk.commands.getConfig, 0, 0, null, atk.timeouts.switchConfigReadbackMs);
                if (cfgResp && cfgResp.byteLength >= 6) {
                    mouseState.config = cfgResp.getUint8(5);
                } else {
                    mouseState.config = finalTarget;
                }
            } catch {
                mouseState.config = finalTarget;
            }

            // Enforce FarDistanceMode for switched config & verify
            const expectedFarAfterSwitch = getExpectedAtkFarDistance(mouseState.config);
            mouseState.farDistance = expectedFarAfterSwitch === 1;
            const farWriteRes = await writeAtkFarDistanceOnce(pairedAtkDevice, expectedFarAfterSwitch);
            if (farWriteRes.actual !== null) {
                mouseState.farDistance = farWriteRes.actual === 1;
            }
            farVerified = farWriteRes.ok;

            // Refresh polling rate, stage & DPI for the newly switched profile
            let activeStage = 0;
            try {
                const rateResp = await sendAtkHidCommand(pairedAtkDevice, atk.commands.eepromRead, atk.eeprom.rateAddr, atk.eeprom.rateLen, null, atk.timeouts.switchRateReadbackMs);
                if (rateResp && rateResp.byteLength >= 10) {
                    const rateCode = rateResp.getUint8(5);
                    mouseState.pollingRate = atk.rateMap[String(rateCode)] || `${rateCode}Hz`;
                    activeStage = rateResp.getUint8(9);
                    const maxDpi = rateResp.getUint8(7);
                    mouseState.stage = `Stage ${activeStage + 1} / ${maxDpi}`;

                    const dpiStr = await fetchAtkDpi(pairedAtkDevice, activeStage, mouseState.sensor);
                    if (dpiStr) {
                        mouseState.dpi = dpiStr;
                    }
                }
            } catch {}

            // Debounce & MotionSync from EEPROM addr 169 (cmd: 8)
            try {
                const debResp = await sendAtkHidCommand(pairedAtkDevice, 8, 169, 10, null, 150);
                if (debResp && debResp.byteLength >= 8) {
                    mouseState.debounce = `${debResp.getUint8(5)}ms`;
                    mouseState.motionSync = debResp.getUint8(7) === 1;
                }
            } catch {}

            mouseState.isPaired = true;
            lastMouseQueryTime = Date.now();
            try { localStorage.setItem('atkMouseConfig', String(mouseState.config)); } catch {}
        }
    } catch (e) {
        console.debug('[CToolkit] Failed to switch mouse config:', e);
        mouseState.config = finalTarget;
        farVerified = false;
    } finally {
        if (pairedAtkDevice && pairedAtkDevice.opened) {
            try { await pairedAtkDevice.close(); } catch {}
        }
        isMouseQuerying = false;
        updatePeripheralDockUI();
    }

    if (!farVerified && infoState === 3 && syncGen === farDistanceSyncGen && (mouseTransport === 'native' || pairedAtkDevice)) {
        scheduleAtkFarDistanceRetry(getExpectedAtkFarDistance(mouseState.config), 1, syncGen);
    }
}

async function ensurePairedAtkDevice() {
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid) {
        return null;
    }
    if (!pairedAtkDevice) {
        pairedAtkDevice = await getPairedAtkCommDevice();
    }
    if (!pairedAtkDevice && navigator.hid?.requestDevice) {
        await sharedProfilesReady;
        const atk = getAtkProfile();
        if (!atk) return null;
        try {
            const selected = await navigator.hid.requestDevice({
                filters: [
                    { vendorId: atk.vendorId, usagePage: atk.usagePage, usage: atk.usage }
                ]
            });
            const matched = selected.find(isAtkCommDevice) || (selected.length > 0 ? selected[0] : null);
            if (matched) {
                pairedAtkDevice = matched;
            }
        } catch (e) {
            console.warn('[CToolkit] WebHID pairing cancelled or failed:', e);
        }
    }
    return pairedAtkDevice;
}

async function toggleAtkFarDistance() {
    if (infoState !== 3) return;
    if (isMouseQuerying || isFarDistanceRetryRunning || pendingTargetConfig !== null) return;

    cancelPendingFarDistanceRetry();
    const syncGen = farDistanceSyncGen;

    const nextFar = mouseState.farDistance === true ? 0 : 1;
    mouseState.farDistance = nextFar === 1;
    updatePeripheralDockUI();

    isMouseQuerying = true;
    let writeResult = { ok: false, actual: null };
    try {
        const nativeOutcome = await tryNativeHidCommand({ action: 'hid_set_mouse_far_distance', value: nextFar });
        if (nativeOutcome.aborted) return;

        if (nativeOutcome.ok) {
            lastMouseNativeFallbackEligible = false;
            mouseTransport = 'native';
            const nativeRes = nativeOutcome.res;
            if (nativeRes.paired) {
                if (typeof nativeRes.actual === 'number' && nativeRes.actual >= 0 && syncGen === farDistanceSyncGen) {
                    mouseState.farDistance = nativeRes.actual === 1;
                }
                mouseState.isPaired = true;
                lastMouseQueryTime = Date.now();
                writeResult = {
                    ok: Boolean(nativeRes.ok),
                    actual: (typeof nativeRes.actual === 'number' && nativeRes.actual >= 0) ? nativeRes.actual : null
                };
            }
        } else if (nativeOutcome.fallbackEligible) {
            lastMouseNativeFallbackEligible = true;
            if (!(await ensurePairedAtkDevice())) return;
            mouseTransport = 'webhid';
            if (!pairedAtkDevice.opened) {
                await pairedAtkDevice.open();
            }
            writeResult = await writeAtkFarDistanceOnce(pairedAtkDevice, nextFar);
            if (writeResult.actual !== null && syncGen === farDistanceSyncGen) {
                mouseState.farDistance = writeResult.actual === 1;
            }
            mouseState.isPaired = true;
            lastMouseQueryTime = Date.now();
        }
    } catch (err) {
        console.debug('[CToolkit] Failed to toggle Long Range mode:', err);
    } finally {
        if (pairedAtkDevice && pairedAtkDevice.opened) {
            try { await pairedAtkDevice.close(); } catch {}
        }
        isMouseQuerying = false;
        updatePeripheralDockUI();
    }

    if (!writeResult.ok && infoState === 3 && syncGen === farDistanceSyncGen && (mouseTransport === 'native' || pairedAtkDevice)) {
        scheduleAtkFarDistanceRetry(nextFar, 1, syncGen);
    }
}

function switchKeyboardConfig(targetConfig) {
    if (typeof targetConfig !== 'number' || isNaN(targetConfig) || targetConfig < 0 || targetConfig > 3) return;
    keyboardState.config = targetConfig;
    try {
        localStorage.setItem('keyboardConfig', String(targetConfig));
    } catch {}
    updatePeripheralDockUI();
}

function renderPeripheralDockHtml() {
    let kbBatText = '--%';
    if (keyboardState.isPaired && keyboardState.battery === 'Wired') {
        kbBatText = 'Wired';
    } else if (keyboardState.isPaired && keyboardState.battery !== null) {
        kbBatText = `${keyboardState.battery}%`;
    }
    const msBatText = (mouseState.isPaired && mouseState.battery !== null) ? `${mouseState.battery}%` : '--%';

    const kbConfigsHtml = [0, 1, 2, 3].map(cfgId => {
        const isActive = keyboardState.config === cfgId;
        return `<button type="button" class="peripheral-config-btn${isActive ? ' active' : ''}" data-device="keyboard" data-config-id="${cfgId}">Cfg ${cfgId + 1}</button>`;
    }).join('');

    const msConfigsHtml = [0, 1, 2, 3].map(cfgId => {
        const isActive = mouseState.config === cfgId;
        return `<button type="button" class="peripheral-config-btn${isActive ? ' active' : ''}" data-device="mouse" data-config-id="${cfgId}">Cfg ${cfgId + 1}</button>`;
    }).join('');

    let kbBattDisplay = '--';
    if (keyboardState.isPaired && keyboardState.battery === 'Wired') {
        kbBattDisplay = 'Wired (USB)';
    } else if (keyboardState.isPaired && keyboardState.battery !== null) {
        kbBattDisplay = `${keyboardState.battery}%${keyboardState.voltage ? ` (${keyboardState.voltage}V)` : ''}`;
    }

    const msBattDisplay = (mouseState.isPaired && mouseState.battery !== null)
        ? `${mouseState.battery}%${mouseState.voltage ? ` (${mouseState.voltage}V)` : ''}`
        : '--';

    return `
        <div class="peripheral-dock" id="peripheral-dock">
            <!-- Keyboard Micro-Pill & Popover Island -->
            <div class="peripheral-pill-wrap" data-device="keyboard">
                <button type="button" class="peripheral-micro-pill" id="pill-keyboard" aria-haspopup="dialog" aria-expanded="false" aria-label="Keyboard Settings">
                    <span class="peripheral-pill-tag">KB</span>
                    <span class="peripheral-pill-batt" id="kb-pill-batt">${kbBatText}</span>
                    <span class="peripheral-pill-indicator"></span>
                </button>
                <div class="peripheral-popover" id="keyboard-popover" role="dialog" aria-label="Keyboard Quick Configuration">
                    <div class="peripheral-popover-header">
                        <span class="peripheral-popover-title" id="kb-popover-name">${keyboardState.name || 'Keyboard'}</span>
                        <span class="peripheral-popover-badge" id="kb-popover-badge">${keyboardState.isPaired ? 'Paired' : 'Unpaired'}</span>
                    </div>
                    <div class="peripheral-popover-configs" id="kb-popover-configs">
                        ${kbConfigsHtml}
                    </div>
                    <div class="peripheral-popover-stats">
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Layout</span><span class="peripheral-stat-val" id="kb-stat-layout">${keyboardState.layout || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Rate</span><span class="peripheral-stat-val" id="kb-stat-rate">${keyboardState.pollingRate || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Battery</span><span class="peripheral-stat-val" id="kb-stat-batt">${kbBattDisplay}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Latency</span><span class="peripheral-stat-val" id="kb-stat-latency">${keyboardState.latency || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Debounce</span><span class="peripheral-stat-val" id="kb-stat-debounce">${keyboardState.debounce || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Firmware</span><span class="peripheral-stat-val" id="kb-stat-firmware">${keyboardState.firmware || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Link</span><span class="peripheral-stat-val" id="kb-stat-link">${keyboardState.connection || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">RGB</span><span class="peripheral-stat-val" id="kb-stat-rgb">${keyboardState.rgbMode || '--'}</span></div>
                    </div>
                </div>
            </div>

            <!-- Mouse Micro-Pill & Popover Island -->
            <div class="peripheral-pill-wrap" data-device="mouse">
                <button type="button" class="peripheral-micro-pill" id="pill-mouse" aria-haspopup="dialog" aria-expanded="false" aria-label="Mouse Settings">
                    <span class="peripheral-pill-tag">MS</span>
                    <span class="peripheral-pill-batt" id="mouse-pill-batt">${msBatText}</span>
                    <span class="peripheral-pill-indicator"></span>
                </button>
                <div class="peripheral-popover" id="mouse-popover" role="dialog" aria-label="Mouse Quick Configuration">
                    <div class="peripheral-popover-header">
                        <span class="peripheral-popover-title" id="mouse-popover-name">${mouseState.name || 'Mouse'}</span>
                        <span class="peripheral-popover-badge" id="mouse-popover-badge">${mouseState.isPaired ? 'Paired' : 'Unpaired'}</span>
                    </div>
                    <div class="peripheral-popover-configs" id="mouse-popover-configs">
                        ${msConfigsHtml}
                    </div>
                    <div class="peripheral-popover-stats">
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">DPI</span><span class="peripheral-stat-val" id="mouse-stat-dpi">${mouseState.dpi || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Rate</span><span class="peripheral-stat-val" id="mouse-stat-rate">${mouseState.pollingRate || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Battery</span><span class="peripheral-stat-val" id="mouse-stat-batt">${msBattDisplay}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Sensor</span><span class="peripheral-stat-val" id="mouse-stat-sensor">${mouseState.sensor || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Stage</span><span class="peripheral-stat-val" id="mouse-stat-stage">${mouseState.stage || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Debounce</span><span class="peripheral-stat-val" id="mouse-stat-debounce">${mouseState.debounce || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">MotionSync</span><span class="peripheral-stat-val" id="mouse-stat-motionsync">${mouseState.motionSync !== null ? (mouseState.motionSync ? 'On' : 'Off') : '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Firmware</span><span class="peripheral-stat-val" id="mouse-stat-firmware">${mouseState.firmware || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Link</span><span class="peripheral-stat-val" id="mouse-stat-link">${mouseState.connection || '--'}</span></div>
                        <div class="peripheral-stat-item"><span class="peripheral-stat-lbl">Long Range</span><button type="button" class="peripheral-stat-toggle${mouseState.isPaired && mouseState.farDistance === true ? ' is-on' : ''}" id="mouse-stat-longrange"${mouseState.isPaired ? '' : ' disabled'}>${mouseState.isPaired && mouseState.farDistance !== null ? (mouseState.farDistance ? 'On' : 'Off') : '--'}</button></div>
                    </div>
                </div>
            </div>
        </div>
    `;
}

function setTextIfChanged(el, nextText) {
    if (el && el.textContent !== nextText) {
        el.textContent = nextText;
    }
}

function updatePeripheralDockUI(container = document) {
    const dockEl = (container && container.id === 'peripheral-dock')
        ? container
        : ((container && container.querySelector && container.querySelector('#peripheral-dock'))
        || (container && container.closest && container.closest('#peripheral-dock'))
        || document.querySelector('#peripheral-dock'));
    if (!dockEl) return;

    // Update Keyboard pill & popover (mutate DOM strictly on changed values)
    let nextKbPillBatt = '--%';
    if (keyboardState.isPaired && keyboardState.battery === 'Wired') {
        nextKbPillBatt = 'Wired';
    } else if (keyboardState.isPaired && keyboardState.battery !== null) {
        nextKbPillBatt = `${keyboardState.battery}%`;
    }
    setTextIfChanged(dockEl.querySelector('#kb-pill-batt'), nextKbPillBatt);
    setTextIfChanged(dockEl.querySelector('#kb-popover-name'), keyboardState.name || 'Keyboard');
    setTextIfChanged(dockEl.querySelector('#kb-popover-badge'), keyboardState.isPaired ? 'Paired' : 'Unpaired');

    const kbBtns = dockEl.querySelectorAll('#kb-popover-configs .peripheral-config-btn');
    kbBtns.forEach(btn => {
        const cfgId = parseInt(btn.getAttribute('data-config-id'), 10);
        const shouldBeActive = cfgId === keyboardState.config;
        if (shouldBeActive && !btn.classList.contains('active')) {
            btn.classList.add('active');
        } else if (!shouldBeActive && btn.classList.contains('active')) {
            btn.classList.remove('active');
        }
    });

    setTextIfChanged(dockEl.querySelector('#kb-stat-layout'), keyboardState.layout || '--');
    setTextIfChanged(dockEl.querySelector('#kb-stat-rate'), keyboardState.pollingRate || '--');
    let nextKbStatBatt = '--';
    if (keyboardState.isPaired && keyboardState.battery === 'Wired') {
        nextKbStatBatt = 'Wired (USB)';
    } else if (keyboardState.isPaired && keyboardState.battery !== null) {
        nextKbStatBatt = `${keyboardState.battery}%${keyboardState.voltage ? ` (${keyboardState.voltage}V)` : ''}`;
    }
    setTextIfChanged(dockEl.querySelector('#kb-stat-batt'), nextKbStatBatt);
    setTextIfChanged(dockEl.querySelector('#kb-stat-latency'), keyboardState.latency || '--');
    setTextIfChanged(dockEl.querySelector('#kb-stat-debounce'), keyboardState.debounce || '--');
    setTextIfChanged(dockEl.querySelector('#kb-stat-firmware'), keyboardState.firmware || '--');
    setTextIfChanged(dockEl.querySelector('#kb-stat-link'), keyboardState.connection || '--');
    setTextIfChanged(dockEl.querySelector('#kb-stat-rgb'), keyboardState.rgbMode || '--');

    // Update Mouse pill & popover
    setTextIfChanged(
        dockEl.querySelector('#mouse-pill-batt'),
        (mouseState.isPaired && mouseState.battery !== null) ? `${mouseState.battery}%` : '--%'
    );
    setTextIfChanged(
        dockEl.querySelector('#mouse-popover-name'),
        mouseState.name || 'Mouse'
    );
    setTextIfChanged(
        dockEl.querySelector('#mouse-popover-badge'),
        mouseState.isPaired ? 'Paired' : 'Unpaired'
    );

    const mouseBtns = dockEl.querySelectorAll('#mouse-popover-configs .peripheral-config-btn');
    mouseBtns.forEach(btn => {
        const cfgId = parseInt(btn.getAttribute('data-config-id'), 10);
        const shouldBeActive = cfgId === mouseState.config;
        if (shouldBeActive && !btn.classList.contains('active')) {
            btn.classList.add('active');
        } else if (!shouldBeActive && btn.classList.contains('active')) {
            btn.classList.remove('active');
        }
    });

    setTextIfChanged(dockEl.querySelector('#mouse-stat-dpi'), mouseState.dpi || '--');
    setTextIfChanged(dockEl.querySelector('#mouse-stat-rate'), mouseState.pollingRate || '--');
    setTextIfChanged(
        dockEl.querySelector('#mouse-stat-batt'),
        (mouseState.isPaired && mouseState.battery !== null)
            ? `${mouseState.battery}%${mouseState.voltage ? ` (${mouseState.voltage}V)` : ''}`
            : '--'
    );
    setTextIfChanged(dockEl.querySelector('#mouse-stat-sensor'), mouseState.sensor || '--');
    setTextIfChanged(dockEl.querySelector('#mouse-stat-stage'), mouseState.stage || '--');
    setTextIfChanged(dockEl.querySelector('#mouse-stat-debounce'), mouseState.debounce || '--');
    setTextIfChanged(
        dockEl.querySelector('#mouse-stat-motionsync'),
        mouseState.motionSync !== null ? (mouseState.motionSync ? 'On' : 'Off') : '--'
    );
    setTextIfChanged(dockEl.querySelector('#mouse-stat-firmware'), mouseState.firmware || '--');
    setTextIfChanged(dockEl.querySelector('#mouse-stat-link'), mouseState.connection || '--');
    const longRangeBtn = dockEl.querySelector('#mouse-stat-longrange');
    if (longRangeBtn) {
        const hasFarVal = mouseState.isPaired && mouseState.farDistance !== null;
        setTextIfChanged(longRangeBtn, hasFarVal ? (mouseState.farDistance ? 'On' : 'Off') : '--');
        longRangeBtn.classList.toggle('is-on', hasFarVal && mouseState.farDistance === true);
        longRangeBtn.disabled = !mouseState.isPaired;
    }
}

function attachPeripheralDockListeners(container = document) {
    const dockEl = (container && container.id === 'peripheral-dock')
        ? container
        : ((container && container.querySelector && container.querySelector('#peripheral-dock'))
        || (container && container.closest && container.closest('#peripheral-dock'))
        || document.querySelector('#peripheral-dock'));
    if (!dockEl) return;

    const btns = dockEl.querySelectorAll('.peripheral-config-btn');
    btns.forEach(btn => {
        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const device = btn.getAttribute('data-device');
            const cfgId = parseInt(btn.getAttribute('data-config-id'), 10);
            if (!isNaN(cfgId)) {
                if (device === 'keyboard') {
                    switchKeyboardConfig(cfgId);
                } else if (device === 'mouse') {
                    switchAtkConfig(cfgId);
                }
            }
        };
    });

    const kbWrap = dockEl.querySelector('.peripheral-pill-wrap[data-device="keyboard"]');
    if (kbWrap) {
        kbWrap.onmouseenter = () => {
            if (!keyboardState.isPaired || Date.now() - lastKeyboardQueryTime >= KEYBOARD_QUERY_COOLDOWN_MS) {
                checkAndQueryKeyboardOnDemand(false);
            }
        };
    }

    const triggerPeripheralAction = async (getState, queryFn, pairFn, getPairedDev, isFallbackEligible) => {
        if (infoState !== 3) return;
        if (getState().isPaired) {
            await queryFn(true);
            return;
        }
        if (nativeHidSupported === false) {
            await pairFn();
            return;
        }
        await queryFn(true);
        if (!getState().isPaired && !getPairedDev() && isFallbackEligible()) {
            await pairFn();
        }
    };

    const handleKeyboardTrigger = () => triggerPeripheralAction(
        () => keyboardState,
        checkAndQueryKeyboardOnDemand,
        requestKeyboardDevicePairing,
        () => pairedKeyboardDevice,
        () => lastKeyboardNativeFallbackEligible
    );

    const pillKeyboard = dockEl.querySelector('#pill-keyboard');
    if (pillKeyboard) {
        pillKeyboard.onclick = (e) => {
            e.preventDefault();
            handleKeyboardTrigger();
        };
    }

    const badgeKeyboard = dockEl.querySelector('#kb-popover-badge');
    if (badgeKeyboard) {
        badgeKeyboard.style.cursor = 'pointer';
        badgeKeyboard.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleKeyboardTrigger();
        };
    }

    const mouseWrap = dockEl.querySelector('.peripheral-pill-wrap[data-device="mouse"]');
    if (mouseWrap) {
        mouseWrap.onmouseenter = () => {
            if (!mouseState.isPaired || Date.now() - lastMouseQueryTime >= ATK_MOUSE_QUERY_COOLDOWN_MS) {
                checkAndQueryAtkMouseOnDemand(false);
            }
        };
    }

    const handleMouseTrigger = () => triggerPeripheralAction(
        () => mouseState,
        checkAndQueryAtkMouseOnDemand,
        requestAtkDevicePairing,
        () => pairedAtkDevice,
        () => lastMouseNativeFallbackEligible
    );

    const pillMouse = dockEl.querySelector('#pill-mouse');
    if (pillMouse) {
        pillMouse.onclick = (e) => {
            e.preventDefault();
            handleMouseTrigger();
        };
    }

    const badgeMouse = dockEl.querySelector('#mouse-popover-badge');
    if (badgeMouse) {
        badgeMouse.style.cursor = 'pointer';
        badgeMouse.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleMouseTrigger();
        };
    }

    const longRangeBtn = dockEl.querySelector('#mouse-stat-longrange');
    if (longRangeBtn) {
        longRangeBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleAtkFarDistance();
        };
    }
}

function renderMouseControls() {
    if (mouseControlsEl) {
        mouseControlsEl.style.display = 'none';
        mouseControlsEl.innerHTML = '';
    }
    updatePeripheralDockUI();
}

async function initAtkWebHid() {
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid) return;
    try {
        pairedAtkDevice = await getPairedAtkCommDevice();
        if (pairedAtkDevice) {
            await queryAtkMouseState(pairedAtkDevice, true);
        } else {
            updatePeripheralDockUI();
        }
    } catch {
        updatePeripheralDockUI();
    }
}

async function initKeyboardWebHid() {
    if (infoState !== 3 || typeof navigator === 'undefined' || !navigator.hid) return;
    try {
        pairedKeyboardDevice = await getPairedKeyboardDevice();
        if (pairedKeyboardDevice) {
            await queryKeyboardState(pairedKeyboardDevice, true);
        } else {
            updatePeripheralDockUI();
        }
    } catch {
        updatePeripheralDockUI();
    }
}

if (typeof navigator !== 'undefined' && navigator.hid) {
    navigator.hid.addEventListener('connect', async (event) => {
        if (isAtkCommDevice(event.device)) {
            pairedAtkDevice = event.device;
            if (infoState === 3) {
                checkAndQueryAtkMouseOnDemand(true);
            } else {
                updatePeripheralDockUI();
            }
        }
        if (isMchoseKeyboardDevice(event.device)) {
            pairedKeyboardDevice = event.device;
            if (infoState === 3) {
                checkAndQueryKeyboardOnDemand(true);
            } else {
                updatePeripheralDockUI();
            }
        }
    });
    navigator.hid.addEventListener('disconnect', (event) => {
        if ((pairedAtkDevice && event.device === pairedAtkDevice) || isAtkCommDevice(event.device)) {
            pairedAtkDevice = null;
            if (mouseTransport === 'native') {
                if (infoState === 3) {
                    checkAndQueryAtkMouseOnDemand(true);
                }
            } else {
                cancelPendingFarDistanceRetry();
                resetMouseTelemetryState();
                lastMouseQueryTime = 0;
                updatePeripheralDockUI();
            }
        }
        if ((pairedKeyboardDevice && event.device === pairedKeyboardDevice) || isMchoseKeyboardDevice(event.device)) {
            pairedKeyboardDevice = null;
            if (keyboardTransport === 'native') {
                if (infoState === 3) {
                    checkAndQueryKeyboardOnDemand(true);
                }
            } else {
                resetKeyboardTelemetryState();
                lastKeyboardQueryTime = 0;
                updatePeripheralDockUI();
            }
        }
    });
}

initAtkWebHid();
initKeyboardWebHid();

})();
