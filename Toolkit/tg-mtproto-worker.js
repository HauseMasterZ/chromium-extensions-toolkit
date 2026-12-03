// tg-mtproto-worker.js
// Offscreen ES module running direct Telegram MTProto lookups via @mtcute/web

import {
  TelegramClient,
  tl
} from './mtproto/mtcute-web.mjs';

const IDB_STORAGE_NAME = 'ctoolkit-tg';
const INTERIM_REPLY_PATTERN = /^(?:\s*(?:searching|looking up|fetching|loading|please wait|checking|wait)\b[\s.\u2026]*)+$/i;

const AUTH_INVALID_ERRORS = new Set([
  'AUTH_KEY_UNREGISTERED',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'USER_DEACTIVATED',
  'USER_DEACTIVATED_BAN',
  'AUTH_KEY_INVALID'
]);

let opQueue = Promise.resolve();
let opTicketSeq = 0;
let activeAbortController = null;
let activeAuthState = null;

function enqueueOp(fn) {
  const next = opQueue.catch(() => {}).then(fn);
  opQueue = next.catch(() => {});
  return next;
}

function sendRuntimeMessage(payload) {
  try {
    chrome.runtime.sendMessage(payload, () => {
      if (chrome.runtime.lastError) return;
    });
  } catch {}
}

function reportStage(jobId, stage, text) {
  if (!jobId) return;
  sendRuntimeMessage({
    action: 'tg_lookup_stage',
    jobId,
    stage,
    text
  });
}

function emitSetupEvent(setupId, event, extra = {}) {
  sendRuntimeMessage({
    action: 'tg_setup_event',
    setupId: setupId || 0,
    event,
    ...extra
  });
}

function isRpcError(err, codeText) {
  if (!err) return false;
  if (tl?.RpcError?.is && tl.RpcError.is(err, codeText)) return true;
  return err?.text === codeText;
}

function getRpcErrorText(err) {
  if (!err) return '';
  if (typeof err.text === 'string' && err.text) return err.text;
  const msg = String(err.message || err);
  const m = /RpcError\s*\(\d+\s+([A-Z0-9_]+)\)/.exec(msg);
  return m ? m[1] : '';
}

function isAuthInvalidError(err) {
  const code = getRpcErrorText(err);
  return Boolean(code && AUTH_INVALID_ERRORS.has(code));
}

function formatFriendlyError(err) {
  const code = getRpcErrorText(err);
  if (code === 'FLOOD_WAIT' && typeof err.seconds === 'number') {
    return `Telegram rate limit triggered. Retry after ${err.seconds}s.`;
  }
  if (isAuthInvalidError(err)) {
    return 'Telegram session expired or logged out. Open Setup MTProto to re-link your account.';
  }
  if (code === 'USERNAME_NOT_OCCUPIED' || code === 'USERNAME_INVALID') {
    return 'Target bot username could not be resolved on Telegram.';
  }
  if (code === 'YOU_BLOCKED_USER') {
    return 'You have blocked @TrueCalleRobot in Telegram. Unblock the bot and retry.';
  }
  if (code === 'API_ID_INVALID' || code === 'API_ID_PUBLISHED_FLOOD') {
    return `Telegram API credentials rejected (${code}). Check API ID and API Hash in Setup.`;
  }
  if (code === 'PHONE_NUMBER_INVALID') {
    return 'Phone number format is invalid. Use international format (e.g. +919876543210).';
  }
  if (code === 'PHONE_CODE_INVALID') {
    return 'Invalid verification code.';
  }
  if (code === 'PHONE_CODE_EXPIRED') {
    return 'Verification code expired. Request a new code.';
  }
  if (code === 'PASSWORD_HASH_INVALID') {
    return 'Invalid two-step verification password.';
  }
  return err?.message || String(err);
}

function isInterimPlaceholder(text) {
  const clean = String(text || '').replace(/[^\p{L}\p{N}\s.\u2026]/gu, '').trim();
  if (!clean) return true;
  return INTERIM_REPLY_PATTERN.test(clean);
}

function extractBotMessageText(msg) {
  if (!msg) return '';
  const text = String(msg.text || '').trim();
  if (text) return text;

  const rows = msg.markup?.buttons;
  if (Array.isArray(rows) && rows.length > 0) {
    const labels = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      for (const btn of row) {
        if (btn?.text) {
          labels.push(btn.url ? `${btn.text} (${btn.url})` : btn.text);
        }
      }
    }
    if (labels.length > 0) {
      return `[Bot prompt] ${labels.join(' | ')}`;
    }
  }

  return '';
}

