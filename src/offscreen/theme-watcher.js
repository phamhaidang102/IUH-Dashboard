// src/offscreen/theme-watcher.js
// Lightweight MV3 offscreen document dedicated to watching OS/Chrome color-scheme changes
// so the extension toolbar icon automatically switches between Light (A1) and Dark (A3).
(function () {
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function reportSystemTheme(isDark) {
    try {
      chrome.runtime.sendMessage(
        { action: "systemThemeChanged", isDark: Boolean(isDark) },
        () => {
          const ignoreErr = chrome.runtime.lastError;
        },
      );
    } catch (_) {}
  }

  // Report current system theme immediately on boot
  reportSystemTheme(darkQuery.matches);

  // Listen continuously for OS/Chrome theme switches
  darkQuery.addEventListener("change", (event) => {
    reportSystemTheme(event.matches);
  });

  // Allow background.js to query on demand if needed
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.action === "querySystemTheme") {
      sendResponse({ isDark: darkQuery.matches });
    }
  });
})();
