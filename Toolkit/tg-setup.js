// tg-setup.js
// Setup controller for Telegram MTProto credentials and session linking

(() => {
  const apiIdInput = document.getElementById('apiIdInput');
  const apiHashInput = document.getElementById('apiHashInput');
  const toggleHashBtn = document.getElementById('toggleHashBtn');
  const saveCredsBtn = document.getElementById('saveCredsBtn');
  const credsStatus = document.getElementById('credsStatus');
  const globalBadge = document.getElementById('globalBadge');

  const linkedBox = document.getElementById('linkedBox');
  const linkedName = document.getElementById('linkedName');
  const linkedSub = document.getElementById('linkedSub');
  const logoutBtn = document.getElementById('logoutBtn');
  const authFlowBox = document.getElementById('authFlowBox');

  const tabQrBtn = document.getElementById('tabQrBtn');
  const tabPhoneBtn = document.getElementById('tabPhoneBtn');
  const qrModePanel = document.getElementById('qrModePanel');
  const phoneModePanel = document.getElementById('phoneModePanel');

  const qrPlaceholder = document.getElementById('qrPlaceholder');
  const qrImg = document.getElementById('qrImg');
  const startQrBtn = document.getElementById('startQrBtn');
  const cancelQrBtn = document.getElementById('cancelQrBtn');

  const phoneInput = document.getElementById('phoneInput');
  const sendCodeBtn = document.getElementById('sendCodeBtn');
  const codeField = document.getElementById('codeField');
  const codeInput = document.getElementById('codeInput');
  const verifyCodeBtn = document.getElementById('verifyCodeBtn');

  const passwordField = document.getElementById('passwordField');
  const passwordInput = document.getElementById('passwordInput');
  const submitPasswordBtn = document.getElementById('submitPasswordBtn');
  const cancel2faBtn = document.getElementById('cancel2faBtn');

  const authStatus = document.getElementById('authStatus');
  const testPhoneInput = document.getElementById('testPhoneInput');
  const testLookupBtn = document.getElementById('testLookupBtn');

  let authInProgress = false;
  let setupSeq = 0;
  let activeSetupId = 0;

  function setStatus(el, text, tone = '') {
    if (!el) return;
    el.textContent = text || '';
    el.className = `status-line${tone ? ' ' + tone : ''}`;
  }

  function setBadge(text, tone = 'warn') {
    if (!globalBadge) return;
    globalBadge.textContent = text;
    globalBadge.className = `badge ${tone}`;
  }

  function renderQr(url) {
    if (!url || typeof qrcode !== 'function') return;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      qrImg.src = qr.createDataURL(6, 4);
      qrImg.classList.remove('hidden');
      qrPlaceholder.classList.add('hidden');
    } catch {
      qrPlaceholder.textContent = url;
      qrPlaceholder.classList.remove('hidden');
      qrImg.classList.add('hidden');
    }
  }

  function resetQrVisual() {
    qrImg.src = '';
    qrImg.classList.add('hidden');
    qrPlaceholder.textContent = 'Click Generate QR Code';
    qrPlaceholder.classList.remove('hidden');
  }

  function resetAuthUi() {
    authInProgress = false;
    activeSetupId = 0;
    startQrBtn.disabled = false;
    cancelQrBtn.classList.add('hidden');
    sendCodeBtn.disabled = false;
    verifyCodeBtn.disabled = false;
    submitPasswordBtn.disabled = false;
    codeField.classList.add('hidden');
    passwordField.classList.add('hidden');
    codeInput.value = '';
    passwordInput.value = '';
  }

  function updateAccountUi(user, hasCreds) {
    if (user && (user.id || user.displayName)) {
      linkedBox.classList.remove('hidden');
      authFlowBox.classList.add('hidden');
      linkedName.textContent = user.displayName || 'Linked Telegram Account';
      const parts = [];
      if (user.username) parts.push('@' + user.username);
      if (user.id) parts.push('ID: ' + user.id);
      linkedSub.textContent = parts.join(' | ');
      testLookupBtn.disabled = false;
      setBadge('MTProto Connected', 'ok');
      return;
    }

    linkedBox.classList.add('hidden');
    authFlowBox.classList.remove('hidden');
    testLookupBtn.disabled = true;
    if (hasCreds) {
      setBadge('Account Not Linked', 'warn');
    } else {
      setBadge('Credentials Required', 'err');
    }
  }

  function validateCredentials(rawId, rawHash) {
    const apiId = Number(String(rawId || '').trim());
    const apiHash = String(rawHash || '').trim();
    if (!Number.isInteger(apiId) || apiId <= 0) {
      return { ok: false, error: 'Enter a valid numeric API ID.' };
    }
    if (!/^[a-f0-9]{16,64}$/i.test(apiHash)) {
      return { ok: false, error: 'Enter a valid hexadecimal API Hash from my.telegram.org.' };
    }
    return { ok: true, apiId, apiHash };
  }

  async function saveCredentials() {
    const parsed = validateCredentials(apiIdInput.value, apiHashInput.value);
    if (!parsed.ok) {
      setStatus(credsStatus, parsed.error, 'err');
      return null;
    }
    await chrome.storage.local.set({
      tgMtprotoApiId: parsed.apiId,
      tgMtprotoApiHash: parsed.apiHash
    });
    setStatus(credsStatus, 'API credentials saved locally.', 'ok');
    return parsed;
  }

  async function refreshStatus() {
    const stored = await chrome.storage.local.get({
      tgMtprotoApiId: '',
      tgMtprotoApiHash: '',
      tgMtprotoAccount: null
    });

    if (stored.tgMtprotoApiId) apiIdInput.value = String(stored.tgMtprotoApiId);
    if (stored.tgMtprotoApiHash) apiHashInput.value = String(stored.tgMtprotoApiHash);

    const parsed = validateCredentials(stored.tgMtprotoApiId, stored.tgMtprotoApiHash);
    if (!parsed.ok) {
      updateAccountUi(null, false);
      return;
    }

    updateAccountUi(stored.tgMtprotoAccount, true);

    chrome.runtime.sendMessage({ action: 'tg_setup_status' }, (resp) => {
      if (chrome.runtime.lastError || !resp) return;
      if (resp.authorized && resp.user) {
        chrome.storage.local.set({ tgMtprotoAccount: resp.user }).catch(() => {});
        updateAccountUi(resp.user, true);
      } else if (resp.ok && !resp.authorized) {
        chrome.storage.local.remove('tgMtprotoAccount').catch(() => {});
        updateAccountUi(null, true);
      }
    });
  }

  function switchAuthMode(mode) {
    if (authInProgress) {
      chrome.runtime.sendMessage({ action: 'tg_setup_cancel' }, () => {
        if (chrome.runtime.lastError) return;
      });
      resetAuthUi();
      resetQrVisual();
      setStatus(authStatus, '');
    }
    const isQr = mode === 'qr';
    tabQrBtn.classList.toggle('active', isQr);
    tabPhoneBtn.classList.toggle('active', !isQr);
    qrModePanel.classList.toggle('hidden', !isQr);
    phoneModePanel.classList.toggle('hidden', isQr);
  }

  toggleHashBtn.addEventListener('click', () => {
    const isHidden = apiHashInput.type === 'password';
    apiHashInput.type = isHidden ? 'text' : 'password';
    toggleHashBtn.textContent = isHidden ? 'Hide' : 'Show';
  });

  saveCredsBtn.addEventListener('click', async () => {
    const parsed = await saveCredentials();
    if (parsed) {
      await refreshStatus();
    }
  });

  tabQrBtn.addEventListener('click', () => switchAuthMode('qr'));
  tabPhoneBtn.addEventListener('click', () => switchAuthMode('phone'));

  startQrBtn.addEventListener('click', async () => {
    const creds = await saveCredentials();
    if (!creds) return;

    authInProgress = true;
    activeSetupId = ++setupSeq;
    startQrBtn.disabled = true;
    cancelQrBtn.classList.remove('hidden');
    passwordField.classList.add('hidden');
    resetQrVisual();
    qrPlaceholder.textContent = 'Connecting...';
    setStatus(authStatus, 'Connecting to Telegram MTProto...');

    chrome.runtime.sendMessage({
      action: 'tg_setup_start_qr',
      setupId: activeSetupId
    }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        resetAuthUi();
        resetQrVisual();
        setStatus(authStatus, chrome.runtime.lastError?.message || resp?.error || 'Failed to start QR login.', 'err');
      }
    });
  });

  function cancelActiveAuth() {
    chrome.runtime.sendMessage({ action: 'tg_setup_cancel' }, () => {
      if (chrome.runtime.lastError) return;
    });
    resetAuthUi();
    resetQrVisual();
    setStatus(authStatus, 'Login cancelled.');
  }

  cancelQrBtn.addEventListener('click', cancelActiveAuth);
  cancel2faBtn.addEventListener('click', cancelActiveAuth);

  sendCodeBtn.addEventListener('click', async () => {
    const creds = await saveCredentials();
    if (!creds) return;

    const phone = String(phoneInput.value || '').trim();
    if (!phone) {
      setStatus(authStatus, 'Enter your phone number in international format (e.g. +919879879878).', 'err');
      return;
    }

    authInProgress = true;
    activeSetupId = ++setupSeq;
    sendCodeBtn.disabled = true;
    codeField.classList.add('hidden');
    passwordField.classList.add('hidden');
    setStatus(authStatus, 'Sending verification code...');

    chrome.runtime.sendMessage({
      action: 'tg_setup_send_code',
      setupId: activeSetupId,
      phone
    }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        resetAuthUi();
        setStatus(authStatus, chrome.runtime.lastError?.message || resp?.error || 'Failed to send code.', 'err');
      }
    });
  });

  verifyCodeBtn.addEventListener('click', () => {
    const code = String(codeInput.value || '').trim();
    if (!code) {
      setStatus(authStatus, 'Enter the verification code sent to Telegram.', 'err');
      return;
    }
    verifyCodeBtn.disabled = true;
    setStatus(authStatus, 'Verifying code...');
    chrome.runtime.sendMessage({
      action: 'tg_setup_verify_code',
      code
    }, (resp) => {
      verifyCodeBtn.disabled = false;
      if (chrome.runtime.lastError) {
        setStatus(authStatus, chrome.runtime.lastError.message, 'err');
        return;
      }
      if (resp && !resp.ok) {
        setStatus(authStatus, resp.error || 'Code verification failed.', 'err');
      }
    });
  });

  submitPasswordBtn.addEventListener('click', () => {
    const password = passwordInput.value;
    if (!password) {
      setStatus(authStatus, 'Enter your 2FA password.', 'err');
      return;
    }
    submitPasswordBtn.disabled = true;
    setStatus(authStatus, 'Checking 2FA password...');
    chrome.runtime.sendMessage({
      action: 'tg_setup_submit_password',
      password
    }, (resp) => {
      submitPasswordBtn.disabled = false;
      if (chrome.runtime.lastError) {
        setStatus(authStatus, chrome.runtime.lastError.message, 'err');
        return;
      }
      if (resp && !resp.ok) {
        setStatus(authStatus, resp.error || '2FA verification failed.', 'err');
      }
    });
  });

  logoutBtn.addEventListener('click', () => {
    logoutBtn.disabled = true;
    setStatus(authStatus, 'Logging out...');
    chrome.runtime.sendMessage({ action: 'tg_setup_logout' }, async () => {
      logoutBtn.disabled = false;
      await chrome.storage.local.remove('tgMtprotoAccount').catch(() => {});
      resetAuthUi();
      resetQrVisual();
      setStatus(authStatus, 'Session cleared.', 'ok');
      await refreshStatus();
    });
  });

  testLookupBtn.addEventListener('click', () => {
    const rawQuery = String(testPhoneInput.value || '').trim();
    if (!rawQuery) return;
    chrome.runtime.sendMessage({
      action: 'truecaller_tg_lookup',
      rawQuery
    }, () => {
      if (chrome.runtime.lastError) return;
    });
  });

  testPhoneInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !testLookupBtn.disabled) {
      e.preventDefault();
      testLookupBtn.click();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.action !== 'tg_setup_event') return;
    if (msg.setupId && activeSetupId && Number(msg.setupId) !== activeSetupId) return;

    switch (msg.event) {
      case 'auth_connecting':
        setStatus(authStatus, msg.message || 'Connecting...');
        break;
      case 'qr_url':
        renderQr(msg.url);
        if (msg.expiresAt) {
          const expStr = new Date(msg.expiresAt).toLocaleTimeString();
          setStatus(authStatus, `Scan QR code in Telegram mobile app (refreshes after ${expStr}).`);
        } else {
          setStatus(authStatus, 'Scan QR code in Telegram mobile app.');
        }
        break;
      case 'qr_scanned':
        setStatus(authStatus, msg.message || 'QR scanned, finishing login...');
        break;
      case 'code_sent':
        sendCodeBtn.disabled = false;
        codeField.classList.remove('hidden');
        codeInput.focus();
        setStatus(authStatus, msg.message || 'Code sent.');
        break;
      case 'code_invalid':
        verifyCodeBtn.disabled = false;
        codeInput.select();
        setStatus(authStatus, msg.error || 'Invalid code. Try again.', 'err');
        break;
      case 'password_required':
        passwordField.classList.remove('hidden');
        submitPasswordBtn.disabled = false;
        passwordInput.focus();
        setStatus(authStatus, msg.message || 'Two-step verification password required.');
        break;
      case 'invalid_password':
        submitPasswordBtn.disabled = false;
        passwordInput.value = '';
        passwordInput.focus();
        setStatus(authStatus, msg.error || msg.message || 'Invalid 2FA password. Try again.', 'err');
        break;
      case 'auth_success':
        resetAuthUi();
        resetQrVisual();
        setStatus(authStatus, 'Telegram account linked successfully.', 'ok');
        refreshStatus();
        break;
      case 'auth_cancelled':
        resetAuthUi();
        resetQrVisual();
        setStatus(authStatus, msg.message || 'Login cancelled.');
        break;
      case 'auth_error':
        resetAuthUi();
        resetQrVisual();
        setStatus(authStatus, msg.error || 'Authentication failed.', 'err');
        break;
      case 'logged_out':
        resetAuthUi();
        resetQrVisual();
        refreshStatus();
        break;
    }
  });

  window.addEventListener('beforeunload', () => {
    if (authInProgress) {
      chrome.runtime.sendMessage({ action: 'tg_setup_cancel' }, () => {
        if (chrome.runtime.lastError) return;
      });
    }
  });

  refreshStatus();
})();
