(() => {
  const isIframe = window !== window.top;
  const extOrigin = (typeof chrome !== 'undefined' && chrome.runtime?.getURL)
    ? chrome.runtime.getURL('').slice(0, -1)
    : '';
  const origins = window.location?.ancestorOrigins;
  const isOurOffscreenFrame = isIframe && Boolean(
    extOrigin &&
    origins &&
    origins.length > 0 &&
    origins[origins.length - 1] === extOrigin
  );

  // Never execute passively inside unrelated embedded frames
  if (isIframe && !isOurOffscreenFrame) {
    return;
  }

  const TARGET_BOT_USERNAME = 'TrueCalleRobot';
  const INTERIM_REPLY_PATTERN = /^(?:\s*(?:searching|looking up|fetching|loading|please wait|checking|wait)\b[\s.…]*)+$/i;

  function extractBubbleText(bubble) {
    if (!bubble) return '';
    const msgEl = bubble.querySelector('.translatable-message') || bubble.querySelector('.message');
    if (!msgEl) return '';

    const clone = msgEl.cloneNode(true);
    clone.querySelectorAll('.time, .time-inner, .reactions, .reply, .bubble-name, .document-wrapper').forEach((n) => n.remove());
    let text = (clone.innerText || clone.textContent || '').trim();
    text = text.replace(/\n{3,}/g, '\n\n');
    return text;
  }

  function isInterimPlaceholder(text) {
    const clean = String(text || '').replace(/[^\p{L}\p{N}\s.…]/gu, '').trim();
    if (!clean) return true;
    return INTERIM_REPLY_PATTERN.test(clean);
  }

  function isAuthScreenVisible() {
    if (document.querySelector('#auth-pages canvas, #auth-pages .qr-canvas, #auth-pages .input-field-phone, .pages-auth')) {
      return true;
    }
    const authPages = document.getElementById('auth-pages');
    if (authPages && getComputedStyle(authPages).display !== 'none' && authPages.childElementCount > 0) {
      const pageChats = document.getElementById('page-chats');
      if (!pageChats || getComputedStyle(pageChats).display === 'none') {
        return true;
      }
    }
    return false;
  }

  function getActiveChatContainer() {
    const chats = document.querySelectorAll('#page-chats .chat');
    for (const chat of chats) {
      if (!chat.classList.contains('is-hidden')) {
        return chat;
      }
    }
    return document.querySelector('#page-chats .chat') || document.body;
  }

  function runTelegramJob(job) {
    if (!job || !job.formattedPhone) {
      return Promise.resolve({ ok: false, error: 'Missing lookup payload.' });
    }

    if (window.__ctoolkitTgAbortController) {
      try { window.__ctoolkitTgAbortController.abort(); } catch {}
    }
    const abortCtrl = new AbortController();
    window.__ctoolkitTgAbortController = abortCtrl;
    const cleanups = [];
    let settled = false;

    const finishAllCleanups = () => {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        try { fn(); } catch {}
      }
      if (window.__ctoolkitTgAbortController === abortCtrl) {
        window.__ctoolkitTgAbortController = null;
      }
    };

    const targetBot = String(job.targetBot || TARGET_BOT_USERNAME).replace(/^@/, '');
    const expectedHash = ('#@' + targetBot).toLowerCase();
    const prevHash = window.location.hash;

    return new Promise((resolve) => {
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (!isOurOffscreenFrame && prevHash && prevHash.toLowerCase() !== expectedHash) {
          try { window.location.hash = prevHash; } catch {}
        }
        finishAllCleanups();
        resolve(result);
      };

      abortCtrl.signal.addEventListener('abort', () => {
        finish({ ok: false, aborted: true, error: 'Lookup superseded or cancelled.' });
      }, { once: true });

      const waitForCondition = (predicate) => new Promise((res) => {
        if (abortCtrl.signal.aborted) {
          res({ aborted: true });
          return;
        }
        const immediate = predicate();
        if (immediate) {
          res({ value: immediate });
          return;
        }

        let done = false;
        const obs = new MutationObserver(() => {
          if (done || abortCtrl.signal.aborted) return;
          const val = predicate();
          if (val) {
            done = true;
            teardown();
            res({ value: val });
          }
        });
        const onHash = () => {
          if (done || abortCtrl.signal.aborted) return;
          const val = predicate();
          if (val) {
            done = true;
            teardown();
            res({ value: val });
          }
        };
        const onAbort = () => {
          if (done) return;
          done = true;
          teardown();
          res({ aborted: true });
        };
        const teardown = () => {
          try { obs.disconnect(); } catch {}
          window.removeEventListener('hashchange', onHash);
          abortCtrl.signal.removeEventListener('abort', onAbort);
        };

        cleanups.push(teardown);
        obs.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'style']
        });
        window.addEventListener('hashchange', onHash);
        abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
      });

      (async () => {
        // 1. Wait until Web K finishes bootstrap (auth screen vs chats)
        const readyCheck = await waitForCondition(() => {
          if (isAuthScreenVisible()) return { authRequired: true };
          const pageChats = document.getElementById('page-chats');
          if (pageChats && !document.body.classList.contains('has-auth-pages')) {
            return { ready: true };
          }
          return null;
        });

        if (readyCheck.aborted) return;
        if (readyCheck.value?.authRequired) {
          finish({ ok: false, error: 'Telegram Web is not logged in. Open web.telegram.org/k once and sign in.' });
          return;
        }

        // 2. Navigate to @TrueCalleRobot cleanly and wait for hash + composer confirmation
        if (!window.location.hash.toLowerCase().includes(targetBot.toLowerCase())) {
          window.location.hash = `#?tgaddr=${encodeURIComponent(`tg://resolve?domain=${targetBot}`)}`;
        }

        const isElVisible = (el) => Boolean(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);

        const chatCheck = await waitForCondition(() => {
          if (isAuthScreenVisible()) return { authRequired: true };
          if (window.location.hash.toLowerCase() !== expectedHash) return null;
          const chat = getActiveChatContainer();
          if (!chat || chat.classList.contains('is-hidden')) return null;
          const input = chat.querySelector('.input-message-input[contenteditable="true"]');
          if (isElVisible(input)) {
            return { chat, input };
          }
          const startBtn = chat.querySelector('.chat-input-control-button');
          if (isElVisible(startBtn) && /start/i.test(startBtn.textContent || '')) {
            return { chat, startBtn };
          }
          return null;
        });

        if (chatCheck.aborted) return;
        if (chatCheck.value?.authRequired) {
          finish({ ok: false, error: 'Telegram Web is not logged in. Open web.telegram.org/k once and sign in.' });
          return;
        }

        let activeChat = chatCheck.value.chat;
        let inputBox = chatCheck.value.input;

        if (!inputBox && chatCheck.value?.startBtn) {
          chatCheck.value.startBtn.click();
          const postStart = await waitForCondition(() => {
            const c = getActiveChatContainer();
            const inp = c?.querySelector('.input-message-input[contenteditable="true"]');
            return isElVisible(inp) ? { chat: c, input: inp } : null;
          });
          if (postStart.aborted) return;
          activeChat = postStart.value.chat;
          inputBox = postStart.value.input;
        }

        if (!inputBox) {
          finish({ ok: false, error: 'Unable to find message input inside @TrueCalleRobot.' });
          return;
        }

        // 3. Snapshot baseline incoming/outgoing bubble mids before sending
        const bubblesContainer = activeChat.querySelector('.bubbles-inner') || activeChat.querySelector('.bubbles') || activeChat;
        const baselineMids = new Set();
        bubblesContainer.querySelectorAll('.bubble[data-mid]:not(.is-date)').forEach((b) => {
          const midStr = b.dataset.mid;
          if (midStr) baselineMids.add(midStr);
        });

        // 4. Insert formatted number and trigger Send
        inputBox.focus();
        try {
          document.execCommand('selectAll', false, null);
          document.execCommand('insertText', false, job.formattedPhone);
        } catch {}

        if ((inputBox.textContent || '').trim() !== job.formattedPhone) {
          inputBox.textContent = job.formattedPhone;
          inputBox.dispatchEvent(new InputEvent('input', {
            bubbles: true,
            inputType: 'insertText',
            data: job.formattedPhone
          }));
        }

        await Promise.resolve();
        if (abortCtrl.signal.aborted) return;

        inputBox.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        }));

        await Promise.resolve();
        if (abortCtrl.signal.aborted) return;

        if ((inputBox.textContent || '').trim().length > 0) {
          const sendBtn = activeChat.querySelector('button.btn-send');
          if (sendBtn && sendBtn.querySelector('.btn-send-icon-send')) {
            sendBtn.click();
          }
        }

        // 5. Observe incoming bot bubble(s) & wait through interim "Searching..." edits
        const replyCheck = await waitForCondition(() => {
          const bubbles = bubblesContainer.querySelectorAll('.bubble.is-in[data-mid]:not(.is-date):not(.service)');
          let latestCandidateText = '';
          for (let i = bubbles.length - 1; i >= 0; i--) {
            const b = bubbles[i];
            const midStr = b.dataset.mid;
            if (!midStr || baselineMids.has(midStr)) continue;
            const txt = extractBubbleText(b);
            if (!txt) continue;
            if (!isInterimPlaceholder(txt)) {
              latestCandidateText = txt;
              break;
            }
          }
          return latestCandidateText || null;
        });

        if (replyCheck.aborted) return;
        finish({ ok: true, text: replyCheck.value });
      })().catch((err) => {
        finish({ ok: false, error: err?.message || String(err) });
      });
    });
  }

  if (isOurOffscreenFrame) {
    chrome.runtime.sendMessage({ action: 'tg_claim_offscreen_job' }, (job) => {
      if (chrome.runtime.lastError || !job || !job.jobId) return;
      runTelegramJob(job).then((result) => {
        chrome.runtime.sendMessage({
          action: 'tg_offscreen_job_result',
          jobId: job.jobId,
          result
        }, () => {
          if (chrome.runtime.lastError) return;
        });
      });
    });
    return;
  }

  if (!window.__ctoolkitTgTabListenerAttached && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    window.__ctoolkitTgTabListenerAttached = true;
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.action === 'tg_run_tab_job') {
        runTelegramJob(msg).then((result) => {
          try { sendResponse(result); } catch {}
        });
        return true;
      }
      if (msg && msg.action === 'tg_abort_tab_job') {
        if (window.__ctoolkitTgAbortController) {
          try { window.__ctoolkitTgAbortController.abort(); } catch {}
        }
        try { sendResponse({ ok: true }); } catch {}
        return false;
      }
    });
  }
})();
