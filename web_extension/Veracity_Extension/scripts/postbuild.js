/**
 * postbuild.js — Extension dist builder
 *
 * Run after `npm run export`. Produces web_extension/Veracity_Extension/dist/ from
 * Next.js output: rewrites _next → next for Chrome, injects CSP and panel loader
 * into HTML, copies public assets and inlines auth + panel UI into panel.js.
 * Panel lifecycle: DOMContentLoaded → loadConfig → syncAuthUI (auth gate) →
 * renderAppScreen (AI fact verification only) or landing; the verify flow talks
 * to the backend via background script messaging.
 */
(function () {
const fs = require("fs");
const path = require("path");

const root = process.cwd();
const out = path.join(root, "out");
const dist = path.join(root, "dist");

if (fs.existsSync(dist)) {
  fs.rmSync(dist, { recursive: true, force: true });
}

// --- Path and CSP helpers (Chrome disallows _next in paths) ---
const rewritePaths = (content) =>
  content
    .replace(/\/_next\//g, "/next/")
    .replace(/\.\/_next\//g, "./next/")
    .replace(/"\/_next\//g, '"/next/')
    .replace(/'\/_next\//g, "'/next/")
    .replace(/"\/next\//g, '"./next/')
    .replace(/'\/next\//g, "'./next/")
    .replace(/_next\//g, "next/");

const upsertCspMeta = (content, cspString) => {
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${cspString}">`;
  if (content.includes("Content-Security-Policy")) {
    return content.replace(
      /<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i,
      cspTag
    );
  }
  const viewport =
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>';
  if (content.includes(viewport)) {
    return content.replace(viewport, `${viewport}${cspTag}`);
  }
  if (content.includes("<head>")) {
    return content.replace("<head>", `<head>${cspTag}`);
  }
  return `${cspTag}${content}`;
};

const simpleCsp =
  "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self' https://www.veri-fact.ai https://api.veri-fact.ai https://veri-fact.ca.auth0.com;";

const copyRecursive = (src, dest) => {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    fs.readdirSync(src).forEach((entry) => {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    });
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
};

// --- Assemble dist: use existing out/ or synthesize from .next/server/pages ---
if (!fs.existsSync(out)) {
  const pagesDir = path.join(root, ".next", "server", "pages");
  const staticDir = path.join(root, ".next", "static");
  if (!fs.existsSync(pagesDir)) {
    throw new Error("expected out/ after build");
  }
  fs.mkdirSync(out, { recursive: true });
  copyRecursive(path.join(pagesDir, "index.html"), path.join(out, "index.html"));
  copyRecursive(path.join(pagesDir, "404.html"), path.join(out, "404.html"));
  copyRecursive(staticDir, path.join(out, "_next", "static"));
  const publicDir = path.join(root, "public");
  copyRecursive(path.join(publicDir, "manifest.json"), path.join(out, "manifest.json"));
  copyRecursive(path.join(publicDir, "background.js"), path.join(out, "background.js"));
  copyRecursive(path.join(publicDir, "content.js"), path.join(out, "content.js"));
  copyRecursive(path.join(publicDir, "icons"), path.join(out, "icons"));
  copyRecursive(path.join(publicDir, "config.json"), path.join(out, "config.json"));
  copyRecursive(path.join(publicDir, "sources.json"), path.join(out, "sources.json"));
}

// Rename out -> dist
fs.renameSync(out, dist);

// Copy webapp hero stylesheet into dist for the landing hero
const heroCssSrc = path.join(root, "styles", "webapp-hero.css");
const heroCssDest = path.join(dist, "webapp-hero.css");
if (fs.existsSync(heroCssSrc)) {
  fs.copyFileSync(heroCssSrc, heroCssDest);
}

// Copy global resets/tokens as plain CSS (replaces Next's compiled, minified CSS bundle)
const globalsCssSrc = path.join(root, "styles", "globals.css");
if (fs.existsSync(globalsCssSrc)) {
  fs.copyFileSync(globalsCssSrc, path.join(dist, "globals.css"));
}
const shellCssSrc = path.join(root, "public", "panel-shell.css");
if (fs.existsSync(shellCssSrc)) {
  fs.copyFileSync(shellCssSrc, path.join(dist, "panel-shell.css"));
}

// Copy the source picker catalog into dist (read at runtime by the panel)
const sourcesJsonSrc = path.join(root, "public", "sources.json");
if (fs.existsSync(sourcesJsonSrc)) {
  fs.copyFileSync(sourcesJsonSrc, path.join(dist, "sources.json"));
}

// Copy panel stylesheet into dist (plain CSS for panel.js UI)
const panelCssSrc = path.join(root, "public", "panel.css");
const panelCssDest = path.join(dist, "panel.css");
if (fs.existsSync(panelCssSrc)) {
  fs.copyFileSync(panelCssSrc, panelCssDest);
}

// Rename _next -> next inside dist
const legacyNext = path.join(dist, "_next");
const renamedNext = path.join(dist, "next");
if (fs.existsSync(legacyNext)) {
  if (fs.existsSync(renamedNext)) {
    fs.rmSync(renamedNext, { recursive: true, force: true });
  }
  fs.renameSync(legacyNext, renamedNext);
}

const targets = [
  path.join(dist, "index.html"),
  path.join(dist, "404.html"),
  path.join(dist, "index.txt"),
  path.join(dist, "manifest.json"),
];

// --- Rewrite HTML: replace body with root + panel.js, inject styles and CSP ---
targets.forEach((file) => {
  if (!fs.existsSync(file)) return;
  const data = fs.readFileSync(file, "utf8");
  let updated = rewritePaths(data);
  if (file.endsWith(".html")) {
    updated = updated.replace(/<script[\s\S]*?<\/script>/g, "");
    // Drop Next asset references (dist/next is deleted below; Web Store rejects minified bundles)
    updated = updated.replace(/<link[^>]*href="[^"]*next\/[^"]*"[^>]*\/?>/g, "");
    updated = updated.replace(/<noscript[^>]*data-n-css[^>]*>[\s\S]*?<\/noscript>/g, "");
    updated = updated.replace(
      /<body[^>]*>[\s\S]*<\/body>/i,
      '<body><div id="root"></div><script src="./panel.js" defer></script></body>'
    );
    updated = updated.replace(
      "<head>",
      '<head><link rel="stylesheet" href="./panel.css"><link rel="stylesheet" href="./webapp-hero.css">' +
        '<link rel="stylesheet" href="./globals.css"><link rel="stylesheet" href="./panel-shell.css">'
    );
    updated = upsertCspMeta(
      updated,
      `default-src 'self'; ${simpleCsp} style-src 'self' 'unsafe-inline'; base-uri 'self';`
    );
  }
  fs.writeFileSync(file, updated);
});

// --- Manifest: CSP and host_permissions from public/manifest.json ---
const manifestPath = path.join(dist, "manifest.json");
if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const publicManifestPath = path.join(root, "public", "manifest.json");
  const publicManifest = fs.existsSync(publicManifestPath)
    ? JSON.parse(fs.readFileSync(publicManifestPath, "utf8"))
    : null;
  manifest.content_security_policy = manifest.content_security_policy || {};
  manifest.content_security_policy.extension_pages =
    publicManifest?.content_security_policy?.extension_pages || simpleCsp;
  if (publicManifest?.host_permissions) {
    manifest.host_permissions = publicManifest.host_permissions;
  }
  if (manifest.web_accessible_resources) {
    manifest.web_accessible_resources = manifest.web_accessible_resources.map((entry) => {
      if (entry.resources) {
        entry.resources = entry.resources.filter((res) => !/^_?next\//.test(res));
      }
      return entry;
    });
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

// --- Auth module inlined into panel.js (PKCE + JWKS); no separate script tag ---
const authJsPath = path.join(root, "src", "lib", "auth.js");
const authJs = fs.existsSync(authJsPath) ? fs.readFileSync(authJsPath, "utf8") : "";

/**
 * Panel script template. Injected into dist/panel.js after auth.
 * Flow: load config → syncAuthUI (if authenticated render the verification panel, else landing) →
 * verify claim via background VERIFY_CLAIM → render score, summary and sources.
 */
const panelJs = `document.addEventListener('DOMContentLoaded', () => {
  const root = document.getElementById('root');
  try {
  let API_URL = '';
  let AUTH0_CLIENT_ID = '';
  let authError = null;
  let currentSourceIndex = 0;
  let isVerifying = false;
  let lastClaimText = '';
  let lastVerifiedClaim = '';
  let lastFactCheck = null;
  let lastAnalysisResult = null;
  let sourceCatalog = [];
  let preferredDomains = [];
  let inputMode = 'text';
  let selectedMediaFile = null;
  let selectedMediaUrl = '';
  let lastMediaResult = null;
  let recentChecks = [];
  // Claim decomposition. A non-empty statement list, or a non-null reason, means the
  // confirm card is on screen and NO claim has been created yet.
  let pendingOriginalText = '';
  let pendingProcessedText = '';
  let pendingStatements = [];
  let pendingSelectedId = null;
  let pendingReason = null;
  let pendingEditingId = null;
  const normalizeError = (err) => {
    if (!err) return 'Something went wrong. Please try again.';
    if (typeof err === 'string') return err;
    if (err instanceof Error) return err.message || 'Something went wrong. Please try again.';
    if (typeof err === 'object') {
      try {
        return (
          err.error_description ||
          err.message ||
          JSON.stringify(err)
        );
      } catch {
        return 'Something went wrong. Please try again.';
      }
    }
    return 'Something went wrong. Please try again.';
  };

  const setInlineMessage = (msg) => {
    const inline = document.getElementById('authErrorDisplay') || root?.querySelector('#authStatusText');
    if (inline) inline.textContent = msg || '';
  };

  const setAuthStatus = (msg) => {
    const statusEl = root?.querySelector('#authStatusText') || document.getElementById('authStatusText');
    if (statusEl) statusEl.textContent = msg || '';
  };

  /** Show Verifying pill when active === true; remove from DOM when active === false. */
  const toggleVerifyingUI = (active) => {
    if (active) {
      const container = root?.querySelector('#verifyingStatusContainer');
      if (!container || container.querySelector('#statusChip')) return;
      const pill = document.createElement('span');
      pill.id = 'statusChip';
      pill.className = 'statusChip status--verifying';
      pill.setAttribute('aria-live', 'polite');
      pill.innerHTML = '<span class="statusChip-icon" aria-hidden="true"></span><span class="statusChip-text">Verifying</span>';
      container.appendChild(pill);
    } else {
      const chip = root?.querySelector('#statusChip');
      if (chip) chip.remove();
    }
  };

  /** Single source of truth: set isVerifying and show/remove Verifying pill. */
  const setVerifying = (active) => {
    isVerifying = !!active;
    toggleVerifyingUI(active);
    updateVerifyButtonState();
  };

  const updateVerifyButtonState = () => {
    const verifyBtn = root?.querySelector('#verifyBtn');
    if (!verifyBtn) return;
    if (isVerifying) { verifyBtn.disabled = true; return; }
    // While the confirm card is open, Verify would only re-run extraction on the same
    // text; the card's own buttons are the way forward. Back re-enables this.
    if (confirmCardIsOpen()) { verifyBtn.disabled = true; return; }
    if (inputMode === 'image') {
      verifyBtn.disabled = !selectedMediaFile;
      return;
    }
    const claimInput = root?.querySelector('#claimInput');
    const trimmed = (claimInput?.value || '').trim();
    verifyBtn.disabled = trimmed.length === 0 || trimmed === lastVerifiedClaim;
  };

  const escapeHtml = (value) => {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  };

  let currentUserId = null;
  const parseJwtSub = (token) => {
    if (!token || typeof token !== 'string') return null;
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      return payload.sub != null ? String(payload.sub) : null;
    } catch (_) {
      return null;
    }
  };

  /**
   * Source preferences.
   *
   * The catalog ships as public/sources.json; the selection lives in
   * chrome.storage.local. It is sent with every claim so retrieval can prioritise
   * those domains, and is used locally to order and mark the evidence shown.
   * An empty selection means "no preference" and leaves retrieval untouched.
   */
  const SOURCE_PREFS_KEY = 'veracity_preferred_domains';

  const loadSourceCatalog = async () => {
    try {
      const res = await fetch(chrome.runtime.getURL('sources.json'));
      const data = await res.json();
      sourceCatalog = Array.isArray(data && data.categories) ? data.categories : [];
    } catch (_) {
      sourceCatalog = [];
    }
  };

  const loadPreferredDomains = () => new Promise((resolve) => {
    try {
      chrome.storage.local.get([SOURCE_PREFS_KEY], (res) => {
        const stored = res && res[SOURCE_PREFS_KEY];
        resolve(Array.isArray(stored) ? stored : []);
      });
    } catch (_) {
      resolve([]);
    }
  });

  const savePreferredDomains = (domains) => new Promise((resolve) => {
    const payload = {};
    payload[SOURCE_PREFS_KEY] = domains;
    try {
      chrome.storage.local.set(payload, () => resolve());
    } catch (_) {
      resolve();
    }
  });

  /** Host for a source, preferring the backend's domain record over parsing the URL. */
  const hostFromSource = (source) => {
    const direct = (source && source.domain && source.domain.domain_name) || (source && source.domain_name);
    if (direct) return String(direct).toLowerCase().replace(/^www\./, '');
    const raw = (source && (source.url || source.link)) || '';
    try {
      return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
    } catch (_) {
      return '';
    }
  };

  const isPreferredSource = (source) => {
    const host = hostFromSource(source);
    if (!host || preferredDomains.length === 0) return false;
    return preferredDomains.some((d) => {
      const dd = String(d).toLowerCase();
      return host === dd || host.endsWith('.' + dd);
    });
  };

  /** Stable partition: chosen domains first, search order kept within each group. */
  const prioritizeSources = (sources) => {
    if (!Array.isArray(sources) || preferredDomains.length === 0) return sources || [];
    const preferred = [];
    const rest = [];
    sources.forEach((x) => { (isPreferredSource(x) ? preferred : rest).push(x); });
    return preferred.concat(rest);
  };

  const getCredibilityPercent = (source, index, mode) => {
    if (mode === 'test') {
      const mockValues = [93, 88, 79, 91, 85];
      return mockValues[index] ?? 93;
    }
    const raw =
      source?.credibility ??
      source?.credibility_score ??
      source?.reliability ??
      source?.score;
    if (raw === null || raw === undefined) return null;
    const parsed = typeof raw === 'string' ? parseFloat(raw) : Number(raw);
    if (!Number.isFinite(parsed)) return null;
    const normalized = parsed >= 0 && parsed <= 1 ? parsed * 100 : parsed;
    return Math.round(Math.max(0, Math.min(100, normalized)));
  };

  const extractSources = (result) => {
    const candidates = [
      result?.sources,
      result?.citations,
      result?.references,
      result?.source_list,
      result?.data?.sources,
      result?.analysis?.sources,
    ];
    const match = candidates.find((item) => Array.isArray(item));
    return match || [];
  };

  const renderSources = (sources, mode, activeIndex) => {
    if (!Array.isArray(sources) || sources.length === 0) return '';
    const safeIndex = Math.max(0, Math.min(sources.length - 1, activeIndex || 0));
    const source = sources[safeIndex] || {};
    const credibility = getCredibilityPercent(source, safeIndex, mode);
    const title = source?.title || source?.name || ('Source ' + (safeIndex + 1));
    const snippet = source?.snippet || source?.summary || '';
    const url = source?.url || source?.link || '';
    const displayUrl = url && url.length > 35 ? url.substring(0, 35) + '...' : url;
    const credibilityHtml = credibility === null
      ? ''
      : '<div class="sourceCredibilityPill">Credibility: ' + credibility + '%</div>';
    const preferredHtml = isPreferredSource(source)
      ? '<div class="sourcePreferredPill" title="From a source you chose">Your source</div>'
      : '';
    const contentHtml =
      '<div class="sourceCard">' +
        preferredHtml +
        credibilityHtml +
        '<div class="sourceHeading">' + escapeHtml(title) + '</div>' +
        (snippet ? '<div class="sourcesDescription">' + escapeHtml(snippet) + '</div>' : '') +
        (displayUrl ? '<div class="sourceName">' + escapeHtml(displayUrl) + '</div>' : '') +
      '</div>';
    const wrappedCard = url
      ? '<a class="sourceCardLink" href="' + escapeHtml(url) + '" target="_blank" rel="noreferrer noopener">' + contentHtml + '</a>'
      : contentHtml;
    const showArrows = sources.length > 1;
    return (
      '<div class="sourcesCarousel">' +
        (showArrows
          ? '<button class="carouselNavButton carouselNavButtonLeft" data-direction="prev" type="button" aria-label="Previous source">' +
              '<svg class="carouselChevron" viewBox="0 0 20 20" aria-hidden="true" focusable="false">' +
                '<path d="M12.5 4.5L7.5 10l5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />' +
              '</svg>' +
            '</button>'
          : '') +
        '<div class="sourceCardWrapper">' +
          '<div class="sourceTopText"><span class="sourceNumberBlock">Source ' + (safeIndex + 1) + '</span></div>' +
          wrappedCard +
        '</div>' +
        (showArrows
          ? '<button class="carouselNavButton carouselNavButtonRight" data-direction="next" type="button" aria-label="Next source">' +
              '<svg class="carouselChevron" viewBox="0 0 20 20" aria-hidden="true" focusable="false">' +
                '<path d="M7.5 4.5L12.5 10l-5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />' +
              '</svg>' +
            '</button>'
          : '') +
      '</div>'
    );
  };

  const renderSourcesInto = (mount, sources, mode) => {
    if (!mount) return;
    if (!Array.isArray(sources) || sources.length === 0) {
      mount.innerHTML = '';
      return;
    }
    const update = () => {
      mount.innerHTML = renderSources(sources, mode, currentSourceIndex);
      const prevBtn = mount.querySelector('[data-direction="prev"]');
      const nextBtn = mount.querySelector('[data-direction="next"]');
      prevBtn?.addEventListener('click', () => {
        currentSourceIndex = (currentSourceIndex - 1 + sources.length) % sources.length;
        update();
      });
      nextBtn?.addEventListener('click', () => {
        currentSourceIndex = (currentSourceIndex + 1) % sources.length;
        update();
      });
    };
    update();
  };

  const setScore = (score, { summary, headline, subhead, result, claim_id, analysis_id } = {}) => {
    const mount = root?.querySelector('#resultMount');
    if (!mount) return;

    if (!Number.isFinite(score)) {
      lastFactCheck = null;
      mount.innerHTML = '';
      return;
    }

    const sources = prioritizeSources(extractSources(result));
    currentSourceIndex = 0;
    const clamped = Math.max(0, Math.min(100, parseFloat(score)));
    const deg = clamped * 3.6;
    lastFactCheck = {
      claim: lastClaimText,
      score: Number(score),
      headline,
      subhead,
      summary,
      sources,
      result,
      claim_id,
      analysis_id,
    };
    const bucket =
      clamped >= 85
        ? { h: 'The claim is highly reliable,', s: 'you can share with your network.' }
        : clamped >= 60
        ? { h: 'The claim is fairly reliable,', s: 'consider sharing with light caution.' }
        : clamped >= 40
        ? { h: 'The claim is uncertain,', s: 'seek additional verification.' }
        : { h: 'The claim is likely unreliable,', s: 'avoid sharing without verification.' };

    const cardHtml =
      '<div class="reliabilityCard" id="scoreBox">' +
        '<div class="reliabilityGrid">' +
          '<div class="reliabilityGauge">' +
            '<div class="reliabilityGaugeRing" style="--score-value:' + clamped + '; --score-deg:' + deg + 'deg;"></div>' +
            '<div class="reliabilityGaugeInner">' +
              '<div class="reliabilityGaugeLabel">Reliability</div>' +
              '<div class="reliabilityValue" id="scoreValue">' + clamped + '%</div>' +
            '</div>' +
          '</div>' +
          '<div class="reliabilityCopy">' +
            '<div class="reliabilityHeadline" id="scoreHeadline">' + (headline || bucket.h) + '</div>' +
            '<div class="reliabilitySubhead" id="scoreSubhead">' + (subhead || bucket.s) + '</div>' +
            (summary
              ? '<div class="reliabilitySummaryWrap">' +
                  '<div class="reliabilitySummary summaryCollapsed" id="scoreSummary">' + summary + '</div>' +
                  '<button type="button" class="summaryToggle" id="summaryToggle">Read more</button>' +
                '</div>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>';

    mount.innerHTML = cardHtml + '<div id="sourcesMount"></div>';
    const summaryEl = mount.querySelector('#scoreSummary');
    const toggleBtn = mount.querySelector('#summaryToggle');
    if (summaryEl && toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        const collapsed = summaryEl.classList.contains('summaryCollapsed');
        if (collapsed) {
          summaryEl.classList.remove('summaryCollapsed');
          toggleBtn.textContent = 'Read less';
        } else {
          summaryEl.classList.add('summaryCollapsed');
          toggleBtn.textContent = 'Read more';
        }
      });
    }
    const sourcesMount = mount.querySelector('#sourcesMount');
    if (sourcesMount && sources.length > 0) {
      renderSourcesInto(sourcesMount, sources, 'real');
    }
  };
  const finalizeVerification = () => {
    setVerifying(false);
    lastVerifiedClaim = lastClaimText;
  };


  const detectLanguage = () => {
    const lang = navigator.language || '';
    if (lang.toLowerCase().startsWith('fr')) return 'french';
    return 'english';
  };

  const ensureAccessToken = async () => {
    const token = await (typeof VeracityAuth !== 'undefined' ? VeracityAuth.getAccessToken() : Promise.resolve(null));
    if (token) {
      if (currentUserId == null && API_URL) {
        try {
          const res = await sendBackgroundMessage({ type: 'GET_ME', apiUrl: API_URL, accessToken: token });
          if (res && res.success && (res.id != null || (res.user && res.user.id != null))) {
            currentUserId = res.id ?? res.user?.id ?? null;
          }
        } catch (_) {}
      }
      if (currentUserId == null) {
        const sub = parseJwtSub(token);
        if (sub) currentUserId = sub;
      }
      return token;
    }
    return await (typeof VeracityAuth !== 'undefined' ? VeracityAuth.login() : Promise.reject(new Error('Auth not loaded')));
  };

  const sendBackgroundMessage = (msg) => {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (response) => {
        if (chrome.runtime.lastError) resolve({ success: false, error: chrome.runtime.lastError.message });
        else resolve(response || { success: false });
      });
    });
  };

  // --- Claim decomposition -------------------------------------------------
  //
  // The user's text goes to the backend first, which returns the factual statements
  // it can find. Nothing is created yet: the card below is where the user confirms
  // which statement was meant, and only then does a claim exist.

  const clearPendingConfirm = () => {
    pendingOriginalText = '';
    pendingProcessedText = '';
    pendingStatements = [];
    pendingSelectedId = null;
    pendingReason = null;
    pendingEditingId = null;
  };

  /** True while the confirm card owns the flow and no claim has been created. */
  const confirmCardIsOpen = () => pendingStatements.length > 0 || pendingReason !== null;

  const CONFIRM_NOTICE = {
    no_claims: 'I could not find a verifiable factual statement in your text. You can try rephrasing it, or check your text as-is.',
    too_long: 'Your text is too long to analyse in one go. Please shorten it, or check your text as-is.',
    llm_error: 'Something went wrong while reading your text. You can try again, or check your text as-is.',
    error: 'Something went wrong while reading your text. You can try again, or check your text as-is.',
  };

  const closeConfirmCard = () => {
    clearPendingConfirm();
    const mount = root?.querySelector('#resultMount');
    if (mount) mount.innerHTML = '';
    updateVerifyButtonState();
  };

  /**
   * Draw the confirm card into #resultMount.
   *
   * Rebuilt purely from pending* state, because renderAppScreen() has to call this
   * again after a focus re-render wipes the panel. Statement text is model output
   * derived from whatever page the user was reading, so every value is escaped —
   * never interpolated raw.
   */
  const renderConfirmCard = () => {
    const mount = root?.querySelector('#resultMount');
    if (!mount) return;

    let body;
    if (pendingStatements.length > 0) {
      const rows = pendingStatements.map((statement) => {
        const id = escapeHtml(statement.id);
        if (pendingEditingId === statement.id) {
          return '<div class="claimConfirm-row">'
            + '<textarea class="claimConfirm-editArea" rows="3" aria-label="Edit the statement">'
            + escapeHtml(statement.text)
            + '</textarea>'
            + '<div class="claimConfirm-rowActions">'
            + '<button type="button" class="claimConfirm-smallPrimary" data-action="save-edit" data-id="' + id + '">Save</button>'
            + '<button type="button" class="claimConfirm-smallSecondary" data-action="cancel-edit">Cancel</button>'
            + '</div>'
            + '</div>';
        }
        const active = statement.id === pendingSelectedId;
        return '<div class="claimConfirm-row">'
          + '<button type="button" role="radio" aria-checked="' + (active ? 'true' : 'false') + '"'
          + ' class="claimConfirm-statement' + (active ? ' claimConfirm-statement--active' : '') + '"'
          + ' data-action="select" data-id="' + id + '">'
          + '<span class="claimConfirm-text">' + escapeHtml(statement.text) + '</span>'
          + '</button>'
          + '<button type="button" class="claimConfirm-editBtn" data-action="edit" data-id="' + id + '">Edit</button>'
          + '</div>';
      }).join('');

      const canConfirm = !!pendingSelectedId && pendingEditingId === null;
      body = '<p class="claimConfirm-heading">Here is what I found in your text. Select the statement you would like me to verify:</p>'
        + '<div class="claimConfirm-list" role="radiogroup" aria-label="Statements found in your text">' + rows + '</div>'
        + '<div class="claimConfirm-actions">'
        + '<button type="button" class="claimConfirm-secondary" data-action="back">Back</button>'
        + '<button type="button" class="claimConfirm-primary" data-action="confirm"' + (canConfirm ? '' : ' disabled') + '>Verify this statement</button>'
        + '</div>';
    } else {
      body = '<p class="claimConfirm-heading">' + (CONFIRM_NOTICE[pendingReason] || CONFIRM_NOTICE.error) + '</p>'
        + '<div class="claimConfirm-actions">'
        + '<button type="button" class="claimConfirm-secondary" data-action="back">Back</button>'
        + '<button type="button" class="claimConfirm-primary" data-action="check-as-is">Check my text as-is</button>'
        + '</div>';
    }

    mount.innerHTML = '<div class="claimConfirm-card">' + body + '</div>';

    mount.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        const id = btn.getAttribute('data-id');
        if (action === 'select') {
          pendingSelectedId = id;
          renderConfirmCard();
        } else if (action === 'edit') {
          pendingEditingId = id;
          pendingSelectedId = id;
          renderConfirmCard();
        } else if (action === 'cancel-edit') {
          pendingEditingId = null;
          renderConfirmCard();
        } else if (action === 'save-edit') {
          // An edit goes back through extraction rather than straight to the claim:
          // the user may have rewritten the statement into an opinion, or into two
          // separate facts, and the card must show what actually survived.
          const area = mount.querySelector('.claimConfirm-editArea');
          const edited = (area && area.value ? area.value : '').trim();
          if (!edited) return;
          pendingEditingId = null;
          runExtractionStep(edited);
        } else if (action === 'confirm') {
          const chosen = pendingStatements.filter((s) => s.id === pendingSelectedId)[0];
          if (!chosen) return;
          const context = pendingOriginalText;
          closeConfirmCard();
          runClaim(chosen.text, context);
        } else if (action === 'check-as-is') {
          // Whatever the last extraction attempt actually saw — which after an edit is
          // the edited text, not the original paste. The original still travels as
          // context so the analysis keeps the full surrounding text.
          const context = pendingOriginalText;
          const claim = pendingProcessedText || pendingOriginalText;
          closeConfirmCard();
          runClaim(claim, context);
        } else if (action === 'back') {
          // Leaves the textarea alone so the user can edit and resubmit; clearing the
          // card re-enables the Verify button, which confirmCardIsOpen() had disabled.
          closeConfirmCard();
        }
      });
    });
  };

  /**
   * Run one extraction pass and show the card for its result.
   *
   * Shared by the initial submission and by every edit-save — the semantics are the
   * same, only the input differs.
   */
  const runExtractionStep = async (text) => {
    pendingProcessedText = text;
    pendingEditingId = null;
    setVerifying(true);

    let res = null;
    try {
      const token = await ensureAccessToken();
      if (token) {
        res = await sendBackgroundMessage({
          type: 'EXTRACT_CLAIMS',
          text,
          language: detectLanguage(),
          accessToken: token,
          apiUrl: API_URL,
        });
      }
    } catch (_) {
      res = null;
    }

    // Every failure — transport, auth, or a response we cannot read — ends in the same
    // notice with the same two escape buttons as "found nothing"; only the wording
    // differs. There is deliberately no dead end here.
    const statements = (res && res.success === true && Array.isArray(res.statements)) ? res.statements : [];
    pendingStatements = statements;
    if (statements.length > 0) {
      pendingSelectedId = statements[0].id;
      pendingReason = null;
    } else {
      pendingSelectedId = null;
      const reason = (res && res.success === true) ? res.reason : 'error';
      pendingReason = (!reason || reason === 'ok') ? 'no_claims' : reason;
    }

    // Cleared before the card renders so confirmCardIsOpen() is already true when
    // updateVerifyButtonState() runs.
    setVerifying(false);
    renderConfirmCard();
  };

  /**
   * Create the claim and run it end to end.
   *
   * The context argument is the text the claim was drawn from, so the analysis is
   * generated with the real surrounding text rather than a placeholder.
   */
  const runClaim = async (claimText, context) => {
    if (isVerifying) return;
    setVerifying(true);

    const authStatusText = root?.querySelector('#authStatusText');

    let token;
    try {
      token = await ensureAccessToken();
    } catch (err) {
      const msg = 'Something went wrong. Please try again.';
      setInlineMessage(msg);
      if (authStatusText) authStatusText.textContent = msg;
      finalizeVerification();
      return;
    }

    if (!token) {
      const msg = 'Please sign in to verify claims.';
      if (authStatusText) authStatusText.textContent = msg;
      setInlineMessage(msg);
      finalizeVerification();
      return;
    }

    chrome.runtime.sendMessage(
      {
        type: 'VERIFY_CLAIM',
        claimText,
        context,
        language: detectLanguage(),
        accessToken: token,
        apiUrl: API_URL,
        preferredDomains,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          const msg = 'Something went wrong. Please try again.';
          setInlineMessage(msg);
          if (authStatusText) authStatusText.textContent = msg;
          finalizeVerification();
          return;
        }
        if (!response || response.success !== true) {
          const msg = 'Something went wrong. Please try again.';
          setInlineMessage(msg);
          if (authStatusText) authStatusText.textContent = msg;
          finalizeVerification();
          return;
        }
        const score = Math.round((response.veracity_score || 0) * 100);
        const summary = response.analysis_text || '';
        const result = { sources: Array.isArray(response.sources) ? response.sources : [] };
        const claim_id = response.claim_id ?? null;
        const analysis_id = response.analysis_id ?? null;
        setScore(score, { summary, result, claim_id, analysis_id });
        lastAnalysisResult = { claim: claimText, score, summary, result, claim_id, analysis_id };
        pushHistory({ kind: 'text', label: claimText, score, payload: lastAnalysisResult });
        finalizeVerification();
      }
    );
  };

  /**
   * Single public verification entry point for all flows.
   *
   * Callers:
   * - Verify button (no argument → read from textarea)
   * - Context menu “Send to Veracity” (passes selected text)
   *
   * Responsibilities:
   * - Guard against concurrent runs via isVerifying
   * - Normalize + persist claim text and reset result UI
   * - Enforce auth and API configuration
   * - Decompose the text and hand over to the confirm card; runClaim() takes it from
   *   there once the user has picked a statement
   * - Every exit path either calls finalizeVerification() or leaves the card in charge
   */
  const startVerification = async (claimTextOverride) => {
    // Ignore if a verification is already in progress.
    if (isVerifying) return;

    // Begin verification lifecycle: show Verifying pill and disable Verify button.
    setVerifying(true);

    const mount = root?.querySelector('#resultMount');
    const claimInput = root?.querySelector('#claimInput');
    const authStatusText = root?.querySelector('#authStatusText');

    // Normalize claim text: prefer explicit argument, otherwise read from textarea.
    let claimText = (typeof claimTextOverride === 'string'
      ? claimTextOverride
      : (claimInput?.value || '')
    ).trim();

    // Keep textarea in sync so UI looks identical for all entry points.
    if (claimInput) claimInput.value = claimText;

    lastClaimText = claimText;
    lastAnalysisResult = null;
    if (mount) mount.innerHTML = '';
    currentSourceIndex = 0;
    lastFactCheck = null;
    setScore(null);

    // Core verification flow. All completion paths must call finalizeVerification().
    if (!claimText) {
      if (authStatusText) authStatusText.textContent = 'Please enter a claim.';
      finalizeVerification();
      return;
    }

    const authed = typeof VeracityAuth !== 'undefined' && await VeracityAuth.isAuthenticated();
    if (!authed) {
      if (authStatusText) authStatusText.textContent = 'Please sign in to verify claims.';
      finalizeVerification();
      return;
    }

    if (authStatusText) authStatusText.textContent = '';

    const apiConfigured = API_URL && API_URL.indexOf('YOUR_API') === -1;
    if (!apiConfigured) {
      requestAnimationFrame(() => {
        setScore(85, {
          summary: 'Placeholder result for development. Configure API_URL for live verification.',
          headline: 'The claim is fairly reliable,',
          subhead: 'consider sharing with light caution.',
          result: {
            sources: [
              { title: 'Source 1', snippet: 'Placeholder for development.', credibility_score: 0.88 },
              { title: 'Source 2', snippet: 'Placeholder for development.', credibility_score: 0.79 },
            ],
          },
        });
        finalizeVerification();
      });
      return;
    }

    let token;
    try {
      token = await ensureAccessToken();
    } catch (err) {
      const msg = 'Something went wrong. Please try again.';
      setInlineMessage(msg);
      if (authStatusText) authStatusText.textContent = msg;
      finalizeVerification();
      return;
    }

    if (!token) {
      const msg = 'Please sign in to verify claims.';
      if (authStatusText) authStatusText.textContent = msg;
      setInlineMessage(msg);
      finalizeVerification();
      return;
    }

    // Drop anything left over from a previous run, then decompose. The claim itself
    // is created by runClaim() once the user has confirmed a statement.
    clearPendingConfirm();
    pendingOriginalText = claimText;
    await runExtractionStep(claimText);
  };

  const startWebAuthFlow = async () => {
    const statusEl = document.getElementById('authErrorDisplay');
    if (!AUTH0_CLIENT_ID) {
      const msg = 'Missing AUTH0_CLIENT_ID in config.json';
      authError = msg;
      if (statusEl) statusEl.textContent = msg;
      setAuthStatus(msg);
      await syncAuthUI();
      throw new Error(msg);
    }
    if (statusEl) statusEl.textContent = 'Opening sign-in…';
    try {
      const token = await (typeof VeracityAuth !== 'undefined' ? VeracityAuth.login() : Promise.reject(new Error('Auth not loaded')));
      if (statusEl) statusEl.textContent = '';
      await syncAuthUI();
      return token;
    } catch (err) {
      const fromAuth = err && (err.isCredentialError === true || (typeof err.message === 'string' && /access_denied|invalid_grant|wrong.*password|invalid credentials|username or password/i.test(err.message)));
      if (fromAuth) {
        authError = null;
        if (statusEl) statusEl.textContent = '';
        setAuthStatus('');
        setInlineMessage('');
      } else {
        authError = 'Something went wrong. Please try again.';
        if (statusEl) statusEl.textContent = authError;
        setAuthStatus(authError);
        setInlineMessage(authError);
      }
      if (typeof VeracityAuth !== 'undefined' && VeracityAuth.clearStoredTokens) {
        await VeracityAuth.clearStoredTokens();
      }
      await syncAuthUI();
      throw err;
    }
  };

  async function syncAuthUI() {
    if (!root) return;
    try {
      if (typeof VeracityAuth !== 'undefined' && VeracityAuth.isLoginInProgress && VeracityAuth.isLoginInProgress()) {
        renderLandingHero();
        return;
      }
      const ok = typeof VeracityAuth !== 'undefined' && await VeracityAuth.isAuthenticated();
      if (ok) {
        authError = null;
        await renderAppScreen();
      } else {
        renderLandingHero();
      }
    } catch {
      renderLandingHero();
    }
  }


  const renderLandingHero = () => {
    if (!root) return;
    root.innerHTML = '';
    root.innerHTML = \`
      <div class="Home_panel__UGulu">
        <div class="Home_authHero__qmmJW">
          <div class="textWrapper">
            <img src="./icons/icon128.png" alt="Veracity" width="80" height="80" />
            <h1 class="heading">Welcome to Veracity</h1>
            <h2 class="subheading">Navigate information with clarity and confidence guided by<span class="fancyText"> a conversational assistant.</span></h2>
            <p class="description">Sign up or log in to verify information and build trust with those you share it with.</p>
            <div id="authErrorDisplay" class="errorText" role="alert" style="margin-top:8px;min-height:1.2em;"></div>
            <button id="goToLoginBtn" class="loginButton" type="button">Log in</button>
            <p class="privacyLine">We strictly limit data collection to only what is essential for functionality—nothing more.</p>
            <p class="heroLinkLine">Need a larger scale? <a href="https://www.veri-fact.ai/" target="_blank" rel="noreferrer noopener">Visit Veracity Web Application</a></p>
          </div>
        </div>
      </div>
    \`;

    const authErrorEl = root.querySelector('#authErrorDisplay');
    if (authErrorEl) authErrorEl.textContent = authError || '';

    const goToLoginBtn = root.querySelector('#goToLoginBtn');
    goToLoginBtn?.addEventListener('click', async () => {
      authError = null;
      try {
        await startWebAuthFlow();
      } catch {}
    });
  };

  const truncateClaim = (text) => {
    const str = String(text || '').replace(/\\s+/g, ' ').trim();
    return str.length <= 84 ? str : str.slice(0, 84).trim() + '\u2026';
  };

  /** Same thresholds the result card uses, for the history badge. */
  const scoreBandClass = (score) => {
    const n = parseFloat(score);
    if (!Number.isFinite(n)) return '';
    if (n >= 85) return 'isReal';
    if (n >= 60) return '';
    if (n >= 40) return 'isUncertain';
    return 'isFake';
  };

  /* ---------------- recent checks ---------------- */

  /**
   * Recent checks, kept in chrome.storage.local.
   *
   * In-memory results only survive while the panel is open; closing the side panel
   * unloads the page and loses them. Persisting here means a check is still there
   * tomorrow, and lets the user page back through earlier ones.
   */
  const HISTORY_KEY = 'veracity_history';
  const HISTORY_MAX = 25;

  const loadHistory = () => new Promise((resolve) => {
    try {
      chrome.storage.local.get([HISTORY_KEY], (res) => {
        const stored = res && res[HISTORY_KEY];
        resolve(Array.isArray(stored) ? stored : []);
      });
    } catch (_) {
      resolve([]);
    }
  });

  const saveHistory = () => {
    const payload = {};
    payload[HISTORY_KEY] = recentChecks.slice(0, HISTORY_MAX);
    try {
      chrome.storage.local.set(payload, () => {});
    } catch (_) {}
  };

  const pushHistory = (entry) => {
    if (!entry) return;
    const withMeta = Object.assign({ id: String(Date.now()) + '_' + Math.random().toString(36).slice(2, 7), ts: Date.now() }, entry);
    recentChecks.unshift(withMeta);
    if (recentChecks.length > HISTORY_MAX) recentChecks.length = HISTORY_MAX;
    saveHistory();
    updateHistoryButton();
  };

  const relativeTime = (ts) => {
    const diff = Date.now() - (Number(ts) || 0);
    if (!Number.isFinite(diff) || diff < 0) return '';
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + 'm ago';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + 'h ago';
    const day = Math.floor(hr / 24);
    if (day < 7) return day + 'd ago';
    const d = new Date(Number(ts));
    return (d.getMonth() + 1) + '/' + d.getDate() + '/' + String(d.getFullYear()).slice(2);
  };

  /* ---------------- image verification ---------------- */

  /**
   * Reliability percentage from a media result.
   *
   * The detector returns reliability_score as an integer 0-100 and reliability as
   * the same value as a 0-1 float. Read the integer directly — never infer the
   * scale from magnitude, or a genuine score of 1 (1%, a near-certain fake) would
   * be read as a fraction and shown as 100%.
   */
  const mediaReliabilityPercent = (data) => {
    const score = parseFloat(data && data.reliability_score);
    if (Number.isFinite(score)) return Math.max(0, Math.min(100, Math.round(score)));
    const frac = parseFloat(data && data.reliability);
    if (Number.isFinite(frac)) return Math.max(0, Math.min(100, Math.round(frac * 100)));
    return null;
  };

  /** Band by the verdict text, so the colour always agrees with the words shown. */
  const verdictClass = (verdict) => {
    const v = String(verdict || '').toLowerCase();
    if (v.indexOf('fake') !== -1) return 'isFake';
    if (v.indexOf('uncertain') !== -1) return 'isUncertain';
    if (v.indexOf('real') !== -1) return 'isReal';
    return '';
  };

  const renderMediaResult = (data) => {
    const mount = root?.querySelector('#resultMount');
    lastMediaResult = data || null;
    if (!mount) return;
    if (!data) { mount.innerHTML = ''; return; }
    const score = mediaReliabilityPercent(data);
    const verdict = data.verdict || 'Result';
    const explanation = data.explanation || '';
    const deg = (score === null ? 0 : score) * 3.6;
    const gaugeHtml = score === null ? '' :
      '<div class="reliabilityGauge">' +
        '<div class="reliabilityGaugeRing" style="--score-value:' + score + '; --score-deg:' + deg + 'deg;"></div>' +
        '<div class="reliabilityGaugeInner">' +
          '<div class="reliabilityGaugeLabel">Reliability</div>' +
          '<div class="reliabilityValue">' + score + '%</div>' +
        '</div>' +
      '</div>';

    // The detector returns generators as [{ name, p }] ranked by probability. That
    // ranking is conditional on the media being fake, so on something judged real
    // the top entry is noise — only surface it once the verdict is not "real".
    // p_fake is deliberately not repeated here: the explanation above already states it.
    const factRows = [];
    const band = verdictClass(verdict);
    if (band !== 'isReal') {
      const gens = (Array.isArray(data.generators) ? data.generators : [])
        .map((g) => {
          if (typeof g === 'string') return { name: g, p: null };
          if (!g || typeof g !== 'object') return null;
          const name = g.name || g.label || g.generator || g.model;
          if (!name) return null;
          const prob = parseFloat(g.p !== undefined ? g.p : g.probability);
          return { name: String(name), p: Number.isFinite(prob) ? prob : null };
        })
        .filter(Boolean);
      if (gens.length) {
        const top = gens[0];
        const pct = top.p === null ? '' : ' ' + Math.round(Math.max(0, Math.min(1, top.p)) * 100) + '%';
        factRows.push('<div class="mediaFact"><span>Likely generator</span><b>' +
          escapeHtml(top.name) + escapeHtml(pct) + '</b></div>');
      }
    }
    if (Number.isFinite(parseFloat(data.n_frames)) && parseFloat(data.n_frames) > 1) {
      factRows.push('<div class="mediaFact"><span>Frames analysed</span><b>' +
        Math.round(parseFloat(data.n_frames)) + '</b></div>');
    }

    mount.innerHTML =
      '<div class="reliabilityCard">' +
        '<div class="reliabilityGrid">' +
          gaugeHtml +
          '<div class="reliabilityCopy">' +
            '<div class="reliabilityHeadline ' + verdictClass(verdict) + '">' + escapeHtml(verdict) + '</div>' +
            '<div class="reliabilitySubhead">' + escapeHtml(data.media_type === 'video' ? 'Video analysis' : 'Image analysis') + '</div>' +
            (explanation
              ? '<div class="reliabilitySummaryWrap">' +
                  '<div class="reliabilitySummary">' + escapeHtml(explanation) + '</div>' +
                '</div>'
              : '') +
          '</div>' +
        '</div>' +
        (factRows.length ? '<div class="mediaFacts">' + factRows.join('') + '</div>' : '') +
      '</div>';
  };

  /**
   * Verify the selected image.
   *
   * This one call goes straight from the panel rather than through background.js:
   * chrome.runtime messaging cannot carry a File, and multipart bodies have to be
   * built where the file lives. The manifest already allows api.veri-fact.ai in
   * connect-src and host_permissions.
   */
  const startMediaVerification = async () => {
    if (isVerifying) return;
    const status = root?.querySelector('#authStatusText');
    const mount = root?.querySelector('#resultMount');
    if (mount) mount.innerHTML = '';
    if (!selectedMediaFile) {
      if (status) status.textContent = 'Choose an image to verify.';
      return;
    }
    setVerifying(true);
    if (status) status.textContent = '';
    try {
      const authed = typeof VeracityAuth !== 'undefined' && await VeracityAuth.isAuthenticated();
      if (!authed) {
        if (status) status.textContent = 'Please sign in to verify images.';
        return;
      }
      if (!API_URL) {
        if (status) status.textContent = 'Something went wrong. Please try again.';
        return;
      }
      const token = await ensureAccessToken();
      const form = new FormData();
      form.append('file', selectedMediaFile);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 150000);
      let res;
      try {
        res = await fetch(API_URL + '/v1/media/verify', {
          method: 'POST',
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          body: form,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        let detail = '';
        try {
          const body = await res.json();
          if (body && typeof body.detail === 'string') detail = body.detail;
        } catch (_) {}
        if (status) {
          if (res.status === 400) {
            status.textContent = detail || 'That file type is not supported.';
          } else if (res.status === 413) {
            status.textContent = 'That image is too large to verify.';
          } else if (res.status === 502) {
            status.textContent = 'The image detector is unavailable right now. Please try again later.';
          } else {
            status.textContent = 'Could not verify this image. Please try again.';
          }
        }
        return;
      }
      const mediaData = await res.json();
      renderMediaResult(mediaData);
      pushHistory({
        kind: 'image',
        label: selectedMediaFile.name,
        score: mediaReliabilityPercent(mediaData),
        verdict: mediaData && mediaData.verdict,
        // Store only what the card renders. The response also carries frames and
        // mask straight from the detector, which can be large and are never shown;
        // keeping them would burn the extension's storage quota for nothing.
        payload: {
          media_type: mediaData.media_type,
          reliability_score: mediaData.reliability_score,
          reliability: mediaData.reliability,
          p_fake: mediaData.p_fake,
          verdict: mediaData.verdict,
          explanation: mediaData.explanation,
          generators: Array.isArray(mediaData.generators) ? mediaData.generators.slice(0, 3) : [],
          n_frames: mediaData.n_frames,
        },
      });
    } catch (err) {
      if (status) {
        status.textContent = (err && err.name === 'AbortError')
          ? 'Verifying took too long. Please try again.'
          : 'Could not verify this image. Please try again.';
      }
    } finally {
      setVerifying(false);
    }
  };

  /* ---------------- source picker (modal) ---------------- */

  const updateSourcesButton = () => {
    const btn = root?.querySelector('#sourcesOpenBtn');
    if (!btn) return;
    const n = preferredDomains.length;
    btn.innerHTML = 'Sources' + (n > 0 ? '<span class="sourcesCount">' + n + '</span>' : '');
    btn.setAttribute('title', n > 0
      ? ('Prioritising ' + n + ' chosen ' + (n === 1 ? 'source' : 'sources'))
      : 'Choose sources to prioritise');
  };

  const closeSourcesModal = () => {
    const modal = root?.querySelector('#sourcesModal');
    if (modal) modal.classList.remove('isOpen');
    document.removeEventListener('keydown', onSourcesKeydown);
    root?.querySelector('#sourcesOpenBtn')?.focus();
  };

  function onSourcesKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSourcesModal();
    }
  }

  /**
   * Source picker, opened as an overlay. Any number of domains may be chosen,
   * including none — an empty selection means no preference.
   */
  const openSourcesModal = () => {
    const modal = root?.querySelector('#sourcesModal');
    if (!modal) return;
    const draft = new Set(preferredDomains);

    const groupsHtml = sourceCatalog.map((cat, ci) => {
      const items = ((cat && cat.domains) || []).map((d, di) => {
        const id = 'srcOpt_' + ci + '_' + di;
        const checked = draft.has(d.domain) ? ' checked' : '';
        return '' +
          '<label class="sourceOption" for="' + id + '">' +
            '<input type="checkbox" id="' + id + '" class="sourceOptionInput" value="' + escapeHtml(d.domain) + '"' + checked + ' />' +
            '<span class="sourceOptionText">' +
              '<span class="sourceOptionLabel">' + escapeHtml(d.label || d.domain) + '</span>' +
              '<span class="sourceOptionDomain">' + escapeHtml(d.domain) + '</span>' +
            '</span>' +
          '</label>';
      }).join('');
      return '' +
        '<section class="sourceGroup">' +
          '<h3 class="sourceGroupTitle">' + escapeHtml(cat.name || 'Sources') + '</h3>' +
          '<div class="sourceGroupItems">' + items + '</div>' +
        '</section>';
    }).join('');

    modal.innerHTML =
      '<div class="modalScrim" data-close="1"></div>' +
      '<div class="modalDialog" role="dialog" aria-modal="true" aria-labelledby="sourcesModalTitle">' +
        '<div class="modalHead">' +
          '<h2 class="modalTitle" id="sourcesModalTitle">Your sources</h2>' +
          '<button class="modalClose" type="button" data-close="1" aria-label="Close">&times;</button>' +
        '</div>' +
        '<p class="modalIntro">Evidence from the sources you choose is prioritised when verifying, ' +
          'and marked in your results. Choose as many or as few as you like — with none chosen, ' +
          'all sources are treated equally.</p>' +
        (sourceCatalog.length
          ? '<div class="modalBody">' + groupsHtml + '</div>'
          : '<p class="modalIntro">Source list unavailable. Rebuild so sources.json is present in dist/.</p>') +
        '<div class="modalFoot">' +
          '<button id="sourcesClearBtn" class="modalGhostBtn" type="button">Clear all</button>' +
          '<span id="sourcesCountText" class="modalCount"></span>' +
          '<button id="sourcesSaveBtn" class="Home_primaryBtn__nO8b8 verifyButton modalSaveBtn" type="button">Done</button>' +
        '</div>' +
      '</div>';

    modal.classList.add('isOpen');

    const countEl = modal.querySelector('#sourcesCountText');
    const refresh = () => {
      const n = draft.size;
      if (countEl) countEl.textContent = n === 0 ? 'None chosen' : (n + ' chosen');
    };
    modal.querySelectorAll('.sourceOptionInput').forEach((input) => {
      input.addEventListener('change', () => {
        if (input.checked) draft.add(input.value);
        else draft.delete(input.value);
        refresh();
      });
    });
    refresh();

    modal.querySelector('#sourcesClearBtn')?.addEventListener('click', () => {
      draft.clear();
      modal.querySelectorAll('.sourceOptionInput').forEach((i) => { i.checked = false; });
      refresh();
    });

    modal.querySelectorAll('[data-close]').forEach((el) => {
      el.addEventListener('click', () => { closeSourcesModal(); });
    });

    modal.querySelector('#sourcesSaveBtn')?.addEventListener('click', async () => {
      preferredDomains = Array.from(draft);
      await savePreferredDomains(preferredDomains);
      updateSourcesButton();
      closeSourcesModal();
      if (lastAnalysisResult) {
        setScore(lastAnalysisResult.score, {
          summary: lastAnalysisResult.summary,
          result: lastAnalysisResult.result,
        });
      }
    });

    document.addEventListener('keydown', onSourcesKeydown);
    modal.querySelector('.sourceOptionInput')?.focus();
  };

  const WEB_APP_CHAT_URL = 'https://www.veri-fact.ai/chat/';

  /**
   * Footer link out to the full web app. The original popup extension opened
   * /chat/?q=<claim>, so carry the claim across and land the user mid-task.
   */
  const updateWebAppLink = () => {
    const link = root?.querySelector('#webAppLink');
    if (!link) return;
    const claim = (root?.querySelector('#claimInput')?.value || lastClaimText || '').trim();
    link.setAttribute('href', claim
      ? WEB_APP_CHAT_URL + '?q=' + encodeURIComponent(claim)
      : WEB_APP_CHAT_URL);
    link.setAttribute('title', claim
      ? 'Open this claim in the Veracity web app'
      : 'Open the Veracity web app');
  };

  const updateHistoryButton = () => {
    const btn = root?.querySelector('#historyOpenBtn');
    if (!btn) return;
    btn.disabled = recentChecks.length === 0;
    btn.setAttribute('title', recentChecks.length === 0
      ? 'No recent checks yet'
      : (recentChecks.length + ' recent ' + (recentChecks.length === 1 ? 'check' : 'checks')));
  };

  /** Put a stored check back on screen, switching mode to match it. */
  const restoreHistoryEntry = (entry) => {
    if (!entry || !entry.payload) return;
    const panelEl = root?.querySelector('#tabPanel');
    if (entry.kind === 'image') {
      inputMode = 'image';
      applyInputMode();
      lastMediaResult = entry.payload;
      lastAnalysisResult = null;
      lastClaimText = '';
      lastVerifiedClaim = '';
      const textInput = panelEl?.querySelector('#claimInput');
      if (textInput) textInput.value = '';
      renderMediaResult(entry.payload);
      updateWebAppLink();
    } else {
      inputMode = 'text';
      applyInputMode();
      lastMediaResult = null;
      lastAnalysisResult = entry.payload;
      lastClaimText = entry.payload.claim || '';
      lastVerifiedClaim = lastClaimText;
      currentSourceIndex = 0;
      const claimInput = panelEl?.querySelector('#claimInput');
      if (claimInput) claimInput.value = lastClaimText;
      setScore(entry.payload.score, {
        summary: entry.payload.summary,
        result: entry.payload.result,
      });
      updateWebAppLink();
    }
    const status = root?.querySelector('#authStatusText');
    if (status) status.textContent = '';
    updateVerifyButtonState();
  };

  const closeHistoryModal = () => {
    const modal = root?.querySelector('#historyModal');
    if (modal) modal.classList.remove('isOpen');
    document.removeEventListener('keydown', onHistoryKeydown);
    root?.querySelector('#historyOpenBtn')?.focus();
  };

  function onHistoryKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeHistoryModal();
    }
  }

  const openHistoryModal = () => {
    const modal = root?.querySelector('#historyModal');
    if (!modal) return;

    const rowsHtml = recentChecks.map((entry) => {
      const label = entry.kind === 'image'
        ? (entry.label || 'Image')
        : truncateClaim(entry.label || '');
      const badge = entry.kind === 'image'
        ? escapeHtml(entry.verdict || 'Image')
        : (Number.isFinite(parseFloat(entry.score)) ? Math.round(parseFloat(entry.score)) + '%' : '');
      const band = entry.kind === 'image'
        ? verdictClass(entry.verdict)
        : scoreBandClass(entry.score);
      return '' +
        '<button class="historyItem" type="button" data-entry-id="' + escapeHtml(entry.id) + '">' +
          '<span class="historyKind ' + (entry.kind === 'image' ? 'isImage' : 'isText') + '">' +
            (entry.kind === 'image' ? 'Image' : 'Text') +
          '</span>' +
          '<span class="historyBody">' +
            '<span class="historyLabel">' + escapeHtml(label) + '</span>' +
            '<span class="historyTime">' + escapeHtml(relativeTime(entry.ts)) + '</span>' +
          '</span>' +
          (badge ? '<span class="historyScore ' + band + '">' + badge + '</span>' : '') +
        '</button>';
    }).join('');

    modal.innerHTML =
      '<div class="modalScrim" data-close="1"></div>' +
      '<div class="modalDialog" role="dialog" aria-modal="true" aria-labelledby="historyModalTitle">' +
        '<div class="modalHead">' +
          '<h2 class="modalTitle" id="historyModalTitle">Recent checks</h2>' +
          '<button class="modalClose" type="button" data-close="1" aria-label="Close">&times;</button>' +
        '</div>' +
        (recentChecks.length
          ? '<div class="modalBody"><div class="historyList">' + rowsHtml + '</div></div>'
          : '<p class="modalIntro">Nothing checked yet. Results you get will be listed here.</p>') +
        '<div class="modalFoot">' +
          '<button id="historyClearBtn" class="modalGhostBtn" type="button"' + (recentChecks.length ? '' : ' disabled') + '>Clear history</button>' +
          '<span class="modalCount">' + (recentChecks.length ? recentChecks.length + ' saved' : '') + '</span>' +
          '<button id="historyDoneBtn" class="Home_primaryBtn__nO8b8 verifyButton modalSaveBtn" type="button">Done</button>' +
        '</div>' +
      '</div>';

    modal.classList.add('isOpen');

    modal.querySelectorAll('[data-entry-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = recentChecks.find((h) => String(h.id) === btn.getAttribute('data-entry-id'));
        closeHistoryModal();
        restoreHistoryEntry(entry);
      });
    });
    modal.querySelector('#historyClearBtn')?.addEventListener('click', () => {
      recentChecks = [];
      saveHistory();
      updateHistoryButton();
      closeHistoryModal();
    });
    modal.querySelectorAll('[data-close]').forEach((el) => {
      el.addEventListener('click', () => { closeHistoryModal(); });
    });
    modal.querySelector('#historyDoneBtn')?.addEventListener('click', () => { closeHistoryModal(); });
    document.addEventListener('keydown', onHistoryKeydown);
  };

  /* ---------------- input mode (text / image) ---------------- */

  const clearSelectedMedia = () => {
    if (selectedMediaUrl) {
      try { URL.revokeObjectURL(selectedMediaUrl); } catch (_) {}
    }
    selectedMediaFile = null;
    selectedMediaUrl = '';
  };

  const renderMediaPreview = () => {
    const mount = root?.querySelector('#mediaPreview');
    if (!mount) return;
    if (!selectedMediaFile) {
      mount.innerHTML = '';
      return;
    }
    mount.innerHTML =
      '<div class="mediaPreviewCard">' +
        '<img class="mediaPreviewThumb" src="' + escapeHtml(selectedMediaUrl) + '" alt="" />' +
        '<div class="mediaPreviewMeta">' +
          '<div class="mediaPreviewName">' + escapeHtml(selectedMediaFile.name) + '</div>' +
          '<div class="mediaPreviewSize">' + Math.max(1, Math.round(selectedMediaFile.size / 1024)) + ' KB</div>' +
        '</div>' +
        '<button id="mediaClearBtn" class="mediaClearBtn" type="button" aria-label="Remove image">&times;</button>' +
      '</div>';
    mount.querySelector('#mediaClearBtn')?.addEventListener('click', () => {
      clearSelectedMedia();
      renderMediaPreview();
      updateVerifyButtonState();
    });
  };

  const acceptMediaFile = (file) => {
    const status = root?.querySelector('#authStatusText');
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) {
      if (status) status.textContent = 'Choose an image file.';
      return;
    }
    if (status) status.textContent = '';
    clearSelectedMedia();
    selectedMediaFile = file;
    try { selectedMediaUrl = URL.createObjectURL(file); } catch (_) { selectedMediaUrl = ''; }
    renderMediaPreview();
    updateVerifyButtonState();
  };

  /** Show the pane for the current mode. View only — keeps whatever is on screen. */
  const applyInputMode = () => {
    const textWrap = root?.querySelector('#textInputWrap');
    const imageWrap = root?.querySelector('#imageInputWrap');
    if (textWrap) textWrap.classList.toggle('isHidden', inputMode !== 'text');
    if (imageWrap) imageWrap.classList.toggle('isHidden', inputMode !== 'image');
    root?.querySelectorAll('[data-mode]').forEach((btn) => {
      const on = btn.getAttribute('data-mode') === inputMode;
      btn.classList.toggle('isActive', on);
      btn.setAttribute('aria-selected', String(on));
    });
    updateVerifyButtonState();
  };

  /** User switched mode: swap the pane and clear the previous result. */
  const setInputMode = (mode) => {
    const next = mode === 'image' ? 'image' : 'text';
    if (next === inputMode) return;
    inputMode = next;
    applyInputMode();
    const status = root?.querySelector('#authStatusText');
    if (status) status.textContent = '';
    const mount = root?.querySelector('#resultMount');
    if (mount) mount.innerHTML = '';
    lastAnalysisResult = null;
    lastFactCheck = null;
    lastVerifiedClaim = '';
    lastMediaResult = null;
    currentSourceIndex = 0;
    clearPendingConfirm();
    setVerifying(false);
    updateVerifyButtonState();
  };

  const renderAppScreen = async () => {
    if (!root) return;
    root.innerHTML = '';
    root.innerHTML = \`
      <div class="Home_panel__UGulu">
        <div class="Home_card__E5spL" id="tabPanel">
          <div class="inputBar">
            <div class="modeToggle" role="tablist" aria-label="What to verify">
              <button type="button" role="tab" class="modeBtn" data-mode="text" aria-selected="false">Text</button>
              <button type="button" role="tab" class="modeBtn" data-mode="image" aria-selected="false">Image</button>
            </div>
            <div class="barActions">
              <button id="historyOpenBtn" class="iconBtn" type="button" aria-label="Recent checks" title="Recent checks">
                <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                  <circle cx="10" cy="10" r="7.2" fill="none" stroke="currentColor" stroke-width="1.6" />
                  <path d="M10 5.6V10l2.9 1.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <button id="sourcesOpenBtn" class="sourcesOpenBtn" type="button">Sources</button>
            </div>
          </div>

          <div id="textInputWrap">
            <textarea id="claimInput" class="Home_textarea__k243o" placeholder="What would you like to verify today?" rows="4"></textarea>
          </div>

          <div id="imageInputWrap">
            <label id="mediaDrop" class="mediaDrop" for="mediaInput">
              <span class="mediaDropTitle">Drop an image here</span>
              <span class="mediaDropHint">or click to choose a file</span>
              <input id="mediaInput" class="mediaInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" />
            </label>
            <div id="mediaPreview"></div>
          </div>

          <div class="Home_buttonRow__Cnhie">
            <button id="verifyBtn" class="Home_primaryBtn__nO8b8 verifyButton" type="button">Verify</button>
          </div>
          <div class="statusRow" id="verifyingStatusContainer"></div>
          <div id="authStatusText" class="inlineInfo"></div>
          <div id="resultMount"></div>
        </div>
        <footer class="Home_footer__yFiaX">
          <div class="footerLinks">
            <a id="webAppLink" class="footerLink" href="https://www.veri-fact.ai/chat/" target="_blank" rel="noreferrer noopener">Open in Veracity</a>
            <button id="logoutBtn" class="forgotLink logout-link" type="button">Logout</button>
          </div>
          <div class="footerCredit">© ComplexData Lab · McGill · Mila</div>
        </footer>
      </div>
      <div id="sourcesModal" class="modalRoot"></div>
      <div id="historyModal" class="modalRoot"></div>
    \`;

    const panelEl = root.querySelector('#tabPanel');
    setVerifying(false);
    updateSourcesButton();

    const verifyBtn = panelEl.querySelector('#verifyBtn');
    const claimInput = panelEl.querySelector('#claimInput');
    updateVerifyButtonState();
    claimInput?.addEventListener('input', updateVerifyButtonState);
    claimInput?.addEventListener('change', updateVerifyButtonState);
    verifyBtn?.addEventListener('click', async () => {
      if (inputMode === 'image') await startMediaVerification();
      else await startVerification();
    });

    root.querySelector('#sourcesOpenBtn')?.addEventListener('click', () => { openSourcesModal(); });
    root.querySelector('#historyOpenBtn')?.addEventListener('click', () => { openHistoryModal(); });
    updateHistoryButton();
    updateWebAppLink();
    claimInput?.addEventListener('input', updateWebAppLink);
    panelEl.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => { setInputMode(btn.getAttribute('data-mode')); });
    });

    const mediaInput = panelEl.querySelector('#mediaInput');
    mediaInput?.addEventListener('change', () => { acceptMediaFile(mediaInput.files && mediaInput.files[0]); });
    const drop = panelEl.querySelector('#mediaDrop');
    ['dragenter', 'dragover'].forEach((evt) => {
      drop?.addEventListener(evt, (e) => { e.preventDefault(); drop.classList.add('isDragging'); });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      drop?.addEventListener(evt, (e) => { e.preventDefault(); drop.classList.remove('isDragging'); });
    });
    drop?.addEventListener('drop', (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      acceptMediaFile(file);
    });

    // A re-render can be triggered by the panel simply regaining focus — which is
    // exactly what happens when the OS file picker closes. Restore the mode and the
    // result that were on screen rather than dropping back to a blank text panel.
    applyInputMode();
    if (selectedMediaFile) renderMediaPreview();
    if (inputMode === 'image') {
      if (lastMediaResult) renderMediaResult(lastMediaResult);
    } else if (confirmCardIsOpen()) {
      // A pending choice has to survive too, or clicking away mid-confirm would throw
      // the extraction away. The card rebuilds from state; the textarea gets the text
      // the user submitted back so the panel looks the way they left it.
      if (claimInput) claimInput.value = pendingOriginalText;
      renderConfirmCard();
    } else if (lastAnalysisResult) {
      lastClaimText = lastAnalysisResult.claim;
      lastVerifiedClaim = lastAnalysisResult.claim;
      if (claimInput) claimInput.value = lastAnalysisResult.claim;
      setScore(lastAnalysisResult.score, { summary: lastAnalysisResult.summary, result: lastAnalysisResult.result });
    }
    updateVerifyButtonState();

    const logoutBtn = root.querySelector('#logoutBtn');
    logoutBtn?.addEventListener('click', async () => {
      authError = null;
      currentUserId = null;
      if (typeof VeracityAuth !== 'undefined') await VeracityAuth.logout();
      await syncAuthUI();
    });
  };

  /**
   * Handle SELECTION_TO_VERIFY from background.js.
   *
   * Payload comes from the context-menu click and includes raw selected text plus
   * page metadata. This helper:
   * - Ensures the user is authenticated
   * - Forces the AI tab to be active
   * - Prefills the claim textarea with the selected text
   * - Delegates to startVerification(text) so lifecycle matches a manual click
   */
  /**
   * Collect an image the user right-clicked and verify it.
   *
   * background.js has already fetched the bytes and parked them, so this asks for
   * the payload rather than receiving it: a context-menu click can land while the
   * panel is still booting, and the message would otherwise be lost.
   */
  const collectPendingImage = async () => {
    let res;
    try {
      res = await sendBackgroundMessage({ type: 'TAKE_PENDING_IMAGE' });
    } catch (_) {
      return;
    }
    const image = res && res.success && res.image;
    if (!image) return;

    if (inputMode !== 'image') {
      inputMode = 'image';
      applyInputMode();
      const mount = root?.querySelector('#resultMount');
      if (mount) mount.innerHTML = '';
      lastAnalysisResult = null;
      lastMediaResult = null;
    }

    const status = root?.querySelector('#authStatusText');
    if (image.error) {
      clearSelectedMedia();
      renderMediaPreview();
      updateVerifyButtonState();
      if (status) status.textContent = image.error;
      return;
    }

    let file;
    try {
      const binary = atob(image.base64 || '');
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      file = new File([bytes], image.name || 'image.png', { type: image.type || 'image/png' });
    } catch (_) {
      if (status) status.textContent = 'Could not read that image. Please try again.';
      return;
    }

    clearSelectedMedia();
    selectedMediaFile = file;
    try { selectedMediaUrl = URL.createObjectURL(file); } catch (_) { selectedMediaUrl = ''; }
    if (status) status.textContent = '';
    renderMediaPreview();
    updateVerifyButtonState();

    const authed = typeof VeracityAuth !== 'undefined' && await VeracityAuth.isAuthenticated();
    if (!authed) {
      await syncAuthUI();
      return;
    }
    await startMediaVerification();
  };

  const handleSelectionToVerify = async (payload) => {
    const text = (payload?.text || '').trim();
    if (!text) return;
    const authed = typeof VeracityAuth !== 'undefined' && await VeracityAuth.isAuthenticated();
    if (!authed) {
      await syncAuthUI();
      return;
    }
    await syncAuthUI();
    if (inputMode !== 'text') setInputMode('text');
    const claimInput = root?.querySelector('#claimInput');
    if (claimInput) claimInput.value = text;
    await startVerification(text);
  };

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'SELECTION_TO_VERIFY') {
      handleSelectionToVerify(msg);
    }
    if (msg?.type === 'IMAGE_TO_VERIFY') {
      collectPendingImage();
    }
  });

  const loadConfig = async () => {
    const res = await fetch(chrome.runtime.getURL('config.json'));
    const cfg = await res.json();
    API_URL = cfg.API_URL || '';
    AUTH0_CLIENT_ID = cfg.AUTH0_CLIENT_ID || '';
    if (typeof VeracityAuth !== 'undefined') VeracityAuth.init({ clientId: AUTH0_CLIENT_ID });
    await loadSourceCatalog();
    preferredDomains = await loadPreferredDomains();
    recentChecks = await loadHistory();
  };

  const init = async () => {
    if (!root) return;
    root.innerHTML = '<div class="Home_panel__UGulu"><div style="padding:10px;font-size:12px;color:#555;">Loading...</div></div>';
    try {
      await loadConfig();
      await syncAuthUI();
      await collectPendingImage();
    } catch (err) {
      setInlineMessage(normalizeError(err));
      await syncAuthUI();
    }

    window.addEventListener('focus', () => { syncAuthUI(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        syncAuthUI();
      }
    });
  };

  init();
  } catch (err) {
    if (root) {
      const message = (err && err.message) ? err.message : String(err || 'Unknown error');
      const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      root.innerHTML = '<div style="padding:12px;font-size:12px;color:#b91c1c;background:#fff;border:1px solid #fee2e2;border-radius:8px;">' +
        'Panel error: ' + safe +
      '</div>';
    }
  }
});`;

// Inline auth then panel; replace placeholders used in panel template (newline regexes for body text).
const panelJsFinal = (authJs ? authJs + "\n" : "") + panelJs
  .replace("__VERACITY_SNIPPET_REGEX__", "/[\\r\\n]+/g")
  .replace("__VERACITY_BODY_NEWLINE_REGEX__", "/\\n/g");

fs.writeFileSync(path.join(dist, "panel.js"), panelJsFinal, "utf8");

const panelContent = fs.readFileSync(path.join(dist, "panel.js"), "utf8");
// Guard against accidental regex breakage in template
if (panelContent.includes("replace(/+/g") || panelContent.includes("replace(///g")) {
  throw new Error("panel.js contains invalid replace regex; template placeholders may be broken.");
}

// --- Chrome Web Store: ship no minified/framework code ---
// The Next.js output is only an HTML shell (its scripts are stripped above), so its
// minified chunks are dead weight and get the package rejected as "obfuscated code".
fs.rmSync(path.join(dist, "next"), { recursive: true, force: true });
fs.rmSync(path.join(dist, "index.txt"), { force: true });

const checkReadable = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "next" || entry.name === "_next") {
        throw new Error(`${full} must not ship: Next.js chunks are minified.`);
      }
      checkReadable(full);
    } else if (entry.name.endsWith(".js")) {
      const longest = Math.max(...fs.readFileSync(full, "utf8").split("\n").map((l) => l.length));
      if (longest > 1000) {
        throw new Error(`${full} looks minified (line of ${longest} chars); Web Store will reject it.`);
      }
    }
  }
};
checkReadable(dist);
})();

