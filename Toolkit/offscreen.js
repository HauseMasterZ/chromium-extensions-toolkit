// offscreen.js
// Offscreen Document Worker for Extension Clipboard Operations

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

  return false;
});
