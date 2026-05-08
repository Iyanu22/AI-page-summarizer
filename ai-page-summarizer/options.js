/**
 * Options page - simple preferences only.
 * No API key handling - that's all on the backend now.
 */

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function setStatus(text, type = 'success') {
    const el = $('status');
    el.textContent = text;
    el.className = 'status ' + type;
    setTimeout(() => {
      if (el.textContent === text) {
        el.className = 'status';
        el.textContent = '';
      }
    }, 4000);
  }

  async function loadSettings() {
    const defaults = { bulletCount: 5, enableCache: true };
    const settings = await chrome.storage.local.get(defaults);
    $('bullet-count').value = settings.bulletCount;
    $('enable-cache').checked = settings.enableCache;
  }

  async function saveSettings() {
    try {
      await chrome.storage.local.set({
        bulletCount: parseInt($('bullet-count').value, 10),
        enableCache: $('enable-cache').checked
      });
      setStatus('✓ Preferences saved', 'success');
    } catch (err) {
      setStatus('Failed to save: ' + err.message, 'error');
    }
  }

  async function clearCache() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'clearCache' });
      if (response && response.success) {
        setStatus(`✓ Cleared ${response.count} cached summaries`, 'success');
      } else {
        setStatus('Failed to clear cache', 'error');
      }
    } catch (err) {
      setStatus('Failed to clear cache: ' + err.message, 'error');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    loadSettings();
    $('save-btn').addEventListener('click', saveSettings);
    $('clear-cache-btn').addEventListener('click', clearCache);

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        saveSettings();
      }
    });
  });
})();
