(() => {
  if (window === window.top) return;
  const origins = window.location && window.location.ancestorOrigins;
  if (!origins || !origins.length) return;
  const topOrigin = String(origins[origins.length - 1] || '');
  if (!topOrigin.startsWith('chrome-extension://')) return;

  if (window.__ctoolkitTgRafShimApplied) return;
  window.__ctoolkitTgRafShimApplied = true;

  const FRAME_INTERVAL_MS = Math.round(1000 / 60);
  const IDLE_TIME_REMAINING_MS = 50;
  const timers = new Map();
  let nextId = 0;
  let worker = null;

  const origSetTimeout = window.setTimeout.bind(window);
  const origClearTimeout = window.clearTimeout.bind(window);
  const origSetInterval = window.setInterval.bind(window);
  const origClearInterval = window.clearInterval.bind(window);

  try {
    const workerSrc = [
      'var t={},iv={};',
      'onmessage=function(e){',
      'var d=e.data;',
      'if(d.c==="to"){t[d.id]=setTimeout(function(){delete t[d.id];postMessage(d.id);},d.ms);}',
      'else if(d.c==="iv"){iv[d.id]=setInterval(function(){postMessage(d.id);},d.ms);}',
      'else{clearTimeout(t[d.id]);clearInterval(iv[d.id]);delete t[d.id];delete iv[d.id];}',
      '};'
    ].join('');
    const blobUrl = URL.createObjectURL(new Blob([workerSrc], { type: 'application/javascript' }));
    worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
    worker.addEventListener('message', (e) => {
      const id = e.data;
      const entry = timers.get(id);
      if (!entry) return;
      if (!entry.repeat) {
        timers.delete(id);
      }
      try {
        if (entry.isRaf) {
          entry.fn(performance.now());
        } else {
          entry.fn(...entry.args);
        }
      } catch {}
    });
  } catch {
    worker = null;
  }

  const scheduleWorker = (cmd, fn, delay, args, isRaf) => {
    const id = ++nextId;
    timers.set(id, {
      fn,
      args,
      repeat: cmd === 'iv',
      isRaf
    });
    worker.postMessage({ c: cmd, id, ms: Math.max(0, Number(delay) || 0) });
    return id;
  };

  const clearWorkerOrNative = (id) => {
    if (timers.delete(id)) {
      if (worker) {
        try { worker.postMessage({ c: 'cl', id }); } catch {}
      }
      return;
    }
    origClearTimeout(id);
    origClearInterval(id);
  };

  if (worker) {
    window.setTimeout = (fn, delay, ...args) => {
      if (typeof fn !== 'function') {
        return origSetTimeout(fn, delay, ...args);
      }
      return scheduleWorker('to', fn, delay, args, false);
    };
    window.setInterval = (fn, delay, ...args) => {
      if (typeof fn !== 'function') {
        return origSetInterval(fn, delay, ...args);
      }
      return scheduleWorker('iv', fn, delay, args, false);
    };
    window.clearTimeout = clearWorkerOrNative;
    window.clearInterval = clearWorkerOrNative;
  }

  window.requestAnimationFrame = (cb) => {
    if (worker) {
      return scheduleWorker('to', cb, FRAME_INTERVAL_MS, [], true);
    }
    const id = ++nextId;
    timers.set(id, { fn: cb, args: [], repeat: false, isRaf: true });
    origSetTimeout(() => {
      const entry = timers.get(id);
      if (entry) {
        timers.delete(id);
        try { entry.fn(performance.now()); } catch {}
      }
    }, FRAME_INTERVAL_MS);
    return id;
  };

  window.cancelAnimationFrame = clearWorkerOrNative;

  window.requestIdleCallback = (cb) => {
    return window.setTimeout(() => {
      try {
        cb({
          didTimeout: false,
          timeRemaining: () => IDLE_TIME_REMAINING_MS
        });
      } catch {}
    }, 1);
  };
  window.cancelIdleCallback = clearWorkerOrNative;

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

  const swallowVisibility = (e) => {
    e.stopImmediatePropagation();
  };
  document.addEventListener('visibilitychange', swallowVisibility, true);
  window.addEventListener('visibilitychange', swallowVisibility, true);

  if (typeof HTMLImageElement !== 'undefined' && HTMLImageElement.prototype) {
    HTMLImageElement.prototype.decode = function () {
      return new Promise((resolve, reject) => {
        if (this.complete) {
          if (this.naturalWidth) {
            resolve();
          } else {
            reject(new DOMException('broken image', 'EncodingError'));
          }
          return;
        }
        const onLoad = () => {
          cleanupImg();
          resolve();
        };
        const onError = () => {
          cleanupImg();
          reject(new DOMException('broken image', 'EncodingError'));
        };
        const cleanupImg = () => {
          this.removeEventListener('load', onLoad);
          this.removeEventListener('error', onError);
        };
        this.addEventListener('load', onLoad, { once: true });
        this.addEventListener('error', onError, { once: true });
      });
    };
  }

  try {
    if (document.fonts && typeof document.fonts.load === 'function') {
      try {
        Object.defineProperty(document.fonts, 'load', {
          value: () => Promise.resolve([]),
          configurable: true
        });
      } catch {
        document.fonts.load = () => Promise.resolve([]);
      }
    }
  } catch {}

  let noAnimStyle = null;
  const ensureNoAnimStyle = () => {
    try {
      if (noAnimStyle || !document.documentElement) return;
      noAnimStyle = document.createElement('style');
      noAnimStyle.id = 'ctoolkit-tg-no-anim';
      noAnimStyle.textContent = '*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }';
      (document.head || document.documentElement).appendChild(noAnimStyle);
    } catch {}
  };
  ensureNoAnimStyle();

  let firstError = '';
  const syncDiag = () => {
    try {
      const root = document.documentElement;
      if (!root) return;
      let lsOk = 0;
      try {
        void window.localStorage.length;
        lsOk = 1;
      } catch {}
      const idbOk = typeof window.indexedDB !== 'undefined' ? 1 : 0;
      const sharedOk = typeof window.SharedWorker !== 'undefined' ? 1 : 0;
      const swCtrl = navigator.serviceWorker?.controller ? 1 : 0;
      root.dataset.ctoolkitShimDiag = `shim=1 w=${worker ? 1 : 0} ls=${lsOk} idb=${idbOk} shared=${sharedOk} sw=${swCtrl}`;
      if (firstError) {
        root.dataset.ctoolkitShimErrs = firstError;
      }
    } catch {}
  };

  const recordErr = (msg) => {
    if (firstError) return;
    const clean = String(msg || '').replace(/\s+/g, ' ').trim();
    if (clean) {
      firstError = clean;
      syncDiag();
    }
  };

  const onWinError = (e) => {
    if (e?.message) {
      recordErr(e.message);
    } else if (e?.target && e.target !== window) {
      const tag = e.target.tagName || 'EL';
      const src = e.target.src || e.target.href || '';
      recordErr(`${tag} load err: ${src}`);
    }
  };

  const onWinRejection = (e) => {
    const r = e?.reason;
    recordErr(`rej: ${r?.message || r || 'unknown'}`);
  };

  window.addEventListener('error', onWinError, true);
  window.addEventListener('unhandledrejection', onWinRejection);

  syncDiag();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      ensureNoAnimStyle();
      syncDiag();
    }, { once: true });
  }
  window.addEventListener('load', syncDiag, { once: true });

  const cleanup = () => {
    timers.clear();
    if (noAnimStyle && noAnimStyle.isConnected) {
      try { noAnimStyle.remove(); } catch {}
    }
    noAnimStyle = null;
    document.removeEventListener('visibilitychange', swallowVisibility, true);
    window.removeEventListener('visibilitychange', swallowVisibility, true);
    window.removeEventListener('error', onWinError, true);
    window.removeEventListener('unhandledrejection', onWinRejection);
    if (worker) {
      try { worker.terminate(); } catch {}
      worker = null;
    }
  };
  window.addEventListener('pagehide', cleanup, { once: true });
})();
