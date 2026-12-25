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

  function normalizeDisplayName(name) {
    if (!name || typeof name !== 'string') return '';
    const cleaned = name.trim().toLowerCase().replace(/\s+/g, ' ');
    if (
      !cleaned ||
      cleaned === 'generic pnp monitor' ||
      cleaned === 'generic non-pnp monitor' ||
      cleaned === 'internal display' ||
      cleaned === 'external display' ||
      cleaned === 'built-in display' ||
      cleaned === 'default monitor' ||
      cleaned === 'pnp-monitor (standard)' ||
      /^monitor\s+\d+$/.test(cleaned)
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

  function findFuzzyHwMatchKey(cfg, spec, requireExactVal = true, excludeKey = null, valPredicate = null) {
    const keys = Object.keys(cfg);
    for (const k of keys) {
      if (excludeKey && k === excludeKey) continue;
      if (valPredicate) {
        if (!valPredicate(cfg[k])) continue;
      } else if (requireExactVal && normalizeZoomPercent(cfg[k]) === null) {
        continue;
      }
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

  function resolveDisplayIncognitoZoom(cfg, display, allDisplays) {
    if (!cfg || typeof cfg !== 'object' || !display) return false;
    const identity = getMonitorIdentityKeys(display, allDisplays);

    for (const spec of identity.hwSpecs) {
      if (cfg[spec.key] === true) return true;
      const fuzzyKey = findFuzzyHwMatchKey(cfg, spec, false, null, (v) => v === true);
      if (fuzzyKey) return true;
    }

    if (identity.portVerifiedKey && cfg[identity.portVerifiedKey] === true) {
      return true;
    }

    if (identity.twinKey && cfg[identity.twinKey] === true) {
      return true;
    }

    if (identity.legacyIdKey && cfg[identity.legacyIdKey] === true) {
      return true;
    }

    return false;
  }

  function saveDisplayIncognitoZoomConfig(cfg, display, allDisplays, enabled) {
    const nextCfg = (cfg && typeof cfg === 'object') ? { ...cfg } : {};
    if (!display) return nextCfg;

    const identity = getMonitorIdentityKeys(display, allDisplays);

    if (!enabled) {
      if (identity.portVerifiedKey) delete nextCfg[identity.portVerifiedKey];
      if (identity.twinKey) delete nextCfg[identity.twinKey];
      for (const spec of identity.hwSpecs) {
        delete nextCfg[spec.key];
        let fuzzyKey;
        while ((fuzzyKey = findFuzzyHwMatchKey(nextCfg, spec, false)) !== null) {
          delete nextCfg[fuzzyKey];
        }
      }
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
        nextCfg[spec.key] = true;
      }
      if (identity.portVerifiedKey) {
        nextCfg[identity.portVerifiedKey] = true;
      }
      if (identity.twinKey) {
        nextCfg[identity.twinKey] = true;
      }
    }

    if (identity.legacyIdKey) {
      delete nextCfg[identity.legacyIdKey];
    }

    return nextCfg;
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

    // Purge legacy raw d.id key and any legacy #N slot keys once rewritten under hardware-aware keys
    if (identity.legacyIdKey) {
      delete nextCfg[identity.legacyIdKey];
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
    const serialize = (list) => [...list].sort(compareDisplaysSpatially).map(d => {
      const m = getDisplayMetrics(d);
      return `${d.id || ''}:${d.bounds?.left || 0},${d.bounds?.top || 0},${d.bounds?.width || 0}x${d.bounds?.height || 0}:${m.physW}x${m.physH}:${d.isPrimary ? 1 : 0}:${d.isInternal ? 1 : 0}:${m.normName}`;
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

  function intervalOverlap(a0, a1, b0, b1) {
    return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  }

  /** Map displays to discrete (col, row) grid cells distinguishing horizontal vs vertical alignment. */
  function assignDisplayGridPositions(displays) {
    const valid = (Array.isArray(displays) ? displays : []).filter(d =>
      d?.bounds && Number(d.bounds.width) > 0 && Number(d.bounds.height) > 0
    );
    if (valid.length === 0) return [];

    const items = valid.map(d => {
      const left = Number(d.bounds.left) || 0;
      const top = Number(d.bounds.top) || 0;
      const width = Number(d.bounds.width);
      const height = Number(d.bounds.height);
      return {
        display: d,
        left,
        top,
        right: left + width,
        bottom: top + height,
        midX: left + width / 2,
        midY: top + height / 2,
        row: 0,
        col: 0
      };
    });

    // 1. Group into horizontal rows seeded by strongest horizontal-peer affinity; stacked monitors separate into distinct rows
    for (const it of items) {
      let peerOverlap = 0;
      for (const o of items) {
        if (o === it) continue;
        const oy = intervalOverlap(it.top, it.bottom, o.top, o.bottom);
        if (oy <= 0) continue;
        const ox = intervalOverlap(it.left, it.right, o.left, o.right);
        if (ox < oy) peerOverlap += oy;
      }
      it.peerOverlap = peerOverlap;
    }

    const byAffinity = [...items].sort((a, b) =>
      (b.peerOverlap - a.peerOverlap) ||
      ((b.bottom - b.top) - (a.bottom - a.top)) ||
      (a.top - b.top) ||
      (a.left - b.left)
    );
    const rowBands = [];
    for (const it of byAffinity) {
      let bestBand = null;
      let bestOverlapY = 0;
      for (const band of rowBands) {
        const oyBand = intervalOverlap(it.top, it.bottom, band.minTop, band.maxBot);
        if (oyBand <= 0) continue;
        const hasVerticalStackConflict = band.members.some(m =>
          intervalOverlap(it.left, it.right, m.left, m.right) >= intervalOverlap(it.top, it.bottom, m.top, m.bottom)
        );
        if (hasVerticalStackConflict) continue;
        if (oyBand > bestOverlapY) {
          bestOverlapY = oyBand;
          bestBand = band;
        }
      }
      if (bestBand) {
        bestBand.members.push(it);
        bestBand.minTop = Math.min(bestBand.minTop, it.top);
        bestBand.maxBot = Math.max(bestBand.maxBot, it.bottom);
      } else {
        rowBands.push({ minTop: it.top, maxBot: it.bottom, members: [it] });
      }
    }

    rowBands.sort((a, b) => a.minTop - b.minTop);
    rowBands.forEach((band, rIdx) => {
      band.members.sort((a, b) => a.left - b.left || a.top - b.top);
      for (const m of band.members) m.row = rIdx;
    });

    // 2. Assign discrete columns anchored by the widest row (tie-break: primary, then closest to y=0)
    const selectAnchorBand = (bands) => bands.reduce((best, b) => {
      if (b.members.length !== best.members.length) {
        return b.members.length > best.members.length ? b : best;
      }
      const bPri = b.members.some(m => m.display?.isPrimary === true);
      const bestPri = best.members.some(m => m.display?.isPrimary === true);
      if (bPri !== bestPri) return bPri ? b : best;
      return Math.abs(b.minTop) < Math.abs(best.minTop) ? b : best;
    }, bands[0]);

    const anchorBand = selectAnchorBand(rowBands);
    const colBands = anchorBand.members.map(m => ({
      minLeft: m.left,
      maxRight: m.right,
      members: [m]
    }));

    const anchorRowIdx = anchorBand.members[0].row;
    const remaining = items.filter(it => it.row !== anchorRowIdx)
      .sort((a, b) => (a.left - b.left) || (a.top - b.top));

    for (const it of remaining) {
      let bestCol = null;
      let bestScore = -1;
      for (const band of colBands) {
        if (band.members.some(m => m.row === it.row)) continue;
        const ox = intervalOverlap(it.left, it.right, band.minLeft, band.maxRight);
        if (ox <= 0) continue;
        const isVertPair = band.members.some(m =>
          intervalOverlap(it.left, it.right, m.left, m.right) > intervalOverlap(it.top, it.bottom, m.top, m.bottom)
        );
        if (!isVertPair) continue;
        if (ox > bestScore) {
          bestScore = ox;
          bestCol = band;
        }
      }
      if (bestCol) {
        bestCol.members.push(it);
        bestCol.minLeft = Math.min(bestCol.minLeft, it.left);
        bestCol.maxRight = Math.max(bestCol.maxRight, it.right);
      } else {
        colBands.push({ minLeft: it.left, maxRight: it.right, members: [it] });
      }
    }

    colBands.sort((a, b) => Math.min(...a.members.map(m => m.left)) - Math.min(...b.members.map(m => m.left)));
    colBands.forEach((band, cIdx) => {
      for (const m of band.members) m.col = cIdx;
    });

    for (const it of items) {
      it.isAnchorRow = (it.row === anchorRowIdx);
    }

    return items.sort((a, b) => (a.row - b.row) || (a.col - b.col));
  }

  /** Return the adjacent display on the same horizontal row in the given direction, or null at an edge. */
  function findAdjacentDisplay(currentDisplay, direction, displays) {
    if (!currentDisplay || !Array.isArray(displays) || displays.length < 2) return null;
    if (direction !== 'left' && direction !== 'right') return null;

    const gridItems = assignDisplayGridPositions(displays);
    const curId = currentDisplay.id ? String(currentDisplay.id) : '';
    const curCell = gridItems.find(it =>
      it.display === currentDisplay || (curId && String(it.display?.id || '') === curId)
    );
    if (!curCell) return null;

    const candidates = gridItems.filter(it =>
      it.row === curCell.row && (direction === 'left' ? it.col < curCell.col : it.col > curCell.col)
    );
    if (candidates.length === 0) return null;

    candidates.sort((a, b) => (direction === 'left' ? (b.col - a.col) : (a.col - b.col)));
    return candidates[0].display || null;
  }

  /** Order displays physically left-to-right across the horizontal row, queuing vertically arranged displays at the end. */
  function orderDisplaysForTelemetry(displays) {
    if (!Array.isArray(displays) || displays.length === 0) return [];
    const gridItems = assignDisplayGridPositions(displays);
    if (gridItems.length === 0) return [...displays];

    const horizontal = gridItems
      .filter(it => it.isAnchorRow)
      .sort((a, b) => (a.col - b.col) || (a.left - b.left) || (a.top - b.top));
    const vertical = gridItems
      .filter(it => !it.isAnchorRow)
      .sort((a, b) => (a.row - b.row) || (a.col - b.col) || (a.left - b.left) || (a.top - b.top));

    const seen = new Set(gridItems.map(it => it.display));
    const tail = displays.filter(d => !seen.has(d));
    return [...horizontal.map(it => it.display), ...vertical.map(it => it.display), ...tail];
  }

  /** Correlate native telemetry monitors with chrome.system.display entries for shared placement and resolution. */
  function correlateMonitorsWithDisplays(nativeMonitors, systemDisplays) {
    if (!Array.isArray(nativeMonitors) || nativeMonitors.length === 0) return [];
    const sysList = Array.isArray(systemDisplays) ? systemDisplays.filter(Boolean) : [];
    const sysMetrics = sysList.map(d => getDisplayMetrics(d));

    const validNative = nativeMonitors.filter(m => m && Number(m.width) > 0 && Number(m.height) > 0);
    const validSys = sysList.filter(d => d?.bounds && Number(d.bounds.width) > 0 && Number(d.bounds.height) > 0);

    let natMinX = 0, natMinY = 0, natSpanX = 1, natSpanY = 1;
    if (validNative.length > 0) {
      natMinX = Math.min(...validNative.map(m => Number(m.left) || 0));
      natMinY = Math.min(...validNative.map(m => Number(m.top) || 0));
      const natMaxX = Math.max(...validNative.map(m => (Number(m.left) || 0) + Number(m.width)));
      const natMaxY = Math.max(...validNative.map(m => (Number(m.top) || 0) + Number(m.height)));
      natSpanX = Math.max(1, natMaxX - natMinX);
      natSpanY = Math.max(1, natMaxY - natMinY);
    }

    let sysMinX = 0, sysMinY = 0, sysSpanX = 1, sysSpanY = 1;
    if (validSys.length > 0) {
      sysMinX = Math.min(...validSys.map(d => Number(d.bounds.left) || 0));
      sysMinY = Math.min(...validSys.map(d => Number(d.bounds.top) || 0));
      const sysMaxX = Math.max(...validSys.map(d => (Number(d.bounds.left) || 0) + Number(d.bounds.width)));
      const sysMaxY = Math.max(...validSys.map(d => (Number(d.bounds.top) || 0) + Number(d.bounds.height)));
      sysSpanX = Math.max(1, sysMaxX - sysMinX);
      sysSpanY = Math.max(1, sysMaxY - sysMinY);
    }

    const candidates = [];
    for (let nIdx = 0; nIdx < nativeMonitors.length; nIdx++) {
      const m = nativeMonitors[nIdx];
      if (!m) continue;
      const mInt = ('_nativeIsInternal' in m) ? (m._nativeIsInternal === true) : (m.isInternal === true);
      const mPri = ('_nativeIsPrimary' in m) ? (m._nativeIsPrimary === true) : (m.isPrimary === true);
      const mW = Number(m.width) || 0;
      const mH = Number(m.height) || 0;
      const mL = Number(m.left) || 0;
      const mT = Number(m.top) || 0;
      const mName = normalizeDisplayName(m.name);

      for (let sIdx = 0; sIdx < sysList.length; sIdx++) {
        const d = sysList[sIdx];
        const dm = sysMetrics[sIdx];
        let score = (mInt === (d.isInternal === true)) ? 1000 : -1000;
        score += (mPri === (d.isPrimary === true)) ? 400 : -400;

        if (mW > 0 && mH > 0 && dm.boundsW > 0 && dm.boundsH > 0) {
          const bL = Number(d.bounds.left) || 0;
          const bT = Number(d.bounds.top) || 0;
          if (mL === bL && mT === bT && mW === dm.boundsW && mH === dm.boundsH) {
            score += 800;
          } else {
            if (dimsClose(mW, mH, dm.boundsW, dm.boundsH, dm.scaleTol)) score += 350;
            if (dimsClose(mW, mH, dm.physW, dm.physH, dm.scaleTol)) score += 300;
          }
          const mCx = (mL + mW / 2 - natMinX) / natSpanX;
          const mCy = (mT + mH / 2 - natMinY) / natSpanY;
          const dCx = (bL + dm.boundsW / 2 - sysMinX) / sysSpanX;
          const dCy = (bT + dm.boundsH / 2 - sysMinY) / sysSpanY;
          score -= Math.hypot(mCx - dCx, mCy - dCy) * 200;
        }

        if (mName && dm.normName) {
          if (mName === dm.normName) score += 350;
          else if (dm.normName.includes(mName) || mName.includes(dm.normName)) score += 250;
        }

        candidates.push({ nIdx, sIdx, score });
      }
    }

    candidates.sort((a, b) => (b.score - a.score) || (a.nIdx - b.nIdx) || (a.sIdx - b.sIdx));
    const matchedSysByNative = new Array(nativeMonitors.length).fill(null);
    const usedNative = new Set();
    const usedSys = new Set();

    for (const c of candidates) {
      if (c.score < 0) continue;
      if (usedNative.has(c.nIdx) || usedSys.has(c.sIdx)) continue;
      usedNative.add(c.nIdx);
      usedSys.add(c.sIdx);
      matchedSysByNative[c.nIdx] = sysList[c.sIdx];
    }

    return nativeMonitors.map((m, idx) => {
      if (!m) return m;
      const d = matchedSysByNative[idx];
      const hasSysBounds = Boolean(d?.bounds && Number(d.bounds.width) > 0 && Number(d.bounds.height) > 0);
      const bounds = hasSysBounds
        ? {
            left: Number(d.bounds.left) || 0,
            top: Number(d.bounds.top) || 0,
            width: Math.round(Number(d.bounds.width)),
            height: Math.round(Number(d.bounds.height))
          }
        : null;

      const dName = normalizeDisplayName(d?.name) ? d.name.trim() : '';
      const mNameClean = normalizeDisplayName(m.name) ? m.name.trim() : '';
      const nativePri = ('_nativeIsPrimary' in m) ? Boolean(m._nativeIsPrimary) : Boolean(m.isPrimary);
      const nativeInt = ('_nativeIsInternal' in m) ? Boolean(m._nativeIsInternal) : Boolean(m.isInternal);
      const resolvedInt = Boolean(nativeInt || d?.isInternal);

      let resolutionLabel = '';
      if (bounds) {
        resolutionLabel = `${bounds.width}\u00D7${bounds.height}`;
      } else {
        resolutionLabel = mNameClean || (resolvedInt ? 'Internal Display' : 'Display');
      }

      return {
        ...m,
        _nativeIsPrimary: nativePri,
        _nativeIsInternal: nativeInt,
        bounds,
        isPrimary: d ? Boolean(d.isPrimary) : nativePri,
        isInternal: resolvedInt,
        _displayResolution: resolutionLabel,
        _displayTitleName: mNameClean || dName || ''
      };
    });
  }

  globalThis.CToolkitDisplayCorrelator = {
    getDisplayMetrics,
    getMonitorIdentityKeys,
    resolveDisplayZoom,
    saveDisplayZoomConfig,
    resolveDisplayIncognitoZoom,
    saveDisplayIncognitoZoomConfig,
    migrateLegacyZoomConfig,
    haveDisplayAssignmentsChanged,
    findDisplayForWindow,
    findAdjacentDisplay,
    assignDisplayGridPositions,
    orderDisplaysForTelemetry,
    correlateMonitorsWithDisplays
  };
})();
