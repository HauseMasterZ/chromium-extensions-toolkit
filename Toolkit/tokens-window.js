(() => {
  'use strict';

  const HOST_ID = 'ctoolkit-tokens-host';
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

  if (window.__ctoolkitTokensPopup?.open) {
    window.__ctoolkitTokensPopup.open();
    sawHost = Boolean(document.getElementById(HOST_ID));
  }
})();
