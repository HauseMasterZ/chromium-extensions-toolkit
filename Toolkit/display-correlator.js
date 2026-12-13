// --- CToolkit: Display Ordering & Hardware-Resilient Identity Helper ---

(() => {
  'use strict';

  const STANDARD_DPI = 96;

  function compareDisplaysSpatially(a, b) {
    const leftDiff = (a.bounds?.left || 0) - (b.bounds?.left || 0);
    if (leftDiff !== 0) return leftDiff;
    const topDiff = (a.bounds?.top || 0) - (b.bounds?.top || 0);
    if (topDiff !== 0) return topDiff;
    const ma = getDisplayMetrics(a);
    const mb = getDisplayMetrics(b);
    const areaDiff = (mb.physW * mb.physH) - (ma.physW * ma.physH);
    if (areaDiff !== 0) return areaDiff;
    return String(a.id || '').localeCompare(String(b.id || ''));
  }

  function sortDisplaysByNumber(displays) {
    if (!Array.isArray(displays)) return [];
    return [...displays].sort((a, b) => {
      const numA = (typeof a.windowsDisplayNumber === 'number' && a.windowsDisplayNumber > 0) ? a.windowsDisplayNumber : 999;
      const numB = (typeof b.windowsDisplayNumber === 'number' && b.windowsDisplayNumber > 0) ? b.windowsDisplayNumber : 999;
      if (numA !== numB) return numA - numB;
      return compareDisplaysSpatially(a, b);
    });
  }

  function normalizeDisplayNumbers(displays) {
    if (!Array.isArray(displays)) return displays;
    const assignedNumbers = new Set();
    const sorted = sortDisplaysByNumber(displays);
    let nextFallbackNum = 1;
    for (const d of sorted) {
      if (typeof d.windowsDisplayNumber !== 'number' || d.windowsDisplayNumber <= 0 || assignedNumbers.has(d.windowsDisplayNumber)) {
        while (assignedNumbers.has(nextFallbackNum)) {
          nextFallbackNum++;
        }
        d.windowsDisplayNumber = nextFallbackNum;
      }
      assignedNumbers.add(d.windowsDisplayNumber);
    }
    return displays;
  }

  function normalizeDisplayName(name) {
    if (!name || typeof name !== 'string') return '';
    const cleaned = name.trim().toLowerCase().replace(/\s+/g, ' ');
    if (
      !cleaned ||
      cleaned === 'generic pnp monitor' ||
      cleaned === 'generic non-pnp monitor' ||
      cleaned === 'internal display' ||
      cleaned === 'built-in display' ||
      cleaned === 'default monitor' ||
      cleaned === 'pnp-monitor (standard)'
    ) {
      return '';
    }
    return cleaned;
  }

  function getDisplayMetrics(display) {
    const boundsW = Math.round(Number(display?.bounds?.width) || 0);
    const boundsH = Math.round(Number(display?.bounds?.height) || 0);

    let physW = 0;
    let physH = 0;
    let scaleX = 1;
    let scaleY = 1;

    if (Array.isArray(display?.modes) && display.modes.length > 0) {
      const activeMode = display.modes.find(m => m && m.isSelected) || display.modes.find(m => m && m.isNative);
      if (activeMode && activeMode.widthInNativePixels > 0 && activeMode.heightInNativePixels > 0) {
        physW = Math.round(activeMode.widthInNativePixels);
        physH = Math.round(activeMode.heightInNativePixels);
      }
    }

    if (boundsW > 0 && boundsH > 0) {
      scaleX = (typeof display?.dpiX === 'number' && display.dpiX > 0) ? (display.dpiX / STANDARD_DPI) : 1;
      scaleY = (typeof display?.dpiY === 'number' && display.dpiY > 0) ? (display.dpiY / STANDARD_DPI) : 1;
      if (!physW || !physH) {
        physW = Math.floor(boundsW * scaleX + 1e-4);
        physH = Math.floor(boundsH * scaleY + 1e-4);
      }
    }

    const minPhys = (physW > 0 && physH > 0) ? Math.min(physW, physH) : 0;
    const maxPhys = (physW > 0 && physH > 0) ? Math.max(physW, physH) : 0;

    return {
      boundsW,
      boundsH,
      physW,
      physH,
      minPhys,
      maxPhys,
      scaleTol: Math.ceil(Math.max(scaleX, scaleY, 1)),
      role: display?.isInternal === true ? 'int' : 'ext',
      normName: normalizeDisplayName(display?.name)
    };
  }

  function assignDisplayNumbers(displays) {
    if (!Array.isArray(displays) || displays.length === 0) return displays;

    const ordered = [...displays].sort(compareDisplaysSpatially);

    ordered.forEach((d, idx) => {
      d.windowsDisplayNumber = idx + 1;
    });
    return displays;
  }

  function normalizeZoomPercent(val) {
    if (val === 'default' || val === '' || val === false || val === null || val === undefined) return null;
    const num = Number(val);
    if (isNaN(num)) return null;
    if (num >= 25 && num <= 500) {
      return num;
    }
    return null;
  }

  function dimsClose(w1, h1, w2, h2, tol = 1) {
    return (
      w1 > 0 && h1 > 0 && w2 > 0 && h2 > 0 &&
      Math.abs(w1 - w2) <= tol &&
      Math.abs(h1 - h2) <= tol
    );
  }

  function parseHwKey(key) {
    if (typeof key !== 'string' || !key.startsWith('hw:')) return null;
    const match = /^hw:(int|ext):(n?)(\d+)x(\d+)(?::(.*))?$/.exec(key);
    if (!match) return null;
    return {
      role: match[1],
      isNorm: match[2] === 'n',
      w: Number(match[3]),
      h: Number(match[4]),
      name: match[5] || ''
    };
  }

  function getMonitorIdentityKeys(display, allDisplays) {
    const m = getDisplayMetrics(display);
    const list = (Array.isArray(allDisplays) && allDisplays.length > 0) ? allDisplays : [display];
    const peersMetrics = list.map((d) => ({ display: d, metrics: getDisplayMetrics(d) }));

    const hasPhys = m.physW > 0 && m.physH > 0;
    const hasName = Boolean(m.normName);

    const uniqueNameOriented = Boolean(
      hasPhys && hasName &&
      peersMetrics.filter(({ metrics: o }) =>
        o.role === m.role && o.normName === m.normName && dimsClose(o.physW, o.physH, m.physW, m.physH, Math.max(m.scaleTol, o.scaleTol))
      ).length <= 1
    );

    const uniqueNameNorm = Boolean(
      hasPhys && hasName &&
      peersMetrics.filter(({ metrics: o }) =>
        o.role === m.role && o.normName === m.normName && dimsClose(o.minPhys, o.maxPhys, m.minPhys, m.maxPhys, Math.max(m.scaleTol, o.scaleTol))
      ).length <= 1
    );

    const uniqueBaseOriented = Boolean(
      hasPhys &&
      peersMetrics.filter(({ metrics: o }) =>
        o.role === m.role && dimsClose(o.physW, o.physH, m.physW, m.physH, Math.max(m.scaleTol, o.scaleTol))
      ).length <= 1
    );

    const uniqueBaseNorm = Boolean(
      hasPhys &&
      peersMetrics.filter(({ metrics: o }) =>
        o.role === m.role && dimsClose(o.minPhys, o.maxPhys, m.minPhys, m.maxPhys, Math.max(m.scaleTol, o.scaleTol))
      ).length <= 1
    );

    const hwSpecs = [];
    if (uniqueNameOriented) {
      hwSpecs.push({
        key: `hw:${m.role}:${m.physW}x${m.physH}:${m.normName}`,
        role: m.role,
        isNorm: false,
        w: m.physW,
        h: m.physH,
        tol: m.scaleTol,
        name: m.normName
      });
    }
    if (uniqueNameNorm) {
      hwSpecs.push({
        key: `hw:${m.role}:n${m.minPhys}x${m.maxPhys}:${m.normName}`,
        role: m.role,
        isNorm: true,
        w: m.minPhys,
        h: m.maxPhys,
        tol: m.scaleTol,
        name: m.normName
      });
    }
    if (uniqueBaseOriented) {
      hwSpecs.push({
        key: `hw:${m.role}:${m.physW}x${m.physH}`,
        role: m.role,
        isNorm: false,
        w: m.physW,
        h: m.physH,
        tol: m.scaleTol,
        name: ''
      });
    }
    if (uniqueBaseNorm) {
      hwSpecs.push({
        key: `hw:${m.role}:n${m.minPhys}x${m.maxPhys}`,
        role: m.role,
        isNorm: true,
        w: m.minPhys,
        h: m.maxPhys,
        tol: m.scaleTol,
        name: ''
      });
    }

    const displayId = display?.id ? String(display.id) : '';
    const portVerifiedKey = (displayId && m.minPhys > 0)
      ? `pid:${displayId}:${m.role}:n${m.minPhys}x${m.maxPhys}`
      : null;

    let twinKey = null;
    if (hasPhys) {
      const twinPeers = peersMetrics
        .filter(({ metrics: o }) =>
          o.role === m.role &&
          o.normName === m.normName &&
          dimsClose(o.physW, o.physH, m.physW, m.physH, Math.max(m.scaleTol, o.scaleTol))
        )
        .map(({ display: peer }) => peer)
        .sort(compareDisplaysSpatially);

      if (twinPeers.length > 1) {
        const twinIdx = twinPeers.findIndex(p => p === display || (displayId && String(p.id || '') === displayId));
        if (twinIdx >= 0) {
          twinKey = `twin:${m.role}:${m.physW}x${m.physH}${m.normName ? ':' + m.normName : ''}#${twinIdx}`;
        }
      }
    }

    return {
      metrics: m,
      hwSpecs,
      portVerifiedKey,
      twinKey,
      legacyIdKey: displayId || null
    };
  }

  function parsePidKey(key) {
    if (typeof key !== 'string' || !key.startsWith('pid:')) return null;
    const match = /^pid:.+:(int|ext):n(\d+)x(\d+)$/.exec(key);
    if (!match) return null;
    return {
      role: match[1],
      minPhys: Number(match[2]),
      maxPhys: Number(match[3])
    };
  }

  function findFuzzyHwMatchKey(cfg, spec, requireExactVal = true, excludeKey = null) {
    const keys = Object.keys(cfg);
    for (const k of keys) {
      if (excludeKey && k === excludeKey) continue;
      if (requireExactVal && normalizeZoomPercent(cfg[k]) === null) continue;
      const parsed = parseHwKey(k);
      if (!parsed) continue;
      if (parsed.role !== spec.role) continue;
      if (parsed.isNorm !== spec.isNorm) continue;
      if (parsed.name !== spec.name) continue;
      if (dimsClose(parsed.w, parsed.h, spec.w, spec.h, spec.tol || 1)) {
        return k;
      }
    }
    return null;
  }

  function resolveDisplayZoom(cfg, display, allDisplays) {
    if (!cfg || typeof cfg !== 'object' || !display) return null;
    const identity = getMonitorIdentityKeys(display, allDisplays);

    // 1. Hardware trait keys (only checked for non-colliding monitors among active displays)
    for (const spec of identity.hwSpecs) {
      const exactPct = normalizeZoomPercent(cfg[spec.key]);
      if (exactPct !== null) {
        return { percent: exactPct, factor: exactPct / 100, source: 'hw', matchedKey: spec.key };
      }
      const fuzzyKey = findFuzzyHwMatchKey(cfg, spec, true);
      if (fuzzyKey) {
        const fuzzyPct = normalizeZoomPercent(cfg[fuzzyKey]);
        if (fuzzyPct !== null) {
          return { percent: fuzzyPct, factor: fuzzyPct / 100, source: 'hw-dpi', matchedKey: fuzzyKey };
        }
      }
    }

    // 2. Port-verified Chromium ID (distinguishes identical twins without leaking across monitor swaps)
    if (identity.portVerifiedKey) {
      const pidPct = normalizeZoomPercent(cfg[identity.portVerifiedKey]);
      if (pidPct !== null) {
        return { percent: pidPct, factor: pidPct / 100, source: 'pid', matchedKey: identity.portVerifiedKey };
      }
    }

    // 3. Spatial twin key (survives reboot LUID resets for identical monitors)
    if (identity.twinKey) {
      const twinPct = normalizeZoomPercent(cfg[identity.twinKey]);
      if (twinPct !== null) {
        return { percent: twinPct, factor: twinPct / 100, source: 'twin', matchedKey: identity.twinKey };
      }
    }

    // 4. Legacy Chrome display.id fallback (never uses mutable #1/#2 slot keys)
    if (identity.legacyIdKey && cfg[identity.legacyIdKey] !== undefined) {
      const legacyPct = normalizeZoomPercent(cfg[identity.legacyIdKey]);
      if (legacyPct !== null) {
        return { percent: legacyPct, factor: legacyPct / 100, source: 'legacy-id', matchedKey: identity.legacyIdKey };
      }
    }

    return null;
  }

  function saveDisplayZoomConfig(cfg, display, allDisplays, storedVal) {
    const nextCfg = (cfg && typeof cfg === 'object') ? { ...cfg } : {};
    if (!display) return nextCfg;

    const identity = getMonitorIdentityKeys(display, allDisplays);
    const pct = normalizeZoomPercent(storedVal);

    if (pct === null) {
      if (identity.portVerifiedKey) delete nextCfg[identity.portVerifiedKey];
      if (identity.twinKey) delete nextCfg[identity.twinKey];
      for (const spec of identity.hwSpecs) {
        delete nextCfg[spec.key];
        let fuzzyKey;
        while ((fuzzyKey = findFuzzyHwMatchKey(nextCfg, spec, false)) !== null) {
          delete nextCfg[fuzzyKey];
        }
      }
      // If monitor is non-colliding among connected displays, also purge stale pid: entries from prior sessions/LUIDs
      if (identity.hwSpecs.length > 0 && identity.metrics.minPhys > 0) {
        for (const k of Object.keys(nextCfg)) {
          const pidParsed = parsePidKey(k);
          if (
            pidParsed &&
            pidParsed.role === identity.metrics.role &&
            dimsClose(pidParsed.minPhys, pidParsed.maxPhys, identity.metrics.minPhys, identity.metrics.maxPhys, identity.metrics.scaleTol)
          ) {
            delete nextCfg[k];
          }
        }
      }
    } else {
      for (const spec of identity.hwSpecs) {
        let staleFuzzy;
        while ((staleFuzzy = findFuzzyHwMatchKey(nextCfg, spec, false, spec.key)) !== null) {
          delete nextCfg[staleFuzzy];
        }
        nextCfg[spec.key] = pct;
      }
      if (identity.portVerifiedKey) {
        nextCfg[identity.portVerifiedKey] = pct;
      }
      if (identity.twinKey) {
        nextCfg[identity.twinKey] = pct;
      }
    }

    // Purge mutable slot keys (#1, #2, ...) and legacy raw d.id key once rewritten under hardware-aware keys
    if (identity.legacyIdKey) {
      delete nextCfg[identity.legacyIdKey];
    }
    if (typeof display.windowsDisplayNumber === 'number' && display.windowsDisplayNumber > 0) {
      delete nextCfg[`#${display.windowsDisplayNumber}`];
    }
    for (const k of Object.keys(nextCfg)) {
      if (/^#\d+$/.test(k)) {
        delete nextCfg[k];
      }
    }

    return nextCfg;
  }

  function migrateLegacyZoomConfig(cfg, displays) {
    if (!cfg || typeof cfg !== 'object' || !Array.isArray(displays) || displays.length === 0) {
      return { cfg: cfg || {}, changed: false };
    }

    let nextCfg = { ...cfg };
    let changed = false;

    for (const d of displays) {
      const resolved = resolveDisplayZoom(nextCfg, d, displays);
      if (resolved && resolved.source === 'legacy-id') {
        nextCfg = saveDisplayZoomConfig(nextCfg, d, displays, resolved.percent);
        changed = true;
      }
    }

    if (changed) {
      for (const k of Object.keys(nextCfg)) {
        if (/^#\d+$/.test(k)) {
          delete nextCfg[k];
        }
      }
    }

    return { cfg: nextCfg, changed };
  }

  function haveDisplayAssignmentsChanged(prevDisplays, nextDisplays) {
    if (!Array.isArray(prevDisplays) || !Array.isArray(nextDisplays)) return true;
    if (prevDisplays.length !== nextDisplays.length) return true;
    const serialize = (list) => sortDisplaysByNumber(list).map(d => {
      const m = getDisplayMetrics(d);
      return `${d.id || ''}:${d.windowsDisplayNumber || 0}:${d.bounds?.left || 0},${d.bounds?.top || 0},${d.bounds?.width || 0}x${d.bounds?.height || 0}:${m.physW}x${m.physH}:${d.isPrimary ? 1 : 0}:${d.isInternal ? 1 : 0}:${m.normName}`;
    }).join('|');
    return serialize(prevDisplays) !== serialize(nextDisplays);
  }

  /** Find the display overlapping the given browser window most strongly. */
  function findDisplayForWindow(win, displays) {
    if (!Array.isArray(displays) || displays.length === 0) return null;
    if (!win || typeof win.left !== 'number' || typeof win.top !== 'number') {
      return displays.find(d => d.isPrimary) || displays[0];
    }

    const wLeft = win.state === 'maximized' ? win.left + 8 : win.left;
    const wTop = win.state === 'maximized' ? win.top + 8 : win.top;
    const wWidth = Math.max(1, win.state === 'maximized' ? ((win.width || 0) - 16) : (win.width || 1));
    const wHeight = Math.max(1, win.state === 'maximized' ? ((win.height || 0) - 16) : (win.height || 1));

    let bestDisplay = null;
    let maxArea = 0;
    for (const d of displays) {
      if (!d?.bounds) continue;
      const oLeft = Math.max(wLeft, d.bounds.left);
      const oRight = Math.min(wLeft + wWidth, d.bounds.left + d.bounds.width);
      const oTop = Math.max(wTop, d.bounds.top);
      const oBottom = Math.min(wTop + wHeight, d.bounds.top + d.bounds.height);
      const area = Math.max(0, oRight - oLeft) * Math.max(0, oBottom - oTop);
      if (area > maxArea) {
        maxArea = area;
        bestDisplay = d;
      }
    }
    if (bestDisplay && maxArea > 0) return bestDisplay;

    const midX = wLeft + wWidth / 2;
    const midY = wTop + wHeight / 2;
    return displays.find(d =>
      d?.bounds &&
      midX >= d.bounds.left && midX < (d.bounds.left + d.bounds.width) &&
      midY >= d.bounds.top && midY < (d.bounds.top + d.bounds.height)
    ) || displays.find(d => d.isPrimary) || displays[0];
  }

  function buildAxisSegments(items, getStart, getEnd, uniformScale, minSpan, maxTotalSpan) {
    const coords = Array.from(new Set(items.flatMap(it => [getStart(it), getEnd(it)]))).sort((a, b) => a - b);
    if (coords.length < 2) {
      return { coords, pixels: coords.map(() => 0), total: 0 };
    }

    const segCount = coords.length - 1;
    const segLengths = new Array(segCount);
    for (let i = 0; i < segCount; i++) {
      segLengths[i] = Math.max(0, (coords[i + 1] - coords[i]) * uniformScale);
    }

    const spanIndices = items.map(it => {
      const i0 = coords.indexOf(getStart(it));
      const i1 = coords.indexOf(getEnd(it));
      return { i0, i1 };
    });

    // Lift any undersized monitor spans up to minSpan while preserving edge alignment
    for (const { i0, i1 } of spanIndices) {
      if (i1 <= i0) continue;
      let cur = 0;
      for (let j = i0; j < i1; j++) cur += segLengths[j];
      if (cur < minSpan) {
        if (cur > 0) {
          const factor = minSpan / cur;
          for (let j = i0; j < i1; j++) segLengths[j] *= factor;
        } else {
          const each = minSpan / (i1 - i0);
          for (let j = i0; j < i1; j++) segLengths[j] += each;
        }
      }
    }

    // Rebalance flexible segments when lifting pushed total span past maxTotalSpan
    let total = segLengths.reduce((acc, v) => acc + v, 0);
    if (total > maxTotalSpan) {
      for (let iter = 0; iter < 8 && total > maxTotalSpan + 0.25; iter++) {
        const excess = total - maxTotalSpan;
        const headrooms = new Array(segCount).fill(Infinity);
        for (const { i0, i1 } of spanIndices) {
          if (i1 <= i0) continue;
          let spanLen = 0;
          for (let j = i0; j < i1; j++) spanLen += segLengths[j];
          const tileHeadroom = Math.max(0, spanLen - minSpan);
          for (let j = i0; j < i1; j++) {
            headrooms[j] = Math.min(headrooms[j], tileHeadroom);
          }
        }
        let totalHeadroom = 0;
        for (let j = 0; j < segCount; j++) {
          const safe = Number.isFinite(headrooms[j]) ? Math.min(segLengths[j], headrooms[j]) : segLengths[j];
          headrooms[j] = safe;
          totalHeadroom += safe;
        }
        if (totalHeadroom <= 0.1) break;
        const trimRatio = Math.min(0.5, excess / totalHeadroom);
        for (let j = 0; j < segCount; j++) {
          segLengths[j] = Math.max(0, segLengths[j] - headrooms[j] * trimRatio);
        }
        total = segLengths.reduce((acc, v) => acc + v, 0);
      }
    }

    const pixels = new Array(coords.length);
    let acc = 0;
    pixels[0] = 0;
    for (let i = 0; i < segCount; i++) {
      acc += segLengths[i];
      pixels[i + 1] = Math.round(acc);
    }

    return {
      coords,
      pixels,
      total: pixels[coords.length - 1]
    };
  }

  /** Project displays into connected pixel rectangles for the popup spatial map. */
  function computeSpatialMonitorLayout(displays, opts = {}) {
    const validDisplays = (Array.isArray(displays) ? displays : []).filter(d =>
      d?.bounds && Number(d.bounds.width) > 0 && Number(d.bounds.height) > 0
    );
    if (validDisplays.length === 0) {
      return { stageWidth: 0, stageHeight: 0, tiles: [] };
    }

    const stageWidth = Number(opts.stageWidth) || 260;
    const maxStageHeight = Number(opts.maxStageHeight) || 120;
    const minTileWidth = Number(opts.minTileWidth) || 52;
    const minTileHeight = Number(opts.minTileHeight) || 44;

    if (validDisplays.length === 1) {
      const d = validDisplays[0];
      const maxSingleW = Math.min(stageWidth, Math.round(stageWidth * 0.48));
      const scale = Math.min(maxSingleW / d.bounds.width, maxStageHeight / d.bounds.height);
      const w = Math.max(minTileWidth, Math.round(d.bounds.width * scale));
      const h = Math.max(minTileHeight, Math.round(d.bounds.height * scale));
      return {
        stageWidth: w,
        stageHeight: h,
        tiles: [{ display: d, x: 0, y: 0, w, h }]
      };
    }

    const items = validDisplays.map(d => ({
      display: d,
      left: Number(d.bounds.left) || 0,
      top: Number(d.bounds.top) || 0,
      right: (Number(d.bounds.left) || 0) + Number(d.bounds.width),
      bottom: (Number(d.bounds.top) || 0) + Number(d.bounds.height)
    }));

    const minX = Math.min(...items.map(it => it.left));
    const maxX = Math.max(...items.map(it => it.right));
    const minY = Math.min(...items.map(it => it.top));
    const maxY = Math.max(...items.map(it => it.bottom));

    const rawW = Math.max(1, maxX - minX);
    const rawH = Math.max(1, maxY - minY);
    const uniformScale = Math.min(stageWidth / rawW, maxStageHeight / rawH);

    const axisX = buildAxisSegments(items, it => it.left, it => it.right, uniformScale, minTileWidth, stageWidth);
    const axisY = buildAxisSegments(items, it => it.top, it => it.bottom, uniformScale, minTileHeight, maxStageHeight);

    const tiles = items.map(it => {
      const x1 = axisX.pixels[axisX.coords.indexOf(it.left)];
      const x2 = axisX.pixels[axisX.coords.indexOf(it.right)];
      const y1 = axisY.pixels[axisY.coords.indexOf(it.top)];
      const y2 = axisY.pixels[axisY.coords.indexOf(it.bottom)];
      return {
        display: it.display,
        x: x1,
        y: y1,
        w: Math.max(1, x2 - x1),
        h: Math.max(1, y2 - y1)
      };
    });

    const outW = Math.max(axisX.total, ...tiles.map(t => t.x + t.w));
    const outH = Math.max(axisY.total, ...tiles.map(t => t.y + t.h));
    return { stageWidth: outW, stageHeight: outH, tiles };
  }

  globalThis.CToolkitDisplayCorrelator = {
    sortDisplaysByNumber,
    normalizeDisplayNumbers,
    assignDisplayNumbers,
    getDisplayMetrics,
    getMonitorIdentityKeys,
    resolveDisplayZoom,
    saveDisplayZoomConfig,
    migrateLegacyZoomConfig,
    haveDisplayAssignmentsChanged,
    findDisplayForWindow,
    computeSpatialMonitorLayout
  };
})();
