(() => {
  if (window.__volumeControllerInjected) return;
  window.__volumeControllerInjected = true;

  const MAX_VOLUME_GAIN = 2.5;
  let currentVolume = 1.0;
  let isObserving = false;
  let audioCtx = null;
  let isResumeListenerAttached = false;
  const wiredMedia = new WeakMap();

  function resumeAudioContextIfNeeded() {
    if (!audioCtx || audioCtx.state !== 'suspended') return;
    audioCtx.resume().then(() => {
      if (isResumeListenerAttached && audioCtx && audioCtx.state === 'running') {
        document.removeEventListener('play', onMediaPlayResume, true);
        isResumeListenerAttached = false;
      }
    }).catch(() => {});
  }

  function onMediaPlayResume() {
    resumeAudioContextIfNeeded();
  }

  function ensureGainNode(element) {
    let entry = wiredMedia.get(element);
    if (entry) return entry;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      if (!audioCtx) {
        audioCtx = new AudioCtx();
      }
      if (audioCtx.state === 'suspended' && !isResumeListenerAttached) {
        document.addEventListener('play', onMediaPlayResume, true);
        isResumeListenerAttached = true;
      }
      const source = audioCtx.createMediaElementSource(element);
      const gainNode = audioCtx.createGain();
      source.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      entry = { source, gainNode };
      wiredMedia.set(element, entry);
      return entry;
    } catch {
      return null;
    }
  }

  function applyVolumeToElement(element) {
    const baseVol = Math.min(1.0, currentVolume);
    if (element.volume !== baseVol) {
      element.volume = baseVol;
    }
    const existing = wiredMedia.get(element);
    if (currentVolume > 1.0) {
      const wired = existing || ensureGainNode(element);
      if (wired) {
        wired.gainNode.gain.value = currentVolume;
        resumeAudioContextIfNeeded();
      }
    } else if (existing) {
      existing.gainNode.gain.value = 1.0;
    }
  }

  function applyVolumeAll() {
    const media = document.querySelectorAll('audio, video');
    for (let i = 0; i < media.length; i++) {
      applyVolumeToElement(media[i]);
    }
  }

  let mutationDebounceTimer = null;

  const observer = new MutationObserver((mutations) => {
    if (currentVolume === 1.0) return;
    let needsSubtreeScan = false;
    for (let i = 0; i < mutations.length; i++) {
      const added = mutations[i].addedNodes;
      for (let j = 0; j < added.length; j++) {
        const node = added[j];
        if (node.nodeType === 1) {
          if (node.nodeName === 'AUDIO' || node.nodeName === 'VIDEO') {
            applyVolumeToElement(node);
          } else if (!needsSubtreeScan && (node.firstElementChild || node.childNodes.length > 0)) {
            needsSubtreeScan = true;
          }
        }
      }
    }
    if (needsSubtreeScan && !mutationDebounceTimer) {
      mutationDebounceTimer = setTimeout(() => {
        mutationDebounceTimer = null;
        if (currentVolume !== 1.0) {
          applyVolumeAll();
        }
      }, 50);
    }
  });

  function updateObserverState() {
    if (currentVolume !== 1.0 && !isObserving) {
      const target = document.documentElement || document.body;
      if (target) {
        observer.observe(target, { childList: true, subtree: true });
        isObserving = true;
      }
    } else if (currentVolume === 1.0 && isObserving) {
      if (mutationDebounceTimer) {
        clearTimeout(mutationDebounceTimer);
        mutationDebounceTimer = null;
      }
      observer.disconnect();
      isObserving = false;
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'getVolume') {
      sendResponse({ volume: currentVolume });
      return false;
    }
    if (request.action === 'setVolume') {
      const vol = Number(request.volume);
      if (!isNaN(vol)) {
        currentVolume = Math.max(0, Math.min(MAX_VOLUME_GAIN, vol));
        applyVolumeAll();
        updateObserverState();
      }
      sendResponse({ success: true, volume: currentVolume });
      return false;
    }
  });
})();
