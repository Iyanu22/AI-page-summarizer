# AI Page Summarizer — Chrome Extension

A Manifest V3 Chrome Extension that extracts content from any webpage and generates a structured AI-powered summary including bullet points, key insights, estimated reading time, and optional in-page highlights.

---

## Table of Contents

1. [Setup Instructions](#setup-instructions)
2. [Local Installation](#local-installation)
3. [Architecture Explanation](#architecture-explanation)
4. [AI Integration Explanation](#ai-integration-explanation)
5. [Security Decisions](#security-decisions)
6. [Trade-offs](#trade-offs)

---

## Setup Instructions

### Prerequisites

- Google Chrome (version 88 or later — required for Manifest V3)
- An [OpenAI API key](https://platform.openai.com/api-keys)

### Steps

1. **Clone or download this repository**

   ```bash
   git clone https://github.com/your-username/ai-page-summarizer.git
   cd ai-page-summarizer
   ```

2. **Add your OpenAI API key**

   Open `background.js` and replace the placeholder on line 18:

   ```js
   // Before
   const OPENAI_API_KEY = "YOUR_OPENAI_API_KEY_HERE";

   // After
   const OPENAI_API_KEY = "sk-proj-...your-actual-key...";
   ```

   > **Important:** Never commit your API key. Add `background.js` to `.gitignore` or use environment variable injection if deploying.

3. **Load the extension in Chrome** — see [Local Installation](#local-installation) below.

---

## Local Installation

This extension is **not** published on the Chrome Web Store. It is installed as an unpacked extension in Developer Mode.

### Step-by-step

1. Open Chrome and navigate to:
   ```
   chrome://extensions/
   ```

2. Enable **Developer mode** using the toggle in the top-right corner.

3. Click **"Load unpacked"** (top-left button).

4. In the file picker, navigate to and select the `ai-page-summarizer` folder (the one containing `manifest.json`).

5. The extension will appear in your extensions list with the indigo icon.

6. Click the **puzzle piece icon** in Chrome's toolbar, find **AI Page Summarizer**, and pin it for easy access.

7. Navigate to any article or webpage, click the extension icon, and press **"Summarize Page"**.

### Updating the Extension

After making changes to any file:

1. Return to `chrome://extensions/`
2. Click the **refresh icon** on the AI Page Summarizer card
3. Re-open the popup

---

## Architecture Explanation

The extension is composed of four distinct components that communicate via Chrome's messaging APIs.

```
┌─────────────────────────────────────────────────────────────────┐
│  User clicks icon                                               │
│         │                                                       │
│         ▼                                                       │
│  ┌─────────────┐   sendMessage(extractContent)  ┌────────────┐ │
│  │  popup.js   │ ──────────────────────────────▶ │ content.js │ │
│  │  (popup.html│ ◀──────────────────────────────  │ (in page)  │ │
│  │   context)  │   { content, title, wordCount }  └────────────┘ │
│  │             │                                                │
│  │             │   sendMessage(summarize)        ┌────────────┐ │
│  │             │ ──────────────────────────────▶ │background  │ │
│  │             │ ◀──────────────────────────────  │   .js      │ │
│  └─────────────┘   { success, summary }          │(service    │ │
│                                                   │ worker)    │ │
│                                                   │     │      │ │
│                                                   │     ▼      │ │
│                                                   │  OpenAI    │ │
│                                                   │  API call  │ │
│                                                   └────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

### File Breakdown

| File | Role |
|---|---|
| `manifest.json` | Extension identity, permissions, and file registrations |
| `content.js` | Injected into every page; extracts readable content; applies/removes highlights |
| `background.js` | Service worker; holds API key; makes AI calls; manages cache and rate limiting |
| `popup.html` | The visual UI rendered when the user clicks the extension icon |
| `popup.js` | Drives the popup; orchestrates extraction → summarization → rendering |
| `icons/` | Extension icons in 16px, 48px, and 128px sizes |

### Message Flow

1. **Popup → Content Script:** `{ action: "extractContent" }` → returns page text, title, word count
2. **Popup → Background:** `{ action: "summarize", content, url }` → returns structured summary JSON
3. **Popup → Content Script:** `{ action: "highlight", phrases }` → wraps matched text in `<mark>` tags
4. **Popup → Content Script:** `{ action: "removeHighlights" }` → restores original DOM

All messages are validated on both ends before processing.

### Content Extraction Strategy (`content.js`)

The extractor uses a priority-ordered heuristic approach:

1. **Clone the DOM** — never mutates the live page
2. **Strip noise elements** — removes `<nav>`, `<header>`, `<footer>`, `<aside>`, ads, cookie banners, social share buttons, comment sections
3. **Prefer semantic containers** — looks for `<article>`, `<main>`, `[role="main"]`, and common CMS class names (`.post-content`, `.entry-content`, etc.)
4. **Heuristic fallback** — if no semantic container is found, scores all `<div>` and `<section>` elements by text density (text length minus link-heavy content penalty), and picks the winner
5. **Full body fallback** — last resort if all above yield too little content
6. **Truncate to 15,000 characters** — keeps content within OpenAI's token budget

---

## AI Integration Explanation

### Provider

**OpenAI GPT-4o-mini** was chosen for:
- Low cost per request (significantly cheaper than GPT-4o)
- Fast response times (typically 2–5 seconds)
- Sufficient capability for structured summarization tasks
- Reliable JSON output support

### Prompt Design

The background script sends a structured prompt that:
1. Specifies the exact JSON schema to return
2. Requests exactly 5 bullet points, 3 insights, 1 integer reading time, and 3–5 highlight phrases
3. Uses `temperature: 0.3` for consistent, factual responses (not creative)
4. Instructs the model to return raw JSON with no markdown fences

### Response Parsing

The `parseAndValidateSummary()` function in `background.js`:
- Strips markdown code fences the model might include despite instructions
- Parses the JSON safely in a try/catch
- Validates each field type and array length
- Sanitizes all text fields by stripping any HTML tags before they reach the popup
- Provides safe defaults if any fields are missing

### Caching

Summaries are cached in `chrome.storage.local` keyed by URL with a 1-hour TTL. This prevents:
- Duplicate API calls on repeated popup opens for the same page
- Unnecessary costs
- Rate limit issues

A "⚡ Cached" badge appears in the UI when a cached result is served.

---

## Security Decisions

### 1. API Key Location

**Decision:** The API key lives exclusively in `background.js` (the service worker).

**Why:** The popup (`popup.html`/`popup.js`) and content scripts run in contexts that are inspectable via Chrome DevTools. By isolating the key to the service worker and never passing it to other scripts, we reduce its exposure surface. The service worker context is not directly accessible to users through the normal DevTools UI.

**Production recommendation:** For a real deployment, move the API call to a thin backend proxy (e.g., a Vercel serverless function). The extension sends extracted content to your proxy, which appends the API key server-side and calls OpenAI. This way the key never exists in the extension at all.

### 2. XSS Prevention in Content Injection

**Decision:** All AI-generated text is rendered using `element.textContent`, never `innerHTML`.

**Why:** The summary data comes from an external API. Even though we sanitize it in `background.js`, defense-in-depth means the popup also never parses AI output as HTML. Every `<li>`, every bullet point, every insight is set via `textContent` on a freshly created DOM element.

### 3. XSS Prevention in Page Highlighting

**Decision:** Highlights are applied by walking text nodes with `TreeWalker` and wrapping matches using `document.createElement("mark")` + `mark.textContent`.

**Why:** The highlight phrases come from AI output. We never use `innerHTML` or `insertAdjacentHTML` with this data. The `TreeWalker` approach processes raw text nodes — there is no HTML parsing involved, making injection impossible regardless of what the AI returns.

### 4. Message Validation

**Decision:** Both `background.js` and `content.js` validate incoming messages before acting.

- `background.js` checks `sender.id === chrome.runtime.id` (only accept messages from our own extension)
- Both scripts check `request.action` is a known string
- `background.js` validates `content` is a non-empty string and `url` is a string
- `content.js` validates `phrases` is an array of strings and caps each phrase length at 200 characters

**Why:** Malicious pages could attempt to spoof messages to content scripts. Strict validation ensures unexpected messages are silently ignored.

### 5. Minimal Permissions

**Decision:** The manifest requests only `activeTab`, `scripting`, and `storage`.

- `activeTab` (not `tabs`) — only grants access to the current active tab when the user explicitly clicks the extension, not all open tabs
- `scripting` — required to inject content scripts programmatically
- `storage` — required for summary caching

We explicitly do **not** request: `tabs` (broad tab access), `cookies`, `history`, `bookmarks`, `identity`, or `<all_urls>` in `permissions` (only in `content_scripts` matches and `host_permissions` for the API endpoint).

### 6. Input Sanitization

**Decision:** `sanitizeText()` in `background.js` strips HTML tags from all AI-returned strings before they leave the background worker.

**Why:** This is a belt-and-suspenders measure. Even if the AI ignores instructions and returns HTML-like strings, they are stripped to plain text before reaching `popup.js`. Combined with the `textContent`-only rendering in the popup, there is a two-layer defense against any HTML injection.

---

## Trade-offs

| Decision | Chosen Approach | Alternative | Reason for Choice |
|---|---|---|---|
| API key storage | `background.js` service worker | Backend proxy server | Simpler setup for local/dev use; proxy is better for production |
| AI model | GPT-4o-mini | GPT-4o, Claude, Gemini | Best balance of speed, cost, and quality for summarization |
| Content extraction | Manual DOM heuristics | Mozilla Readability.js | No external dependencies; keeps extension self-contained |
| Caching | `chrome.storage.local` with 1hr TTL | No cache / IndexedDB | Appropriate for moderate use; prevents redundant API calls |
| Highlight implementation | TreeWalker + text nodes | Injecting `<mark>` via innerHTML regex | Eliminates XSS risk entirely; handles nested DOM correctly |
| Summary format | Structured JSON prompt | Free-form text | Enables reliable parsing and structured UI rendering |
| Popup width | 400px fixed | Responsive/variable | Chrome popup UI works best with a defined width |

---

## Project Structure

```
ai-page-summarizer/
├── manifest.json        # MV3 extension manifest
├── background.js        # Service worker — AI API calls, caching, rate limiting
├── content.js           # Page content extraction and highlight injection
├── popup.html           # Extension popup UI
├── popup.js             # Popup logic and state management
├── icons/
│   ├── icon16.png       # Toolbar icon
│   ├── icon48.png       # Extensions page icon
│   └── icon128.png      # Chrome Web Store / install icon
└── README.md            # This file
```

---

## Demo

> See `demo.mp4` in the repository root for a 2–5 minute walkthrough of installation, usage on an article page, and the highlight feature.
