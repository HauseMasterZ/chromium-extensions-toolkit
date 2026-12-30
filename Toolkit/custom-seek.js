(function() {
    if (window.__customSeekInjected) return;
    window.__customSeekInjected = true;

    const MIN_SEEK_SECONDS = 1;
    const MAX_SEEK_SECONDS = 300;
    let isEnabled = false;
    let seekDuration = MIN_SEEK_SECONDS;

    function clampDuration(raw) {
        return Math.max(MIN_SEEK_SECONDS, Math.min(MAX_SEEK_SECONDS, Number(raw) || MIN_SEEK_SECONDS));
    }

    function applySeekStatus(enabled, duration) {
        isEnabled = Boolean(enabled);
        if (duration !== undefined) {
            seekDuration = clampDuration(duration);
        }
        return { success: true, enabled: isEnabled, duration: seekDuration };
    }

    window.__toolkitSetSeekStatus = applySeekStatus;

    // Listen for per-tab toggle/status messages from popup
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (msg.action === 'getSeekStatus') {
            sendResponse({ enabled: isEnabled, duration: seekDuration });
            return false;
        }
        if (msg.action === 'setSeekStatus') {
            sendResponse(applySeekStatus(msg.enabled, msg.duration));
            return false;
        }
    });

    function collectVideos(root, out) {
        if (!root) return;
        const directVideos = root.getElementsByTagName
            ? root.getElementsByTagName('video')
            : root.querySelectorAll('video');
        for (let i = 0; i < directVideos.length; i++) {
            out.push(directVideos[i]);
        }
        const elements = root.getElementsByTagName
            ? root.getElementsByTagName('*')
            : root.querySelectorAll('*');
        for (let i = 0; i < elements.length; i++) {
            const sr = elements[i].shadowRoot;
            if (sr) collectVideos(sr, out);
        }
    }

    function getTargetVideo() {
        const videoList = [];
        collectVideos(document, videoList);
        if (videoList.length === 0) return null;

        let largestPlaying = null;
        let maxPlayingArea = -1;
        let largestAny = null;
        let maxAnyArea = -1;

        for (let i = 0; i < videoList.length; i++) {
            const v = videoList[i];
            if (v.readyState === 0) continue;
            const area = (v.offsetWidth || 0) * (v.offsetHeight || 0);
            if (!v.paused && !v.ended) {
                if (area > maxPlayingArea) {
                    maxPlayingArea = area;
                    largestPlaying = v;
                }
            }
            if (area > maxAnyArea) {
                maxAnyArea = area;
                largestAny = v;
            }
        }

        return largestPlaying || largestAny;
    }

    window.addEventListener('keydown', (e) => {
        if (!isEnabled) return;
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;

        const target = e.composedPath ? e.composedPath()[0] : e.target;
        if (target && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
            return;
        }

        const video = getTargetVideo();
        if (!video) return;

        e.preventDefault();
        e.stopImmediatePropagation();

        const delta = (e.key === 'ArrowRight' ? 1 : -1) * seekDuration;
        const maxTime = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
        video.currentTime = Math.max(0, Math.min(maxTime, video.currentTime + delta));
    }, { capture: true });
})();
