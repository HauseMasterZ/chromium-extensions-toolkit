(() => {
if (window.__toolkitGlobalAutoCopyInjected) return;
window.__toolkitGlobalAutoCopyInjected = true;

let isEnabled = true;
try {
    if (chrome.storage?.local) {
        chrome.storage.local.get({ featureAutoCopy: true }, (res) => { if (res) isEnabled = res.featureAutoCopy; });
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.featureAutoCopy) isEnabled = changes.featureAutoCopy.newValue;
        });
    }
} catch {}

let overlayHost = null;
let shadowRoot = null;
let cachedContainer = null;
let cachedPreview = null;
let hideTimer = null;
let currentRawText = '';
let isEditing = false;

function getSelectionRect() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return rect;
}

function resolvePasteUrl(input) {
    if (!input) return null;
    const str = input.trim();
    if (!str) return null;

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(str)) {
        return str;
    }
    if (/^localhost(:\d+)?(\/.*)?$/i.test(str)) {
        return `http://${str}`;
    }
    if (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(str)) {
        return `http://${str}`;
    }
    if (!/\s/.test(str) && /^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(:\d+)?(\/.*)?$/i.test(str)) {
        return `https://${str}`;
    }
    return `https://www.google.com/search?q=${encodeURIComponent(str)}`;
}

