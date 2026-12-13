// --- CToolkit: Shared Display Telemetry Correlator & Ordering Helper ---

(() => {
  'use strict';

  function sortDisplaysByNumber(displays) {
    if (!Array.isArray(displays)) return [];
    return [...displays].sort((a, b) => {
      const numA = (typeof a.windowsDisplayNumber === 'number' && a.windowsDisplayNumber > 0) ? a.windowsDisplayNumber : 999;
      const numB = (typeof b.windowsDisplayNumber === 'number' && b.windowsDisplayNumber > 0) ? b.windowsDisplayNumber : 999;
      if (numA !== numB) return numA - numB;
      return (a.bounds?.left || 0) - (b.bounds?.left || 0);
    });
  }

  function isResolutionMatch(display, monitor) {
    if (!display?.bounds || !monitor?.width || !monitor?.height) return false;
    return (
      (display.bounds.width === monitor.width && display.bounds.height === monitor.height) ||
      (display.bounds.width === monitor.height && display.bounds.height === monitor.width)
    );
  }

  function isExactGeometryMatch(display, monitor) {
    if (typeof monitor?.left !== 'number' || typeof monitor?.top !== 'number') return false;
    return (
      isResolutionMatch(display, monitor) &&
      display.bounds.left === monitor.left &&
      display.bounds.top === monitor.top
    );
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

  function annotateDisplaysWithTelemetry(displays, telemetryMonitors) {
    if (!Array.isArray(displays) || displays.length === 0) return displays;
    if (!Array.isArray(telemetryMonitors) || telemetryMonitors.length === 0) return displays;

    const matchedDisplayIndices = new Set();
    const matchedMonitorIndices = new Set();

    const assignMatch = (dIdx, mIdx) => {
      matchedDisplayIndices.add(dIdx);
      matchedMonitorIndices.add(mIdx);
      displays[dIdx].windowsDisplayNumber = telemetryMonitors[mIdx].windowsDisplayNumber;
    };

    const runMatchPass = (predicate) => {
      for (let dIdx = 0; dIdx < displays.length; dIdx++) {
        if (matchedDisplayIndices.has(dIdx)) continue;
        const d = displays[dIdx];
        let foundIdx = -1;
        for (let mIdx = 0; mIdx < telemetryMonitors.length; mIdx++) {
          if (matchedMonitorIndices.has(mIdx)) continue;
          if (predicate(d, telemetryMonitors[mIdx])) {
            foundIdx = mIdx;
            break;
          }
        }
        if (foundIdx >= 0) {
          assignMatch(dIdx, foundIdx);
        }
      }
    };

    displays.forEach((d) => {
      delete d.windowsDisplayNumber;
    });

    // Pass 1: Exact desktop coordinates, dimensions, and primary status (CCD/GDI backed)
    runMatchPass((d, mon) =>
      isExactGeometryMatch(d, mon) &&
      (typeof mon.isPrimary !== 'boolean' || Boolean(d.isPrimary) === mon.isPrimary)
    );

    // Pass 2: Explicit PnP ID or GDI device substring match in Chromium display ID
    runMatchPass((d, mon) => {
      const dId = d.id || '';
      return Boolean(
        (mon.pnpId && (dId.includes(mon.pnpId) || dId === mon.pnpId)) ||
        (mon.gdiDevice && dId.includes(mon.gdiDevice))
      );
    });

    // Pass 3: Dimensions + hardware internal/external role + primary affinity
    runMatchPass((d, mon) =>
      isResolutionMatch(d, mon) &&
      Boolean(d.isInternal) === Boolean(mon.isInternal) &&
      (typeof mon.isPrimary !== 'boolean' || Boolean(d.isPrimary) === mon.isPrimary)
    );

    // Pass 4: Dimensions + primary affinity (protects against stale internal flags on external primaries)
    runMatchPass((d, mon) =>
      isResolutionMatch(d, mon) &&
      (typeof mon.isPrimary !== 'boolean' || Boolean(d.isPrimary) === mon.isPrimary)
    );

    // Pass 5: Any remaining dimension match (exact or rotated)
    runMatchPass((d, mon) => isResolutionMatch(d, mon));

    // Pass 6: Non-generic EDID/model name match
    runMatchPass((d, mon) => {
      if (!mon.name || !d.name || d.name === 'Generic PnP Monitor' || d.name === 'Internal Display') {
        return false;
      }
      const dName = d.name.toLowerCase();
      const monName = mon.name.toLowerCase();
      return dName === monName || dName.includes(monName) || monName.includes(dName);
    });

    // Pass 7: Hardware role/primary fallback when OS DPI scaling differs between physical pixels and Chrome DIPs
    runMatchPass((d, mon) =>
      d.isInternal === true &&
      mon.isInternal === true &&
      (typeof mon.isPrimary !== 'boolean' || Boolean(d.isPrimary) === mon.isPrimary)
    );
    runMatchPass((d, mon) =>
      typeof mon.isPrimary === 'boolean' &&
      mon.isPrimary === true &&
      d.isPrimary === true &&
      Boolean(d.isInternal) === Boolean(mon.isInternal)
    );

    // Pass 8: Deterministic pairing for any remaining unmatched displays/monitors
    const remainingMonitors = telemetryMonitors
      .map((mon, idx) => ({ mon, idx }))
      .filter(({ idx }) => !matchedMonitorIndices.has(idx))
      .sort((a, b) => (a.mon.windowsDisplayNumber || 0) - (b.mon.windowsDisplayNumber || 0));

    const remainingDisplays = displays
      .map((d, idx) => ({ d, idx }))
      .filter(({ idx }) => !matchedDisplayIndices.has(idx))
      .sort((a, b) => {
        const primDiff = (a.d.isPrimary ? 0 : 1) - (b.d.isPrimary ? 0 : 1);
        if (primDiff !== 0) return primDiff;
        const leftDiff = (a.d.bounds?.left || 0) - (b.d.bounds?.left || 0);
        if (leftDiff !== 0) return leftDiff;
        return (a.d.bounds?.top || 0) - (b.d.bounds?.top || 0);
      });

    for (let i = 0; i < Math.min(remainingMonitors.length, remainingDisplays.length); i++) {
      assignMatch(remainingDisplays[i].idx, remainingMonitors[i].idx);
    }

    // Only adopt mon.isInternal if Chromium failed to flag any internal display itself
    if (!displays.some(d => Boolean(d.isInternal))) {
      for (let mIdx = 0; mIdx < telemetryMonitors.length; mIdx++) {
        const mon = telemetryMonitors[mIdx];
        if (!mon.isInternal) continue;
        const match = displays.find(d => d.windowsDisplayNumber === mon.windowsDisplayNumber);
        if (match) {
          match.isInternal = true;
          break;
        }
      }
    }

    return normalizeDisplayNumbers(displays);
  }

  function reconcileFallbackDisplayNumbers(displays, prevDisplays) {
    if (!Array.isArray(displays) || displays.length === 0) return displays;

    // Preserve prior OS-derived numbers strictly when the entire display set matches 1-to-1
    if (Array.isArray(prevDisplays) && prevDisplays.length === displays.length) {
      const candidateNums = [];
      const seenNums = new Set();
      let allMatchedCleanly = true;

      for (const d of displays) {
        const prev = prevDisplays.find(p =>
          p &&
          p.id === d.id &&
          Boolean(p.isPrimary) === Boolean(d.isPrimary) &&
          Boolean(p.isInternal) === Boolean(d.isInternal) &&
          p.bounds?.width === d.bounds?.width &&
          p.bounds?.height === d.bounds?.height &&
          p.bounds?.left === d.bounds?.left &&
          p.bounds?.top === d.bounds?.top &&
          typeof p.windowsDisplayNumber === 'number' &&
          p.windowsDisplayNumber > 0 &&
          p.windowsDisplayNumber <= displays.length
        );
        if (!prev || seenNums.has(prev.windowsDisplayNumber)) {
          allMatchedCleanly = false;
          break;
        }
        seenNums.add(prev.windowsDisplayNumber);
        candidateNums.push(prev.windowsDisplayNumber);
      }

      if (allMatchedCleanly) {
        displays.forEach((d, idx) => {
          d.windowsDisplayNumber = candidateNums[idx];
        });
        return normalizeDisplayNumbers(displays);
      }
    }

    // Temporary fallback before native host probe responds: never promote internal ahead of primary
    const ordered = [...displays].sort((a, b) => {
      const primDiff = (a.isPrimary ? 0 : 1) - (b.isPrimary ? 0 : 1);
      if (primDiff !== 0) return primDiff;
      const leftDiff = (a.bounds?.left || 0) - (b.bounds?.left || 0);
      if (leftDiff !== 0) return leftDiff;
      return (a.bounds?.top || 0) - (b.bounds?.top || 0);
    });
    ordered.forEach((d, idx) => {
      d.windowsDisplayNumber = idx + 1;
    });
    return displays;
  }

  function haveDisplayAssignmentsChanged(prevDisplays, nextDisplays) {
    if (!Array.isArray(prevDisplays) || !Array.isArray(nextDisplays)) return true;
    if (prevDisplays.length !== nextDisplays.length) return true;
    const serialize = (list) => sortDisplaysByNumber(list).map(d =>
      `${d.id || ''}:${d.windowsDisplayNumber || 0}:${d.bounds?.left || 0},${d.bounds?.top || 0},${d.bounds?.width || 0}x${d.bounds?.height || 0}:${d.isPrimary ? 1 : 0}:${d.isInternal ? 1 : 0}`
    ).join('|');
    return serialize(prevDisplays) !== serialize(nextDisplays);
  }

  globalThis.CToolkitDisplayCorrelator = {
    sortDisplaysByNumber,
    normalizeDisplayNumbers,
    annotateDisplaysWithTelemetry,
    reconcileFallbackDisplayNumbers,
    haveDisplayAssignmentsChanged
  };
})();
