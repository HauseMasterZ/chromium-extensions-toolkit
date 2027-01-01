(() => {
  document.addEventListener('DOMContentLoaded', async () => {
    const volumeInput = document.getElementById('volumeInput');
    const volumeBox = document.getElementById('volumeBox');
    const darkModeToggle = document.getElementById('toggleDarkMode');
    const btnLookups = document.getElementById('btnLookups');
    const btnAgentMail = document.getElementById('btnAgentMail');
    const btnTokens = document.getElementById('btnTokens');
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
      displaysZoomConfig: {},
      displaysIncognitoZoomConfig: {}
    };

    // Parallelize tab/window resolution and local storage rehydration (never spin up native host for display listing)
    const [tabQueryRes, storageRes, activeWindow] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      chrome.storage.local.get(storageDefaults),
      chrome.windows.getLastFocused({ populate: false }).catch(() => null)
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

    const disableToggleRow = (inputEl) => {
      if (!inputEl) return;
      inputEl.disabled = true;
      inputEl.closest('.toggle-row')?.classList.add('disabled');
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
            const res = await chrome.tabs.sendMessage(tab.id, { action: 'getSeekStatus' }, { frameId: 0 }).catch(() => null);
            if (res) {
              toggleCustomSeek.checked = Boolean(res.enabled);
              inputSeekSeconds.value = res.duration || 1;
            }
          } catch {}
        }
      })();

      Promise.all([initVolume, initDarkMode, initSeek]);
    } else {
      disableToggleRow(volumeInput);
      disableToggleRow(darkModeToggle);
      disableToggleRow(toggleCustomSeek);
      if (inputSeekSeconds) inputSeekSeconds.disabled = true;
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
          if (enabled) {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id, allFrames: true },
              files: ['custom-seek.js']
            });
          }
          await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            func: (nextEnabled, nextDuration) => {
              if (typeof window.__toolkitSetSeekStatus === 'function') {
                return window.__toolkitSetSeekStatus(nextEnabled, nextDuration);
              }
              return null;
            },
            args: [enabled, duration]
          });
        } catch (err) {
          console.error('Failed to set seek status:', err);
        }
      };

      const rowCustomSeek = document.getElementById('rowCustomSeek');
      toggleCustomSeek.addEventListener('change', updateTabSeek);
      inputSeekSeconds.addEventListener('change', updateTabSeek);
      rowCustomSeek?.addEventListener('click', (e) => {
        if (rowCustomSeek.classList.contains('disabled')) return;
        const seekBox = e.target.closest('.seek-input-box');
        if (seekBox) {
          if (document.activeElement !== inputSeekSeconds) {
            inputSeekSeconds.focus();
          }
          return;
        }
        if (e.target.closest('.switch')) return;
        toggleCustomSeek.checked = !toggleCustomSeek.checked;
        updateTabSeek();
      });
    }

    // Resolution-Agnostic Spatial Monitor Alignment Map & Zoom UI
    const correlator = globalThis.CToolkitDisplayCorrelator;

    if (displaysContainer) {
      const handleZoomInputChange = (input) => {
        if (!input) return;
        const tile = input.closest('.display-tile');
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

        if (tile) {
          tile.classList.toggle('is-default', newIsDefault);
        }

        const displayId = input.getAttribute('data-id');
        const targetDisplay =
          currentDisplays.find(d => d && displayId && String(d.id || '') === String(displayId)) ||
          { id: displayId };

        chrome.storage.local.get({ displaysZoomConfig: {} }, (res) => {
          const nextCfg = correlator.saveDisplayZoomConfig(res.displaysZoomConfig || {}, targetDisplay, currentDisplays, storedVal);
          currentZoomConfig = nextCfg;
          chrome.storage.local.set({ displaysZoomConfig: nextCfg }, () => {
            chrome.runtime.sendMessage({ action: 'syncDisplayZoom' }, () => {
              if (chrome.runtime.lastError) return;
            });
          });
        });
      };

      displaysContainer.addEventListener('change', (e) => {
        const input = e.target.closest('.display-tile-input');
        if (input) {
          handleZoomInputChange(input);
        }
      });

      displaysContainer.addEventListener('keydown', (e) => {
        const input = e.target.closest('.display-tile-input');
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
        const tile = e.target.closest('.display-tile');
        const input = tile?.querySelector('.display-tile-input');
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
        const incognitoBtn = e.target.closest('.display-tile-incognito');
        if (incognitoBtn) {
          e.preventDefault();
          e.stopPropagation();
          if (incognitoBtn.disabled) return;
          const displayId = incognitoBtn.getAttribute('data-id');
          const targetDisplay =
            currentDisplays.find(d => d && displayId && String(d.id || '') === String(displayId)) ||
            { id: displayId };
          const nextEnabled = !incognitoBtn.classList.contains('is-active');
          incognitoBtn.classList.toggle('is-active', nextEnabled);
          incognitoBtn.setAttribute('aria-pressed', String(nextEnabled));
          incognitoBtn.title = nextEnabled ? 'Incognito zoom: On' : 'Incognito zoom: Off';

          chrome.storage.local.get({ displaysIncognitoZoomConfig: {} }, (res) => {
            const nextCfg = correlator.saveDisplayIncognitoZoomConfig(
              res.displaysIncognitoZoomConfig || {},
              targetDisplay,
              currentDisplays,
              nextEnabled
            );
            currentIncognitoZoomConfig = nextCfg;
            chrome.storage.local.set({ displaysIncognitoZoomConfig: nextCfg });
          });
          return;
        }
        const tile = e.target.closest('.display-tile');
        if (!tile) return;
        e.stopPropagation();
        const input = tile.querySelector('.display-tile-input');
        if (input && !input.disabled && document.activeElement !== input) {
          input.focus();
          input.select();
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
      const gridItems = correlator.assignDisplayGridPositions(displays);
      const sortedDisplays = gridItems.map(item => item.display);
      const currentDisplay = correlator.findDisplayForWindow(activeWindow, sortedDisplays);

      const stageWrap = document.createElement('div');
      stageWrap.className = 'display-stage-wrap';
      const stage = document.createElement('div');
      stage.className = 'display-stage';

      gridItems.forEach((cell) => {
        const d = cell.display;
        const resolution = `${d.bounds.width}\u00D7${d.bounds.height}`;
        const resolvedZoom = correlator.resolveDisplayZoom(displaysZoomConfig, d, sortedDisplays);
        const zoomVal = resolvedZoom ? String(resolvedZoom.percent) : 'default';
        const isDefault = (zoomVal === 'default');
        const isCurrent = Boolean(currentDisplay && (d === currentDisplay || (d.id && d.id === currentDisplay.id)));
        const isIncognitoZoom = correlator.resolveDisplayIncognitoZoom(currentIncognitoZoomConfig, d, sortedDisplays);

        const tile = document.createElement('div');
        tile.className = 'display-tile';
        if (isDefault) tile.classList.add('is-default');
        if (isCurrent) tile.classList.add('is-current');
        if (!isEnabled) tile.classList.add('disabled');
        tile.style.gridColumn = String(cell.col + 1);
        tile.style.gridRow = String(cell.row + 1);

        const hasHelpfulName = d.name && !d.name.toLowerCase().includes('internal') && !d.name.toLowerCase().includes('primary') && d.name !== 'Generic PnP Monitor';
        tile.title = [
          hasHelpfulName ? d.name : null,
          resolution,
          d.isPrimary ? 'Primary' : null,
          isCurrent ? 'Active' : null
        ].filter(Boolean).join(' - ');

        const incognitoBtn = document.createElement('button');
        incognitoBtn.type = 'button';
        incognitoBtn.className = `display-tile-incognito${isIncognitoZoom ? ' is-active' : ''}`;
        incognitoBtn.setAttribute('data-id', d.id || '');
        incognitoBtn.setAttribute('aria-label', 'Toggle incognito zoom');
        incognitoBtn.setAttribute('aria-pressed', String(isIncognitoZoom));
        incognitoBtn.disabled = !isEnabled;
        incognitoBtn.title = isIncognitoZoom ? 'Incognito zoom: On' : 'Incognito zoom: Off';
        incognitoBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.5 14a2.5 2.5 0 0 0-2.45 2H8.95a2.5 2.5 0 1 0 0 1h6.1a2.5 2.5 0 1 0 2.45-3zm-11 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm11 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM2 12h20v1H2zm16.2-1H5.8L7.4 5.5A1.5 1.5 0 0 1 8.84 4.4h1.32L12 5.4l1.84-1h1.32a1.5 1.5 0 0 1 1.44 1.1L18.2 11z"/></svg>';

        const zoomRow = document.createElement('div');
        zoomRow.className = 'display-tile-zoom';

        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'display-tile-input';
        input.setAttribute('data-id', d.id || '');
        input.placeholder = '100';
        input.value = isDefault ? '' : zoomVal;
        input.min = '-75';
        input.max = '500';
        input.step = '5';
        input.disabled = !isEnabled;

        const unit = document.createElement('span');
        unit.className = 'display-tile-unit';
        unit.textContent = '%';

        const resEl = document.createElement('div');
        resEl.className = 'display-tile-res';
        resEl.textContent = resolution;

        zoomRow.appendChild(input);
        zoomRow.appendChild(unit);
        tile.appendChild(incognitoBtn);
        tile.appendChild(zoomRow);
        tile.appendChild(resEl);
        stage.appendChild(tile);
      });

      stageWrap.appendChild(stage);
      displaysContainer.appendChild(stageWrap);
      displaysContainer.style.opacity = isEnabled ? '1' : '0.4';
    };

    // Instant initial render from cached storage
    let currentDisplays = Array.isArray(storageRes.cachedDisplays) && storageRes.cachedDisplays.length > 0
      ? storageRes.cachedDisplays.map(d => ({ ...d }))
      : [];
    let currentZoomConfig = storageRes.displaysZoomConfig || {};
    let currentIncognitoZoomConfig = storageRes.displaysIncognitoZoomConfig || {};
    const isZoomEnabled = Boolean(storageRes.featureDefaultZoom);

    renderDisplays(currentDisplays, currentZoomConfig, isZoomEnabled);

    // Asynchronous background layout refresh using Chrome system.display only
    const refreshDisplaysAsync = async () => {
      try {
        const liveDisplays = await chrome.system.display.getInfo();
        if (Array.isArray(liveDisplays) && liveDisplays.length > 0) {
          const annotated = liveDisplays.map(d => ({ ...d }));
          const migrated = correlator.migrateLegacyZoomConfig(currentZoomConfig, annotated);
          if (migrated.changed) {
            currentZoomConfig = migrated.cfg;
            chrome.storage.local.set({ displaysZoomConfig: currentZoomConfig });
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
      if ('displaysIncognitoZoomConfig' in changes) {
        currentIncognitoZoomConfig = changes.displaysIncognitoZoomConfig.newValue || {};
        shouldRerender = true;
      }
      if (shouldRerender && displaysContainer && !displaysContainer.contains(document.activeElement)) {
        renderDisplays(currentDisplays, currentZoomConfig, toggleDefaultZoom ? toggleDefaultZoom.checked : isZoomEnabled);
      }
    });

    // Context-Aware UI: Grey out irrelevant toggles
    const url = tab?.url || '';
    if (!url.includes('youtube.com') || url.includes('music.youtube.com')) {
      disableToggleRow(document.getElementById('toggleYtFloatSearch'));
    }
    if (!url.includes('music.youtube.com')) {
      disableToggleRow(document.getElementById('toggleYtMusic'));
    }
    if (!url.includes('web.whatsapp.com')) {
      disableToggleRow(document.getElementById('toggleWhatsapp'));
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
          const inputs = displaysContainer.querySelectorAll('.display-tile-input');
          inputs.forEach(inp => inp.disabled = !enabled);
          const incognitoBtns = displaysContainer.querySelectorAll('.display-tile-incognito');
          incognitoBtns.forEach(btn => btn.disabled = !enabled);
          const tiles = displaysContainer.querySelectorAll('.display-tile');
          tiles.forEach(tile => tile.classList.toggle('disabled', !enabled));
        }
      });
    }

    const openLookups = () => {
      chrome.runtime.sendMessage({ action: 'lookup_history_open' }, () => {
        if (chrome.runtime.lastError) return;
        window.close();
      });
    };

    btnLookups?.addEventListener('click', openLookups);
    btnLookups?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openLookups();
      }
    });

    btnAgentMail?.addEventListener('click', () => {
      chrome.runtime.sendMessage({ action: 'agent_mail_open' }, () => {
        if (chrome.runtime.lastError) return;
        window.close();
      });
    });

    btnTokens?.addEventListener('click', () => {
      chrome.runtime.sendMessage({ action: 'tokens_open' }, () => {
        if (chrome.runtime.lastError) return;
        window.close();
      });
    });
  });
})();