function showAndroidClipboardOverlay(text, mouseX, mouseY) {
    currentRawText = text;
    isEditing = false;

    if (!overlayHost) {
        overlayHost = document.createElement('div');
        overlayHost.id = 'toolkit-clipboard-host';
        shadowRoot = overlayHost.attachShadow({ mode: 'closed' });
        
        const style = document.createElement('style');
        style.textContent = `
            :host {
                all: initial;
            }
            .chip-container {
                position: fixed;
                z-index: 2147483647;
                display: flex;
                align-items: center;
                gap: 8px;
                background: #2b2930;
                padding: 6px 8px 6px 6px;
                border-radius: 16px;
                box-shadow: 0 4px 24px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                pointer-events: auto;
                cursor: pointer;
                opacity: 0;
                transform: scale(0.9) translateY(6px);
                transition: opacity 0.2s cubic-bezier(0.1, 0.9, 0.2, 1), transform 0.2s cubic-bezier(0.1, 0.9, 0.2, 1), max-width 0.2s ease, background-color 0.2s ease;
                max-width: 280px;
                box-sizing: border-box;
                user-select: none;
                outline: none;
            }
            .chip-container:focus,
            .chip-container:focus-visible {
                outline: none;
            }
            .chip-container:hover {
                background: #36343b;
            }
            .chip-container.visible {
                opacity: 1;
                transform: scale(1) translateY(0);
            }
            .chip-container.editing {
                cursor: default;
                max-width: 360px;
                background: #2b2930;
                box-shadow: 0 8px 32px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(10, 132, 255, 0.35);
            }
            .preview-card {
                background: #1d1b20;
                color: #e6e1e5;
                font-size: 11.5px;
                line-height: 1.35;
                padding: 6px 10px;
                border-radius: 11px;
                max-width: 180px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                border: 1px solid rgba(255, 255, 255, 0.06);
                box-sizing: border-box;
                transition: all 0.2s ease;
            }
            .preview-card.editing {
                max-width: 280px;
                max-height: 140px;
                white-space: pre-wrap;
                word-break: break-word;
                overflow-y: auto;
                cursor: text;
                outline: none;
                user-select: text;
                border-color: rgba(10, 132, 255, 0.4);
                background: #151318;
            }
            .icon-badge {
                width: 26px;
                height: 26px;
                border-radius: 9px;
                background: #4a4458;
                color: #e8def8;
                display: flex;
                align-items: center;
                justify-content: center;
                flex-shrink: 0;
                cursor: pointer;
                transition: background-color 0.2s, color 0.2s, transform 0.15s;
            }
            .icon-badge:hover {
                background: #0a84ff;
                color: #ffffff;
                transform: scale(1.1);
            }
            .icon-badge svg {
                width: 14px;
                height: 14px;
            }
            .chip-container.editing .icon-badge {
                background: #0a84ff;
                color: #ffffff;
                cursor: pointer;
            }
            .chip-container.editing .icon-badge:hover {
                transform: scale(1.08);
            }
        `;
        shadowRoot.appendChild(style);

        const container = document.createElement('div');
        container.className = 'chip-container';
        container.title = 'Click to edit clipboard';
        container.innerHTML = `
            <div class="preview-card" spellcheck="false"></div>
            <div class="icon-badge" title="Paste & Go in new tab">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                    <polyline points="15 3 21 3 21 9"></polyline>
                    <line x1="10" y1="14" x2="21" y2="3"></line>
                </svg>
            </div>
        `;
        shadowRoot.appendChild(container);
        document.documentElement.appendChild(overlayHost);

        cachedContainer = container;
        cachedPreview = container.querySelector('.preview-card');
        const preview = cachedPreview;
        const iconBadge = container.querySelector('.icon-badge');

        const enterEditMode = () => {
            if (isEditing) return;
            isEditing = true;
            clearTimeout(hideTimer);
            container.classList.add('editing');
            preview.classList.add('editing');
            preview.setAttribute('contenteditable', 'true');
            preview.textContent = currentRawText;
            
            setTimeout(() => {
                preview.focus();
                const range = document.createRange();
                range.selectNodeContents(preview);
                range.collapse(false);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
            }, 20);
        };

        const commitEdit = () => {
            if (!isEditing) return;
            isEditing = false;
            const newText = preview.innerText.trim();
            if (newText && newText !== currentRawText) {
                currentRawText = newText;
                navigator.clipboard?.writeText?.(newText)?.catch?.(() => {});
            }

            container.classList.remove('editing');
            preview.classList.remove('editing');
            preview.removeAttribute('contenteditable');
            preview.textContent = currentRawText.length > 40 ? currentRawText.slice(0, 40) + '…' : currentRawText;

            // Retain focus on container so a 2nd Enter keypress triggers pasteAndGo
            container.tabIndex = -1;
            container.focus();

            clearTimeout(hideTimer);
            hideTimer = setTimeout(() => {
                container.classList.remove('visible');
            }, 1400);
        };

        const cancelEdit = () => {
            isEditing = false;
            container.classList.remove('editing');
            preview.classList.remove('editing');
            preview.removeAttribute('contenteditable');
            container.classList.remove('visible');
        };

        const pasteAndGo = (text) => {
            let raw = (text || currentRawText || '').trim();
            if (isEditing) {
                raw = preview.innerText.trim() || raw;
            }
            if (!raw) return;

            if (raw !== currentRawText) {
                currentRawText = raw;
                navigator.clipboard?.writeText?.(raw)?.catch?.(() => {});
            }

            container.classList.remove('visible', 'editing');
            preview.classList.remove('editing');
            preview.removeAttribute('contenteditable');
            isEditing = false;

            const targetUrl = resolvePasteUrl(raw);

            try {
                if (chrome.runtime?.id) {
                    chrome.runtime.sendMessage({ action: 'pasteAndGo', url: targetUrl });
                } else {
                    window.open(targetUrl, '_blank', 'noopener,noreferrer');
                }
            } catch {
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
            }
        };

        const stopKeyEvent = (e) => {
            const isVisible = container.classList.contains('visible');
            if (!isVisible) return;

            if (isEditing) {
                e.stopPropagation();
                e.stopImmediatePropagation();
                if (e.type === 'keydown') {
                    if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        commitEdit();
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                    }
                }
            } else {
                if (e.type === 'keydown') {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        pasteAndGo();
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        container.classList.remove('visible');
                    }
                }
            }
        };

        const stopMouseEvent = (e) => {
            e.stopPropagation();
        };

        container.addEventListener('click', (e) => {
            if (!isEditing) {
                e.stopPropagation();
                enterEditMode();
            }
        });

        iconBadge.addEventListener('click', (e) => {
            e.stopPropagation();
            pasteAndGo();
        });

        container.addEventListener('mousedown', stopMouseEvent);
        container.addEventListener('mouseup', stopMouseEvent);
        container.addEventListener('pointerdown', stopMouseEvent);
        container.addEventListener('pointerup', stopMouseEvent);

        container.addEventListener('keydown', stopKeyEvent, true);
        container.addEventListener('keyup', stopKeyEvent, true);

        preview.addEventListener('blur', () => {
            if (isEditing) commitEdit();
        });
    }

    const container = cachedContainer;
    const preview = cachedPreview;
    
    container.classList.remove('editing');
    preview.classList.remove('editing');
    preview.removeAttribute('contenteditable');
    preview.textContent = text.length > 40 ? text.slice(0, 40) + '…' : text;

    // Calculate position: bottom-right of selection rect
    const rect = getSelectionRect();
    const margin = 8;
    const estWidth = 240;
    const estHeight = 38;

    let targetLeft = rect ? rect.right + margin : mouseX + margin;
    let targetTop = rect ? rect.bottom + margin : mouseY + margin;

    // Viewport clamping
    const maxLeft = window.innerWidth - estWidth - 12;
    const maxTop = window.innerHeight - estHeight - 12;

    if (targetLeft > maxLeft) {
        targetLeft = rect ? Math.max(12, rect.right - estWidth) : maxLeft;
    }
    if (targetTop > maxTop) {
        targetTop = rect ? Math.max(12, rect.top - estHeight - margin) : maxTop;
    }

    container.style.left = `${Math.round(targetLeft)}px`;
    container.style.top = `${Math.round(targetTop)}px`;

    container.classList.add('visible');

    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
        if (!isEditing) container.classList.remove('visible');
    }, 1800);
}

