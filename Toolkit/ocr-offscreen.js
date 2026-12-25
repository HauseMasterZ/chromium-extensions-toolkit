// ocr-offscreen.js
// Offscreen Document Worker for 100% Offline Tesseract.js WASM Engine

let tesseractWorkerPromise = null;
let idleTimer = null;

async function createLocalWorker() {
  const options = {
    workerPath: chrome.runtime.getURL('ocr/worker.min.js'),
    corePath: chrome.runtime.getURL('ocr/tesseract-core-simd-lstm.wasm.js'),
    langPath: chrome.runtime.getURL('ocr'),
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'none',
    logger: () => {}
  };

  try {
    const worker = await Tesseract.createWorker('eng', 1, options);
    return worker;
  } catch (simdErr) {
    console.warn('SIMD WASM init failed, falling back to standard LSTM WASM:', simdErr);
    options.corePath = chrome.runtime.getURL('ocr/tesseract-core-lstm.wasm.js');
    const fallbackWorker = await Tesseract.createWorker('eng', 1, options);
    return fallbackWorker;
  }
}

async function getTesseractWorker() {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = createLocalWorker().catch((err) => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    if (tesseractWorkerPromise) {
      try {
        const worker = await tesseractWorkerPromise;
        await worker.terminate();
      } catch {}
      tesseractWorkerPromise = null;
    }
  }, 45000);
}

function getClipboardTextarea() {
  let ta = document.getElementById('toolkit-clipboard-sandbox');
  if (!ta) {
    ta = document.createElement('textarea');
    ta.id = 'toolkit-clipboard-sandbox';
    document.body.appendChild(ta);
  }
  return ta;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image blob'));
    reader.readAsDataURL(blob);
  });
}

async function readClipboardImageBlob() {
  // Capture-phase paste event works in an unfocused offscreen document with CLIPBOARD reason.
  let pastedFile = null;
  const host = document.createElement('div');
  host.setAttribute('contenteditable', 'true');
  host.style.cssText = 'position:fixed;left:-9999px;top:0;width:16px;height:16px;opacity:0;overflow:hidden;';

  const onPaste = (e) => {
    const dt = e.clipboardData;
    if (dt) {
      if (dt.items) {
        for (let i = 0; i < dt.items.length; i++) {
          const item = dt.items[i];
          if (item.kind === 'file' && typeof item.type === 'string' && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file && file.size > 0) {
              pastedFile = file;
              break;
            }
          }
        }
      }
      if (!pastedFile && dt.files) {
        for (let i = 0; i < dt.files.length; i++) {
          const file = dt.files[i];
          if (file && typeof file.type === 'string' && file.type.startsWith('image/') && file.size > 0) {
            pastedFile = file;
            break;
          }
        }
      }
    }
    if (pastedFile) {
      e.preventDefault();
    }
  };

  let pastedImgSrc = '';
  document.body.appendChild(host);
  document.addEventListener('paste', onPaste, true);
  try {
    host.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(host);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    document.execCommand('paste');
    if (!pastedFile) {
      const img = host.querySelector('img');
      const src = img?.getAttribute('src') || '';
      if (src.startsWith('data:image/') || src.startsWith('blob:')) {
        pastedImgSrc = src;
      }
    }
  } finally {
    document.removeEventListener('paste', onPaste, true);
    host.remove();
  }

  if (pastedFile) {
    return pastedFile;
  }

  if (pastedImgSrc) {
    try {
      const resp = await fetch(pastedImgSrc);
      const blob = await resp.blob();
      if (blob && blob.size > 0 && typeof blob.type === 'string' && blob.type.startsWith('image/')) {
        return blob;
      }
    } catch {}
  }

  // Fallback to async Clipboard API if available and permitted.
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((t) => typeof t === 'string' && t.startsWith('image/'));
        if (imageType) {
          const blob = await item.getType(imageType);
          if (blob && blob.size > 0) {
            return blob;
          }
        }
      }
    } catch {}
  }

  return null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;

  if (msg.action === 'CLIPBOARD_READ') {
    try {
      const ta = getClipboardTextarea();
      ta.value = '';
      ta.focus();
      const ok = document.execCommand('paste');
      const text = ta.value;
      ta.value = '';
      sendResponse({ success: Boolean(ok), text });
    } catch (err) {
      sendResponse({ success: false, text: '', error: err?.message || String(err) });
    }
    return false;
  }

  if (msg.action === 'CLIPBOARD_READ_IMAGE') {
    (async () => {
      try {
        const blob = await readClipboardImageBlob();
        if (!blob) {
          sendResponse({ success: true, hasImage: false });
          return;
        }
        const dataUrl = await blobToDataUrl(blob);
        if (!dataUrl || !dataUrl.startsWith('data:image/')) {
          sendResponse({ success: true, hasImage: false });
          return;
        }
        sendResponse({
          success: true,
          hasImage: true,
          dataUrl,
          mimeType: blob.type || 'image/png'
        });
      } catch (err) {
        sendResponse({ success: false, hasImage: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.action === 'CLIPBOARD_WRITE') {
    try {
      const ta = getClipboardTextarea();
      ta.value = typeof msg.text === 'string' ? msg.text : '';
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.value = '';
      sendResponse({ success: Boolean(ok) });
    } catch (err) {
      sendResponse({ success: false, error: err?.message || String(err) });
    }
    return false;
  }

  if (msg.action === 'OCR_RECOGNIZE') {
    resetIdleTimer();
    (async () => {
      try {
        const worker = await getTesseractWorker();
        const ret = await worker.recognize(msg.dataUrl);
        
        const lines = (ret.data?.lines || []).map(line => ({
          text: line.text,
          confidence: line.confidence,
          bbox: line.bbox,
          words: (line.words || []).map(w => ({
            text: w.text,
            confidence: w.confidence,
            bbox: w.bbox
          })).filter(w => w.text && w.text.trim().length > 0)
        })).filter(line => line.words && line.words.length > 0);

        // Sort lines in natural 2D reading order (top-to-bottom, left-to-right)
        lines.sort((a, b) => {
          const midA = (a.bbox.y0 + a.bbox.y1) / 2;
          const midB = (b.bbox.y0 + b.bbox.y1) / 2;
          const avgH = ((a.bbox.y1 - a.bbox.y0) + (b.bbox.y1 - b.bbox.y0)) / 2;
          if (Math.abs(midA - midB) < avgH * 0.5) {
            return a.bbox.x0 - b.bbox.x0;
          }
          return midA - midB;
        });

        const words = [];
        for (const line of lines) {
          line.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
          for (const w of line.words) {
            words.push(w);
          }
        }

        sendResponse({
          success: true,
          imageId: msg.imageId,
          width: ret.data?.imageColor?.width || ret.data?.width || 0,
          height: ret.data?.imageColor?.height || ret.data?.height || 0,
          lines: lines,
          words: words
        });
      } catch (err) {
        console.error('OCR Recognition error:', err);
        sendResponse({ success: false, imageId: msg.imageId, error: err?.message || String(err) });
      }
    })();
    return true; // Keep message channel open for async response
  }

  if (msg.action === 'OCR_TERMINATE') {
    if (idleTimer) clearTimeout(idleTimer);
    if (tesseractWorkerPromise) {
      tesseractWorkerPromise.then(w => w.terminate()).catch(() => {});
      tesseractWorkerPromise = null;
    }
    sendResponse({ success: true });
    return false;
  }
});
