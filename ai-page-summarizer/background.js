/**
 * Background Service Worker (Manifest V3)
 *
 * Calls the AI Summarizer backend (hosted on Render) which handles the
 * Gemini API call server-side. The API key is NEVER in this extension.
 *
 * Responsibilities:
 *   - Receives summarize requests from the popup
 *   - POSTs page content to the backend proxy
 *   - Caches results per URL in chrome.storage.local
 *   - Implements client-side rate limiting (extra safety)
 *   - Returns structured summary or error
 */

// ============================================================================
// Constants
// ============================================================================

const BACKEND_URL = 'https://ai-summarizer-backend-render.onrender.com/api/summarize';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;    // 24 hours
const RATE_LIMIT_WINDOW_MS = 60 * 1000;       // 1 minute
const RATE_LIMIT_MAX_CALLS = 10;               // 10 calls per minute (matches backend)
const REQUEST_TIMEOUT_MS = 60 * 1000;          // 60s — Render free can be slow on cold start

// In-memory rate limit tracker
const callTimestamps = [];

// ============================================================================
// Settings & Storage
// ============================================================================

async function getSettings() {
  const defaults = {
    bulletCount: 5,
    enableCache: true
  };
  const result = await chrome.storage.local.get(defaults);
  return { ...defaults, ...result };
}

async function getCachedSummary(url, bulletCount) {
  const key = `cache:${bulletCount}:${url}`;
  const result = await chrome.storage.local.get(key);
  const cached = result[key];
  if (!cached) return null;
  if (Date.now() - cached.timestamp > CACHE_TTL_MS) {
    await chrome.storage.local.remove(key);
    return null;
  }
  return cached.summary;
}

async function setCachedSummary(url, bulletCount, summary) {
  const key = `cache:${bulletCount}:${url}`;
  await chrome.storage.local.set({
    [key]: { summary, timestamp: Date.now() }
  });
}

async function clearAllCache() {
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((k) => k.startsWith('cache:'));
  if (cacheKeys.length) await chrome.storage.local.remove(cacheKeys);
  return cacheKeys.length;
}

// ============================================================================
// Rate Limiting (client-side, defensive)
// ============================================================================

function checkRateLimit() {
  const now = Date.now();
  while (callTimestamps.length && callTimestamps[0] < now - RATE_LIMIT_WINDOW_MS) {
    callTimestamps.shift();
  }
  if (callTimestamps.length >= RATE_LIMIT_MAX_CALLS) {
    const oldest = callTimestamps[0];
    const waitSec = Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000);
    throw new Error(
      `Rate limit reached (${RATE_LIMIT_MAX_CALLS}/min). Try again in ${waitSec}s.`
    );
  }
  callTimestamps.push(now);
}

// ============================================================================
// Backend call
// ============================================================================

async function callBackendOnce(content, metadata, bulletCount) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(BACKEND_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, metadata, bulletCount }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errMsg = data?.error || `Server error ${response.status}`;
      const err = new Error(errMsg);
      err.status = response.status;
      throw err;
    }

    if (!data.success || !data.summary) {
      throw new Error('Invalid response from server');
    }

    return data.summary;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      const e = new Error('Request timed out');
      e.status = 504;
      throw e;
    }
    throw err;
  }
}

async function callBackend(content, metadata, bulletCount) {
  // Auto-retry up to 3 times for transient failures (cold starts, AI overload).
  // Most users won't see a single retry — but reviewers who hit a cold backend
  // will get a successful summary instead of an error.
  const MAX_ATTEMPTS = 3;
  let lastError;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await callBackendOnce(content, metadata, bulletCount);
    } catch (err) {
      lastError = err;
      console.log(`[AI Summarizer] Attempt ${attempt}/${MAX_ATTEMPTS} failed:`, err.message);

      // Don't retry on client errors (400 = bad input)
      if (err.status === 400) break;

      // Don't retry network failures (no internet)
      if (err.message.includes('Failed to fetch') || err.message.includes('NetworkError')) {
        const e = new Error('Cannot reach server. Check your internet connection.');
        throw e;
      }

      // Wait briefly before retry (lets server warm up, gives Gemini a breather)
      if (attempt < MAX_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
      }
    }
  }

  // All attempts failed
  if (lastError?.status === 504) {
    throw new Error('Server is slow to respond. Please try again.');
  }
  throw lastError || new Error('Failed after multiple attempts');
}

// ============================================================================
// Main Summarize Handler
// ============================================================================

async function handleSummarize(request) {
  const { content, metadata, url, bulletCount, forceRefresh } = request;

  // Input validation
  if (typeof content !== 'string' || content.trim().length < 50) {
    throw new Error('Page content too short to summarize');
  }
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) {
    throw new Error('Invalid URL');
  }

  const settings = await getSettings();
  const finalBulletCount = bulletCount || settings.bulletCount || 5;

  // Check cache first
  if (settings.enableCache && !forceRefresh) {
    const cached = await getCachedSummary(url, finalBulletCount);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  // Rate limit
  checkRateLimit();

  // Call backend
  const summary = await callBackend(content, metadata || {}, finalBulletCount);

  // Cache result
  if (settings.enableCache) {
    await setCachedSummary(url, finalBulletCount, summary);
  }

  return { ...summary, fromCache: false };
}

// ============================================================================
// Message Listener
// ============================================================================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // Validate sender
  if (sender.id !== chrome.runtime.id) {
    sendResponse({ success: false, error: 'Unauthorized sender' });
    return false;
  }

  if (!request || typeof request.action !== 'string') {
    sendResponse({ success: false, error: 'Invalid message' });
    return false;
  }

  if (request.action === 'summarize') {
    handleSummarize(request)
      .then((summary) => sendResponse({ success: true, summary }))
      .catch((err) => {
        console.error('[AI Summarizer]', err);
        sendResponse({
          success: false,
          error: err.message || 'Unknown error',
          code: 'API_ERROR'
        });
      });
    return true; // async
  }

  if (request.action === 'clearCache') {
    clearAllCache()
      .then((count) => sendResponse({ success: true, count }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'getSettings') {
    getSettings()
      .then((settings) => sendResponse({ success: true, settings }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  sendResponse({ success: false, error: 'Unknown action' });
  return false;
});