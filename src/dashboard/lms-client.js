// src/dashboard/lms-client.js
// LMS IUH (https://lms.iuh.edu.vn) client + Deadline Radar & Course Shortcuts UI.
(function (root) {
  "use strict";

  const LMS_ORIGIN = "https://lms.iuh.edu.vn";
  const LMS_ORIGIN_PATTERN = "https://lms.iuh.edu.vn/*";
  const LMS_MY_URL = `${LMS_ORIGIN}/my/`;
  const LMS_LOGIN_URL = `${LMS_ORIGIN}/login/index.php`;
  const LMS_AJAX_URL = `${LMS_ORIGIN}/lib/ajax/service.php`;
  const LMS_STORAGE_KEY = "iuh_lms_data";
  const LMS_MIN_GAP_MS = 250;
  const LMS_TIMEOUT_MS = 15000;
  const LMS_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

  let _lmsQueueTail = Promise.resolve();
  let _lmsLastRequestAt = 0;

  let _lmsState = {
    initialized: false,
    loading: false,
    status: "IDLE", // IDLE | OK | REQUIRE_LOGIN | NEED_PERMISSION | ERROR
    permInManifest: true,
    errorMessage: "",
    data: null,
    activeFilter: "all", // all | urgent | soon3d
    showAllCourses: false,
  };

  function lmsEscapeHtml(str) {
    if (typeof root.escapeHtml === "function") {
      return root.escapeHtml(str === null || str === undefined ? "" : String(str));
    }
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function sanitizeHttpUrl(rawUrl, fallbackUrl = LMS_MY_URL) {
    const raw = String(rawUrl || "").trim();
    if (!raw) return fallbackUrl;
    try {
      const parsed = new URL(raw, LMS_ORIGIN);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.href;
      }
    } catch (_) {}
    return fallbackUrl;
  }

  function getParser() {
    if (root.IuhLmsParser) return root.IuhLmsParser;
    if (typeof require === "function") {
      try {
        return require("../shared/lms-parser.js");
      } catch (_) {}
    }
    throw new Error("IuhLmsParser chưa được tải.");
  }

  /**
   * Sequential queue for all requests to lms.iuh.edu.vn (min 250ms gap).
   */
  function lmsEnqueue(task) {
    const run = async () => {
      const wait = _lmsLastRequestAt + LMS_MIN_GAP_MS - Date.now();
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      try {
        return await task();
      } finally {
        _lmsLastRequestAt = Date.now();
      }
    };
    const p = _lmsQueueTail.then(run, run);
    _lmsQueueTail = p.catch(() => {});
    return p;
  }

  async function lmsFetchWithTimeout(url, options = {}, timeoutMs = LMS_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...options,
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  async function callMoodleAjax(sesskey, methodname, args) {
    const url = `${LMS_AJAX_URL}?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(methodname)}`;
    return lmsEnqueue(async () => {
      const res = await lmsFetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify([{ index: 0, methodname, args }]),
      });
      if (!res.ok) {
        throw new Error(`LMS AJAX HTTP ${res.status}`);
      }
      return res.json();
    });
  }

  async function readLmsCache() {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
    return new Promise((resolve) => {
      chrome.storage.local.get([LMS_STORAGE_KEY], (res) => {
        resolve(res?.[LMS_STORAGE_KEY] || null);
      });
    });
  }

  async function writeLmsCache(payload) {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    return new Promise((resolve) => {
      chrome.storage.local.set({ [LMS_STORAGE_KEY]: payload }, () => resolve());
    });
  }

  function isLmsOriginInLoadedManifest() {
    try {
      const manifest =
        typeof chrome !== "undefined" && chrome.runtime?.getManifest
          ? chrome.runtime.getManifest()
          : null;
      const hosts = Array.isArray(manifest?.host_permissions)
        ? manifest.host_permissions
        : [];
      return hosts.some((h) => String(h).includes("lms.iuh.edu.vn"));
    } catch (_) {
      return true;
    }
  }

  async function hasLmsHostPermission() {
    if (
      typeof chrome === "undefined" ||
      !chrome.permissions ||
      typeof chrome.permissions.contains !== "function"
    ) {
      return true;
    }
    return new Promise((resolve) => {
      try {
        chrome.permissions.contains({ origins: [LMS_ORIGIN_PATTERN] }, (granted) => {
          if (chrome.runtime?.lastError) {
            resolve(true);
            return;
          }
          resolve(Boolean(granted));
        });
      } catch (_) {
        resolve(true);
      }
    });
  }

  function openExtensionDetailsPage() {
    if (typeof chrome !== "undefined" && chrome.tabs?.create && chrome.runtime?.id) {
      chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    }
  }

  function reloadExtensionNow() {
    if (typeof chrome !== "undefined" && typeof chrome.runtime?.reload === "function") {
      chrome.runtime.reload();
    }
  }

  async function requestLmsHostPermission() {
    if (
      typeof chrome === "undefined" ||
      !chrome.permissions ||
      typeof chrome.permissions.request !== "function"
    ) {
      return { granted: false, needsReload: true };
    }
    return new Promise((resolve) => {
      try {
        chrome.permissions.request({ origins: [LMS_ORIGIN_PATTERN] }, (granted) => {
          const err = chrome.runtime?.lastError;
          if (err) {
            resolve({ granted: false, needsReload: true, error: err.message });
            return;
          }
          resolve({ granted: Boolean(granted), needsReload: false });
        });
      } catch (err) {
        resolve({ granted: false, needsReload: true, error: err?.message || "" });
      }
    });
  }

  /**
   * Fetch LMS dashboard, enrolled courses, and upcoming deadlines sequentially.
   * Checks isMoodleAjaxAuthError on every AJAX response.
   */
  async function fetchLmsData() {
    const parser = getParser();

    const inManifest = isLmsOriginInLoadedManifest();
    if (!inManifest || !(await hasLmsHostPermission())) {
      return { status: "NEED_PERMISSION", inManifest, fetchedAt: Date.now() };
    }

    // 1. Fetch /my/ sequentially
    const dashResp = await lmsEnqueue(async () => {
      const res = await lmsFetchWithTimeout(LMS_MY_URL, { method: "GET" });
      const html = await res.text();
      return { url: res.url || LMS_MY_URL, status: res.status, ok: res.ok, html };
    });

    if (parser.isMoodleLoginPage(dashResp.html, dashResp.url)) {
      return { status: "REQUIRE_LOGIN", fetchedAt: Date.now() };
    }
    if (!dashResp.ok) {
      throw new Error(`Không thể tải trang LMS (HTTP ${dashResp.status})`);
    }

    const sesskey = parser.extractMoodleSesskey(dashResp.html);
    if (!sesskey) {
      return { status: "REQUIRE_LOGIN", fetchedAt: Date.now() };
    }

    const parsedHtml = parser.parseMoodleDashboardHtml(dashResp.html);

    // 2. Sequential AJAX: enrolled courses (inprogress -> fallback all)
    let ajaxCourses = [];
    const coursesJson = await callMoodleAjax(
      sesskey,
      "core_course_get_enrolled_courses_by_timeline_classification",
      {
        classification: "inprogress",
        limit: 48,
        offset: 0,
        sort: "fullname asc",
      },
    );
    if (parser.isMoodleAjaxAuthError(coursesJson)) {
      return { status: "REQUIRE_LOGIN", fetchedAt: Date.now() };
    }
    ajaxCourses = Array.isArray(coursesJson?.[0]?.data?.courses)
      ? coursesJson[0].data.courses
      : [];

    if (ajaxCourses.length === 0) {
      const allCoursesJson = await callMoodleAjax(
        sesskey,
        "core_course_get_enrolled_courses_by_timeline_classification",
        {
          classification: "all",
          limit: 48,
          offset: 0,
          sort: "fullname asc",
        },
      );
      if (parser.isMoodleAjaxAuthError(allCoursesJson)) {
        return { status: "REQUIRE_LOGIN", fetchedAt: Date.now() };
      }
      ajaxCourses = Array.isArray(allCoursesJson?.[0]?.data?.courses)
        ? allCoursesJson[0].data.courses
        : [];
    }

    // 3. Sequential AJAX: upcoming action events / deadlines
    const nowSec = Math.floor(Date.now() / 1000);
    let ajaxEvents = [];
    try {
      const eventsJson = await callMoodleAjax(
        sesskey,
        "core_calendar_get_action_events_by_timesort",
        {
          timesortfrom: nowSec - 7 * 86400,
          timesortto: nowSec + 30 * 86400,
          limitnum: 50,
          limittononsuspendedevents: true,
        },
      );
      if (parser.isMoodleAjaxAuthError(eventsJson)) {
        return { status: "REQUIRE_LOGIN", fetchedAt: Date.now() };
      }
      ajaxEvents = Array.isArray(eventsJson?.[0]?.data?.events)
        ? eventsJson[0].data.events
        : [];
    } catch (_) {
      ajaxEvents = [];
    }

    // Merge HTML fallback events if AJAX returns empty
    const fallbackEvents = ajaxEvents.length === 0 ? parsedHtml.upcomingEvents : [];

    const courses = parser.normalizeMoodleCourses(ajaxCourses, parsedHtml.courses, new Date());
    const deadlines = parser.normalizeMoodleDeadlines(ajaxEvents, fallbackEvents, nowSec);
    const currentSemCourse = courses.find((c) => c.isCurrentSemester);
    const currentSemesterLabel = currentSemCourse
      ? currentSemCourse.semesterLabel
      : courses[0]?.semesterLabel || "";

    const result = {
      status: "OK",
      fetchedAt: Date.now(),
      userId: parsedHtml.userId || null,
      studentName: parsedHtml.studentName || "",
      currentSemesterLabel,
      courses,
      deadlines,
    };

    await writeLmsCache(result);
    return result;
  }

  function ensureLmsStyles() {
    if (typeof document === "undefined" || !document.head) return;
    if (document.getElementById("lms-client-styles")) return;

    const style = document.createElement("style");
    style.id = "lms-client-styles";
    style.textContent = `
      .lms-shell { display: flex; flex-direction: column; gap: 18px; }
      .lms-header-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .lms-link-btn {
        display: inline-flex; align-items: center; gap: 6px; padding: 9px 14px;
        border-radius: 8px; border: 1px solid var(--border-color); background: var(--bg-card);
        color: var(--text-main); text-decoration: none; font-size: 13px; font-weight: 600;
        cursor: pointer; transition: border-color 0.15s ease, background-color 0.15s ease;
      }
      .lms-link-btn:hover { border-color: var(--primary); background: var(--hover-tint); }
      .lms-card {
        background: var(--bg-card); border: 1px solid var(--border-color);
        border-radius: 12px; padding: 18px 20px; box-shadow: var(--card-shadow);
      }
      .lms-auth-gate {
        display: flex; flex-direction: column; align-items: flex-start; gap: 12px;
        border-left: 4px solid var(--warning);
      }
      .lms-auth-gate h3 { margin: 0; font-size: 16px; color: var(--text-main); }
      .lms-auth-gate p { margin: 0; font-size: 13px; color: var(--text-muted); line-height: 1.5; }
      .lms-error-banner {
        border-left: 4px solid var(--danger); background: light-dark(rgba(220,38,38,0.06), rgba(239,68,68,0.1));
        color: var(--danger); padding: 12px 16px; border-radius: 8px; font-size: 13px;
      }
      .lms-section-head {
        display: flex; justify-content: space-between; align-items: center;
        gap: 12px; flex-wrap: wrap; margin-bottom: 14px;
      }
      .lms-section-title {
        margin: 0; font-size: 16px; font-weight: 700; color: var(--text-main);
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .lms-count-pill {
        display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px;
        font-size: 11.5px; font-weight: 700; background: var(--bg-surface);
        color: var(--text-muted); border: 1px solid var(--border-color);
      }
      .lms-filter-strip { display: flex; gap: 8px; flex-wrap: wrap; }
      .lms-filter-pill {
        padding: 6px 12px; border-radius: 999px; border: 1px solid var(--border-color);
        background: var(--bg-surface); color: var(--text-muted); font-size: 12px;
        font-weight: 600; cursor: pointer; transition: all 0.15s ease;
      }
      .lms-filter-pill:hover { border-color: var(--primary); color: var(--text-main); }
      .lms-filter-pill.active {
        background: var(--primary); border-color: var(--primary); color: #ffffff;
      }
      .lms-deadline-list { display: flex; flex-direction: column; gap: 10px; }
      .lms-deadline-item {
        display: flex; justify-content: space-between; align-items: center; gap: 14px;
        padding: 12px 14px; border-radius: 10px; border: 1px solid var(--border-color);
        background: var(--bg-surface); flex-wrap: wrap;
      }
      .lms-deadline-item.is-overdue { border-left: 4px solid var(--danger); }
      .lms-deadline-item.is-urgent24h { border-left: 4px solid var(--warning); }
      .lms-deadline-item.is-soon72h { border-left: 4px solid var(--primary); }
      .lms-deadline-main { display: flex; flex-direction: column; gap: 4px; min-width: 220px; flex: 1; }
      .lms-deadline-badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .lms-badge {
        display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
        font-size: 11px; font-weight: 700;
      }
      .lms-badge-overdue { background: light-dark(rgba(220,38,38,0.12), rgba(239,68,68,0.2)); color: var(--danger); }
      .lms-badge-urgent24h { background: light-dark(rgba(217,119,6,0.12), rgba(245,158,11,0.2)); color: var(--warning); }
      .lms-badge-soon72h { background: light-dark(rgba(37,99,235,0.12), rgba(59,130,246,0.2)); color: var(--primary); }
      .lms-badge-upcoming { background: light-dark(rgba(5,150,105,0.12), rgba(34,197,94,0.2)); color: var(--success); }
      .lms-badge-mod {
        background: var(--bg-card); color: var(--text-muted); border: 1px solid var(--border-color);
      }
      .lms-deadline-title { font-size: 14px; font-weight: 700; color: var(--text-main); }
      .lms-deadline-course { font-size: 12px; color: var(--text-muted); }
      .lms-deadline-right {
        display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-left: auto;
      }
      .lms-deadline-time { text-align: right; font-size: 12px; color: var(--text-muted); }
      .lms-deadline-time strong { display: block; color: var(--text-main); font-size: 12.5px; }
      .lms-courses-grid {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px;
      }
      .lms-course-card {
        display: flex; flex-direction: column; justify-content: space-between; gap: 10px;
        padding: 14px 16px; border-radius: 10px; border: 1px solid var(--border-color);
        background: var(--bg-surface); text-decoration: none; color: inherit;
        transition: border-color 0.15s ease, transform 0.12s ease;
      }
      .lms-course-card:hover { border-color: var(--primary); transform: translateY(-1px); }
      .lms-course-title {
        font-size: 14px; font-weight: 700; color: var(--text-main); line-height: 1.4;
      }
      .lms-course-meta {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        font-size: 11.5px; color: var(--text-muted);
      }
      .lms-code-chip {
        font-family: var(--font-mono); font-size: 11px; padding: 2px 6px; border-radius: 4px;
        background: var(--bg-card); border: 1px solid var(--border-color); color: var(--text-main);
      }
      .lms-history-group { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border-color); }
      .lms-history-sem-title {
        margin: 0 0 10px 0; font-size: 13px; font-weight: 700; color: var(--text-muted);
      }
      .lms-empty {
        padding: 20px; text-align: center; color: var(--text-muted); font-size: 13px;
        border: 1px dashed var(--border-color); border-radius: 10px;
      }
    `;
    document.head.appendChild(style);
  }

  function formatDueDate(dueAtSec) {
    if (!dueAtSec || dueAtSec <= 0) return "Chưa rõ thời hạn";
    const d = new Date(dueAtSec * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatRelativeDue(dueAtSec, nowSec) {
    if (!dueAtSec || dueAtSec <= 0) return "";
    const diff = dueAtSec - nowSec;
    const abs = Math.abs(diff);
    const mins = Math.round(abs / 60);
    const hours = Math.round(abs / 3600);
    const days = Math.floor(abs / 86400);

    let spanText;
    if (abs < 3600) {
      spanText = `${Math.max(1, mins)} phút`;
    } else if (abs < 86400) {
      spanText = `${hours} giờ`;
    } else {
      const remHours = Math.round((abs % 86400) / 3600);
      spanText = remHours > 0 ? `${days} ngày ${remHours} giờ` : `${days} ngày`;
    }
    return diff < 0 ? `Quá hạn ${spanText}` : `Còn ${spanText}`;
  }

  function getUrgencyLabel(urgency) {
    switch (urgency) {
      case "overdue":
        return "Quá hạn";
      case "urgent24h":
        return "Gấp ≤ 24h";
      case "soon72h":
        return "Sắp tới ≤ 3 ngày";
      default:
        return "Sắp tới";
    }
  }

  function getModuleLabel(modulename) {
    const m = String(modulename || "").toLowerCase();
    if (m === "assign") return "Bài tập";
    if (m === "quiz") return "Trắc nghiệm";
    if (m === "attendance") return "Điểm danh";
    if (m === "forum") return "Diễn đàn";
    if (m === "workshop") return "Workshop";
    return m ? m : "Hoạt động";
  }

  function filterDeadlines(deadlines, filterMode) {
    const list = Array.isArray(deadlines) ? deadlines : [];
    if (filterMode === "urgent") {
      return list.filter((d) => d.urgency === "overdue" || d.urgency === "urgent24h");
    }
    if (filterMode === "soon3d") {
      return list.filter(
        (d) =>
          d.urgency === "overdue" ||
          d.urgency === "urgent24h" ||
          d.urgency === "soon72h",
      );
    }
    return list;
  }

  function renderLmsTab() {
    ensureLmsStyles();
    const container = document.getElementById("tab-content-lms");
    if (!container) return;

    const data = _lmsState.data;
    const nowSec = Math.floor(Date.now() / 1000);
    const lastSyncText = data?.fetchedAt
      ? `Cập nhật: ${new Date(data.fetchedAt).toLocaleString("vi-VN")}`
      : "Chưa đồng bộ";
    const studentInfo = data?.studentName ? `Sinh viên: ${data.studentName} · ` : "";

    let bodyHtml = "";

    if (_lmsState.loading && !data) {
      bodyHtml = `
        <div class="lms-card">
          <div class="lms-empty">⏳ Đang kết nối LMS IUH và tải danh sách deadline / môn học...</div>
        </div>
      `;
    } else if (_lmsState.status === "NEED_PERMISSION") {
      const staleManifest = _lmsState.permInManifest === false;
      bodyHtml = `
        <div id="lms-permission-gate" class="lms-card lms-auth-gate">
          <h3>🔐 ${staleManifest ? "Cần Reload Extension để nạp quyền mới" : "Cần cấp quyền truy cập lms.iuh.edu.vn"}</h3>
          <p>
            ${
              staleManifest
                ? "Chrome vẫn đang chạy bản <strong>manifest.json</strong> cũ (nhấn F5 trang Dashboard sẽ không nạp lại manifest). Hãy bấm <strong>Reload Extension ngay</strong> bên dưới (tab này sẽ đóng, sau đó bạn bấm lại icon IUH Dashboard trên thanh công cụ)."
                : "Manifest đã khai báo quyền <strong>lms.iuh.edu.vn</strong>, nhưng Chrome đang tắt trong mục <em>Site access</em>. Hãy bấm <strong>Cấp quyền truy cập LMS IUH</strong> bên dưới hoặc mở cài đặt Extension để bật quyền."
            }
          </p>
          <div class="lms-header-actions">
            ${
              staleManifest
                ? `<button type="button" id="btn-lms-reload-ext" class="btn-primary">
                    🔄 Reload Extension ngay
                  </button>`
                : `<button type="button" id="btn-lms-grant-perm" class="btn-primary">
                    🔓 Cấp quyền truy cập LMS IUH
                  </button>`
            }
            <button type="button" id="btn-lms-open-ext-settings" class="lms-link-btn">
              ⚙️ Mở cài đặt Extension
            </button>
            <button type="button" id="btn-lms-retry-auth" class="lms-link-btn">
              🔄 Thử tải lại
            </button>
          </div>
        </div>
      `;
    } else if (_lmsState.status === "REQUIRE_LOGIN") {
      bodyHtml = `
        <div id="lms-auth-gate" class="lms-card lms-auth-gate">
          <h3>🔒 Cần đăng nhập LMS IUH</h3>
          <p>
            Phiên đăng nhập tại <strong>lms.iuh.edu.vn</strong> chưa sẵn sàng hoặc đã hết hạn.
            Vui lòng đăng nhập LMS rồi bấm <strong>Làm mới dữ liệu</strong>.
          </p>
          <div class="lms-header-actions">
            <a href="${LMS_LOGIN_URL}" target="_blank" rel="noopener noreferrer" class="btn-primary" style="text-decoration:none;">
              🔑 Đăng nhập LMS IUH
            </a>
            <button type="button" id="btn-lms-retry-auth" class="lms-link-btn">
              🔄 Đã đăng nhập, tải lại
            </button>
          </div>
        </div>
      `;
    }

    if (_lmsState.status === "ERROR" && _lmsState.errorMessage) {
      bodyHtml += `
        <div class="lms-error-banner">
          ⚠️ Không thể làm mới dữ liệu LMS: ${lmsEscapeHtml(_lmsState.errorMessage)}
        </div>
      `;
    }

    if (data && data.status === "OK") {
      const allDeadlines = Array.isArray(data.deadlines) ? data.deadlines : [];
      const filteredDeadlines = filterDeadlines(allDeadlines, _lmsState.activeFilter);
      const urgentCount = allDeadlines.filter(
        (d) => d.urgency === "overdue" || d.urgency === "urgent24h",
      ).length;
      const soon3dCount = allDeadlines.filter(
        (d) =>
          d.urgency === "overdue" ||
          d.urgency === "urgent24h" ||
          d.urgency === "soon72h",
      ).length;

      const deadlineItemsHtml =
        filteredDeadlines.length === 0
          ? `<div class="lms-empty">✅ Không có hạn nộp / sự kiện nào trong bộ lọc này.</div>`
          : filteredDeadlines
              .map((ev) => {
                const safeHref = sanitizeHttpUrl(ev.url, LMS_MY_URL);
                const actionLabel = ev.actionName || "Mở trên LMS";
                const relText = formatRelativeDue(ev.dueAtSec, nowSec);
                return `
                  <div class="lms-deadline-item is-${lmsEscapeHtml(ev.urgency)}">
                    <div class="lms-deadline-main">
                      <div class="lms-deadline-badges">
                        <span class="lms-badge lms-badge-${lmsEscapeHtml(ev.urgency)}">${lmsEscapeHtml(getUrgencyLabel(ev.urgency))}</span>
                        <span class="lms-badge lms-badge-mod">${lmsEscapeHtml(getModuleLabel(ev.modulename))}</span>
                        ${ev.actionable === false ? `<span class="lms-badge lms-badge-mod">Không cần thao tác</span>` : ""}
                      </div>
                      <div class="lms-deadline-title">${lmsEscapeHtml(ev.name)}</div>
                      ${ev.courseName ? `<div class="lms-deadline-course">📚 ${lmsEscapeHtml(ev.courseName)}</div>` : ""}
                    </div>
                    <div class="lms-deadline-right">
                      <div class="lms-deadline-time">
                        <strong>${lmsEscapeHtml(formatDueDate(ev.dueAtSec))}</strong>
                        <span>${lmsEscapeHtml(relText)}</span>
                      </div>
                      <a href="${lmsEscapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" class="lms-link-btn">
                        ${lmsEscapeHtml(actionLabel)} ↗
                      </a>
                    </div>
                  </div>
                `;
              })
              .join("");

      const allCourses = Array.isArray(data.courses) ? data.courses : [];
      const currentCourses = allCourses.filter((c) => c.isCurrentSemester);
      const historyCourses = allCourses.filter((c) => !c.isCurrentSemester);
      const currentSemTitle =
        data.currentSemesterLabel ||
        currentCourses[0]?.semesterLabel ||
        "Kỳ hiện tại";

      const renderCourseGrid = (courses) => {
        if (!courses.length) {
          return `<div class="lms-empty">Chưa có khóa học nào.</div>`;
        }
        return `
          <div class="lms-courses-grid">
            ${courses
              .map((c) => {
                const safeHref = sanitizeHttpUrl(c.viewurl, LMS_MY_URL);
                return `
                  <a href="${lmsEscapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" class="lms-course-card">
                    <div class="lms-course-title">${lmsEscapeHtml(c.displayName || c.fullname)}</div>
                    <div class="lms-course-meta">
                      <span>${lmsEscapeHtml(c.semesterLabel || "Khác")}</span>
                      ${c.maLHP ? `<span class="lms-code-chip">${lmsEscapeHtml(c.maLHP)}</span>` : ""}
                    </div>
                  </a>
                `;
              })
              .join("")}
          </div>
        `;
      };

      let historyHtml = "";
      if (_lmsState.showAllCourses && historyCourses.length > 0) {
        const groups = new Map();
        for (const hc of historyCourses) {
          const key = hc.semesterLabel || "Khác";
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(hc);
        }
        historyHtml = Array.from(groups.entries())
          .map(
            ([semLabel, list]) => `
              <div class="lms-history-group">
                <h4 class="lms-history-sem-title">${lmsEscapeHtml(semLabel)} (${list.length} môn)</h4>
                ${renderCourseGrid(list)}
              </div>
            `,
          )
          .join("");
      }

      bodyHtml += `
        <section id="lms-deadline-radar" class="lms-card">
          <div class="lms-section-head">
            <h2 class="lms-section-title">
              📡 Deadline Radar
              <span class="lms-count-pill">${allDeadlines.length} sự kiện</span>
            </h2>
            <div class="lms-filter-strip" role="group" aria-label="Lọc hạn nộp LMS">
              <button type="button" class="lms-filter-pill ${_lmsState.activeFilter === "all" ? "active" : ""}" data-lms-filter="all">
                Tất cả (${allDeadlines.length})
              </button>
              <button type="button" class="lms-filter-pill ${_lmsState.activeFilter === "urgent" ? "active" : ""}" data-lms-filter="urgent">
                Quá hạn / ≤ 24h (${urgentCount})
              </button>
              <button type="button" class="lms-filter-pill ${_lmsState.activeFilter === "soon3d" ? "active" : ""}" data-lms-filter="soon3d">
                ≤ 3 ngày (${soon3dCount})
              </button>
            </div>
          </div>
          <div class="lms-deadline-list">${deadlineItemsHtml}</div>
        </section>

        <section id="lms-courses-section" class="lms-card">
          <div class="lms-section-head">
            <h2 class="lms-section-title">
              📚 Môn học kỳ hiện tại — ${lmsEscapeHtml(currentSemTitle)}
              <span class="lms-count-pill">${currentCourses.length} môn</span>
            </h2>
            ${
              historyCourses.length > 0
                ? `<button type="button" id="btn-lms-toggle-all-courses" class="lms-link-btn">
                    ${_lmsState.showAllCourses ? "Thu gọn các kỳ trước" : `Xem tất cả các kỳ (${allCourses.length})`}
                  </button>`
                : ""
            }
          </div>
          ${renderCourseGrid(currentCourses.length > 0 ? currentCourses : allCourses)}
          ${historyHtml}
        </section>
      `;
    }

    container.innerHTML = `
      <div class="lms-shell">
        <div class="topbar">
          <div>
            <h1>🎓 LMS IUH — Deadline Radar &amp; Khóa học</h1>
            <p class="subtitle">${lmsEscapeHtml(studentInfo + lastSyncText)}</p>
          </div>
          <div class="lms-header-actions">
            <button type="button" id="btn-lms-refresh" class="btn-primary" ${_lmsState.loading ? "disabled" : ""}>
              ${_lmsState.loading ? "⏳ Đang tải..." : "🔄 Làm mới dữ liệu LMS"}
            </button>
            <a href="${LMS_MY_URL}" target="_blank" rel="noopener noreferrer" class="lms-link-btn">
              ↗ Mở LMS IUH
            </a>
          </div>
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  function bindLmsDelegatedEvents() {
    const container = document.getElementById("tab-content-lms");
    if (!container || container.dataset.lmsBound === "1") return;
    container.dataset.lmsBound = "1";

    container.addEventListener("click", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (target.closest("#btn-lms-reload-ext")) {
        reloadExtensionNow();
        return;
      }

      if (target.closest("#btn-lms-open-ext-settings")) {
        openExtensionDetailsPage();
        return;
      }

      if (target.closest("#btn-lms-grant-perm")) {
        requestLmsHostPermission().then((res) => {
          if (res.granted) {
            loadLmsTab(true);
          } else {
            _lmsState.status = "ERROR";
            _lmsState.errorMessage = res.needsReload
              ? `Chrome từ chối cấp quyền (${res.error || "manifest chưa được reload"}). Hãy bấm Mở cài đặt Extension → Reload (🔄) cho IUH Dashboard.`
              : "Bạn chưa cho phép quyền truy cập lms.iuh.edu.vn.";
            renderLmsTab();
          }
        });
        return;
      }

      if (target.closest("#btn-lms-refresh") || target.closest("#btn-lms-retry-auth")) {
        loadLmsTab(true);
        return;
      }

      const filterBtn = target.closest("[data-lms-filter]");
      if (filterBtn) {
        const nextFilter = filterBtn.getAttribute("data-lms-filter") || "all";
        _lmsState.activeFilter = nextFilter;
        renderLmsTab();
        return;
      }

      if (target.closest("#btn-lms-toggle-all-courses")) {
        _lmsState.showAllCourses = !_lmsState.showAllCourses;
        renderLmsTab();
      }
    });
  }

  async function loadLmsTab(forceRefresh = false) {
    bindLmsDelegatedEvents();

    if (!forceRefresh && !_lmsState.data) {
      const cached = await readLmsCache();
      if (cached && cached.status === "OK") {
        _lmsState.data = cached;
        _lmsState.status = "OK";
        renderLmsTab();
        const ageMs = Date.now() - Number(cached.fetchedAt || 0);
        if (ageMs < LMS_CACHE_TTL_MS) {
          return _lmsState.data;
        }
      }
    }

    if (_lmsState.loading) return _lmsState.data;
    _lmsState.loading = true;
    _lmsState.errorMessage = "";
    renderLmsTab();

    try {
      const result = await fetchLmsData();
      if (result.status === "NEED_PERMISSION") {
        _lmsState.status = "NEED_PERMISSION";
        _lmsState.permInManifest = result.inManifest !== false;
      } else if (result.status === "REQUIRE_LOGIN") {
        _lmsState.status = "REQUIRE_LOGIN";
      } else {
        _lmsState.status = "OK";
        _lmsState.data = result;
      }
      return result;
    } catch (err) {
      _lmsState.status = "ERROR";
      _lmsState.errorMessage = err?.message || "Lỗi kết nối tới LMS IUH.";
      return { status: "ERROR", error: _lmsState.errorMessage };
    } finally {
      _lmsState.loading = false;
      renderLmsTab();
    }
  }

  function initLmsTab() {
    if (!_lmsState.initialized) {
      _lmsState.initialized = true;
    }
    bindLmsDelegatedEvents();
    renderLmsTab();
    return loadLmsTab(false);
  }

  root.IuhLmsClient = {
    LMS_ORIGIN,
    LMS_STORAGE_KEY,
    LMS_MIN_GAP_MS,
    lmsEnqueue,
    fetchLmsData,
    initLmsTab,
    loadLmsTab,
    renderLmsTab,
  };
  root.initLmsTab = initLmsTab;
  root.loadLmsTab = loadLmsTab;
})(typeof globalThis !== "undefined" ? globalThis : window);