function isRichEditor(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    if (target.getAttribute?.('contenteditable') && target.getAttribute('contenteditable') !== 'false') return true;
    if (target.closest?.('[contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"], [data-slate-editor], [data-lexical-editor], .DraftEditor-root, .monaco-editor, .cm-editor, .ql-editor, [data-editor]')) return true;
    return false;
}

let preSelectedText = '';
let mouseDownX = 0;
let mouseDownY = 0;
let pendingAltPaste = null;

function resolveEditableTarget(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.tagName === 'INPUT') {
        const type = (el.type || 'text').toLowerCase();
        const nonTextTypes = ['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color', 'hidden'];
        if (type === 'password' || nonTextTypes.includes(type) || el.disabled || el.readOnly) return null;
        return { node: el, kind: 'input' };
    }
    if (el.tagName === 'TEXTAREA') {
        if (el.disabled || el.readOnly) return null;
        return { node: el, kind: 'input' };
    }
    const editableHost = el.isContentEditable ? el : el.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
    if (editableHost) {
        return { node: editableHost, kind: 'contenteditable' };
    }
    return null;
}

function capturePendingAltPaste(targetEl) {
    const editable = resolveEditableTarget(targetEl) || resolveEditableTarget(document.activeElement);
    if (!editable) return null;

    if (editable.kind === 'input') {
        try {
            const start = editable.node.selectionStart;
            const end = editable.node.selectionEnd;
            if (typeof start === 'number' && typeof end === 'number' && start !== end) {
                return { kind: 'input', node: editable.node, start, end };
            }
        } catch {}
        return null;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editable.node.contains(range.commonAncestorContainer)) return null;
    return { kind: 'contenteditable', node: editable.node, range: range.cloneRange() };
}

function insertClipboardTextIntoEditable(job, clipText) {
    if (!job || !job.node?.isConnected || !clipText) return;
    try {
        job.node.focus({ preventScroll: true });
    } catch {}

    if (job.kind === 'input') {
        if (job.node.disabled || job.node.readOnly) return;
        try {
            job.node.setSelectionRange(job.start, job.end);
        } catch {}
        const beforeVal = job.node.value;
        let inserted = false;
        try {
            inserted = document.execCommand('insertText', false, clipText);
        } catch {}
        if (!inserted && job.node.value === beforeVal && beforeVal.slice(job.start, job.end) !== clipText) {
            try {
                job.node.setRangeText(clipText, job.start, job.end, 'end');
                job.node.dispatchEvent(new InputEvent('input', { bubbles: true, data: clipText, inputType: 'insertFromPaste' }));
                job.node.dispatchEvent(new Event('change', { bubbles: true }));
            } catch {}
        }
        return;
    }

    const sel = window.getSelection();
    if (sel) {
        sel.removeAllRanges();
        sel.addRange(job.range);
    }
    let inserted = false;
    try {
        inserted = document.execCommand('insertText', false, clipText);
    } catch {}
    if (!inserted && sel) {
        try {
            job.range.deleteContents();
            const textNode = document.createTextNode(clipText);
            job.range.insertNode(textNode);
            job.range.setStartAfter(textNode);
            job.range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(job.range);
            job.node.dispatchEvent(new InputEvent('input', { bubbles: true, data: clipText, inputType: 'insertFromPaste' }));
        } catch {}
    }
}

