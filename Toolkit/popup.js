(() => {
  document.addEventListener('DOMContentLoaded', async () => {
    const volumeInput = document.getElementById('volumeInput');
    const volumeBox = document.getElementById('volumeBox');
    const darkModeToggle = document.getElementById('toggleDarkMode');
    const btnEditShortcuts = document.getElementById('btnEditShortcuts');
    const inputSeekSeconds = document.getElementById('inputSeekSeconds');
    const toggleCustomSeek = document.getElementById('toggleCustomSeek');
    const toggleDefaultZoom = document.getElementById('toggleDefaultZoom');
    const displaysContainer = document.getElementById('displaysContainer');

    const storageDefaults = {
      featureAutoCopy: true,
      featureYtFloatSearch: true,
      featureYtMusic: true,
      featureNewTabPage: true,
      featureWhatsapp: true,
      featurePasteGo: true,
      featureDefaultZoom: true,
      cachedDisplays: [],
      displaysZoomConfig: {}
    };

    // Parallelize tab resolution, local storage rehydration, and live in-memory telemetry
    const [tabQueryRes, storageRes, liveMonitorsRes] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      chrome.storage.local.get(storageDefaults),
      chrome.runtime.sendMessage({ action: 'getLiveMonitors' }).catch(() => null)
    ]);

    const tab = tabQueryRes?.[0];
    const isInjectable = tab?.url && !/^(chrome|edge|devtools|about):|(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(tab.url);

    const VOLUME_DEFAULT_PERCENT = 100;
    const VOLUME_MAX_PERCENT = 250;
    const VOLUME_STEP_PERCENT = 5;

    const applyVolumePercent = (pct, sendToTab = true) => {
      if (!volumeInput) return;
      const clamped = Math.max(0, Math.min(VOLUME_MAX_PERCENT, pct));
      const isDefault = clamped === VOLUME_DEFAULT_PERCENT;
      volumeInput.value = isDefault ? '' : String(clamped);
      volumeBox?.classList.toggle('is-default', isDefault);
      if (sendToTab && tab?.id && isInjectable) {
        chrome.tabs.sendMessage(tab.id, { action: 'setVolume', volume: clamped / 100 }).catch(() => {});
      }
    };

    const stepVolumePercent = (delta) => {
      if (!volumeInput || volumeInput.disabled) return;
      const parsed = parseInt(volumeInput.value, 10);
      const cur = isNaN(parsed) ? VOLUME_DEFAULT_PERCENT : parsed;
      const next = Math.max(0, Math.min(VOLUME_MAX_PERCENT, cur + delta));
      if (next !== cur) {
        applyVolumePercent(next, true);
      }
    };

    // 1. Parallelize tab inspections (Volume, Dark Mode, and Custom Seek)
    if (isInjectable && tab?.id) {
      const initVolume = (async () => {
        try {
          // Fast-path: check if volume-controller is already active in the tab
          let res = await chrome.tabs.sendMessage(tab.id, { action: 'getVolume' }).catch(() => null);
          if (!res) {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              files: ['volume-controller.js']
            });
            res = await chrome.tabs.sendMessage(tab.id, { action: 'getVolume' }).catch(() => null);
          }
          if (res?.volume !== undefined) {
            applyVolumePercent(Math.round(res.volume * 100), false);
          }
        } catch {}
      })();

      const initDarkMode = (async () => {
        try {
          const lowerUrl = (tab?.url || '').toLowerCase();
          const isExempt = lowerUrl.includes('v3-hub.atk.store') || lowerUrl.includes('atk.store') || lowerUrl.includes('mchose.com.cn');
          if (isExempt) {
            darkModeToggle.checked = false;
            darkModeToggle.disabled = true;
            darkModeToggle.closest('.toggle-row')?.classList.add('disabled');
            darkModeToggle.closest('.toggle-row')?.setAttribute('title', 'Dark mode is disabled for web driver portals');
            return;
          }
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => !!(window.__DARK_MODE_INJECTED__ && window.__DARK_MODE_IS_ACTIVE__)
          });
          if (results?.[0]?.result !== undefined) {
            darkModeToggle.checked = results[0].result;
          }
        } catch {}
      })();

      const initSeek = (async () => {
        if (inputSeekSeconds && toggleCustomSeek) {
          inputSeekSeconds.value = 1;
          toggleCustomSeek.checked = false;
          try {
            const res = await chrome.tabs.sendMessage(tab.id, { action: 'getSeekStatus' }).catch(() => null);
            if (res) {
              toggleCustomSeek.checked = Boolean(res.enabled);
              inputSeekSeconds.value = res.duration || 1;
            }
          } catch {}
        }
      })();

      Promise.all([initVolume, initDarkMode, initSeek]);
    } else {
      if (volumeInput) {
        volumeInput.disabled = true;
        volumeInput.closest('.toggle-row')?.classList.add('disabled');
      }
      darkModeToggle?.closest('.toggle-row')?.classList.add('disabled');
      if (toggleCustomSeek) {
        toggleCustomSeek.closest('.toggle-row')?.classList.add('disabled');
      }
    }

    if (volumeInput) {
      volumeInput.addEventListener('change', () => {
        const raw = volumeInput.value.trim();
        if (raw === '') {
          applyVolumePercent(VOLUME_DEFAULT_PERCENT, true);
          return;
        }
        const parsed = parseInt(raw, 10);
        applyVolumePercent(isNaN(parsed) ? VOLUME_DEFAULT_PERCENT : parsed, true);
      });

      volumeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          volumeInput.blur();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          stepVolumePercent(VOLUME_STEP_PERCENT);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          stepVolumePercent(-VOLUME_STEP_PERCENT);
        }
      });

      (volumeBox || volumeInput).addEventListener('wheel', (e) => {
        if (volumeInput.disabled) return;
        e.preventDefault();
        stepVolumePercent(e.deltaY < 0 ? VOLUME_STEP_PERCENT : -VOLUME_STEP_PERCENT);
      }, { passive: false });
    }

    darkModeToggle?.addEventListener('change', () => {
      if (isInjectable && tab?.id) {
        chrome.runtime.sendMessage({ action: 'toggleDarkMode', tabId: tab.id });
      }
    });

    // Stateless Custom Seek Duration
    if (inputSeekSeconds && toggleCustomSeek) {
      const updateTabSeek = async () => {
        if (!isInjectable || !tab?.id) return;
        const enabled = toggleCustomSeek.checked;
        const duration = Math.max(1, Math.min(300, parseInt(inputSeekSeconds.value, 10) || 1));
        inputSeekSeconds.value = duration;

        try {
          let res = await chrome.tabs.sendMessage(tab.id, { action: 'setSeekStatus', enabled, duration }).catch(() => null);
          if (!res) {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              files: ['custom-seek.js']
            });
            await chrome.tabs.sendMessage(tab.id, { action: 'setSeekStatus', enabled, duration });
          }
        } catch (err) {
          console.error('Failed to set seek status:', err);
        }
      };

      toggleCustomSeek.addEventListener('change', updateTabSeek);
      inputSeekSeconds.addEventListener('change', updateTabSeek);
      inputSeekSeconds.addEventListener('click', (e) => e.stopPropagation());
    }

    // Resolution-Agnostic Multi-Monitor Auto-Detection & Zoom UI
    const correlator = globalThis.CToolkitDisplayCorrelator;
    const annotateDisplays = (displays, telemetryMonitors) => correlator.annotateDisplaysWithTelemetry(displays, telemetryMonitors);

    if (displaysContainer) {
      const handleZoomInputChange = (input) => {
        if (!input) return;
        const row = input.closest('.display-row');
        const box = input.closest('.display-zoom-box');
        const raw = input.value.trim();

        let storedVal = 'default';
        let newIsDefault = true;

        if (raw !== '' && raw !== 'default') {
          let num = parseInt(raw, 10);
          if (!isNaN(num)) {
            // Support negative zoom offset (e.g. -20 -> 80%, -50 -> 50%)
            if (num < 0 && num >= -75) {
              num = 100 + num;
            }
            // Clamp to Chromium supported zoom range: 25% to 500%
            if (num >= 25 && num <= 500) {
              storedVal = num;
              newIsDefault = false;
              input.value = num;
            } else if (num < 25) {
              storedVal = 25;
              newIsDefault = false;
              input.value = 25;
            } else if (num > 500) {
              storedVal = 500;
              newIsDefault = false;
              input.value = 500;
            }
          }
        }

        if (newIsDefault) {
          input.value = '';
        }

        if (row) {
          row.classList.toggle('is-default', newIsDefault);
        }
        if (box) {
          box.classList.toggle('is-default', newIsDefault);
        }

        const displayId = input.getAttribute('data-id');
        const displayNum = input.getAttribute('data-display-num');

        chrome.storage.local.get({ displaysZoomConfig: {} }, (res) => {
          const cfg = res.displaysZoomConfig || {};
          if (displayId) cfg[displayId] = storedVal;
          if (displayNum) {
            cfg[`#${displayNum}`] = storedVal;
          }
          chrome.storage.local.set({ displaysZoomConfig: cfg }, () => {
            chrome.runtime.sendMessage({ action: 'syncDisplayZoom' }, () => {
              if (chrome.runtime.lastError) return;
            });
          });
        });
      };

      displaysContainer.addEventListener('change', (e) => {
        const input = e.target.closest('.display-zoom-input');
        if (input) {
          handleZoomInputChange(input);
        }
      });

      displaysContainer.addEventListener('keydown', (e) => {
        const input = e.target.closest('.display-zoom-input');
        if (!input) return;
        if (e.key === 'Enter') {
          input.blur();
        } else if (e.key === 'ArrowUp' && input.value === '') {
          e.preventDefault();
          input.value = 105;
          handleZoomInputChange(input);
        } else if (e.key === 'ArrowDown' && input.value === '') {
          e.preventDefault();
          input.value = 95;
          handleZoomInputChange(input);
        }
      });

      displaysContainer.addEventListener('wheel', (e) => {
        const input = e.target.closest('.display-zoom-input');
        if (!input || input.disabled) return;
        e.preventDefault();
        let cur = parseInt(input.value, 10);
        if (isNaN(cur)) cur = 100;
        const delta = e.deltaY < 0 ? 5 : -5;
        let next = cur + delta;
        if (next < 25) next = 25;
        if (next > 500) next = 500;
        input.value = next;
        handleZoomInputChange(input);
      }, { passive: false });

      displaysContainer.addEventListener('click', (e) => {
        const box = e.target.closest('.display-zoom-box');
        if (box) {
          e.stopPropagation();
          const input = box.querySelector('.display-zoom-input');
          if (input && document.activeElement !== input) {
            input.focus();
          }
        }
      });
    }

    const renderDisplays = (displays, displaysZoomConfig, isEnabled) => {
      if (!displaysContainer) return;
      if (!Array.isArray(displays) || displays.length === 0) {
        displaysContainer.innerHTML = '<div style="font-size: 11.5px; color: var(--text-secondary);">No displays detected</div>';
        return;
      }

      displaysContainer.innerHTML = '';
      const sortedDisplays = correlator.sortDisplaysByNumber(displays);

      const seenNums = new Set();
      sortedDisplays.forEach((d, idx) => {
        const row = document.createElement('div');
        row.className = 'display-row';

        let displayNum = (typeof d.windowsDisplayNumber === 'number' && d.windowsDisplayNumber > 0) ? d.windowsDisplayNumber : (idx + 1);
        if (seenNums.has(displayNum)) {
          displayNum = idx + 1;
          while (seenNums.has(displayNum)) {
            displayNum++;
          }
        }
        seenNums.add(displayNum);
        d.windowsDisplayNumber = displayNum;
        const displayName = `#${displayNum}`;
        const hoverTitle = (d.name && !d.name.toLowerCase().includes('internal') && !d.name.toLowerCase().includes('primary') && d.name !== 'Generic PnP Monitor') ? `#${displayNum} (${d.name})` : `#${displayNum}`;
        const resolution = `${d.bounds.width}\u00D7${d.bounds.height}`;

        let zoomVal = 'default';
        if (displaysZoomConfig && typeof displaysZoomConfig === 'object') {
          const keys = [
            displayNum ? `#${displayNum}` : null,
            d.id
          ];
          for (const k of keys) {
            if (k !== null && k !== undefined && displaysZoomConfig[k] !== undefined) {
              zoomVal = displaysZoomConfig[k];
              break;
            }
          }
        }

        if (zoomVal !== 'default' && zoomVal !== null && zoomVal !== undefined && zoomVal !== '') {
          const parsed = Number(zoomVal);
          if (!isNaN(parsed) && parsed >= 25 && parsed <= 500) {
            zoomVal = String(parsed);
          } else {
            zoomVal = 'default';
          }
        } else {
          zoomVal = 'default';
        }

        const isDefault = (zoomVal === 'default');
        if (isDefault) {
          row.classList.add('is-default');
        }

        const badgesHtml = `<span class="display-badge">${resolution}</span>`;

        row.innerHTML = `
          <div class="display-info">
            <div class="display-name" title="${hoverTitle}">${displayName}</div>
            <div class="display-badges">${badgesHtml}</div>
          </div>
          <div class="display-zoom-box ${isDefault ? 'is-default' : ''}" title="Monitor zoom override (25% - 500%)">
            <input type="number" class="display-zoom-input" data-id="${d.id}" data-display-num="${displayNum || ''}" placeholder="100" value="${isDefault ? '' : zoomVal}" min="-75" max="500" step="5" ${isEnabled ? '' : 'disabled'}>
            <span class="zoom-unit">%</span>
          </div>
        `;

        displaysContainer.appendChild(row);
      });

      displaysContainer.style.opacity = isEnabled ? '1' : '0.4';
    };

    // Instant initial render from cached storage
    let currentDisplays = Array.isArray(storageRes.cachedDisplays) && storageRes.cachedDisplays.length > 0 ? storageRes.cachedDisplays : [];
    let currentZoomConfig = storageRes.displaysZoomConfig || {};
    const isZoomEnabled = Boolean(storageRes.featureDefaultZoom);

    const initialTelemetryMonitors = liveMonitorsRes?.monitors;
    if (initialTelemetryMonitors && currentDisplays.length > 0) {
      annotateDisplays(currentDisplays, initialTelemetryMonitors);
    }
    renderDisplays(currentDisplays, currentZoomConfig, isZoomEnabled);

    // Asynchronous background layout refresh
    const refreshDisplaysAsync = async () => {
      try {
        const liveDisplays = await chrome.system.display.getInfo();
        if (Array.isArray(liveDisplays) && liveDisplays.length > 0) {
          const annotated = liveDisplays.map(d => ({ ...d }));

          const activeMonitors = liveMonitorsRes?.monitors;
          if (Array.isArray(activeMonitors) && activeMonitors.length > 0) {
            annotateDisplays(annotated, activeMonitors);
          } else {
            correlator.reconcileFallbackDisplayNumbers(annotated, currentDisplays);
            if (annotated.length > 1) {
              chrome.runtime.sendMessage({ action: 'refresh_monitors' }, () => {
                if (chrome.runtime.lastError) return;
              });
            }
          }

          currentDisplays = annotated;
          chrome.storage.local.set({ cachedDisplays: annotated });
          if (!displaysContainer.contains(document.activeElement)) {
            renderDisplays(currentDisplays, currentZoomConfig, toggleDefaultZoom ? toggleDefaultZoom.checked : isZoomEnabled);
          }
        }
      } catch {}
    };
    refreshDisplaysAsync();

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      let shouldRerender = false;
      if ('cachedDisplays' in changes && Array.isArray(changes.cachedDisplays.newValue) && changes.cachedDisplays.newValue.length > 0) {
        currentDisplays = changes.cachedDisplays.newValue;
        shouldRerender = true;
      }
      if ('displaysZoomConfig' in changes) {
        currentZoomConfig = changes.displaysZoomConfig.newValue || {};
        shouldRerender = true;
      }
      if (shouldRerender && displaysContainer && !displaysContainer.contains(document.activeElement)) {
        renderDisplays(currentDisplays, currentZoomConfig, toggleDefaultZoom ? toggleDefaultZoom.checked : isZoomEnabled);
      }
    });

    // Context-Aware UI: Grey out irrelevant toggles
    const url = tab?.url || '';
    if (!url.includes('youtube.com') || url.includes('music.youtube.com')) {
      document.getElementById('toggleYtFloatSearch')?.closest('.toggle-row')?.classList.add('disabled');
    }
    if (!url.includes('music.youtube.com')) {
      document.getElementById('toggleYtMusic')?.closest('.toggle-row')?.classList.add('disabled');
    }
    if (!url.includes('web.whatsapp.com')) {
      document.getElementById('toggleWhatsapp')?.closest('.toggle-row')?.classList.add('disabled');
    }

    // Global persistent toggles
    const toggles = {
      toggleAutoCopy: 'featureAutoCopy',
      toggleYtFloatSearch: 'featureYtFloatSearch',
      toggleYtMusic: 'featureYtMusic',
      toggleNewTabPage: 'featureNewTabPage',
      toggleWhatsapp: 'featureWhatsapp',
      togglePasteGo: 'featurePasteGo'
    };

    const scriptActionMap = {
      featureYtMusic: 'updateYtMusicScript',
      featureYtFloatSearch: 'updateYtFloatSearchScript',
      featureWhatsapp: 'updateWhatsappScript'
    };

    for (const [id, key] of Object.entries(toggles)) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.checked = Boolean(storageRes[key]);
      el.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        chrome.storage.local.set({ [key]: enabled });
        if (scriptActionMap[key]) {
          chrome.runtime.sendMessage({ action: scriptActionMap[key], enabled });
        }
      });
    }

    if (toggleDefaultZoom) {
      toggleDefaultZoom.checked = isZoomEnabled;
      toggleDefaultZoom.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        chrome.storage.local.set({ featureDefaultZoom: enabled }, () => {
          chrome.runtime.sendMessage({ action: 'syncDisplayZoom' }, () => {
            if (chrome.runtime.lastError) return;
          });
        });
        if (displaysContainer) {
          displaysContainer.style.opacity = enabled ? '1' : '0.4';
          const inputs = displaysContainer.querySelectorAll('.display-zoom-input');
          inputs.forEach(inp => inp.disabled = !enabled);
          const boxes = displaysContainer.querySelectorAll('.display-zoom-box');
          boxes.forEach(box => box.classList.toggle('disabled', !enabled));
        }
      });
    }

    btnEditShortcuts?.addEventListener('click', () => {
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    });
  });
})();