function serializeUser(user) {
  if (!user) return null;
  return {
    id: user.id ?? user.userId ?? 0,
    displayName: user.displayName || [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Telegram Account',
    username: user.username || ''
  };
}

function createClient(apiId, apiHash) {
  return new TelegramClient({
    apiId: Number(apiId),
    apiHash: String(apiHash).trim(),
    storage: IDB_STORAGE_NAME
  });
}

function cancelActiveOperations(reason) {
  if (activeAuthState) {
    activeAuthState.cancel(reason || 'Cancelled');
  }
  if (activeAbortController) {
    activeAbortController.abort(new Error(reason || 'Aborted'));
    activeAbortController = null;
  }
}

async function deleteSessionDatabase() {
  await new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(IDB_STORAGE_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function runMtprotoLookup({ jobId, apiId, apiHash, formattedPhone, targetBot }) {
  if (!apiId || !apiHash) {
    return {
      ok: false,
      needsSetup: true,
      error: 'Telegram MTProto API credentials are not configured.'
    };
  }

  const botUsername = String(targetBot || 'TrueCalleRobot').replace(/^@+/, '');
  const botUsernameLower = botUsername.toLowerCase();
  const abortCtrl = new AbortController();
  activeAbortController = abortCtrl;

  const tg = createClient(apiId, apiHash);
  let replySettled = false;
  let resolveReply = null;
  let rejectReply = null;
  let removeListeners = () => {};

  const settleSuccess = (text) => {
    if (replySettled) return;
    replySettled = true;
    removeListeners();
    resolveReply?.(text);
  };

  const settleFailure = (err) => {
    if (replySettled) return;
    replySettled = true;
    removeListeners();
    rejectReply?.(err);
  };

  const abortHandler = () => {
    settleFailure(abortCtrl.signal.reason || new Error('Lookup aborted.'));
  };
  abortCtrl.signal.addEventListener('abort', abortHandler, { once: true });

  try {
    reportStage(jobId, 'mtproto_prepare', 'Loading saved MTProto session...');
    await tg.prepare();
    if (abortCtrl.signal.aborted) {
      return { ok: false, aborted: true, error: 'Lookup cancelled.' };
    }

    const cachedSelf = tg._client?.storage?.self?.getCached?.();
    if (!cachedSelf?.userId) {
      return {
        ok: false,
        needsSetup: true,
        sessionInvalidated: true,
        error: 'Telegram account is not signed in. Click Setup MTProto to link your account.'
      };
    }

    reportStage(jobId, 'mtproto_connecting', 'Connecting via Telegram MTProto...');
    await tg.connect();
    if (abortCtrl.signal.aborted) {
      return { ok: false, aborted: true, error: 'Lookup cancelled.' };
    }

    const botInputPeer = await tg.resolvePeer(botUsername);
    if (abortCtrl.signal.aborted) {
      return { ok: false, aborted: true, error: 'Lookup cancelled.' };
    }

    let targetPeerId = null;
    if (botInputPeer && (botInputPeer._ === 'inputPeerUser' || botInputPeer._ === 'inputPeerUserFromMessage')) {
      targetPeerId = botInputPeer.userId;
    }

    reportStage(jobId, 'mtproto_updates', 'Subscribing to bot reply...');
    await tg.startUpdatesLoop();
    if (abortCtrl.signal.aborted) {
      return { ok: false, aborted: true, error: 'Lookup cancelled.' };
    }

    let sentMessageId = 0;
    const interimMessageIds = new Set();

    const handleMessage = (msg, isEdit) => {
      if (replySettled || !msg || msg.isOutgoing) return;
      const chat = msg.chat;
      if (!chat) return;

      const chatUsername = String(chat.username || '').toLowerCase();
      const isTargetChat = (targetPeerId !== null && chat.id === targetPeerId) || chatUsername === botUsernameLower;
      if (!isTargetChat) return;

      if (sentMessageId && msg.id && msg.id <= sentMessageId) return;
      if (isEdit && sentMessageId && msg.id <= sentMessageId && !interimMessageIds.has(msg.id)) return;

      const bodyText = extractBotMessageText(msg);
      if (!bodyText) {
        if (msg.media) {
          settleSuccess('Bot replied with media content (open Telegram to view).');
        }
        return;
      }

      if (isInterimPlaceholder(bodyText)) {
        if (msg.id) interimMessageIds.add(msg.id);
        reportStage(jobId, 'waiting_bot_reply', `Waiting for @${botUsername} result...`);
        return;
      }

      settleSuccess(bodyText);
    };

    const onNewMessage = (msg) => handleMessage(msg, false);
    const onEditMessage = (msg) => handleMessage(msg, true);
    const onClientError = (err) => {
      if (isAuthInvalidError(err)) {
        settleFailure(err);
      }
    };

    tg.onNewMessage.add(onNewMessage);
    tg.onEditMessage.add(onEditMessage);
    tg.onError?.add?.(onClientError);

    removeListeners = () => {
      try { tg.onNewMessage.remove(onNewMessage); } catch {}
      try { tg.onEditMessage.remove(onEditMessage); } catch {}
      try { tg.onError?.remove?.(onClientError); } catch {}
    };

    const replyPromise = new Promise((resolve, reject) => {
      resolveReply = resolve;
      rejectReply = reject;
    });

    reportStage(jobId, 'mtproto_sending', `Sending ${formattedPhone} to @${botUsername}...`);
    const sentMsg = await tg.sendText(botInputPeer, formattedPhone);
    sentMessageId = sentMsg?.id || 0;
    reportStage(jobId, 'waiting_bot_reply', `Waiting for @${botUsername} reply...`);

    const replyText = await replyPromise;
    return {
      ok: true,
      text: replyText,
      source: 'mtproto'
    };
  } catch (err) {
    if (abortCtrl.signal.aborted) {
      return { ok: false, aborted: true, error: 'Lookup cancelled.' };
    }
    const invalidated = isAuthInvalidError(err);
    return {
      ok: false,
      needsSetup: invalidated,
      sessionInvalidated: invalidated,
      error: formatFriendlyError(err)
    };
  } finally {
    abortCtrl.signal.removeEventListener('abort', abortHandler);
    removeListeners();
    if (activeAbortController === abortCtrl) {
      activeAbortController = null;
    }
    try {
      await tg.destroy();
    } catch {}
  }
}

async function checkSessionStatus({ apiId, apiHash }) {
  if (!apiId || !apiHash) {
    return { ok: true, configured: false, authorized: false, user: null };
  }
  const tg = createClient(apiId, apiHash);
  try {
    await tg.prepare();
    const cachedSelf = tg._client?.storage?.self?.getCached?.();
    if (!cachedSelf?.userId) {
      return { ok: true, configured: true, authorized: false, user: null };
    }
    return {
      ok: true,
      configured: true,
      authorized: true,
      user: {
        id: cachedSelf.userId,
        displayName: cachedSelf.displayName || 'Linked Account',
        username: cachedSelf.username || ''
      }
    };
  } catch (err) {
    return { ok: false, configured: true, authorized: false, error: formatFriendlyError(err) };
  } finally {
    try { await tg.destroy(); } catch {}
  }
}

async function logoutSession({ apiId, apiHash }) {
  try {
    if (apiId && apiHash) {
      const tg = createClient(apiId, apiHash);
      try {
        await tg.prepare();
        const cachedSelf = tg._client?.storage?.self?.getCached?.();
        if (cachedSelf?.userId) {
          await tg.connect();
          await tg.logOut().catch(() => {});
        }
      } finally {
        try { await tg.destroy(); } catch {}
      }
    }
    await deleteSessionDatabase();
    emitSetupEvent(0, 'logged_out', { user: null });
    return { ok: true };
  } catch (err) {
    await deleteSessionDatabase();
    emitSetupEvent(0, 'logged_out', { user: null });
    return { ok: false, error: formatFriendlyError(err) };
  }
}

function startQrLoginFlow({ setupId, apiId, apiHash }) {
  const abortCtrl = new AbortController();
  let pendingPasswordResolve = null;
  let pendingPasswordReject = null;
  let cancelled = false;

  const authController = {
    mode: 'qr',
    setupId,
    submitPassword: (password) => {
      if (pendingPasswordResolve) {
        const res = pendingPasswordResolve;
        pendingPasswordResolve = null;
        pendingPasswordReject = null;
        res(password);
        return { ok: true };
      }
      return { ok: false, error: 'Not waiting for 2FA password.' };
    },
    cancel: (reason) => {
      cancelled = true;
      if (pendingPasswordReject) {
        const rej = pendingPasswordReject;
        pendingPasswordResolve = null;
        pendingPasswordReject = null;
        rej(new Error(reason || 'QR login cancelled.'));
      }
      abortCtrl.abort(new Error(reason || 'QR login cancelled.'));
    }
  };

  activeAuthState = authController;

  enqueueOp(async () => {
    const tg = createClient(apiId, apiHash);
    try {
      emitSetupEvent(setupId, 'auth_connecting', { message: 'Connecting to Telegram MTProto...' });
      await tg.connect();

      const self = await tg.signInQr({
        onUrlUpdated: (url, expires) => {
          emitSetupEvent(setupId, 'qr_url', {
            url,
            expiresAt: expires instanceof Date ? expires.getTime() : 0
          });
        },
        onQrScanned: () => {
          emitSetupEvent(setupId, 'qr_scanned', { message: 'QR scanned, completing sign-in...' });
        },
        password: () => new Promise((resolve, reject) => {
          if (cancelled || abortCtrl.signal.aborted) {
            reject(new Error('QR login cancelled.'));
            return;
          }
          pendingPasswordResolve = resolve;
          pendingPasswordReject = reject;
          emitSetupEvent(setupId, 'password_required', { message: 'Enter your Telegram 2FA password.' });
        }),
        invalidPasswordCallback: () => {
          emitSetupEvent(setupId, 'invalid_password', { message: 'Invalid 2FA password. Try again.' });
        },
        abortSignal: abortCtrl.signal
      });

      const user = serializeUser(self);
      emitSetupEvent(setupId, 'auth_success', { user });
    } catch (err) {
      if (cancelled || abortCtrl.signal.aborted) {
        emitSetupEvent(setupId, 'auth_cancelled', { message: 'QR login cancelled.' });
      } else {
        emitSetupEvent(setupId, 'auth_error', { error: formatFriendlyError(err) });
      }
    } finally {
      if (activeAuthState === authController) {
        activeAuthState = null;
      }
      try { await tg.destroy(); } catch {}
    }
  });
}

function startPhoneCodeFlow({ setupId, apiId, apiHash, phone }) {
  const abortCtrl = new AbortController();
  let tg = null;
  let phoneCodeHash = '';
  let normalizedPhone = String(phone || '').trim();
  let stage = 'sending';
  let waitCloseResolve = null;

  const finishAuthSession = () => {
    if (waitCloseResolve) {
      const fn = waitCloseResolve;
      waitCloseResolve = null;
      fn();
    }
  };

  const authController = {
    mode: 'phone',
    setupId,
    verifyCode: async (code) => {
      if (!tg || stage !== 'code') {
        return { ok: false, error: 'No pending verification code request.' };
      }
      try {
        const self = await tg.signIn({
          phone: normalizedPhone,
          phoneCodeHash,
          phoneCode: String(code || '').trim(),
          abortSignal: abortCtrl.signal
        });
        const user = serializeUser(self);
        emitSetupEvent(setupId, 'auth_success', { user });
        finishAuthSession();
        return { ok: true, user };
      } catch (err) {
        if (isRpcError(err, 'SESSION_PASSWORD_NEEDED')) {
          stage = 'password';
          emitSetupEvent(setupId, 'password_required', { message: 'Enter your Telegram 2FA password.' });
          return { ok: true, passwordRequired: true };
        }
        const msg = formatFriendlyError(err);
        const codeErr = getRpcErrorText(err);
        if (codeErr === 'PHONE_CODE_INVALID' || codeErr === 'PHONE_CODE_EMPTY') {
          emitSetupEvent(setupId, 'code_invalid', { error: msg });
        } else {
          emitSetupEvent(setupId, 'auth_error', { error: msg });
          finishAuthSession();
        }
        return { ok: false, error: msg };
      }
    },
    submitPassword: async (password) => {
      if (!tg || stage !== 'password') {
        return { ok: false, error: 'Not waiting for 2FA password.' };
      }
      try {
        const self = await tg.checkPassword({
          password: String(password || ''),
          abortSignal: abortCtrl.signal
        });
        const user = serializeUser(self);
        emitSetupEvent(setupId, 'auth_success', { user });
        finishAuthSession();
        return { ok: true, user };
      } catch (err) {
        const msg = formatFriendlyError(err);
        if (isRpcError(err, 'PASSWORD_HASH_INVALID')) {
          emitSetupEvent(setupId, 'invalid_password', { message: msg });
        } else {
          emitSetupEvent(setupId, 'auth_error', { error: msg });
          finishAuthSession();
        }
        return { ok: false, error: msg };
      }
    },
    cancel: () => {
      abortCtrl.abort(new Error('Phone login cancelled.'));
      emitSetupEvent(setupId, 'auth_cancelled', { message: 'Login cancelled.' });
      finishAuthSession();
    }
  };

  activeAuthState = authController;

  enqueueOp(async () => {
    tg = createClient(apiId, apiHash);
    const keepOpenPromise = new Promise((resolve) => {
      waitCloseResolve = resolve;
    });

    try {
      emitSetupEvent(setupId, 'auth_connecting', { message: 'Connecting to Telegram MTProto...' });
      await tg.connect();
      const res = await tg.sendCode({
        phone: normalizedPhone,
        abortSignal: abortCtrl.signal
      });

      if (res && typeof res.phoneCodeHash === 'string') {
        phoneCodeHash = res.phoneCodeHash;
        stage = 'code';
        emitSetupEvent(setupId, 'code_sent', {
          type: res.type || 'app',
          message: `Verification code sent (${res.type || 'app'}).`
        });
        await keepOpenPromise;
      } else {
        const user = serializeUser(res);
        emitSetupEvent(setupId, 'auth_success', { user });
      }
    } catch (err) {
      if (isRpcError(err, 'SESSION_PASSWORD_NEEDED')) {
        stage = 'password';
        emitSetupEvent(setupId, 'password_required', { message: 'Enter your Telegram 2FA password.' });
        await keepOpenPromise;
      } else if (!abortCtrl.signal.aborted) {
        emitSetupEvent(setupId, 'auth_error', { error: formatFriendlyError(err) });
      }
    } finally {
      if (activeAuthState === authController) {
        activeAuthState = null;
      }
      try { await tg.destroy(); } catch {}
    }
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen' || !String(msg.action || '').startsWith('TG_MTPROTO_')) {
    return false;
  }

  switch (msg.action) {
    case 'TG_MTPROTO_LOOKUP': {
      const ticket = ++opTicketSeq;
      cancelActiveOperations('Superseded by a newer lookup.');
      enqueueOp(() => {
        if (ticket !== opTicketSeq) {
          return { ok: false, aborted: true, error: 'Superseded by a newer lookup.' };
        }
        return runMtprotoLookup(msg);
      })
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: formatFriendlyError(err) }));
      return true;
    }

    case 'TG_MTPROTO_ABORT':
      ++opTicketSeq;
      cancelActiveOperations('Lookup cancelled.');
      sendResponse({ ok: true });
      return false;

    case 'TG_MTPROTO_STATUS':
      enqueueOp(() => checkSessionStatus(msg))
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: formatFriendlyError(err) }));
      return true;

    case 'TG_MTPROTO_LOGOUT':
      ++opTicketSeq;
      cancelActiveOperations('Logging out.');
      enqueueOp(() => logoutSession(msg))
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: formatFriendlyError(err) }));
      return true;

    case 'TG_MTPROTO_AUTH_START_QR':
      ++opTicketSeq;
      cancelActiveOperations('Restarting QR login.');
      startQrLoginFlow(msg);
      sendResponse({ ok: true });
      return false;

    case 'TG_MTPROTO_AUTH_SEND_CODE':
      ++opTicketSeq;
      cancelActiveOperations('Restarting phone login.');
      startPhoneCodeFlow(msg);
      sendResponse({ ok: true });
      return false;

    case 'TG_MTPROTO_AUTH_VERIFY_CODE':
      if (!activeAuthState || activeAuthState.mode !== 'phone') {
        sendResponse({ ok: false, error: 'No pending phone verification session.' });
        return false;
      }
      activeAuthState.verifyCode(msg.code)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: formatFriendlyError(err) }));
      return true;

    case 'TG_MTPROTO_AUTH_PASSWORD':
      if (!activeAuthState) {
        sendResponse({ ok: false, error: 'No active login waiting for 2FA password.' });
        return false;
      }
      Promise.resolve(activeAuthState.submitPassword(msg.password))
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: formatFriendlyError(err) }));
      return true;

    case 'TG_MTPROTO_AUTH_CANCEL':
      cancelActiveOperations('Cancelled by user.');
      sendResponse({ ok: true });
      return false;

    default:
      return false;
  }
});
