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

  function reportStage(jobId, stage, text) {
    if (!jobId || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    try {
      chrome.runtime.sendMessage({
        action: 'tg_lookup_stage',
        jobId,
        stage,
        text
      }, () => {
        if (chrome.runtime.lastError) return;
      });
    } catch {}
  }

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

  function getBootDiag() {
    try {
      const root = document.documentElement;
      const kids = Array.from(document.body?.children || [])
        .map((el) => el.id || (typeof el.className === 'string' && el.className.trim().split(/\s+/)[0]) || el.tagName)
        .filter(Boolean)
        .join(',');
      const shimDiag = root?.dataset?.ctoolkitShimDiag || 'shim=0';
      const shimErrs = root?.dataset?.ctoolkitShimErrs || '';
      const base = `rs=${document.readyState} cls="${document.body?.className || ''}" kids=[${kids}] ${shimDiag}`;
      return shimErrs ? `${base} err="${shimErrs}"` : base;
    } catch (e) {
      return `diagErr=${e?.message || e}`;
    }
  }

  function getAuthOrBlockState() {
    if (document.querySelector('.passcode-lock-screen')) {
      return { passcode: true };
    }
    if (document.body?.classList?.contains('deactivated') || document.querySelector('.popup-instance-deactivated')) {
      const popText = (document.querySelector('.popup-instance-deactivated')?.textContent || '').replace(/\s+/g, ' ').trim();
      return { deactivated: true, detail: popText };
    }
    if (document.querySelector('#auth-pages canvas, #auth-pages .qr-canvas, #auth-pages .input-field-phone, #auth-flow-root canvas, #auth-flow-root .input-field-phone, .pages-auth')) {
      return { authRequired: true };
    }
    const authRoot = document.getElementById('auth-pages') || document.getElementById('auth-flow-root');
    if (authRoot && getComputedStyle(authRoot).display !== 'none' && authRoot.childElementCount > 0) {
      const pageChats = document.getElementById('page-chats');
      if (!pageChats || getComputedStyle(pageChats).display === 'none') {
        return { authRequired: true };
      }
    }
    return null;
  }

  function isAuthScreenVisible() {
    return Boolean(getAuthOrBlockState()?.authRequired);
  }

  function getActiveChatContainer() {
    const active = document.querySelector('#page-chats .chat.active:not(.is-hidden)');
    if (active) return active;
    const chats = document.querySelectorAll('#page-chats .chat');
    for (const chat of chats) {
      if (!chat.classList.contains('is-hidden')) {
        return chat;
      }
    }
    return document.querySelector('#page-chats .chat') || document.body;
  }

  function getChatDiag() {
    try {
      const chats = document.querySelectorAll('#page-chats .chat');
      const active = getActiveChatContainer();
      const inp = active?.querySelector?.('.input-message-input');
      const ctrl = active?.querySelector?.('.chat-input-control-button, .chat-input-control button');
      const sendBtnEl = active?.querySelector?.('button.btn-send');
      const titleEl = active?.querySelector?.('.topbar .peer-title, .chat-info .peer-title');
      const toastEl = document.querySelector('.toast');
      const err = document.documentElement?.dataset?.ctoolkitShimErrs || '';
      const activeCls = active && active !== document.body ? active.className : 'body';
      const ciHid = inp?.closest?.('.chat-input.is-hidden') ? 1 : 0;
      const inpState = inp
        ? `ce=${inp.getAttribute('contenteditable')}/d=${getComputedStyle(inp).display}/h=${Math.round(inp.getBoundingClientRect().height)}/p=${inp.dataset?.peerId || ''}/ciH=${ciHid}`
        : 'none';
      const ctrlText = ctrl ? (ctrl.textContent || '').replace(/\s+/g, ' ').trim() : 'none';
      const titleText = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : 'none';
      const parts = [
        `hash="${window.location.hash}"`,
        `chats=${chats.length}`,
        `cls="${activeCls}"`,
        `title="${titleText}"`,
        `inp=${inpState}`,
        `send="${sendBtnEl?.className || ''}"`,
        `ctrl="${ctrlText}"`
      ];
      if (toastEl?.textContent?.trim()) {
        parts.push(`toast="${toastEl.textContent.replace(/\s+/g, ' ').trim()}"`);
      }
      if (err) {
        parts.push(`err="${err}"`);
      }
      return parts.join(' ');
    } catch (e) {
      return `chatDiagErr=${e?.message || e}`;
    }
  }

  function readInputText(el) {
    if (!el) return '';
    return String(el.innerText || el.textContent || '').replace(/\u200B/g, '').trim();
  }

  function setSelectionOnInput(el) {
    try {
      el.focus();
      const sel = window.getSelection();
      if (!sel) return;
      const target = el.querySelector('p') || el;
      const range = document.createRange();
      range.selectNodeContents(target);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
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
        const evaluate = () => {
          if (done || abortCtrl.signal.aborted) return;
          const val = predicate();
          if (val) {
            done = true;
            teardown();
            res({ value: val });
          }
        };
        const obs = new MutationObserver(evaluate);
        const onAbort = () => {
          if (done) return;
          done = true;
          teardown();
          res({ aborted: true });
        };
        const teardown = () => {
          try { obs.disconnect(); } catch {}
          window.removeEventListener('hashchange', evaluate);
          window.removeEventListener('load', evaluate);
          document.removeEventListener('DOMContentLoaded', evaluate);
          if (window.navigation?.removeEventListener) {
            window.navigation.removeEventListener('currententrychange', evaluate);
            window.navigation.removeEventListener('navigatesuccess', evaluate);
          }
          abortCtrl.signal.removeEventListener('abort', onAbort);
        };

        cleanups.push(teardown);
        obs.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'data-peer-id', 'data-ctoolkit-shim-diag', 'data-ctoolkit-shim-errs']
        });
        window.addEventListener('hashchange', evaluate);
        window.addEventListener('load', evaluate);
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', evaluate, { once: true });
        }
        if (window.navigation?.addEventListener) {
          window.navigation.addEventListener('currententrychange', evaluate);
          window.navigation.addEventListener('navigatesuccess', evaluate);
        }
        abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
      });

      (async () => {
        let lastReportedBootDiag = '';
        const pushBootDiag = () => {
          const diag = getBootDiag();
          if (diag !== lastReportedBootDiag) {
            lastReportedBootDiag = diag;
            reportStage(job.jobId, 'waiting_webk_boot | ' + diag, 'Waiting for Telegram Web K boot...');
          }
        };
        pushBootDiag();

        // 1. Wait until Web K finishes bootstrap (auth screen vs chats)
        const readyCheck = await waitForCondition(() => {
          pushBootDiag();
          const blockState = getAuthOrBlockState();
          if (blockState) return blockState;
          const pageChats = document.getElementById('page-chats');
          if (pageChats && (!document.body.classList.contains('has-auth-pages') || document.querySelector('#page-chats .chat .input-message-input[data-peer-id]'))) {
            return { ready: true };
          }
          return null;
        });

        if (readyCheck.aborted) return;
        if (readyCheck.value?.passcode) {
          finish({ ok: false, error: 'Telegram Web K is locked with a local passcode. Unlock it in a tab once first.' });
          return;
        }
        if (readyCheck.value?.deactivated) {
          finish({ ok: false, error: `Telegram Web K background session deactivated (${readyCheck.value.detail || 'multi-tab/version conflict'}).` });
          return;
        }
        if (readyCheck.value?.authRequired) {
          finish({ ok: false, error: 'Telegram Web is not logged in inside background context. Open web.telegram.org/k once and ensure third-party cookies/storage are allowed.' });
          return;
        }

        // 2. Navigate to @TrueCalleRobot cleanly and wait for hash + composer confirmation
        let lastReportedChatDiag = '';
        const pushChatDiag = (prefix = 'opening_bot_chat') => {
          const diag = getChatDiag();
          const label = `${prefix} | ${diag}`;
          if (label !== lastReportedChatDiag) {
            lastReportedChatDiag = label;
            reportStage(job.jobId, label, prefix === 'opening_bot_chat' ? `Opening @${targetBot}...` : null);
          }
        };

        const isComposerReady = (el) => Boolean(
          el &&
          el.isConnected &&
          el.isContentEditable &&
          getComputedStyle(el).display !== 'none' &&
          !el.closest('.chat-input.is-hidden, .is-hidden, .hide')
        );
        const isControlReady = (el) => Boolean(
          el &&
          el.isConnected &&
          getComputedStyle(el).display !== 'none' &&
          !el.closest('.is-hidden, .hide')
        );
        const findStartButton = (chat) => {
          if (!chat) return null;
          const btns = chat.querySelectorAll('.chat-input-control-button, .chat-input-control button');
          for (const btn of btns) {
            if (isControlReady(btn) && /start/i.test(btn.textContent || '')) {
              return btn;
            }
          }
          return null;
        };

        const startHashLower = (window.location.hash || '').toLowerCase();
        const preChat = getActiveChatContainer();
        const preInput = preChat?.querySelector('.input-message-input[contenteditable="true"]');
        const prePeerId = preInput?.dataset?.peerId || '';
        const alreadyAtTargetChat = startHashLower === expectedHash && Boolean(
          preChat && !preChat.classList.contains('is-hidden') && (isComposerReady(preInput) || findStartButton(preChat))
        );

        let navTriggered = false;
        if (!alreadyAtTargetChat && startHashLower !== expectedHash && !startHashLower.includes('tgaddr=')) {
          navTriggered = true;
          window.location.hash = `#?tgaddr=${encodeURIComponent(`tg://resolve?domain=${targetBot}`)}`;
        }
        pushChatDiag('opening_bot_chat');

        const chatCheck = await waitForCondition(() => {
          const blockState = getAuthOrBlockState();
          if (blockState) return blockState;

          const curHashLower = (window.location.hash || '').toLowerCase();
          if (!navTriggered && !curHashLower) {
            navTriggered = true;
            window.location.hash = `#?tgaddr=${encodeURIComponent(`tg://resolve?domain=${targetBot}`)}`;
          }

          pushChatDiag('opening_bot_chat');

          const chat = getActiveChatContainer();
          const titleText = (chat?.querySelector?.('.topbar .peer-title, .chat-info .peer-title')?.textContent || '').trim().toLowerCase();
          const hashMatches = curHashLower === expectedHash;
          const titleMatchesBot = titleText.includes(targetBot.toLowerCase()) || titleText.includes('truecaller');
          if (!hashMatches && !titleMatchesBot) return null;
          if (!chat || chat === document.body || chat.classList.contains('is-hidden')) return null;

          const input = chat.querySelector('.input-message-input[contenteditable="true"], .input-message-input.ProseMirror');
          if (navTriggered && prePeerId && input?.dataset?.peerId === prePeerId && chat === preChat) {
            return null;
          }
          if (isComposerReady(input)) {
            return { chat, input };
          }
          const startBtn = findStartButton(chat);
          if (startBtn) {
            return { chat, startBtn };
          }
          return null;
        });

        if (chatCheck.aborted) return;
        if (chatCheck.value?.passcode) {
          finish({ ok: false, error: 'Telegram Web K is locked with a local passcode. Unlock it in a tab once first.' });
          return;
        }
        if (chatCheck.value?.deactivated) {
          finish({ ok: false, error: `Telegram Web K background session deactivated (${chatCheck.value.detail || 'multi-tab/version conflict'}).` });
          return;
        }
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
            const inp = c?.querySelector('.input-message-input[contenteditable="true"], .input-message-input.ProseMirror');
            return isComposerReady(inp) ? { chat: c, input: inp } : null;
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
        const baselineOutMids = new Set();
        let maxBaselineMid = 0;
        bubblesContainer.querySelectorAll('.bubble[data-mid]:not(.is-date)').forEach((b) => {
          const midStr = b.dataset.mid;
          if (midStr) {
            baselineMids.add(midStr);
            if (b.classList.contains('is-out')) {
              baselineOutMids.add(midStr);
            }
            const num = Number(midStr);
            if (Number.isFinite(num) && num > maxBaselineMid) {
              maxBaselineMid = num;
            }
          }
        });

        // 4. Insert formatted number into Tiptap/ProseMirror composer
        reportStage(job.jobId, 'inserting_number', `Entering ${job.formattedPhone}...`);

        setSelectionOnInput(inputBox);
        try {
          document.execCommand('selectAll', false, null);
          document.execCommand('insertText', false, job.formattedPhone);
        } catch {}

        if (readInputText(inputBox) !== job.formattedPhone) {
          setSelectionOnInput(inputBox);
          try {
            const dt = new DataTransfer();
            dt.setData('text/plain', job.formattedPhone);
            const pasteEvt = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt
            });
            inputBox.dispatchEvent(pasteEvt);
          } catch {}
        }

        if (readInputText(inputBox) !== job.formattedPhone) {
          const p = inputBox.querySelector('p');
          if (p) {
            p.textContent = job.formattedPhone;
          } else {
            inputBox.textContent = job.formattedPhone;
          }
          try {
            inputBox.dispatchEvent(new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              inputType: 'insertText',
              data: job.formattedPhone
            }));
          } catch {}
          try {
            inputBox.dispatchEvent(new InputEvent('input', {
              bubbles: true,
              inputType: 'insertText',
              data: job.formattedPhone
            }));
          } catch {}
        }

        await Promise.resolve();
        if (abortCtrl.signal.aborted) return;

        if (!activeChat.querySelector('button.btn-send.send')) {
          try {
            inputBox.dispatchEvent(new InputEvent('input', {
              bubbles: true,
              inputType: 'insertText',
              data: job.formattedPhone
            }));
          } catch {}
        }

        // Wait for ProseMirror state + ChatInput.updateSendBtn() to activate .btn-send.send
        let lastSendStage = '';
        const sendReady = await waitForCondition(() => {
          const btn = activeChat.querySelector('button.btn-send');
          const sStage = `waiting_send_ready | txtLen=${readInputText(inputBox).length} btn="${btn?.className || 'none'}"`;
          if (sStage !== lastSendStage) {
            lastSendStage = sStage;
            reportStage(job.jobId, sStage, `Preparing to send ${job.formattedPhone}...`);
          }
          return (btn && btn.classList.contains('send')) ? btn : null;
        });
        if (sendReady.aborted) return;

        reportStage(job.jobId, 'sending_message', `Sending ${job.formattedPhone} to @${targetBot}...`);
        const sendBtn = sendReady.value;
        sendBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        sendBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        sendBtn.click();

        await Promise.resolve();
        if (abortCtrl.signal.aborted) return;

        if (readInputText(inputBox).length > 0) {
          setSelectionOnInput(inputBox);
          inputBox.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            metaKey: false,
            bubbles: true,
            cancelable: true
          }));
        }

        // 5. Observe incoming bot bubble(s) & wait through interim "Searching..." edits
        const digitsOnly = job.formattedPhone.replace(/[^\d]/g, '');
        const matchDigits = digitsOnly.length > 10 ? digitsOnly.slice(-10) : digitsOnly;
        let sentOutBubble = null;
        let lastReplyStage = '';

        const replyCheck = await waitForCondition(() => {
          const liveContainer = activeChat.querySelector('.bubbles-inner') || activeChat.querySelector('.bubbles') || bubblesContainer;

          if (!sentOutBubble || !sentOutBubble.isConnected) {
            const outs = liveContainer.querySelectorAll('.bubble.is-out[data-mid]:not(.is-date)');
            for (let i = outs.length - 1; i >= 0; i--) {
              const ob = outs[i];
              const omid = ob.dataset.mid;
              if (!omid || baselineOutMids.has(omid)) continue;
              const oDigits = extractBubbleText(ob).replace(/[^\d]/g, '');
              if (!matchDigits || oDigits.includes(matchDigits)) {
                sentOutBubble = ob;
                break;
              }
            }
          }

          const bubbles = liveContainer.querySelectorAll('.bubble.is-in[data-mid]:not(.is-date):not(.service)');
          let latestCandidateText = '';
          let latestInterim = '';
          for (let i = bubbles.length - 1; i >= 0; i--) {
            const b = bubbles[i];
            const midStr = b.dataset.mid;
            if (!midStr || baselineMids.has(midStr)) continue;
            if (sentOutBubble && sentOutBubble.isConnected) {
              if (!(sentOutBubble.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
            } else {
              const numMid = Number(midStr);
              if (maxBaselineMid > 0 && Number.isFinite(numMid) && numMid <= maxBaselineMid) continue;
            }
            const txt = extractBubbleText(b);
            if (!txt) continue;
            if (!isInterimPlaceholder(txt)) {
              latestCandidateText = txt;
              break;
            } else if (!latestInterim) {
              latestInterim = txt;
            }
          }

          const rStage = `waiting_bot_reply | out=${sentOutBubble ? 1 : 0} inCnt=${bubbles.length} inpLen=${readInputText(inputBox).length}${latestInterim ? ' interim=1' : ''}`;
          if (rStage !== lastReplyStage) {
            lastReplyStage = rStage;
            reportStage(job.jobId, rStage, `Waiting for @${targetBot} reply...`);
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
