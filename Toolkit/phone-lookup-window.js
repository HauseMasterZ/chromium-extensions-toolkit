(() => {
  'use strict';

  const HOST_ID = 'ctoolkit-phone-lookup-host';
  let sawHost = Boolean(document.getElementById(HOST_ID));
  let hasFocusedOnce = document.hasFocus();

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

  window.addEventListener('focus', () => {
    hasFocusedOnce = true;
  });

  window.addEventListener('blur', () => {
    if (!hasFocusedOnce) return;
    if (window.__ctoolkitPhoneLookupPopup?.isTokenPromptOpen?.()) return;
    if (window.__ctoolkitPhoneLookupPopup?.isLoading?.()) {
      chrome.runtime.sendMessage({ action: 'phone_lookup_abort' }, () => {
        if (chrome.runtime.lastError) return;
      });
    }
    window.__ctoolkitPhoneLookupPopup?.close?.();
    window.close();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !document.getElementById(HOST_ID)) {
      window.close();
    }
  });

  chrome.runtime.sendMessage({ action: 'phone_lookup_get_latest' }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp && resp.payload && window.__ctoolkitPhoneLookupPopup?.show) {
      window.__ctoolkitPhoneLookupPopup.show(resp.payload);
      sawHost = Boolean(document.getElementById(HOST_ID));
    }
  });
})();
