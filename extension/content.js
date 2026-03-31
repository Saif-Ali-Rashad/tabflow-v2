// TabFlow — Content Script
// Handles auto-scroll behavior injected into every page

(function () {
  'use strict';

  let scrollAnimFrame = null;
  let isScrolling = false;
  let scrollSpeed = 3;
  let scrollDirection = 'down';
  let lastTimestamp = null;
  let pixelsAccumulated = 0;
  const PIXELS_PER_SECOND_BASE = 60; // base pixels/sec at speed 1

  // ── Scroll engine ──────────────────────────────────────────
  function scrollStep(timestamp) {
    if (!isScrolling) return;

    if (!lastTimestamp) lastTimestamp = timestamp;
    const delta = timestamp - lastTimestamp;
    lastTimestamp = timestamp;

    const pixelsPerSecond = PIXELS_PER_SECOND_BASE * scrollSpeed;
    pixelsAccumulated += (pixelsPerSecond * delta) / 1000;

    if (pixelsAccumulated >= 1) {
      const pixelsToScroll = Math.floor(pixelsAccumulated);
      pixelsAccumulated -= pixelsToScroll;

      const scrollTarget = getScrollTarget();
      if (scrollTarget) {
        const dir = scrollDirection === 'up' ? -1 : 1;
        scrollTarget.scrollBy(0, pixelsToScroll * dir);

        // Bounce back if reached end
        if (scrollDirection === 'down') {
          const atBottom =
            Math.abs(scrollTarget.scrollTop + scrollTarget.clientHeight - scrollTarget.scrollHeight) < 5 ||
            Math.abs(window.scrollY + window.innerHeight - document.documentElement.scrollHeight) < 5;
          if (atBottom) {
            scrollDirection = 'up';
          }
        } else if (scrollDirection === 'up') {
          const atTop = (scrollTarget.scrollTop <= 0) && (window.scrollY <= 0);
          if (atTop) {
            scrollDirection = 'down';
          }
        }
      }
    }

    scrollAnimFrame = requestAnimationFrame(scrollStep);
  }

  function getScrollTarget() {
    // Try to find the main scrollable element
    if (document.scrollingElement) return document.scrollingElement;
    if (document.documentElement.scrollHeight > document.documentElement.clientHeight) {
      return document.documentElement;
    }
    return document.body;
  }

  function startScroll(speed, direction) {
    if (isScrolling) stopScroll();
    isScrolling = true;
    scrollSpeed = Math.max(0.5, Math.min(20, speed || 3));
    scrollDirection = direction || 'down';
    lastTimestamp = null;
    pixelsAccumulated = 0;
    scrollAnimFrame = requestAnimationFrame(scrollStep);
    showIndicator();
  }

  function stopScroll() {
    isScrolling = false;
    lastTimestamp = null;
    if (scrollAnimFrame) {
      cancelAnimationFrame(scrollAnimFrame);
      scrollAnimFrame = null;
    }
    hideIndicator();
  }

  // ── Visual indicator ───────────────────────────────────────
  let indicator = null;

  function showIndicator() {
    if (indicator) return;
    indicator = document.createElement('div');
    indicator.id = '__tabflow_indicator__';
    indicator.innerHTML = `
      <style>
        #__tabflow_indicator__ {
          position: fixed;
          bottom: 20px;
          right: 20px;
          background: rgba(10, 10, 20, 0.88);
          color: #a0ffb0;
          font-family: 'SF Mono', 'Consolas', monospace;
          font-size: 11px;
          padding: 6px 12px;
          border-radius: 20px;
          border: 1px solid rgba(34, 197, 94, 0.4);
          box-shadow: 0 4px 20px rgba(0,0,0,0.5), 0 0 0 1px rgba(34,197,94,0.1);
          z-index: 2147483647;
          pointer-events: none;
          display: flex;
          align-items: center;
          gap: 6px;
          animation: tabflow-fadein 0.3s ease;
          backdrop-filter: blur(8px);
        }
        @keyframes tabflow-fadein {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        #__tabflow_indicator__ .dot {
          width: 6px;
          height: 6px;
          background: #22c55e;
          border-radius: 50%;
          animation: tabflow-pulse 1.2s infinite;
        }
        @keyframes tabflow-pulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.4; transform: scale(0.7); }
        }
      </style>
      <span class="dot"></span>
      <span>TabFlow Scroll Active</span>
    `;
    document.documentElement.appendChild(indicator);
  }

  function hideIndicator() {
    if (indicator) {
      indicator.style.animation = 'none';
      indicator.style.opacity = '0';
      indicator.style.transition = 'opacity 0.3s';
      setTimeout(() => {
        if (indicator && indicator.parentNode) {
          indicator.parentNode.removeChild(indicator);
        }
        indicator = null;
      }, 300);
    }
  }

  // ── Message listener ───────────────────────────────────────
  window.addEventListener('message', (e) => {
    if (!e.data || typeof e.data !== 'object') return;
    if (e.source !== window) return;

    switch (e.data.type) {
      case 'TABFLOW_START_SCROLL':
        startScroll(e.data.speed, e.data.direction);
        break;
      case 'TABFLOW_STOP_SCROLL':
        stopScroll();
        break;
    }
  });

  // Also listen to chrome runtime messages directly
  if (chrome && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === 'TABFLOW_START_SCROLL') {
        startScroll(msg.speed, msg.direction);
      } else if (msg.type === 'TABFLOW_STOP_SCROLL') {
        stopScroll();
      }
    });
  }

  // Clean up when tab is hidden (tab switching)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && isScrolling) {
      // Pause rAF while hidden, resume when visible
      if (scrollAnimFrame) {
        cancelAnimationFrame(scrollAnimFrame);
        scrollAnimFrame = null;
        lastTimestamp = null;
      }
    } else if (!document.hidden && isScrolling) {
      scrollAnimFrame = requestAnimationFrame(scrollStep);
    }
  });

})();
