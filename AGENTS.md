# CToolkit Project Rules

## Core Directives
1. **Zero Emojis**: Strictly no emojis or pictographs in responses, artifacts, code, comments, or plans.
2. **Commit & Push**: After every change, stage, commit (conventional format: `fix: <scope>`, `feat: <scope>`), and `git push origin main`.
3. **Artifacts**: Do not re-summarize created/updated artifacts; link directly and list only open questions/decisions.
4. **Math**: Use LaTeX (`$...$` / `$$...$$`) strictly for mathematical/physical formulas, never UI flows or arrows.
5. **Empirical Verification & Native First**: Inspect code/telemetry/registry/WMI before diagnosing. Prefer native Web/DOM/MV3/Win32 P/Invoke over external packages.
6. **Workspace Boundary**: Never read, query, or run commands outside this repo root. Sibling repos and parent dirs are off-limits.
7. **Line Endings & Scope**: Preserve LF (`\n`). Keep strict lexical scoping in extension scripts (`SyntaxError` re-declaration avoidance).
8. **Long Command Heartbeat**: Always set `NotificationTimeoutSeconds: 180` on `run_command` for any non-daemon long command, test, or build to avoid a cold cache.

## Intentional Features (Do Not Remove/Flag)
- `Toolkit/native-host/host.cpp`: lumped-parameter CPU temp observer.
- `Toolkit/bg-service-worker.js`: ClearURLs/shorteners remote sync + 24h alarm; hardcoded `DEFAULT_PERSISTED_ORIGINS`.
- `Toolkit/display-zoom.js`: resolution-agnostic `chrome.system.display.getInfo()` auto-zoom (debounced/throttled, managed via `popup.html`).
- `Toolkit/newtab-script.js`: IP geolocation max 1/24h; weather every 30m from cached coords.
- `Toolkit/link-unshortener.js` (non-blocking tracker stripper), `Toolkit/global-auto-copy.js` (floating chip), `Toolkit/whatsapp-virtual-camera.js`, `Toolkit/whatsapp-wide-style.js`, `Toolkit/yt-music-audio.js`, `KillWindowsSearch.bat`.

## Hardware, Native Host & Display Invariants
- **Input Coalescing**: Leading-edge 0ms dispatch for DDC/CI/brightness/contrast; trailing throttle ~40-50ms for rapid wheel/key inputs.
- **Handles & Fallbacks**: Cache `hPhys` in memory for O(1) writes (no per-write enumeration or blocking readback). `hPhys == IntPtr.Zero` is valid on `dxva2.dll` Monitor #0. On stale handle failure, re-probe once and retry.
  - External DDC/CI hierarchy: DDC/CI -> re-probe & retry -> `SetDeviceGammaRamp`.
  - Internal panel hierarchy: `IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS` on `\\.\LCD` (<10ms AC+DC) -> `root\wmi:WmiMonitorBrightnessMethods` -> `SetDeviceGammaRamp` (via `QueryDisplayConfig`). Contrast/RGB gains use LUT gamma ramps.
- **UTF-8 BOM & Target Matching**: Strip optional leading `0xEF 0xBB 0xBF` from length-prefixed stdin. Match monitors by canonical ID, PnP ID, GDI device, and internal role.
- **Teardown & Cleanup**: Never call `System.Environment.Exit` in native host worker threads; use cooperative flags (`IsRunning = false; WakeSignal.Set();`) so `finally` runs. Call `DestroyPhysicalMonitors` on distinct handle arrays (no per-element double-free). Wrap `CreateDC`, `CreateFile`, `AllocHGlobal` in `try...finally`.
- **NVML Throttle Bits**: `0x40` = HW thermal slowdown, `0x20` = SW thermal slowdown (never test generic `0x08`).
- **Display Enumeration**: Strictly `chrome.system.display.getInfo()` via `Toolkit/display-correlator.js`. Never derive numbering/bounds/resolutions or `windowsDisplayNumber` from `host.cpp`; expose only correlation IDs (`id`, `pnpId`, `gdiDevice`, `isInternal`). Label monitors `width x height`. 2D Popup grid matches desktop row/col; 1D telemetry panel puts horizontal row left-to-right then vertical displays at end.

## MV3, Auto-Zoom, WebHID & Parameter Grounding
- **CSP & IPC**: Proxy cross-origin requests through `Toolkit/bg-service-worker.js` with `host_permissions` in `Toolkit/manifest.json`. Check `if (chrome.runtime.lastError) return;` at start of `chrome.runtime.sendMessage` callbacks.
- **Auto-Zoom Concurrency**: Lock programmatic zoom calls (`setZoomSettings`, `setZoom`) with reentrancy tokens against `chrome.tabs.onZoomChange`. Bound ephemeral tab maps (`pendingPurgedTabs`).
- **WebHID Gate**: Strictly block `navigator.hid`, `queryAtkMouseState`, `checkAndQueryAtkMouseOnDemand`, `device.open` outside State 3 (`if (infoState !== 3) return;` in `Toolkit/newtab-script.js`).
- **Zero Parameter Invention**: Never fabricate magic timeouts/cooldowns/intervals/thresholds. Ground every value in explicit user instruction or existing named constants (e.g., `ATK_MOUSE_QUERY_COOLDOWN_MS`), else ask first. Audit `git diff` before commit for unprompted behavioral drift or force flags.
