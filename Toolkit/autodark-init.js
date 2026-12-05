// autodark-init.js
// Runs at document_idle for 100% peak page load speed while maintaining zero-flash pre-paint veil

(function() {
    const host = window.location.hostname.toLowerCase();
    const isProton = host === 'proton.me' || host.endsWith('.proton.me') || host === 'protonmail.com' || host.endsWith('.protonmail.com') || host === 'protonvpn.com' || host.endsWith('.protonvpn.com');
    if (host === 'v3-hub.atk.store' || host.endsWith('.atk.store') || host === 'atk.store' || host.includes('mchose.com.cn')) {
        if (typeof DarkReader !== 'undefined' && DarkReader.disable) {
            DarkReader.disable();
        }
        document.documentElement.classList.add('darkreader--disabled');
        document.documentElement.classList.remove('darkreader-ready');
        return;
    }

    if (window.__DARK_MODE_INJECTED__) {
        window.__DARK_MODE_TOGGLE__();
        return;
    }
    window.__DARK_MODE_INJECTED__ = true;
    let enabled = false;

    let activeFetches = 0;
    let debounceTimer = null;
    let readyTriggered = false;
    const localCssCache = new Map();

    function triggerReady() {
        if (readyTriggered) return;
        readyTriggered = true;
        requestAnimationFrame(() => {
            document.documentElement.classList.add('darkreader-ready');
        });
    }

    function markReady() {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            if (activeFetches <= 0) {
                triggerReady();
            }
        }, 35);
    }

    // Safety watchdog: guarantee pre-paint veil removal within 350ms even if external CDN fetches stall
    setTimeout(triggerReady, 350);

    function normalizeDeprecatedCss(cssText) {
        if (typeof cssText !== 'string' || !/anchors-visible/i.test(cssText)) return cssText;
        return cssText.replace(/(position-visibility\s*:\s*)anchors-visible\b/gi, '$1anchor-visible');
    }

    function installCssDeprecationGuard() {
        if (window.__CTOOLKIT_CSS_GUARD__) return;
        window.__CTOOLKIT_CSS_GUARD__ = true;

        if (typeof CSSStyleSheet !== 'undefined' && CSSStyleSheet.prototype) {
            const origInsertRule = CSSStyleSheet.prototype.insertRule;
            if (typeof origInsertRule === 'function') {
                CSSStyleSheet.prototype.insertRule = function(rule, index) {
                    return origInsertRule.call(this, normalizeDeprecatedCss(rule), index);
                };
            }
            const origReplaceSync = CSSStyleSheet.prototype.replaceSync;
            if (typeof origReplaceSync === 'function') {
                CSSStyleSheet.prototype.replaceSync = function(text) {
                    return origReplaceSync.call(this, normalizeDeprecatedCss(text));
                };
            }
            const origReplace = CSSStyleSheet.prototype.replace;
            if (typeof origReplace === 'function') {
                CSSStyleSheet.prototype.replace = function(text) {
                    return origReplace.call(this, normalizeDeprecatedCss(text));
                };
            }
        }

        if (typeof CSSStyleDeclaration !== 'undefined' && CSSStyleDeclaration.prototype) {
            const origSetProperty = CSSStyleDeclaration.prototype.setProperty;
            if (typeof origSetProperty === 'function') {
                CSSStyleDeclaration.prototype.setProperty = function(prop, val, priority) {
                    const nextVal = (typeof prop === 'string' && prop.toLowerCase() === 'position-visibility' && typeof val === 'string')
                        ? val.replace(/\banchors-visible\b/gi, 'anchor-visible')
                        : val;
                    return origSetProperty.call(this, prop, nextVal, priority);
                };
            }
        }
    }

    function initDarkReader() {
        installCssDeprecationGuard();
        if (typeof DarkReader !== 'undefined') {
            DarkReader.setFetchMethod(url => {
                if (localCssCache.has(url)) {
                    return Promise.resolve(new Response(localCssCache.get(url), { headers: { 'Content-Type': 'text/css' } }));
                }

                activeFetches++;
                return new Promise((resolve) => {
                    let completed = false;
                    const finish = (cssText) => {
                        if (completed) return;
                        completed = true;
                        activeFetches = Math.max(0, activeFetches - 1);
                        markReady();
                        if (cssText) {
                            const cleanCss = normalizeDeprecatedCss(cssText);
                            localCssCache.set(url, cleanCss);
                            resolve(new Response(cleanCss, { headers: { 'Content-Type': 'text/css' } }));
                        } else {
                            resolve(new Response('', { headers: { 'Content-Type': 'text/css' } }));
                        }
                    };

                    const fetchTimeout = setTimeout(() => finish(''), 2000);

                    if (!chrome.runtime?.id) {
                        clearTimeout(fetchTimeout);
                        return finish('');
                    }

                    try {
                        chrome.runtime.sendMessage({ action: 'fetchCSS', url: url }, response => {
                            clearTimeout(fetchTimeout);
                            if (chrome.runtime.lastError || !response?.text) {
                                finish('');
                            } else {
                                finish(response.text);
                            }
                        });
                    } catch {
                        clearTimeout(fetchTimeout);
                        finish('');
                    }
                });
            });

            window.__DARK_MODE_TOGGLE__ = function() {
                if (enabled) {
                    DarkReader.disable();
                    document.documentElement.classList.add('darkreader--disabled');
                    document.documentElement.classList.remove('darkreader-ready');
                    readyTriggered = false;
                    enabled = false;
                } else {
                    document.documentElement.classList.remove('darkreader--disabled');
                    DarkReader.enable({
                        brightness: 100,
                        contrast: 100,
                        sepia: 0,
                        darkSchemeBackgroundColor: '#000000',
                        darkSchemeTextColor: '#e8eaed',
                        lightSchemeBackgroundColor: '#000000',
                        lightSchemeTextColor: '#e8eaed',
                    }, {
                        css: `
                            html, body {
                                background-image: none !important;
                            }
                            /* Neutralize mix-blend-mode: multiply/darken which crushes images/tiles into pitch-black against dark backgrounds */
                            img,
                            video,
                            canvas,
                            svg,
                            picture,
                            [style*="background-image"],
                            [class*="image-display"],
                            [class*="imageDisplay"],
                            .a-image-container,
                            .a-image-container img,
                            .a-list-item img,
                            .a-section img,
                            .a-section,
                            [class*="imageContainer"],
                            [class*="imageContainer"] img,
                            [class*="productImageContainer"] *,
                            [data-pf=DESKTOP] [class*="img"] *,
                            [class*="ryp__review-candidate-new__product-image"],
                            [class*="VariationOptionItem__swatchImageOverlay"],
                            [class*="fluidLandscapeImage"],
                            [class*="fluidFatImage"],
                            [data-a-image-source],
                            [class*="quadrant-"],
                            [class*="deal"],
                            [class*="Deal"],
                            [style*="mix-blend-mode"] {
                                mix-blend-mode: normal !important;
                            }
                            .a-image-container img,
                            [class*="fluidLandscapeImage"],
                            [class*="fluidFatImage"],
                            [class*="productImageContainer"] img {
                                filter: none !important;
                            }
                            ${isProton ? `
                            /* Proton authentication & layout gradient neutralization */
                            .sign-layout-bg,
                            [class*="sign-layout-bg"],
                            [class*="signup-v2-account-gradient"],
                            [class*="sign-layout-container"],
                            [class*="signup-v2-bg"],
                            [class*="referral-signup-bg-gradient"] {
                                background: #000000 !important;
                                background-image: none !important;
                            }
                            ` : ''}
                        `,
                        ignoreImageAnalysis: ['*']
                    });
                    enabled = true;
                    markReady();
                    setTimeout(triggerReady, 350);
                }
                window.__DARK_MODE_IS_ACTIVE__ = enabled;
                return enabled;
            };
            
            // Enable on document_idle and track stylesheet resolution
            window.__DARK_MODE_TOGGLE__();
        }
    }

    initDarkReader();
})();
