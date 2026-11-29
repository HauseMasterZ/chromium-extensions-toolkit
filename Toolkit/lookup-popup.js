(function () {
  'use strict';

  const HOST_ID = 'ctoolkit-tg-lookup-host';
  let sawHost = Boolean(document.getElementById(HOST_ID));

  const observer = new MutationObserver(() => {
    const present = Boolean(document.getElementById(HOST_ID));
    if (present) {
      sawHost = true;
    } else if (sawHost) {
      observer.disconnect();
      window.close();
    }
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !document.getElementById(HOST_ID)) {
      window.close();
    }
  });

  chrome.runtime.sendMessage({ action: 'tg_get_latest_popup_state' }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp && resp.payload && typeof window.__ctoolkitTruecallerShow === 'function') {
      window.__ctoolkitTruecallerShow(resp.payload);
      sawHost = Boolean(document.getElementById(HOST_ID));
    }
  });
})();
