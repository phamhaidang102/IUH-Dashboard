// src/dashboard/drl-client.js
// Client & Tab UI for Feature R4 — Điểm rèn luyện Tracking (https://doantn.iuh.edu.vn/doanvien.html)
"use strict";

(function (globalScope) {
  const DRL_PORTAL_URL = "https://doantn.iuh.edu.vn/doanvien.html";
  const DRL_ORIGIN_PATTERN = "https://doantn.iuh.edu.vn/*";
  const DRL_STORAGE_KEY = "iuh_drl_data";
  const DRL_MIN_GAP_MS = 300;
  const DRL_FETCH_TIMEOUT_MS = 15000;

  let _drlQueueTail = Promise.resolve();
  let _drlLastRequestAt = 0;
  let _drlInitialized = false;
  let _drlState = {
    loading: false,
    error: "",
    data: null,
    expandedModalIds: new Set(),
  };

  function localEscapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeEscape(value) {
    if (typeof globalScope.escapeHtml === "function") {
      return globalScope.escapeHtml(String(value ?? ""));
    }
    return localEscapeHtml(value);
  }

  function getParser() {
    if (globalScope.DrlParser) {
      return globalScope.DrlParser;
    }
    if (
      typeof globalScope.parseDrlPageHtml === "function" &&
      typeof globalScope.classifyDrlScore === "function"
    ) {
      return {
        parseDrlPageHtml: globalScope.parseDrlPageHtml,
        classifyDrlScore: globalScope.classifyDrlScore,
        formatDrlSemesterLabel: globalScope.formatDrlSemesterLabel,
      };
    }
    return null;
  }

  function drlEnqueue(fn) {
    const run = _drlQueueTail.then(async () => {
      const elapsed = Date.now() - _drlLastRequestAt;
      const waitMs = Math.max(0, DRL_MIN_GAP_MS - elapsed);
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      try {
        return await fn();
      } finally {
        _drlLastRequestAt = Date.now();
      }
    });
    _drlQueueTail = run.catch(() => {});
    return run;
  }

  async function drlFetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), DRL_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        ...options,
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} khi kết nối cổng Điểm rèn luyện`);
      }
      const html = await response.text();
      return {
        html,
        finalUrl: response.url || url,
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("Quá thời gian kết nối tới doantn.iuh.edu.vn (15s)");
      }
      throw err;
    } finally {
      clearTimeout(timerId);
    }
  }

  function isDrlOriginInLoadedManifest() {
    try {
      const manifest =
        typeof chrome !== "undefined" && chrome.runtime?.getManifest
          ? chrome.runtime.getManifest()
          : null;
      const hosts = Array.isArray(manifest?.host_permissions)
        ? manifest.host_permissions
        : [];
      return hosts.some((h) => String(h).includes("doantn.iuh.edu.vn"));
    } catch (_) {
      return true;
    }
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

  async function hasDrlHostPermission() {
    if (
      typeof chrome === "undefined" ||
      !chrome.permissions ||
      typeof chrome.permissions.contains !== "function"
    ) {
      return true;
    }
    return new Promise((resolve) => {
      try {
        chrome.permissions.contains({ origins: [DRL_ORIGIN_PATTERN] }, (granted) => {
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

  async function requestDrlHostPermission() {
    if (
      typeof chrome === "undefined" ||
      !chrome.permissions ||
      typeof chrome.permissions.request !== "function"
    ) {
      return { granted: false, needsReload: true };
    }
    return new Promise((resolve) => {
      try {
        chrome.permissions.request({ origins: [DRL_ORIGIN_PATTERN] }, (granted) => {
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

  async function fetchDrlPage() {
    const parser = getParser();
    if (!parser) {
      throw new Error("Thiếu module DrlParser (src/shared/drl-parser.js)");
    }
    const inManifest = isDrlOriginInLoadedManifest();
    if (!inManifest || !(await hasDrlHostPermission())) {
      return { status: "NEED_PERMISSION", inManifest };
    }
    return drlEnqueue(async () => {
      const { html, finalUrl } = await drlFetchWithTimeout(DRL_PORTAL_URL, {
        method: "GET",
      });
      return parser.parseDrlPageHtml(html, finalUrl);
    });
  }

  async function fetchDrlSemesterFilter(hocky, namhoc) {
    const parser = getParser();
    if (!parser) {
      throw new Error("Thiếu module DrlParser (src/shared/drl-parser.js)");
    }
    const inManifest = isDrlOriginInLoadedManifest();
    if (!inManifest || !(await hasDrlHostPermission())) {
      return { status: "NEED_PERMISSION", inManifest };
    }
    const body = new URLSearchParams({
      hocky: String(hocky ?? ""),
      namhoc: String(namhoc ?? ""),
    }).toString();

    return drlEnqueue(async () => {
      const { html, finalUrl } = await drlFetchWithTimeout(DRL_PORTAL_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      return parser.parseDrlPageHtml(html, finalUrl);
    });
  }

  async function readDrlCache() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      return null;
    }
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([DRL_STORAGE_KEY], (res) => {
          resolve(res && res[DRL_STORAGE_KEY] ? res[DRL_STORAGE_KEY] : null);
        });
      } catch (_err) {
        resolve(null);
      }
    });
  }

  async function writeDrlCache(payload) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      return;
    }
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [DRL_STORAGE_KEY]: payload }, () => resolve());
      } catch (_err) {
        resolve();
      }
    });
  }

  function formatTimestamp(ts) {
    if (!ts) return "";
    try {
      return new Date(ts).toLocaleString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
    } catch (_err) {
      return "";
    }
  }

  function getContainer() {
    if (typeof document === "undefined") return null;
    return document.getElementById("tab-content-drl");
  }

  function renderTierBadge(classification) {
    const info = classification || { label: "Chưa xếp loại", tier: "unknown" };
    const tierSlug = safeEscape(info.tier || "unknown");
    const label = safeEscape(info.label || "Chưa xếp loại");
    return `<span class="drl-tier-badge drl-tier-badge--${tierSlug}">${label}</span>`;
  }

  function renderProgressSummary(score) {
    const parser = getParser();
    const cls = parser && score !== null && score !== undefined
      ? parser.classifyDrlScore(score)
      : { label: "Chưa có", tier: "unknown", nextThreshold: 65, nextLabel: "Khá", pointsToNext: null };

    const milestones = [
      { label: "Khá", min: 65 },
      { label: "Tốt", min: 80 },
      { label: "Xuất sắc", min: 90 },
    ];

    const chipsHtml = milestones
      .map((m) => {
        const reached = typeof score === "number" && score >= m.min;
        return `<span class="drl-milestone-chip ${reached ? "is-reached" : ""}">${safeEscape(
          m.label
        )} (≥${m.min})</span>`;
      })
      .join("");

    let progressText = "Chưa có điểm tích lũy";
    if (typeof score === "number") {
      if (cls.nextThreshold === null) {
        progressText = "Đã đạt mức cao nhất: Xuất sắc (≥90)";
      } else {
        progressText = `Còn ${safeEscape(cls.pointsToNext)} điểm để đạt ${safeEscape(
          cls.nextLabel
        )} (≥${safeEscape(cls.nextThreshold)})`;
      }
    }

    const percent = typeof score === "number" ? Math.max(0, Math.min(100, score)) : 0;

    return `
      <div class="drl-progress-text">${progressText}</div>
      <progress class="drl-progress-bar" max="100" value="${safeEscape(percent)}"></progress>
      <div class="drl-milestone-chips">${chipsHtml}</div>
    `;
  }

  function renderAuthGate(container, errorMsg) {
    container.innerHTML = `
      <div class="drl-shell">
        <div class="topbar">
          <div>
            <h1>🏅 Điểm rèn luyện</h1>
            <p class="subtitle">Theo dõi điểm rèn luyện &amp; hoạt động Đoàn - Hội tại doantn.iuh.edu.vn</p>
          </div>
          <div class="drl-header-actions">
            <button type="button" id="btn-drl-refresh" class="btn-primary">🔄 Tải lại</button>
          </div>
        </div>
        ${
          errorMsg
            ? `<div class="drl-alert drl-alert--error">${safeEscape(errorMsg)}</div>`
            : ""
        }
        <div id="drl-auth-gate" class="stat-card drl-auth-gate">
          <h2>🔐 Cần đăng nhập cổng Điểm rèn luyện</h2>
          <p class="subtitle">
            Phiên đăng nhập tại <strong>doantn.iuh.edu.vn</strong> chưa sẵn sàng hoặc đã hết hạn.
            Vui lòng đăng nhập bằng trình duyệt ở cổng chính thức rồi quay lại bấm tải lại.
          </p>
          <div class="drl-auth-actions">
            <a href="${safeEscape(
              DRL_PORTAL_URL
            )}" target="_blank" rel="noopener noreferrer" class="btn-primary">
              🌐 Mở trang đăng nhập doantn.iuh.edu.vn
            </a>
            <button type="button" id="btn-drl-retry" class="drl-btn-secondary">
              🔄 Đã đăng nhập, tải lại dữ liệu
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderDrlDashboard() {
    const container = getContainer();
    if (!container) return;

    const { loading, error, data, expandedModalIds } = _drlState;

    if (!data && loading) {
      container.innerHTML = `
        <div class="drl-shell">
          <div class="topbar">
            <div>
              <h1>🏅 Điểm rèn luyện</h1>
              <p class="subtitle">Đang tải dữ liệu từ doantn.iuh.edu.vn...</p>
            </div>
          </div>
          <div class="stat-card drl-loading-card">⏳ Đang đồng bộ thông tin điểm rèn luyện...</div>
        </div>
      `;
      return;
    }

    if (data && data.status === "NEED_PERMISSION") {
      const staleManifest = data.inManifest === false;
      container.innerHTML = `
        <div class="drl-shell">
          <div class="topbar">
            <div>
              <h1>🏅 Điểm rèn luyện</h1>
              <p class="subtitle">Cổng thông tin Đoàn Thanh Niên - IUH</p>
            </div>
          </div>
          ${error ? `<div class="drl-error-banner">⚠️ ${safeEscape(error)}</div>` : ""}
          <div id="drl-permission-gate" class="stat-card drl-auth-gate">
            <h2>🔐 ${staleManifest ? "Cần Reload Extension để nạp quyền mới" : "Cần cấp quyền truy cập doantn.iuh.edu.vn"}</h2>
            <p class="subtitle">
              ${
                staleManifest
                  ? "Chrome vẫn đang chạy bản <strong>manifest.json</strong> cũ (nhấn F5 trang Dashboard sẽ không nạp lại manifest). Hãy bấm <strong>Reload Extension ngay</strong> bên dưới (tab này sẽ đóng, sau đó mở lại icon IUH Dashboard)."
                  : "Manifest đã khai báo quyền <strong>doantn.iuh.edu.vn</strong>, nhưng Chrome đang tắt trong mục <em>Site access</em>. Hãy bấm <strong>Cấp quyền truy cập cổng ĐRL</strong> bên dưới hoặc mở cài đặt Extension để bật."
              }
            </p>
            <div class="drl-auth-actions">
              ${
                staleManifest
                  ? `<button type="button" id="btn-drl-reload-ext" class="btn-primary">
                      🔄 Reload Extension ngay
                    </button>`
                  : `<button type="button" id="btn-drl-grant-perm" class="btn-primary">
                      🔓 Cấp quyền truy cập cổng ĐRL
                    </button>`
              }
              <button type="button" id="btn-drl-open-ext-settings" class="drl-btn-secondary">
                ⚙️ Mở cài đặt Extension
              </button>
              <button type="button" id="btn-drl-retry" class="drl-btn-secondary">
                🔄 Thử tải lại
              </button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (data && data.status === "REQUIRE_LOGIN") {
      renderAuthGate(container, error);
      return;
    }

    if (!data) {
      renderAuthGate(
        container,
        error || "Không thể tải dữ liệu Điểm rèn luyện. Vui lòng kiểm tra kết nối hoặc đăng nhập lại."
      );
      return;
    }

    const profile = data.profile || {};
    const avgScore = typeof profile.avgScore === "number" ? profile.avgScore : null;
    const parser = getParser();
    const avgCls =
      profile.classificationInfo ||
      (parser && avgScore !== null ? parser.classifyDrlScore(avgScore) : null);

    const semesterScores = Array.isArray(data.semesterScores) ? data.semesterScores : [];
    const participated = Array.isArray(data.participatedActivities)
      ? data.participatedActivities
      : [];
    const openActivities = Array.isArray(data.openActivities) ? data.openActivities : [];
    const filterOptions = data.filterOptions || {
      hockyOptions: [],
      namhocOptions: [],
      selectedHocky: "",
      selectedNamhoc: "",
    };
    const activeTermSummary = data.selectedTermSummary || data.currentTermSummary || null;

    const profileMetaParts = [];
    if (profile.name) profileMetaParts.push(profile.name);
    if (profile.mssv) profileMetaParts.push(`MSSV: ${profile.mssv}`);
    if (profile.info && profile.info["Lớp"]) profileMetaParts.push(`Lớp: ${profile.info["Lớp"]}`);
    if (data.fetchedAt) profileMetaParts.push(`Cập nhật: ${formatTimestamp(data.fetchedAt)}`);

    const semesterRowsHtml =
      semesterScores.length === 0
        ? `<tr><td colspan="4" class="text-center">Chưa có dữ liệu điểm rèn luyện các học kỳ.</td></tr>`
        : semesterScores
            .map((item) => {
              const cls = item.classification || (parser ? parser.classifyDrlScore(item.score) : null);
              const gapText =
                cls && cls.nextThreshold !== null && cls.pointsToNext !== null
                  ? `Còn ${safeEscape(cls.pointsToNext)}đ → ${safeEscape(cls.nextLabel)} (≥${safeEscape(
                      cls.nextThreshold
                    )})`
                  : cls && cls.nextThreshold === null
                  ? "Đạt mức cao nhất"
                  : "-";
              const liveBadge =
                item.source === "tab3_live"
                  ? `<span class="drl-source-tag">Đang tích lũy</span>`
                  : "";
              return `
                <tr>
                  <td>
                    <span class="font-medium">${safeEscape(item.semesterLabel || "-")}</span>
                    ${liveBadge}
                  </td>
                  <td class="text-center font-bold">${
                    item.score !== null && item.score !== undefined ? safeEscape(item.score) : "-"
                  }</td>
                  <td class="text-center">${renderTierBadge(cls)}</td>
                  <td>${gapText}</td>
                </tr>
              `;
            })
            .join("");

    const hockyOptionsHtml = (filterOptions.hockyOptions || [])
      .map(
        (opt) =>
          `<option value="${safeEscape(opt.value)}" ${
            opt.value === filterOptions.selectedHocky ? "selected" : ""
          }>${safeEscape(opt.label)}</option>`
      )
      .join("");

    const namhocOptionsHtml = (filterOptions.namhocOptions || [])
      .map(
        (opt) =>
          `<option value="${safeEscape(opt.value)}" ${
            opt.value === filterOptions.selectedNamhoc ? "selected" : ""
          }>${safeEscape(opt.yearRange || opt.label)}</option>`
      )
      .join("");

    const participatedRowsHtml =
      participated.length === 0
        ? `<tr><td colspan="5" class="text-center">Không có hoạt động được cộng điểm trong học kỳ đã chọn.</td></tr>`
        : participated
            .map(
              (act) => `
              <tr>
                <td class="drl-code-cell">${safeEscape(act.code)}</td>
                <td>${safeEscape(act.title)}</td>
                <td class="text-center">${safeEscape(act.semesterLabel || "-")}</td>
                <td class="text-center font-bold text-green">+${safeEscape(act.points)}</td>
                <td>${safeEscape(act.note || "-")}</td>
              </tr>
            `
            )
            .join("");

    const openCardsHtml =
      openActivities.length === 0
        ? `<div class="drl-empty-state">Hiện chưa có hoạt động nào đang mở đăng ký trên cổng ĐRL.</div>`
        : openActivities
            .map((act, idx) => {
              const modalKey = act.modalId || `open_${idx}`;
              const isExpanded = expandedModalIds.has(modalKey);
              const countStr =
                act.registeredCount !== null && act.capacity !== null
                  ? `${safeEscape(act.registeredCount)}/${safeEscape(act.capacity)}`
                  : "";
              const statusClass = act.canRegister ? "is-open" : "is-full";
              const detailsHtml = act.detailsText
                ? safeEscape(act.detailsText).replace(/\n/g, "<br>")
                : "Không có mô tả chi tiết.";

              return `
                <article class="drl-activity-card">
                  <div class="drl-activity-head">
                    <div>
                      <h3 class="drl-activity-title">${safeEscape(act.title)}</h3>
                      <div class="drl-activity-meta">
                        <span>📅 ${safeEscape(act.semesterLabel || act.semesterRaw || "-")}</span>
                        <span>⭐ +${safeEscape(act.points)} ĐRL</span>
                        <span>⏰ Hạn ĐK: ${safeEscape(act.deadline || "-")}</span>
                        ${countStr ? `<span>👥 ${countStr}</span>` : ""}
                      </div>
                    </div>
                    <span class="drl-reg-badge ${statusClass}">
                      ${safeEscape(act.canRegister ? "Đang mở đăng ký" : act.statusText || "Đã đủ")}
                    </span>
                  </div>
                  <div class="drl-activity-actions">
                    <button type="button" class="drl-btn-secondary drl-toggle-details-btn" data-drl-modal="${safeEscape(
                      modalKey
                    )}">
                      ${isExpanded ? "▲ Ẩn chi tiết" : "▼ Xem chi tiết"}
                    </button>
                    ${
                      act.canRegister
                        ? `<a href="${safeEscape(
                            DRL_PORTAL_URL
                          )}" target="_blank" rel="noopener noreferrer" class="drl-ext-btn">
                            Đăng ký trên cổng ĐRL ↗
                          </a>`
                        : ""
                    }
                  </div>
                  ${
                    isExpanded
                      ? `<div class="drl-activity-details">${detailsHtml}</div>`
                      : ""
                  }
                </article>
              `;
            })
            .join("");

    const termSummaryHtml = activeTermSummary
      ? `<div class="drl-term-summary">
          Tổng điểm hiện tại của <strong>${safeEscape(activeTermSummary.semesterLabel)}</strong>:
          <strong>${safeEscape(activeTermSummary.score ?? "-")}</strong> điểm
          ${renderTierBadge(activeTermSummary.classification)}
        </div>`
      : "";

    container.innerHTML = `
      <div class="drl-shell">
        <div class="topbar">
          <div>
            <h1>🏅 Điểm rèn luyện</h1>
            <p class="subtitle">${safeEscape(
              profileMetaParts.join(" · ") || "Cổng thông tin Đoàn Thanh Niên - IUH"
            )}</p>
          </div>
          <div class="drl-header-actions">
            <button type="button" id="btn-drl-refresh" class="btn-primary" ${
              loading ? "disabled" : ""
            }>
              ${loading ? "⏳ Đang tải..." : "🔄 Làm mới"}
            </button>
            <a href="${safeEscape(
              DRL_PORTAL_URL
            )}" target="_blank" rel="noopener noreferrer" class="drl-btn-secondary">
              🌐 Mở cổng ĐRL
            </a>
          </div>
        </div>

        ${
          error
            ? `<div class="drl-alert drl-alert--error">${safeEscape(error)}</div>`
            : ""
        }

        <section class="drl-kpi-grid" aria-label="Tổng quan Điểm rèn luyện">
          <div class="stat-card drl-kpi-card">
            <h3>Điểm TBC tích lũy</h3>
            <p class="stat-value text-blue">${
              avgScore !== null ? safeEscape(avgScore) : "-"
            }</p>
          </div>
          <div class="stat-card drl-kpi-card">
            <h3>Xếp loại tích lũy</h3>
            <div class="drl-kpi-badge-wrap">${renderTierBadge(
              avgCls || { label: profile.classification || "Chưa có", tier: "unknown" }
            )}</div>
          </div>
          <div class="stat-card drl-kpi-card drl-kpi-card--wide">
            <h3>Tiến độ mốc rèn luyện</h3>
            ${renderProgressSummary(avgScore)}
          </div>
          <div class="stat-card drl-kpi-card">
            <h3>Tình trạng sổ đoàn</h3>
            <p class="drl-book-status">${safeEscape(profile.bookStatus || "Chưa rõ")}</p>
            <p class="subtitle">${safeEscape(
              (profile.info && (profile.info["Chức vụ"] || profile.info["Khoa/viện"])) || ""
            )}</p>
          </div>
        </section>

        <section class="drl-section">
          <div class="drl-section-head">
            <h2>📊 Kết quả điểm rèn luyện theo học kỳ</h2>
            <span class="subtitle">Ngưỡng xếp loại: Khá ≥ 65 · Tốt ≥ 80 · Xuất sắc ≥ 90</span>
          </div>
          <div class="table-container">
            <div class="table-scroll">
              <table class="drl-table">
                <thead>
                  <tr>
                    <th>Học kỳ</th>
                    <th class="text-center">Điểm tổng kết</th>
                    <th class="text-center">Xếp loại</th>
                    <th>Khoảng cách mốc tiếp theo</th>
                  </tr>
                </thead>
                <tbody>
                  ${semesterRowsHtml}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section class="drl-section">
          <div class="drl-section-head drl-section-head--wrap">
            <div>
              <h2>✅ Hoạt động đã tham gia cộng điểm</h2>
              ${termSummaryHtml}
            </div>
            <div class="drl-filter-controls">
              <select id="drl-select-hocky" class="drl-select" aria-label="Chọn học kỳ">
                ${hockyOptionsHtml}
              </select>
              <select id="drl-select-namhoc" class="drl-select" aria-label="Chọn năm học">
                ${namhocOptionsHtml}
              </select>
              <button type="button" id="btn-drl-filter-semester" class="drl-btn-secondary" ${
                loading ? "disabled" : ""
              }>
                Xem học kỳ
              </button>
            </div>
          </div>
          <div class="table-container">
            <div class="table-scroll">
              <table class="drl-table">
                <thead>
                  <tr>
                    <th>Mã mục</th>
                    <th>Tên hoạt động</th>
                    <th class="text-center">Học kỳ</th>
                    <th class="text-center">Điểm</th>
                    <th>Ghi chú</th>
                  </tr>
                </thead>
                <tbody>
                  ${participatedRowsHtml}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section class="drl-section">
          <div class="drl-section-head">
            <h2>📌 Hoạt động đang mở đăng ký cộng ĐRL</h2>
            <span class="subtitle">Chế độ xem chỉ đọc — nhấn liên kết để đăng ký trực tiếp trên doantn.iuh.edu.vn</span>
          </div>
          <div class="drl-activities-grid">
            ${openCardsHtml}
          </div>
        </section>
      </div>
    `;
  }

  async function handleSemesterFilter() {
    const hockyEl = document.getElementById("drl-select-hocky");
    const namhocEl = document.getElementById("drl-select-namhoc");
    const hocky = hockyEl ? hockyEl.value : "";
    const namhoc = namhocEl ? namhocEl.value : "";
    if (!hocky || !namhoc) return;

    _drlState.loading = true;
    _drlState.error = "";
    renderDrlDashboard();

    try {
      const nextParsed = await fetchDrlSemesterFilter(hocky, namhoc);
      if (nextParsed.status === "REQUIRE_LOGIN" || nextParsed.status === "NEED_PERMISSION") {
        _drlState.data = nextParsed;
        _drlState.loading = false;
        renderDrlDashboard();
        return;
      }

      const prevData = _drlState.data || {};
      const prevLiveScores = Array.isArray(prevData.semesterScores)
        ? prevData.semesterScores.filter((s) => s.source === "tab3_live")
        : [];
      const mergedScores = Array.isArray(nextParsed.semesterScores)
        ? nextParsed.semesterScores.slice()
        : [];

      prevLiveScores.forEach((liveItem) => {
        if (!mergedScores.some((s) => s.semesterLabel === liveItem.semesterLabel)) {
          mergedScores.unshift(liveItem);
        }
      });

      _drlState.data = {
        ...nextParsed,
        semesterScores: mergedScores,
        currentTermSummary: prevData.currentTermSummary || nextParsed.currentTermSummary,
        selectedTermSummary: nextParsed.currentTermSummary,
        fetchedAt: Date.now(),
      };
      await writeDrlCache(_drlState.data);
    } catch (err) {
      _drlState.error = err && err.message ? err.message : "Không thể lọc dữ liệu học kỳ.";
    } finally {
      _drlState.loading = false;
      renderDrlDashboard();
    }
  }

  async function loadDrlTab(forceRefresh = false) {
    initDrlTab();

    if (!_drlState.data) {
      const cached = await readDrlCache();
      if (cached && cached.status === "OK") {
        _drlState.data = cached;
        renderDrlDashboard();
        if (!forceRefresh) {
          return _drlState.data;
        }
      }
    } else if (!forceRefresh && _drlState.data.status === "OK") {
      renderDrlDashboard();
      return _drlState.data;
    }

    _drlState.loading = true;
    _drlState.error = "";
    renderDrlDashboard();

    try {
      const fresh = await fetchDrlPage();
      if (fresh.status === "OK") {
        const enriched = {
          ...fresh,
          selectedTermSummary: fresh.currentTermSummary,
          fetchedAt: Date.now(),
        };
        _drlState.data = enriched;
        await writeDrlCache(enriched);
      } else {
        _drlState.data = fresh;
      }
    } catch (err) {
      _drlState.error =
        err && err.message ? err.message : "Không thể kết nối tới cổng Điểm rèn luyện.";
    } finally {
      _drlState.loading = false;
      renderDrlDashboard();
    }

    return _drlState.data;
  }

  function bindDrlEvents(container) {
    if (!container || container.dataset.drlBound === "true") return;
    container.dataset.drlBound = "true";

    container.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (target.closest("#btn-drl-reload-ext")) {
        reloadExtensionNow();
        return;
      }

      if (target.closest("#btn-drl-open-ext-settings")) {
        openExtensionDetailsPage();
        return;
      }

      if (target.closest("#btn-drl-grant-perm")) {
        requestDrlHostPermission().then((res) => {
          if (res.granted) {
            loadDrlTab(true);
          } else {
            _drlState.error = res.needsReload
              ? `Chrome từ chối cấp quyền (${res.error || "manifest chưa được reload"}). Hãy bấm Mở cài đặt Extension → Reload (🔄) cho IUH Dashboard.`
              : "Bạn chưa cho phép quyền truy cập doantn.iuh.edu.vn.";
            renderDrlDashboard();
          }
        });
        return;
      }

      if (target.closest("#btn-drl-refresh") || target.closest("#btn-drl-retry")) {
        loadDrlTab(true);
        return;
      }

      if (target.closest("#btn-drl-filter-semester")) {
        handleSemesterFilter();
        return;
      }

      const detailBtn = target.closest("[data-drl-modal]");
      if (detailBtn) {
        const modalId = detailBtn.getAttribute("data-drl-modal");
        if (modalId) {
          if (_drlState.expandedModalIds.has(modalId)) {
            _drlState.expandedModalIds.delete(modalId);
          } else {
            _drlState.expandedModalIds.add(modalId);
          }
          renderDrlDashboard();
        }
      }
    });

    container.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.id === "drl-select-hocky" || target.id === "drl-select-namhoc") {
        handleSemesterFilter();
      }
    });
  }

  function initDrlTab() {
    const container = getContainer();
    if (!container) return;
    bindDrlEvents(container);
    if (!_drlInitialized) {
      _drlInitialized = true;
      renderDrlDashboard();
    }
  }

  globalScope.initDrlTab = initDrlTab;
  globalScope.loadDrlTab = loadDrlTab;
  globalScope.DrlClient = {
    drlEnqueue,
    fetchDrlPage,
    fetchDrlSemesterFilter,
    initDrlTab,
    loadDrlTab,
    DRL_PORTAL_URL,
    DRL_STORAGE_KEY,
    DRL_MIN_GAP_MS,
  };
})(typeof window !== "undefined" ? window : globalThis);