function getSelectedText(target) {
    if (target && target.tagName === 'INPUT' && target.type === 'password') return '';
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        try {
            const start = target.selectionStart;
            const end = target.selectionEnd;
            if (typeof start === 'number' && typeof end === 'number' && start !== end) {
                return target.value.substring(start, end).trim();
            }
        } catch {}
        return '';
    }
    return window.getSelection()?.toString()?.trim() || '';
}

document.addEventListener('mousedown', e => {
    if (e.button === 0) {
        mouseDownX = e.clientX;
        mouseDownY = e.clientY;
        preSelectedText = getSelectedText(e.target);
        pendingAltPaste = null;
    }
}, true);

document.addEventListener('mouseup', e => {
    if (!isEnabled) return;
    if (isEditing) return;
    if (e.altKey) {
        if (e.button === 0) {
            pendingAltPaste = capturePendingAltPaste(e.target);
        }
        return;
    }

    const target = e.target;
    // Privacy protection: Never auto-copy from password inputs
    if (target && target.tagName === 'INPUT' && target.type === 'password') return;

    setTimeout(() => {
        const text = getSelectedText(target);
        if (!text) return;

        if (e.detail === 1 && preSelectedText && text === preSelectedText) {
            if (Math.hypot(e.clientX - mouseDownX, e.clientY - mouseDownY) < 4) {
                return;
            }
        }

        try {
            document.execCommand('copy');
        } catch {}
        navigator.clipboard?.writeText?.(text)?.catch?.(() => {});

        showAndroidClipboardOverlay(text, e.clientX, e.clientY);
    }, 0);
});

document.addEventListener('dblclick', e => {
    if (!isEnabled || isEditing || !e.altKey) return;
    pendingAltPaste = capturePendingAltPaste(e.target);
}, true);

document.addEventListener('keydown', e => {
    if (pendingAltPaste && e.key !== 'Alt') {
        pendingAltPaste = null;
    }
}, true);

document.addEventListener('keyup', e => {
    if (e.key !== 'Alt' || !pendingAltPaste) return;
    const job = pendingAltPaste;
    pendingAltPaste = null;
    e.preventDefault();
    try {
        chrome.runtime.sendMessage({ action: 'read_clipboard_offscreen' }, (res) => {
            if (chrome.runtime.lastError || !res?.success || !res.text) return;
            insertClipboardTextIntoEditable(job, res.text);
        });
    } catch {}
}, true);

window.addEventListener('blur', () => {
    pendingAltPaste = null;
});

// ==========================================
// UNIVERSAL SAFE FORCE-PASTE & FORCE-COPY ENGINE
// ==========================================

function enableSafePaste(e) {
    const target = e.target;
    if (!target || isRichEditor(target)) return;

    const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
    if (!isInput) return;

    // Dispatch synthetic input and change events after paste for reactive form frameworks
    setTimeout(() => {
        try {
            target.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
            target.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        } catch {}
    }, 0);
}

// Attach safe paste dispatch strictly on user interaction
window.addEventListener('paste', enableSafePaste, true);

// On-demand attribute sanitization strictly when the user focuses or clicks a form field
const SANITY_ATTRS = ['onpaste', 'oncopy', 'oncut', 'oncontextmenu', 'onselectstart', 'ondragstart'];

function sanitizeTargetElement(el) {
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
    for (let i = 0; i < SANITY_ATTRS.length; i++) {
        if (el.hasAttribute(SANITY_ATTRS[i])) el.removeAttribute(SANITY_ATTRS[i]);
    }
}

document.addEventListener('focusin', (e) => sanitizeTargetElement(e.target), { passive: true, capture: true });
document.addEventListener('mousedown', (e) => sanitizeTargetElement(e.target), { passive: true, capture: true });
})();