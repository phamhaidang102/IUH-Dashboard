// src/content/lms_autologin.js
// Optional isolated-world Moodle auto-login helper for https://lms.iuh.edu.vn/*
// Strictly passive unless lmsAutoLoginEnabled === true in chrome.storage.sync.
(function () {
  "use strict";

  const RETRY_STORAGE_KEY = "iuh_lms_login_retries";
  const MAX_LOGIN_RETRIES = 2;
  const SYNC_KEYS = [
    "lmsAutoLoginEnabled",
    "lmsUseSvCreds",
    "lmsUser",
    "lmsPass",
    "iuhUser",
    "iuhPass",
  ];

  function resolveCredentials(settings) {
    const s = settings && typeof settings === "object" ? settings : {};
    const useSv = s.lmsUseSvCreds !== false;
    if (useSv) {
      return {
        username: String(s.iuhUser || s.lmsUser || "").trim(),
        password: String(s.iuhPass || s.lmsPass || ""),
      };
    }
    return {
      username: String(s.lmsUser || "").trim(),
      password: String(s.lmsPass || ""),
    };
  }

  function shouldAutoLogin(settings, context) {
    const s = settings && typeof settings === "object" ? settings : {};
    const ctx = context && typeof context === "object" ? context : {};
    if (s.lmsAutoLoginEnabled !== true) return false;
    if (ctx.isLoginPage !== true) return false;
    if (Number(ctx.retryCount || 0) >= MAX_LOGIN_RETRIES) return false;
    const creds = resolveCredentials(s);
    return creds.username.length > 0 && creds.password.length > 0;
  }

  function runAutoLogin() {
    if (typeof chrome === "undefined" || !chrome.storage?.sync) return;

    // Bail out safely if not on lms.iuh.edu.vn (e.g. external SSO/OAuth redirect)
    if (window.location.hostname !== "lms.iuh.edu.vn") return;

    chrome.storage.sync.get(SYNC_KEYS, (settings) => {
      if (!settings || settings.lmsAutoLoginEnabled !== true) {
        return; // Strictly passive when disabled (default OFF)
      }

      const pathname = String(window.location.pathname || "").toLowerCase();
      const isLoginUrl = pathname.includes("/login/index.php");
      const isAnyLoginPath = pathname.includes("/login/");
      const loginForm = document.querySelector("form#login");
      const userField = document.querySelector("input#username");
      const passField = document.querySelector("input#password");
      const hasMoodleInputs = Boolean(userField && passField);

      const isLoginPage = Boolean(hasMoodleInputs && (loginForm || isLoginUrl));

      if (!isLoginPage) {
        // External SSO/OAuth or non-standard login path lacking Moodle #username/#password: bail safely
        if (isAnyLoginPath || loginForm) {
          return;
        }
        // Authenticated page -> clear retry counter
        try {
          sessionStorage.removeItem(RETRY_STORAGE_KEY);
        } catch (_) {}
        return;
      }

      let retries = 0;
      try {
        const raw = parseInt(sessionStorage.getItem(RETRY_STORAGE_KEY) || "0", 10);
        retries = Number.isFinite(raw) && raw >= 0 ? raw : 0;
      } catch (_) {}

      if (!shouldAutoLogin(settings, { isLoginPage: true, retryCount: retries })) {
        return;
      }

      const creds = resolveCredentials(settings);
      userField.value = creds.username;
      passField.value = creds.password;

      userField.dispatchEvent(new Event("input", { bubbles: true }));
      passField.dispatchEvent(new Event("input", { bubbles: true }));
      userField.dispatchEvent(new Event("change", { bubbles: true }));
      passField.dispatchEvent(new Event("change", { bubbles: true }));

      // Increment retry counter immediately before submitting (preserving hidden logintoken)
      try {
        sessionStorage.setItem(RETRY_STORAGE_KEY, String(retries + 1));
      } catch (_) {}

      const submitBtn = document.querySelector("#loginbtn");
      if (submitBtn && typeof submitBtn.click === "function") {
        submitBtn.click();
      } else if (loginForm) {
        if (typeof loginForm.requestSubmit === "function") {
          loginForm.requestSubmit();
        } else {
          loginForm.submit();
        }
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", runAutoLogin, { once: true });
  } else {
    runAutoLogin();
  }
})();
