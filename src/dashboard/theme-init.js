// src/dashboard/theme-init.js
// Synchronous FOUC-free theme initializer & live A1/A3 icon + favicon controller.
// Follows Modern Web Guidance (meta[name="color-scheme"] + light-dark() + 3-state settings / 2-state quick toggle).
(function () {
  "use strict";

  const STORAGE_KEY = "iuh_ui_theme";
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const listeners = new Set();

  function normalizePref(val) {
    return val === "light" || val === "dark" ? val : "system";
  }

  function readLocalPref() {
    try {
      return normalizePref(localStorage.getItem(STORAGE_KEY));
    } catch (_) {
      return "system";
    }
  }

  function writeLocalPref(pref) {
    try {
      if (pref === "light" || pref === "dark") {
        localStorage.setItem(STORAGE_KEY, pref);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch (_) {}
  }

  function resolveScheme(pref) {
    if (pref === "light" || pref === "dark") return pref;
    return darkQuery.matches ? "dark" : "light";
  }

  function getIconUrl(resolved, size = 32) {
    const rel = `assets/icons/${resolved === "light" ? "light" : "dark"}/icon-${size}.png`;
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
      try {
        return chrome.runtime.getURL(rel);
      } catch (_) {}
    }
    return `../../${rel}`;
  }

  function updateDomForTheme(pref) {
    const cleanPref = normalizePref(pref);
    const resolved = resolveScheme(cleanPref);
    const metaContent = cleanPref === "system" ? "light dark" : cleanPref;

    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta && meta.content !== metaContent) {
      meta.content = metaContent;
    }

    document.documentElement.dataset.themePref = cleanPref;
    document.documentElement.dataset.resolvedTheme = resolved;

    const fav = document.getElementById("app-favicon");
    if (fav) {
      const nextHref = getIconUrl(resolved, 32);
      if (fav.getAttribute("href") !== nextHref) {
        const nextFav = fav.cloneNode(false);
        nextFav.setAttribute("href", nextHref);
        fav.replaceWith(nextFav);
      }
    }

    const brandImg = document.getElementById("sidebar-brand-icon");
    if (brandImg) {
      brandImg.src = getIconUrl(resolved, 32);
    }

    // Update any 3-state theme buttons ([data-theme-choice])
    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      const choice = btn.getAttribute("data-theme-choice");
      const isSelected = choice === cleanPref;
      btn.classList.toggle("is-active", isSelected);
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
    });

    // Update "System (Hiện tại: ...)" subtitle label
    const sysHint = document.getElementById("theme-system-current-label");
    if (sysHint) {
      sysHint.textContent = darkQuery.matches ? "Tối · A3" : "Sáng · A1";
    }

    listeners.forEach((fn) => {
      try {
        fn({ pref: cleanPref, resolved, systemIsDark: darkQuery.matches });
      } catch (_) {}
    });
  }

  let currentPref = readLocalPref();
  // Synchronous pre-paint application to eliminate FOUC
  updateDomForTheme(currentPref);

  function notifyBackground(pref) {
    const resolved = resolveScheme(pref);
    // Cập nhật icon thanh Chrome tức thì ngay từ trang extension (0ms kể cả khi SW đang ngủ)
    if (typeof chrome !== "undefined" && chrome.action && typeof chrome.action.setIcon === "function") {
      try {
        const variant = resolved === "light" ? "light" : "dark";
        chrome.action.setIcon(
          {
            path: {
              16: `/assets/icons/${variant}/icon-16.png`,
              32: `/assets/icons/${variant}/icon-32.png`,
              48: `/assets/icons/${variant}/icon-48.png`,
              128: `/assets/icons/${variant}/icon-128.png`,
            },
          },
          () => {
            const ignoreErr = chrome.runtime.lastError;
          },
        );
      } catch (_) {}
    }
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
      try {
        chrome.runtime.sendMessage(
          { action: "setUiTheme", theme: pref, systemIsDark: darkQuery.matches },
          () => {
            const ignoreErr = chrome.runtime.lastError;
          },
        );
      } catch (_) {}
    }
  }

  function setPref(nextPref, { syncExtension = true } = {}) {
    const clean = normalizePref(nextPref);
    currentPref = clean;
    writeLocalPref(clean);
    updateDomForTheme(clean);

    if (syncExtension) {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
        try {
          chrome.storage.sync.set({ uiTheme: clean });
        } catch (_) {}
      }
      notifyBackground(clean);
    }
  }

  // Two-state comfort toggle (reverts to system when target matches OS preference;
  // never retroactively clears a pinned preference when OS changes later)
  function toggleQuick() {
    const resolved = resolveScheme(currentPref);
    const target = resolved === "dark" ? "light" : "dark";
    const systemScheme = darkQuery.matches ? "dark" : "light";
    if (target === systemScheme) {
      setPref("system");
    } else {
      setPref(target);
    }
  }

  function bindControls() {
    updateDomForTheme(currentPref);

    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      if (btn.dataset.themeBound) return;
      btn.dataset.themeBound = "1";
      btn.addEventListener("click", () => {
        setPref(btn.getAttribute("data-theme-choice"));
      });
    });
  }

  // Hydrate authoritative preference from chrome.storage.sync
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync) {
    try {
      chrome.storage.sync.get(["uiTheme"], (data) => {
        const syncedPref = normalizePref(data && data.uiTheme);
        if (syncedPref !== currentPref) {
          currentPref = syncedPref;
          writeLocalPref(syncedPref);
          updateDomForTheme(syncedPref);
        }
        // Also ensure background icon knows current OS scheme if in system mode
        if (currentPref === "system" && chrome.runtime && chrome.runtime.sendMessage) {
          try {
            chrome.runtime.sendMessage(
              { action: "systemThemeChanged", isDark: darkQuery.matches },
              () => {
                const ignoreErr = chrome.runtime.lastError;
              },
            );
          } catch (_) {}
        }
      });
    } catch (_) {}

    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "sync" && changes.uiTheme) {
          const next = normalizePref(changes.uiTheme.newValue);
          if (next !== currentPref) {
            currentPref = next;
            writeLocalPref(next);
            updateDomForTheme(next);
          }
        }
      });
    }
  }

  // Keep open tabs synced via localStorage events (works in standalone preview too)
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY) {
      currentPref = normalizePref(e.newValue);
      updateDomForTheme(currentPref);
    }
  });

  // React to OS/Chrome color-scheme changes without wiping pinned preference
  darkQuery.addEventListener("change", (e) => {
    updateDomForTheme(currentPref);
    if (
      currentPref === "system" &&
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      typeof chrome.runtime.sendMessage === "function"
    ) {
      try {
        chrome.runtime.sendMessage(
          { action: "systemThemeChanged", isDark: e.matches },
          () => {
            const ignoreErr = chrome.runtime.lastError;
          },
        );
      } catch (_) {}
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindControls);
  } else {
    bindControls();
  }

  window.iuhTheme = {
    getPref: () => currentPref,
    getResolved: () => resolveScheme(currentPref),
    getSystemIsDark: () => darkQuery.matches,
    setPref,
    toggleQuick,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
