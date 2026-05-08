/**
 * Content Script - Extracts readable content from the current webpage
 *
 * Uses a Readability-style heuristic approach:
 * 1. Removes obvious noise (nav, ads, scripts, etc.)
 * 2. Tries semantic HTML5 elements (article, main)
 * 3. Falls back to scoring-based extraction
 * 4. Sanitizes output before returning
 */

(function () {
  'use strict';

  // Prevent double-injection
  if (window.__aiPageSummarizerInjected) return;
  window.__aiPageSummarizerInjected = true;

  // Tags/selectors that almost never contain article content
  const NOISE_SELECTORS = [
    'script', 'style', 'noscript', 'iframe', 'svg', 'canvas',
    'nav', 'header', 'footer', 'aside',
    '[role="banner"]', '[role="navigation"]', '[role="complementary"]',
    '[role="contentinfo"]', '[role="search"]',
    '.nav', '.navbar', '.menu', '.sidebar', '.footer', '.header',
    '.ad', '.ads', '.advertisement', '.advert', '.promo',
    '.cookie', '.cookie-banner', '.gdpr', '.consent',
    '.popup', '.modal', '.overlay',
    '.share', '.social', '.social-share', '.share-buttons',
    '.comments', '.comment-section', '#comments',
    '.related', '.recommended', '.recommendations',
    '.newsletter', '.subscribe', '.signup'
  ];

  // Selectors that typically contain main article content (in priority order)
  const CONTENT_SELECTORS = [
    'article',
    '[role="main"]',
    'main article',
    'main',
    '.post-content', '.article-content', '.article-body',
    '.entry-content', '.story-body', '.post-body',
    '#content', '#main-content', '#article'
  ];

  /**
   * Validates that a message comes from our extension's popup/background
   */
  function isValidSender(sender) {
    return sender.id === chrome.runtime.id;
  }

  /**
   * Removes noise elements from a cloned DOM tree
   */
  function removeNoise(root) {
    NOISE_SELECTORS.forEach((selector) => {
      try {
        root.querySelectorAll(selector).forEach((el) => el.remove());
      } catch (e) {
        // Invalid selector — ignore silently
      }
    });
  }

  /**
   * Score an element by content density.
   * Higher score = more likely to be main content.
   */
  function scoreElement(el) {
    if (!el) return 0;
    const text = el.innerText || '';
    const length = text.length;
    if (length < 200) return 0;

    const paragraphs = el.querySelectorAll('p').length;
    const links = el.querySelectorAll('a').length;
    const linkText = Array.from(el.querySelectorAll('a'))
      .reduce((sum, a) => sum + (a.innerText || '').length, 0);

    // Penalize high link density (likely nav/sidebar)
    const linkDensity = length > 0 ? linkText / length : 1;
    if (linkDensity > 0.5) return 0;

    return length + paragraphs * 50 - links * 10;
  }

  /**
   * Find the best content container by scoring candidates
   */
  function findBestContent(root) {
    // Try semantic selectors first
    for (const selector of CONTENT_SELECTORS) {
      const el = root.querySelector(selector);
      if (el && (el.innerText || '').trim().length > 250) {
        return el;
      }
    }

    // Fallback: score all divs and sections
    const candidates = root.querySelectorAll('div, section');
    let bestEl = null;
    let bestScore = 0;

    candidates.forEach((el) => {
      const score = scoreElement(el);
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    });

    return bestEl || root;
  }

  /**
   * Clean up extracted text - normalize whitespace, remove excessive newlines
   */
  function normalizeText(text) {
    return text
      .replace(/[ \t]+/g, ' ')         // collapse spaces/tabs
      .replace(/\n{3,}/g, '\n\n')       // max 2 newlines
      .replace(/^\s+|\s+$/gm, '')       // trim each line
      .trim();
  }

  /**
   * Get page metadata (description, author, etc.)
   */
  function getMetadata() {
    const getMeta = (name) => {
      const el = document.querySelector(
        `meta[name="${name}"], meta[property="${name}"], meta[property="og:${name}"]`
      );
      return el ? el.getAttribute('content') : null;
    };

    return {
      title: document.title || '',
      description: getMeta('description') || getMeta('og:description') || '',
      author: getMeta('author') || getMeta('article:author') || '',
      siteName: getMeta('og:site_name') || window.location.hostname
    };
  }

  /**
   * Main extraction function
   */
  function extractContent() {
    try {
      // Clone body so we don't mutate the actual page
      const clone = document.body.cloneNode(true);
      removeNoise(clone);

      const contentEl = findBestContent(clone);
      let text = normalizeText(contentEl.innerText || '');

      // Cap at ~15k chars to stay within token limits
      const MAX_CHARS = 15000;
      let truncated = false;
      if (text.length > MAX_CHARS) {
        text = text.slice(0, MAX_CHARS);
        truncated = true;
      }

      const wordCount = text.split(/\s+/).filter(Boolean).length;

      return {
        success: true,
        content: text,
        wordCount,
        truncated,
        metadata: getMetadata(),
        url: window.location.href
      };
    } catch (error) {
      return {
        success: false,
        error: error.message || 'Failed to extract content'
      };
    }
  }

  /**
   * Highlight phrases on the page using safe text-node walking.
   * NEVER uses innerHTML to prevent XSS.
   */
  function highlightPhrases(phrases) {
    if (!Array.isArray(phrases) || phrases.length === 0) return 0;

    // Remove any previous highlights
    document.querySelectorAll('mark.__ai-summarizer-highlight').forEach((el) => {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      parent.normalize();
    });

    let count = 0;
    const cleanPhrases = phrases
      .map((p) => String(p).trim())
      .filter((p) => p.length > 10 && p.length < 300);

    if (cleanPhrases.length === 0) return 0;

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          // Skip text inside script/style/already-highlighted
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          const tag = parent.tagName;
          if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'MARK'].includes(tag)) {
            return NodeFilter.FILTER_REJECT;
          }
          if (parent.closest('mark.__ai-summarizer-highlight')) {
            return NodeFilter.FILTER_REJECT;
          }
          return node.nodeValue.trim().length > 0
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );

    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) textNodes.push(node);

    textNodes.forEach((textNode) => {
      const text = textNode.nodeValue;
      for (const phrase of cleanPhrases) {
        const idx = text.toLowerCase().indexOf(phrase.toLowerCase());
        if (idx !== -1) {
          const before = text.slice(0, idx);
          const match = text.slice(idx, idx + phrase.length);
          const after = text.slice(idx + phrase.length);

          const mark = document.createElement('mark');
          mark.className = '__ai-summarizer-highlight';
          mark.style.cssText =
            'background-color: #fef08a; color: #000; padding: 2px 0; border-radius: 2px;';
          mark.textContent = match; // SAFE: textContent, not innerHTML

          const parent = textNode.parentNode;
          if (before) parent.insertBefore(document.createTextNode(before), textNode);
          parent.insertBefore(mark, textNode);
          if (after) parent.insertBefore(document.createTextNode(after), textNode);
          parent.removeChild(textNode);

          count++;
          break; // one highlight per text node
        }
      }
    });

    // Scroll to first highlight
    const first = document.querySelector('mark.__ai-summarizer-highlight');
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });

    return count;
  }

  /**
   * Remove all highlights from the page
   */
  function clearHighlights() {
    const highlights = document.querySelectorAll('mark.__ai-summarizer-highlight');
    highlights.forEach((el) => {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      parent.normalize();
    });
    return highlights.length;
  }

  // Listen for messages from popup/background
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Validate message sender
    if (!isValidSender(sender)) {
      sendResponse({ success: false, error: 'Unauthorized sender' });
      return false;
    }

    // Validate message structure
    if (!request || typeof request.action !== 'string') {
      sendResponse({ success: false, error: 'Invalid message' });
      return false;
    }

    switch (request.action) {
      case 'extractContent':
        sendResponse(extractContent());
        return false;

      case 'highlight':
        const count = highlightPhrases(request.phrases || []);
        sendResponse({ success: true, count });
        return false;

      case 'clearHighlights':
        const cleared = clearHighlights();
        sendResponse({ success: true, cleared });
        return false;

      case 'ping':
        sendResponse({ success: true, ready: true });
        return false;

      default:
        sendResponse({ success: false, error: 'Unknown action' });
        return false;
    }
  });
})();
