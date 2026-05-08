/**
 * Popup Script
 *
 * Calls content.js to extract page text, then background.js to summarize.
 * Renders the summary using textContent only (XSS-safe).
 *
 * NOTE: Errors are shown in the small status bar at the bottom only.
 * The big error banner has been removed - it caused stale-state bugs
 * where it would linger over a successful summary.
 */

(function () {
  'use strict';

  let currentTab = null;
  let currentSummary = null;
  let bulletCount = 5;

  const $ = (id) => document.getElementById(id);

  function show(el) { if (el) el.hidden = false; }
  function hide(el) { if (el) el.hidden = true; }

  function setStatus(text, type = '') {
    const el = $('status');
    if (!el) return;
    el.textContent = text;
    el.className = 'status' + (type ? ' ' + type : '');
    if (text && type !== 'error') {
      setTimeout(() => {
        if (el.textContent === text) {
          el.textContent = '';
          el.className = 'status';
        }
      }, 3000);
    }
  }

  function showLoading(text = 'Extracting content…') {
    hide($('summary'));
    show($('loading'));
    const lt = $('loading-text');
    if (lt) lt.textContent = text;
    const btn = $('summarize-btn');
    if (btn) btn.disabled = true;
    setStatus('');
  }

  function hideLoading() {
    hide($('loading'));
    const btn = $('summarize-btn');
    if (btn) btn.disabled = false;
  }

  // Errors now go ONLY to the bottom status bar - no banner.
  function showError(message) {
    hideLoading();
    setStatus(message, 'error');
  }

  function clearAll() {
    hide($('summary'));
    hide($('loading'));
    hide($('clear-btn'));
    currentSummary = null;
    const bullets = $('bullets');
    const insights = $('insights');
    const topics = $('topics');
    if (bullets) bullets.textContent = '';
    if (insights) insights.textContent = '';
    if (topics) topics.textContent = '';
    setStatus('');
  }

  // Theme
  async function initTheme() {
    const result = await chrome.storage.local.get('theme');
    const theme = result.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    applyTheme(theme);
  }
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const icon = $('theme-icon');
    if (icon) icon.textContent = theme === 'dark' ? '☀' : '🌙';
  }
  async function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await chrome.storage.local.set({ theme: next });
  }

  // Tab info + cached summary loading
  async function loadTabInfo() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      currentTab = tab;

      const titleEl = $('page-title');
      const urlEl = $('page-url');
      const btn = $('summarize-btn');

      if (!tab) {
        if (titleEl) titleEl.textContent = 'No active tab';
        if (btn) btn.disabled = true;
        return;
      }

      if (titleEl) {
        titleEl.textContent = tab.title || 'Untitled';
        titleEl.title = tab.title || '';
      }

      try {
        const url = new URL(tab.url);
        if (urlEl) urlEl.textContent = url.hostname;
      } catch {
        if (urlEl) urlEl.textContent = '';
      }

      if (!tab.url || !/^https?:\/\//.test(tab.url)) {
        if (btn) btn.disabled = true;
        if (urlEl) urlEl.textContent = 'Not supported on this page';
      }

      await tryLoadCached(tab.url, bulletCount);
    } catch (err) {
      console.error('[Popup] Failed to load tab:', err);
    }
  }

  async function tryLoadCached(url, bullets) {
    if (!url) return;
    const key = `cache:${bullets}:${url}`;
    const result = await chrome.storage.local.get(key);
    const cached = result[key];
    if (cached && cached.summary) {
      const age = Date.now() - cached.timestamp;
      if (age < 24 * 60 * 60 * 1000) {
        currentSummary = cached.summary;
        renderSummary({ ...cached.summary, fromCache: true });
      }
    }
  }

  // Content script setup
  async function ensureContentScript(tabId) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, { action: 'ping' });
      if (response && response.ready) return true;
    } catch (err) {
      // not loaded
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
      return true;
    } catch (err) {
      throw new Error('Cannot access this page. Try a regular webpage.');
    }
  }

  // Main flow
  async function summarize(forceRefresh = false) {
    if (!currentTab || !currentTab.id) {
      showError('No active tab found');
      return;
    }
    showLoading('Extracting content…');

    try {
      await ensureContentScript(currentTab.id);

      const extractResult = await chrome.tabs.sendMessage(currentTab.id, {
        action: 'extractContent'
      });

      if (!extractResult || !extractResult.success) {
        throw new Error(extractResult?.error || 'Failed to extract page content');
      }
      if (!extractResult.content || extractResult.content.length < 50) {
        throw new Error('Page has too little text to summarize');
      }

      const lt = $('loading-text');
      if (lt) lt.textContent = 'Analyzing with AI…';

      const response = await chrome.runtime.sendMessage({
        action: 'summarize',
        content: extractResult.content,
        metadata: extractResult.metadata,
        url: extractResult.url,
        bulletCount,
        forceRefresh
      });

      if (!response) throw new Error('No response from background script');
      if (!response.success) throw new Error(response.error || 'Unknown error');

      currentSummary = response.summary;
      renderSummary({
        ...response.summary,
        wordCount: extractResult.wordCount
      });

      setStatus(response.summary.fromCache ? 'Loaded from cache' : 'Summary generated ✓', 'success');
    } catch (err) {
      console.error('[Popup] Summarize failed:', err);
      showError(err.message || 'Summarization failed');
    } finally {
      hideLoading();
    }
  }

  // Render (XSS-safe)
  function renderSummary(summary) {
    hide($('loading'));

    const rt = $('reading-time');
    const wc = $('word-count');
    if (rt) rt.textContent = String(summary.readingTime || 1);
    if (wc) wc.textContent = summary.wordCount ? String(summary.wordCount) : '—';

    const cacheInd = $('cache-indicator');
    if (cacheInd) cacheInd.hidden = !summary.fromCache;

    const topicsEl = $('topics');
    if (topicsEl) {
      topicsEl.textContent = '';
      if (Array.isArray(summary.topics) && summary.topics.length) {
        summary.topics.forEach((topic) => {
          const tag = document.createElement('span');
          tag.className = 'topic-tag';
          tag.textContent = String(topic);
          topicsEl.appendChild(tag);
        });
        show($('topics-container'));
      } else {
        hide($('topics-container'));
      }
    }

    const bulletsEl = $('bullets');
    if (bulletsEl) {
      bulletsEl.textContent = '';
      (summary.bullets || []).forEach((bullet) => {
        const li = document.createElement('li');
        li.textContent = String(bullet);
        bulletsEl.appendChild(li);
      });
    }

    const insightsEl = $('insights');
    if (insightsEl) {
      insightsEl.textContent = '';
      (summary.insights || []).forEach((insight) => {
        const li = document.createElement('li');
        li.textContent = String(insight);
        insightsEl.appendChild(li);
      });
    }

    show($('summary'));
    show($('clear-btn'));
  }

  // Highlight on page
  async function highlightOnPage() {
    if (!currentSummary || !currentTab) return;
    const phrases = currentSummary.highlightPhrases || [];
    if (phrases.length === 0) {
      setStatus('No phrases to highlight', 'error');
      return;
    }
    try {
      const response = await chrome.tabs.sendMessage(currentTab.id, {
        action: 'highlight',
        phrases
      });
      if (response && response.success) {
        setStatus(`Highlighted ${response.count} phrase(s) ✓`, 'success');
      } else {
        setStatus('Highlight failed', 'error');
      }
    } catch (err) {
      setStatus('Cannot highlight on this page', 'error');
    }
  }

  // Copy
  async function copyBullets() {
    if (!currentSummary) return;
    const text = [
      currentTab?.title || 'Summary',
      '',
      'Summary:',
      ...currentSummary.bullets.map((b) => `• ${b}`),
      '',
      'Key Insights:',
      ...currentSummary.insights.map((i) => `💡 ${i}`)
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied to clipboard ✓', 'success');
    } catch (err) {
      setStatus('Copy failed', 'error');
    }
  }

  function setBulletCount(count) {
    bulletCount = count;
    document.querySelectorAll('.chip').forEach((chip) => {
      const isActive = parseInt(chip.dataset.bullets, 10) === count;
      chip.classList.toggle('chip-active', isActive);
      chip.setAttribute('aria-checked', isActive ? 'true' : 'false');
    });
  }

  function bind(id, event, handler) {
    const el = $(id);
    if (el) el.addEventListener(event, handler);
  }

  function bindEvents() {
    bind('summarize-btn', 'click', () => summarize(false));
    bind('refresh-btn', 'click', () => summarize(true));
    bind('clear-btn', 'click', clearAll);
    bind('highlight-btn', 'click', highlightOnPage);
    bind('copy-bullets', 'click', copyBullets);
    bind('theme-toggle', 'click', toggleTheme);
    bind('settings-btn', 'click', () => chrome.runtime.openOptionsPage());

    document.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        setBulletCount(parseInt(chip.dataset.bullets, 10));
      });
    });

    document.addEventListener('keydown', (e) => {
      const clearBtn = $('clear-btn');
      if (e.key === 'Escape' && clearBtn && !clearBtn.hidden) {
        clearAll();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    await initTheme();
    bindEvents();
    await loadTabInfo();
  });
})();
