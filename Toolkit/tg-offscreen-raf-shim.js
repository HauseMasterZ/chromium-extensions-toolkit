(() => {
  if (window === window.top) return;
  const origins = window.location && window.location.ancestorOrigins;
  if (!origins || !origins.length) return;
  const topOrigin = String(origins[origins.length - 1] || '');
  if (!topOrigin.startsWith('chrome-extension://')) return;

  if (window.__ctoolkitTgRafShimApplied) return;
  window.__ctoolkitTgRafShimApplied = true;

  const FRAME_INTERVAL_MS = Math.round(1000 / 60);
  const callbacks = new Map();
  let nextId = 0;
  let worker = null;

  try {
    const workerSrc = 'var t={};onmessage=function(e){var d=e.data;if(d.c===1){t[d.id]=setTimeout(function(){delete t[d.id];postMessage(d.id);},d.ms);}else{clearTimeout(t[d.id]);delete t[d.id];}};';
    const blobUrl = URL.createObjectURL(new Blob([workerSrc], { type: 'application/javascript' }));
    worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
    worker.addEventListener('message', (e) => {
      const id = e.data;
      const fn = callbacks.get(id);
      if (fn) {
        callbacks.delete(id);
        try { fn(performance.now()); } catch {}
      }
    });
  } catch {
    worker = null;
  }

  window.requestAnimationFrame = (cb) => {
    const id = ++nextId;
    callbacks.set(id, cb);
    if (worker) {
      worker.postMessage({ c: 1, id, ms: FRAME_INTERVAL_MS });
    } else {
      window.setTimeout(() => {
        const fn = callbacks.get(id);
        if (fn) {
          callbacks.delete(id);
          try { fn(performance.now()); } catch {}
        }
      }, FRAME_INTERVAL_MS);
    }
    return id;
  };

  window.cancelAnimationFrame = (id) => {
    if (!callbacks.delete(id)) return;
    if (worker) {
      worker.postMessage({ c: 0, id });
    }
  };

  const defineProp = (obj, key, value) => {
    try {
      Object.defineProperty(obj, key, { get: () => value, configurable: true });
    } catch {}
  };
  defineProp(document, 'hidden', false);
  defineProp(document, 'visibilityState', 'visible');
  try {
    document.hasFocus = () => true;
  } catch {}

  const cleanup = () => {
    callbacks.clear();
    if (worker) {
      try { worker.terminate(); } catch {}
      worker = null;
    }
  };
  window.addEventListener('pagehide', cleanup, { once: true });
})();
