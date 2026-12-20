// options.js — Hex Color Picker System
// Migrated from ID-based (11 colors) to free hex color system

document.addEventListener("DOMContentLoaded", () => {
  // =========================================================================
  // GOOGLE CALENDAR PRESET COLORS
  // =========================================================================
  const GC_PRESETS = [
    { hex: "#d50000", name: "Tomato" },
    { hex: "#e67c73", name: "Flamingo" },
    { hex: "#f4511e", name: "Tangerine" },
    { hex: "#ef6c00", name: "Pumpkin" },
    { hex: "#f6bf26", name: "Banana" },
    { hex: "#e4c441", name: "Citron" },
    { hex: "#33b679", name: "Sage" },
    { hex: "#0b8043", name: "Basil" },
    { hex: "#7cb342", name: "Avocado" },
    { hex: "#009688", name: "Eucalyptus" },
    { hex: "#039be5", name: "Peacock" },
    { hex: "#3f51b5", name: "Blueberry" },
    { hex: "#7986cb", name: "Lavender" },
    { hex: "#8e24aa", name: "Grape" },
    { hex: "#616161", name: "Graphite" },
    { hex: "#795548", name: "Cocoa" },
    { hex: "#a79b8e", name: "Birch" },
    { hex: "#ad1457", name: "Beetroot" },
    { hex: "#f48fb1", name: "Cherry Blossom" },
    { hex: "#9c27b0", name: "Wisteria" },
    { hex: "#00acc1", name: "Cobalt" },
    { hex: "#558b2f", name: "Pistachio" },
    { hex: "#f57f17", name: "Mango" },
  ];

  const DEFAULT_COLORS = {
    "ly-thuyet": "#616161",
    "thuc-hanh": "#33b679",
    "truc-tuyen": "#039be5",
    thi: "#f6bf26",
    "tam-ngung": "#d50000",
  };

  const COLOR_KEYS = [
    "ly-thuyet",
    "thuc-hanh",
    "truc-tuyen",
    "thi",
    "tam-ngung",
  ];

  // =========================================================================
  // HSV <-> HEX UTILITIES
  // =========================================================================
  function hsvToHex(h, s, v) {
    const f = (n, k = (n + h / 60) % 6) =>
      v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    const r = Math.round(f(5) * 255);
    const g = Math.round(f(3) * 255);
    const b = Math.round(f(1) * 255);
    return "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  function hexToHsv(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = Math.round(h * 60);
      if (h < 0) h += 360;
    }
    const s = max === 0 ? 0 : d / max;
    return { h, s, v: max };
  }

  function isValidHex(hex) {
    return /^#[0-9a-fA-F]{6}$/.test(hex);
  }

  // =========================================================================
  // COLOR PICKER STATE
  // =========================================================================
  let activeKey = null;
  let pickerHue = 0,
    pickerS = 1,
    pickerV = 1;
  let isDraggingSV = false,
    isDraggingHue = false;
  let hsvVisible = false;

  const panel = document.getElementById("color-picker-panel");
  const presetContainer = document.getElementById("preset-colors");
  const hexInput = document.getElementById("hex-input");
  const hexPreview = document.getElementById("hex-preview-box");
  const svCanvas = document.getElementById("sv-canvas");
  const hueCanvas = document.getElementById("hue-canvas");
  const svThumb = document.getElementById("sv-thumb");
  const hueThumb = document.getElementById("hue-thumb");
  const hsvArea = document.getElementById("hsv-area");
  const toggleHsvBtn = document.getElementById("toggle-hsv-btn");

  // ---- Build preset dots ----
  GC_PRESETS.forEach((p) => {
    const dot = document.createElement("div");
    dot.className = "preset-dot";
    dot.style.background = p.hex;
    dot.title = p.name;
    dot.dataset.hex = p.hex;
    dot.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      applyColor(p.hex);
    });
    presetContainer.appendChild(dot);
  });

  // ---- Draw HSV canvas helpers ----
  function drawSVCanvas() {
    const ctx = svCanvas.getContext("2d");
    const W = svCanvas.width,
      H = svCanvas.height;
    const base = `hsl(${pickerHue}, 100%, 50%)`;
    const gradH = ctx.createLinearGradient(0, 0, W, 0);
    gradH.addColorStop(0, "white");
    gradH.addColorStop(1, base);
    ctx.fillStyle = gradH;
    ctx.fillRect(0, 0, W, H);
    const gradV = ctx.createLinearGradient(0, 0, 0, H);
    gradV.addColorStop(0, "rgba(0,0,0,0)");
    gradV.addColorStop(1, "black");
    ctx.fillStyle = gradV;
    ctx.fillRect(0, 0, W, H);
  }

  function drawHueCanvas() {
    const ctx = hueCanvas.getContext("2d");
    const W = hueCanvas.width,
      H = hueCanvas.height;
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    for (let i = 0; i <= 360; i += 30)
      grad.addColorStop(i / 360, `hsl(${i},100%,50%)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  function updateSVThumb() {
    const W = svCanvas.offsetWidth || svCanvas.width;
    const H = svCanvas.offsetHeight || svCanvas.height;
    const x = pickerS * W;
    const y = (1 - pickerV) * H;
    svThumb.style.left = x + "px";
    svThumb.style.top = y + "px";
    svThumb.style.background = hsvToHex(pickerHue, pickerS, pickerV);
  }

  function updateHueThumb() {
    const W = hueCanvas.offsetWidth || hueCanvas.width;
    hueThumb.style.left = (pickerHue / 360) * W + "px";
    hueThumb.style.background = `hsl(${pickerHue},100%,50%)`;
  }

  function syncFromHSV() {
    const hex = hsvToHex(pickerHue, pickerS, pickerV);
    hexInput.value = hex;
    hexPreview.style.background = hex;
    updateSVThumb();
    updateHueThumb();
    updatePresetSelection(hex);
  }

  function applyColor(hex) {
    if (!isValidHex(hex)) return;
    const hsv = hexToHsv(hex);
    pickerHue = hsv.h;
    pickerS = hsv.s;
    pickerV = hsv.v;
    hexInput.value = hex;
    hexPreview.style.background = hex;
    updatePresetSelection(hex);
    if (hsvVisible) {
      drawSVCanvas();
      updateSVThumb();
      updateHueThumb();
    }
    if (activeKey) commitColor(activeKey, hex);
  }

  function updatePresetSelection(hex) {
    document.querySelectorAll(".preset-dot").forEach((dot) => {
      dot.classList.toggle(
        "selected",
        dot.dataset.hex.toLowerCase() === hex.toLowerCase(),
      );
    });
  }

  function commitColor(key, hex) {
    const trigger = document.getElementById("trigger-" + key);
    const hidden = document.getElementById("color-" + key);
    const swatch = document.getElementById("swatch-" + key);
    const display = document.getElementById("hexdisplay-" + key);
    if (trigger) trigger.dataset.hex = hex;
    if (hidden) hidden.value = hex;
    if (swatch) swatch.style.background = hex;
    if (display) display.textContent = hex;
  }

  // ---- Open/close panel ----
  function openPanel(key, trigger) {
    activeKey = key;
    const rect = trigger.getBoundingClientRect();
    const panelW = 280;
    let left = Math.max(8, rect.left);
    let top = rect.bottom + 6;
    if (left + panelW > window.innerWidth)
      left = Math.max(8, window.innerWidth - panelW - 8);
    if (top + 420 > window.innerHeight) top = Math.max(8, rect.top - 420 - 6);
    panel.style.left = left + "px";
    panel.style.top = top + "px";
    panel.classList.add("visible");

    const currentHex =
      trigger?.dataset?.hex ||
      document.getElementById("color-" + key)?.value ||
      DEFAULT_COLORS[key];
    const hsv = hexToHsv(currentHex);
    pickerHue = hsv.h;
    pickerS = hsv.s;
    pickerV = hsv.v;
    hexInput.value = currentHex;
    hexPreview.style.background = currentHex;
    updatePresetSelection(currentHex);

    if (hsvVisible) {
      drawSVCanvas();
      drawHueCanvas();
      updateSVThumb();
      updateHueThumb();
    }
  }

  function closePanel() {
    panel.classList.remove("visible");
    activeKey = null;
  }

  // ---- Toggle HSV area ----
  toggleHsvBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    hsvVisible = !hsvVisible;
    hsvArea.style.display = hsvVisible ? "block" : "none";
    toggleHsvBtn.textContent = hsvVisible
      ? "▲ Ẩn bảng màu tuỳ chỉnh"
      : "▼ Mở bảng màu tuỳ chỉnh";
    if (hsvVisible) {
      drawSVCanvas();
      drawHueCanvas();
      updateSVThumb();
      updateHueThumb();
    }
  });

  // ---- Hex input ----
  hexInput.addEventListener("input", () => {
    const raw = hexInput.value.trim();
    const hex = raw.startsWith("#") ? raw : "#" + raw;
    if (isValidHex(hex)) applyColor(hex);
    else {
      hexPreview.style.background = "#eee";
    }
  });
  hexInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") closePanel();
  });

  // ---- SV Canvas drag ----
  svCanvas.addEventListener("mousedown", (e) => {
    isDraggingSV = true;
    handleSVDrag(e);
  });
  document.addEventListener("mousemove", (e) => {
    if (isDraggingSV) handleSVDrag(e);
    if (isDraggingHue) handleHueDrag(e);
  });
  document.addEventListener("mouseup", () => {
    isDraggingSV = false;
    isDraggingHue = false;
  });

  function handleSVDrag(e) {
    const rect = svCanvas.getBoundingClientRect();
    pickerS = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    pickerV = Math.max(
      0,
      Math.min(1, 1 - (e.clientY - rect.top) / rect.height),
    );
    syncFromHSV();
    if (activeKey)
      commitColor(activeKey, hsvToHex(pickerHue, pickerS, pickerV));
  }

  hueCanvas.addEventListener("mousedown", (e) => {
    isDraggingHue = true;
    handleHueDrag(e);
  });
  function handleHueDrag(e) {
    const rect = hueCanvas.getBoundingClientRect();
    pickerHue = Math.max(
      0,
      Math.min(360, ((e.clientX - rect.left) / rect.width) * 360),
    );
    drawSVCanvas();
    syncFromHSV();
    if (activeKey)
      commitColor(activeKey, hsvToHex(pickerHue, pickerS, pickerV));
  }

  // ---- Click outside to cancel ----
  document.addEventListener("mousedown", (e) => {
    if (
      !panel.contains(e.target) &&
      !e.target.closest(".color-picker-trigger")
    ) {
      if (panel.classList.contains("visible")) closePanel();
    }
  });

  // ---- Attach triggers ----
  COLOR_KEYS.forEach((key) => {
    const trigger = document.getElementById("trigger-" + key);
    if (trigger) {
      trigger.addEventListener("click", () => openPanel(key, trigger));
    }
  });

  // =========================================================================
  // LOAD / SAVE SETTINGS
  // =========================================================================
  const scriptUrlInput = document.getElementById("scriptUrl");
  const userInp = document.getElementById("username");
  const passInp = document.getElementById("password");
  const autoSyncToggle = document.getElementById("autoSyncEnabled");
  const autoFillToggle = document.getElementById("autoFillInfo");
  const autoCaptchaToggle = document.getElementById("autoCaptcha");
  const autoClickToggle = document.getElementById("autoClickLogin");
  const lmsAutoLoginToggle = document.getElementById("lmsAutoLoginEnabled");
  const lmsUseSvToggle = document.getElementById("lmsUseSvCreds");
  const lmsUserInp = document.getElementById("lmsUser");
  const lmsPassInp = document.getElementById("lmsPass");
  const notifyEnabledToggle = document.getElementById("notifyEnabled");
  const notifyIntervalSelect = document.getElementById("notifyInterval");
  const notifyGradesToggle = document.getElementById("notifyNewGrades");
  const notifyExamsToggle = document.getElementById("notifyNewExams");
  const notifyScheduleToggle = document.getElementById("notifyScheduleChanges");
  const notifyLmsToggle = document.getElementById("notifyLmsDeadlines");
  const saveBtn = document.getElementById("saveBtn");
  const status = document.getElementById("status");

  function syncLmsCredentialFields() {
    const useSv = lmsUseSvToggle ? lmsUseSvToggle.checked : true;
    if (lmsUserInp) lmsUserInp.disabled = useSv;
    if (lmsPassInp) lmsPassInp.disabled = useSv;
  }

  if (lmsUseSvToggle) {
    lmsUseSvToggle.addEventListener("change", syncLmsCredentialFields);
  }

  const STORAGE_COLOR_MAP = {
    "ly-thuyet": "calendarColorDirect",
    "thuc-hanh": "calendarColorPractice",
    "truc-tuyen": "calendarColorOnline",
    thi: "calendarColorExam",
    "tam-ngung": "calendarColorPostponed",
  };

  chrome.storage.sync.get(
    [
      "webAppUrl",
      "iuhUser",
      "iuhPass",
      "autoSyncEnabled",
      "autoFillInfo",
      "autoCaptcha",
      "autoClickLogin",
      "lmsAutoLoginEnabled",
      "lmsUseSvCreds",
      "lmsUser",
      "lmsPass",
      "notifyEnabled",
      "notifyInterval",
      "notifyNewGrades",
      "notifyNewExams",
      "notifyScheduleChanges",
      "notifyLmsDeadlines",
      "notifySettings",
      "customColors",
      "calendarColorDirect",
      "calendarColorOnline",
      "calendarColorPractice",
      "calendarColorPostponed",
      "calendarColorExam",
    ],
    (data) => {
      if (data.webAppUrl) scriptUrlInput.value = data.webAppUrl;
      if (data.iuhUser) userInp.value = data.iuhUser;
      if (data.iuhPass) passInp.value = data.iuhPass;

      autoSyncToggle.checked = data.autoSyncEnabled !== false;
      autoFillToggle.checked = data.autoFillInfo !== false;
      autoCaptchaToggle.checked = data.autoCaptcha !== false;
      autoClickToggle.checked = data.autoClickLogin !== false;

      if (lmsAutoLoginToggle) {
        lmsAutoLoginToggle.checked = data.lmsAutoLoginEnabled === true;
      }
      if (lmsUseSvToggle) {
        lmsUseSvToggle.checked = data.lmsUseSvCreds !== false;
      }
      if (lmsUserInp && data.lmsUser) lmsUserInp.value = data.lmsUser;
      if (lmsPassInp && data.lmsPass) lmsPassInp.value = data.lmsPass;
      syncLmsCredentialFields();

      const ns =
        data.notifySettings && typeof data.notifySettings === "object"
          ? data.notifySettings
          : {};
      if (notifyEnabledToggle) {
        notifyEnabledToggle.checked =
          data.notifyEnabled !== undefined
            ? data.notifyEnabled !== false
            : ns.enabled !== false;
      }
      if (notifyIntervalSelect) {
        const iv = Number(
          data.notifyInterval !== undefined ? data.notifyInterval : ns.intervalMinutes,
        );
        notifyIntervalSelect.value = [15, 30, 60, 120].includes(iv) ? String(iv) : "30";
      }
      if (notifyGradesToggle) {
        notifyGradesToggle.checked =
          data.notifyNewGrades !== undefined
            ? data.notifyNewGrades !== false
            : ns.notifyNewGrades !== false;
      }
      if (notifyExamsToggle) {
        notifyExamsToggle.checked =
          data.notifyNewExams !== undefined
            ? data.notifyNewExams !== false
            : ns.notifyNewExams !== false;
      }
      if (notifyScheduleToggle) {
        notifyScheduleToggle.checked =
          data.notifyScheduleChanges !== undefined
            ? data.notifyScheduleChanges !== false
            : ns.notifyScheduleChanges !== false;
      }
      if (notifyLmsToggle) {
        notifyLmsToggle.checked =
          data.notifyLmsDeadlines !== undefined
            ? data.notifyLmsDeadlines !== false
            : ns.notifyLmsDeadlines !== false;
      }

      // Load saved hex colors (đồng bộ cả customColors lẫn calendarColor* từ portal.js)
      const saved = data.customColors || {};
      COLOR_KEYS.forEach((key) => {
        const directKey = STORAGE_COLOR_MAP[key];
        const candidate =
          saved[key] && isValidHex(saved[key])
            ? saved[key]
            : data[directKey] && isValidHex(data[directKey])
            ? data[directKey]
            : DEFAULT_COLORS[key];
        commitColor(key, candidate);
      });
    },
  );

  saveBtn.addEventListener("click", () => {
    const url = scriptUrlInput.value.trim();
    const user = userInp.value.trim();
    const pass = passInp.value.trim();

    if (autoFillToggle.checked && (!user || !pass)) {
      status.style.color = "red";
      status.textContent =
        "❌ Thất bại: Vui lòng điền đầy đủ MSSV và Mật khẩu (hoặc tắt Tự động điền tài khoản)!";
      return;
    }

    const customColorsObj = {};
    const portalColorFields = {};
    COLOR_KEYS.forEach((key) => {
      const triggerHex = document.getElementById("trigger-" + key)?.dataset?.hex;
      const hiddenHex = document.getElementById("color-" + key)?.value;
      const candidate = triggerHex || hiddenHex;
      const validHex =
        candidate && isValidHex(candidate) ? candidate : DEFAULT_COLORS[key];
      customColorsObj[key] = validHex;
      portalColorFields[STORAGE_COLOR_MAP[key]] = validHex;
    });

    const notifyIntervalNum = Number(notifyIntervalSelect?.value || 30) || 30;
    const notifySettingsObj = {
      enabled: notifyEnabledToggle ? notifyEnabledToggle.checked : true,
      intervalMinutes: notifyIntervalNum,
      notifyNewGrades: notifyGradesToggle ? notifyGradesToggle.checked : true,
      notifyNewExams: notifyExamsToggle ? notifyExamsToggle.checked : true,
      notifyScheduleChanges: notifyScheduleToggle ? notifyScheduleToggle.checked : true,
      notifyLmsDeadlines: notifyLmsToggle ? notifyLmsToggle.checked : true,
      lmsRemindHours: [24, 3],
    };

    chrome.storage.sync.set(
      {
        webAppUrl: url,
        iuhUser: user,
        iuhPass: pass,
        autoSyncEnabled: Boolean(url) && autoSyncToggle.checked,
        autoFillInfo: autoFillToggle.checked,
        autoCaptcha: autoCaptchaToggle.checked,
        autoClickLogin: autoClickToggle.checked,
        lmsAutoLoginEnabled: lmsAutoLoginToggle ? lmsAutoLoginToggle.checked : false,
        lmsUseSvCreds: lmsUseSvToggle ? lmsUseSvToggle.checked : true,
        lmsUser: lmsUserInp ? lmsUserInp.value.trim() : "",
        lmsPass: lmsPassInp ? lmsPassInp.value : "",
        notifyEnabled: notifySettingsObj.enabled,
        notifyInterval: notifySettingsObj.intervalMinutes,
        notifyNewGrades: notifySettingsObj.notifyNewGrades,
        notifyNewExams: notifySettingsObj.notifyNewExams,
        notifyScheduleChanges: notifySettingsObj.notifyScheduleChanges,
        notifyLmsDeadlines: notifySettingsObj.notifyLmsDeadlines,
        notifySettings: notifySettingsObj,
        customColors: customColorsObj,
        ...portalColorFields,
      },
      () => {
        try {
          chrome.runtime.sendMessage(
            { action: "updateNotifySettings", settings: notifySettingsObj },
            () => {
              const ignoreErr = chrome.runtime.lastError;
            },
          );
        } catch (_) {}

        status.style.color = "#0f9d58";
        status.textContent = url
          ? "🚀 Hệ thống ghi nhận: Đã cập nhật và lưu cấu hình thành công!"
          : "✅ Đã lưu tài khoản & cấu hình! (Đồng bộ Google Calendar sẽ bật khi thêm link GAS)";
        setTimeout(() => {
          status.textContent = "";
        }, 3500);
      },
    );
  });

  // ---- Show/hide password ----
  const togglePassword = document.getElementById("togglePassword");
  const eyeIcon = document.getElementById("eyeIcon");
  const passInput = document.getElementById("password");

  if (togglePassword && passInput && eyeIcon) {
    togglePassword.addEventListener("click", function () {
      const isPassword = passInput.getAttribute("type") === "password";
      passInput.setAttribute("type", isPassword ? "text" : "password");
      if (isPassword) {
        eyeIcon.innerHTML =
          '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>';
        eyeIcon.setAttribute("stroke", "#0056b3");
        togglePassword.setAttribute("title", "Ẩn mật khẩu");
      } else {
        eyeIcon.innerHTML =
          '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line>';
        eyeIcon.setAttribute("stroke", "#666");
        togglePassword.setAttribute("title", "Hiện mật khẩu");
      }
    });
  }

  // ---- Survey button ----
  const btnStartSurvey = document.getElementById("btnStartSurvey");
  const surveyStatus = document.getElementById("survey-status");

  if (btnStartSurvey) {
    btnStartSurvey.addEventListener("click", async () => {
      surveyStatus.style.display = "block";
      surveyStatus.textContent = "Đang ghi nhận cờ hiệu hoạt động...";

      await chrome.storage.local.set({
        iuh_auto_survey_running: true,
        iuh_survey_current_index: 0,
        iuh_survey_urls: [],
      });

      surveyStatus.textContent =
        "Đang kiểm tra và điều hướng đến trang khảo sát...";

      chrome.tabs.query({ url: "*://sv.iuh.edu.vn/*" }, (tabs) => {
        if (tabs.length > 0) {
          chrome.tabs.update(tabs[0].id, {
            url: "https://sv.iuh.edu.vn/sinh-vien/danh-sach-khao-sat.html",
            active: true,
          });
        } else {
          chrome.tabs.create({
            url: "https://sv.iuh.edu.vn/sinh-vien/danh-sach-khao-sat.html",
          });
        }
      });
    });
  }
});
