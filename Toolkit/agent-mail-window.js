(() => {
  'use strict';

  const HOST_ID = 'ctoolkit-agent-mail-host';
  let sawHost = Boolean(document.getElementById(HOST_ID));

  // Close the fallback window ONLY when #close-btn removes the popup host.
  // Never attach Escape, keydown, outside-click, or blur dismissal handlers.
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

  if (window.__ctoolkitAgentMailPopup?.open) {
    window.__ctoolkitAgentMailPopup.open();
    sawHost = Boolean(document.getElementById(HOST_ID));
  }
})();
