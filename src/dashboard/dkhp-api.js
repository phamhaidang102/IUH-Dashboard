// dkhp-api.js
// Module fetch du lieu tu dkhp.iuh.edu.vn (session-based, khong Ghost Tab).

const DKHP_BASE = "https://dkhp.iuh.edu.vn";
const DKHP_TAB_PATTERNS = [
  "*://dkhp.iuh.edu.vn/*",
  "http://localhost:3080/*",
  "http://127.0.0.1:3080/*",
];

// =============================================================================
// REQUEST QUEUE + SAFETY GUARDS (chong van session / WAF)
// =============================================================================
const DKHP_MIN_GAP_MS = 300; // khoang cach toi thieu giua 2 request
const DKHP_SNIPER_MIN_SEC = 10; // chu ky Canh Slot toi thieu
const DKHP_SNIPER_LOCK_KEY = "iuh_dkhp_sniper_lock";
const DKHP_SNIPER_OWNER_DASHBOARD = "dashboard";
const DKHP_MAX_FAIL_STREAK = 3;

// Hoisted Auto-Reg & Sniper State (tránh lỗi TDZ khi refreshCourseSiSo được gọi sớm)
let _autoRegModalBound = false;
let _autoRegIsRunning = false;
let _autoRegSniperTimerId = null;
let _autoRegSniperCountdownId = null;
let _autoRegSniperRemainSec = 0;
let _autoRegStatusByCourseId = {}; // { [plannedId]: { state: 'idle'|'running'|'ok'|'wait'|'err', msg: string } }
let _sniperToggling = false;
const _autoRegInstanceId = "dash_" + Math.random().toString(36).substring(2, 9);

let _dkhpQueueTail = Promise.resolve();
let _dkhpLastRequestAt = 0;
let _dkhpFailStreak = 0;
let _dkhpBlocked = false; // true khi gap WAF / 403

/** Xep hang moi request toi dkhp.iuh.edu.vn: chay tung cai mot, cach nhau >= DKHP_MIN_GAP_MS. */
function dkhpEnqueue(task) {
  const run = async () => {
    const wait = _dkhpLastRequestAt + DKHP_MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await task();
    } finally {
      _dkhpLastRequestAt = Date.now();
    }
  };
  const p = _dkhpQueueTail.then(run, run);
  _dkhpQueueTail = p.catch(() => {});
  return p;
}

/** Wrapper fetch có timeout tự ngắt tránh treo Promise queue */
async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    return { res, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tìm tab https://dkhp.iuh.edu.vn đang mở (ưu tiên tab /DangKyHocPhan).
 * Nếu có tab đang mở, mọi request sẽ đi qua Content Script Proxy (first-party, same-origin)
 * để tránh trình duyệt gắn Sec-Fetch-Site: cross-site hoặc strip SameSite cookies làm out session!
 */
async function findDkhpTabsOrdered() {
  try {
    const tabs = await new Promise((resolve) => {
      chrome.tabs.query({ url: DKHP_TAB_PATTERNS }, (t) => resolve(t || []));
    });
    if (!Array.isArray(tabs) || tabs.length === 0) return [];
    return [...tabs].sort((a, b) => {
      const aUrl = String(a.url || "").toLowerCase();
      const bUrl = String(b.url || "").toLowerCase();
      const aIsReal = aUrl.includes("dkhp.iuh.edu.vn") ? 1 : 0;
      const bIsReal = bUrl.includes("dkhp.iuh.edu.vn") ? 1 : 0;
      const aScore = (a.active ? 4 : 0) + (aUrl.includes("dangkyhocphan") ? 2 : 0) + aIsReal;
      const bScore = (b.active ? 4 : 0) + (bUrl.includes("dangkyhocphan") ? 2 : 0) + bIsReal;
      return bScore - aScore;
    });
  } catch (_) {
    return [];
  }
}

async function dkhpProxyViaOpenTab(path, options = {}, timeoutMs = 15000, preloadedTabs = null) {
  const tabs = Array.isArray(preloadedTabs) ? preloadedTabs : await findDkhpTabsOrdered();
  for (const tab of tabs) {
    if (!tab || !tab.id) continue;
    const resp = await new Promise((resolve) => {
      let settled = false;
      const fallbackTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, timeoutMs + 2500);
      try {
        chrome.tabs.sendMessage(
          tab.id,
          {
            action: "dkhpProxyFetch",
            path,
            method: options.method || "POST",
            headers: options.headers || {},
            body: options.body !== undefined ? String(options.body) : "",
            timeoutMs,
          },
          (r) => {
            clearTimeout(fallbackTimer);
            if (settled) return;
            settled = true;
            if (chrome.runtime.lastError || !r) resolve(null);
            else resolve(r);
          }
        );
      } catch (_) {
        clearTimeout(fallbackTimer);
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }
    });

    if (resp) {
      return {
        viaTab: true,
        tabId: tab.id,
        unauthenticated: Boolean(resp.unauthenticated),
        res: {
          ok: Boolean(resp.ok),
          status: resp.status || 0,
          statusText: resp.statusText || "",
          url: resp.url || "",
          headers: {
            get: (name) =>
              String(name || "").toLowerCase() === "content-type"
                ? resp.contentType || ""
                : "",
          },
        },
        text: resp.text || "",
      };
    }
  }
  return null;
}

/**
 * Gửi request tới dkhp.iuh.edu.vn ưu tiên 100% qua Content Script của tab DKHP đang mở.
 * CHÚ Ý: Nếu phát hiện có tab dkhp.iuh.edu.vn đang mở mà sendMessage thất bại (VD: tab mở trước khi reload extension),
 * TUYỆT ĐỐI không tự ý fallback fetch cross-site (vì gửi request cross-site trong khi user đang giữ tab DKHP sẽ khiến server reset session!).
 */
async function dkhpSafeRequest(path, options = {}, timeoutMs = 15000, allowDirectFallback = true) {
  const openTabs = await findDkhpTabsOrdered();
  const proxyRes = await dkhpProxyViaOpenTab(path, options, timeoutMs, openTabs);
  if (proxyRes) {
    if (proxyRes.unauthenticated) {
      return {
        viaTab: true,
        res: { ok: false, status: 401, statusText: "Unauthorized", headers: { get: () => "" } },
        text: "frmLogin",
      };
    }
    return proxyRes;
  }

  // Nếu có tab DKHP đang mở nhưng Content Script chưa phản hồi -> Không gửi cross-site request gây out session
  if (openTabs.length > 0) {
    console.warn("[DKHP] Có tab DKHP đang mở nhưng chưa nạp Content Script proxy. Vui lòng F5 tab dkhp.iuh.edu.vn!");
    return {
      viaTab: false,
      staleContentScript: true,
      res: null,
      text: "",
    };
  }

  if (!allowDirectFallback) {
    return {
      viaTab: false,
      noOpenTab: true,
      res: null,
      text: "",
    };
  }

  const fullUrl = path.startsWith("http") ? path : `${DKHP_BASE}${path}`;
  return dkhpEnqueue(() =>
    fetchWithTimeout(
      fullUrl,
      {
        credentials: "include",
        ...options,
      },
      timeoutMs
    )
  );
}

function dkhpNoteResult(ok, blocked = false, serverBusy = false) {
  if (blocked) _dkhpBlocked = true;
  if (ok) {
    _dkhpFailStreak = 0;
  } else if (!serverBusy) {
    _dkhpFailStreak++;
  }
}

/** Sniper phai dung lai neu bi WAF chan hoac loi lien tiep. */
function dkhpShouldAbortSniper() {
  return _dkhpBlocked || _dkhpFailStreak >= DKHP_MAX_FAIL_STREAK;
}

function dkhpResetGuards() {
  _dkhpBlocked = false;
  _dkhpFailStreak = 0;
}

/** Khoa sniper dung chung giua tab Dashboard va trang DKHP (chi 1 sniper chay). */
async function acquireSniperLock(owner, intervalSec) {
  const staleMs = Math.max(intervalSec * 3, 30) * 1000;
  const cur = (await chrome.storage.local.get(DKHP_SNIPER_LOCK_KEY))[DKHP_SNIPER_LOCK_KEY];
  if (cur && cur.owner !== owner && Date.now() - cur.ts < staleMs) return false;
  await chrome.storage.local.set({
    [DKHP_SNIPER_LOCK_KEY]: { owner, instanceId: _autoRegInstanceId, ts: Date.now() },
  });
  return true;
}

function heartbeatSniperLock(owner) {
  chrome.storage.local.set({
    [DKHP_SNIPER_LOCK_KEY]: { owner, instanceId: _autoRegInstanceId, ts: Date.now() },
  });
}

function releaseSniperLock(owner) {
  chrome.storage.local.get(DKHP_SNIPER_LOCK_KEY, (r) => {
    const cur = r[DKHP_SNIPER_LOCK_KEY];
    if (cur?.owner === owner && (!cur.instanceId || cur.instanceId === _autoRegInstanceId)) {
      chrome.storage.local.remove(DKHP_SNIPER_LOCK_KEY);
    }
  });
}

// Tự động giải phóng lock khi người dùng đóng hoặc reload tab Dashboard
window.addEventListener("pagehide", () => releaseSniperLock(DKHP_SNIPER_OWNER_DASHBOARD));
window.addEventListener("beforeunload", () => releaseSniperLock(DKHP_SNIPER_OWNER_DASHBOARD));

/**
 * Phân loại chính xác phản hồi đăng ký từ DKHP:
 * - Chống Fake OK ("Trùng lịch học với lớp đã đăng ký", "Đủ số lượng sinh viên đã đăng ký")
 * - Chống tắt Sniper sớm lúc 19:59:58 ("Sinh viên không đủ điều kiện đăng ký trong thời gian này")
 * - Phân biệt lỗi quy chế vĩnh viễn vs Lỗi tạm thời (chờ slot / chờ mở cổng)
 */
function classifyDkhpRegResponse(regRes, targetMaLHP) {
  if (!regRes) {
    return {
      ok: false,
      retryable: true,
      state: "err",
      isGateWait: false,
      isConflict: false,
      isCoReq: false,
      msg: "Không nhận được phản hồi từ DKHP (Kiểm tra kết nối/đăng nhập)",
    };
  }
  if (regRes.check === true) {
    return {
      ok: true,
      retryable: false,
      state: "ok",
      isGateWait: false,
      isConflict: false,
      isCoReq: false,
      msg: `Đăng ký thành công [${targetMaLHP}]`,
    };
  }
  const rawMsg = String(
    regRes.message || regRes.Message || (typeof regRes === "string" ? regRes : "") || "Máy chủ từ chối đăng ký"
  ).trim();
  const lower = rawMsg.toLowerCase();

  // 1. Cổng đăng ký chưa mở / ngoài thời gian (BẮT BUỘC kiểm tra TRƯỚC "không đủ điều kiện")
  const isGateWait =
    lower.includes("thời gian") ||
    lower.includes("chưa mở") ||
    lower.includes("chưa đến giờ") ||
    lower.includes("ngoài thời gian");
  if (isGateWait) {
    return { ok: false, retryable: true, state: "wait", isGateWait: true, isConflict: false, isCoReq: false, msg: rawMsg };
  }

  // 2. Trùng lịch học (chống Fake OK)
  const isConflict =
    lower.includes("trùng lịch") ||
    lower.includes("trùng giờ") ||
    lower.includes("trùng ca");
  if (isConflict) {
    return { ok: false, retryable: false, state: "err", isGateWait: false, isConflict: true, isCoReq: false, msg: rawMsg };
  }

  // 3. Lớp đầy / khóa / hết sĩ số
  const isFullOrLocked =
    lower.includes("đầy") ||
    lower.includes("hết chỗ") ||
    lower.includes("sĩ số") ||
    lower.includes("đủ số lượng") ||
    lower.includes("khóa") ||
    lower.includes("tạm khóa");
  if (isFullOrLocked) {
    return { ok: false, retryable: true, state: "wait", isGateWait: false, isConflict: false, isCoReq: false, msg: rawMsg };
  }

  // 4. Môn học đã đăng ký trong đợt (chống Fake OK: không được dính trùng lịch hoặc đủ số lượng)
  const isAlreadyReg =
    (lower.includes("môn học này đã đăng ký") ||
      lower.includes("học phần này đã được đăng ký") ||
      lower.includes("đã đăng ký trong đợt") ||
      lower.includes("trùng môn học") ||
      lower.includes("trùng môn")) &&
    !lower.includes("trùng lịch") &&
    !lower.includes("đủ số lượng");
  if (isAlreadyReg) {
    return { ok: true, retryable: false, state: "ok", isGateWait: false, isConflict: false, isCoReq: false, msg: rawMsg };
  }

  // 5. Yêu cầu môn học song hành (để kích hoạt Pass 2)
  const isCoReq = lower.includes("song hành");
  if (isCoReq) {
    return { ok: false, retryable: true, state: "err", isGateWait: false, isConflict: false, isCoReq: true, msg: rawMsg };
  }

  // 6. Lỗi quy chế vĩnh viễn (tiên quyết, vượt tín chỉ, học phí, kỷ luật...)
  const isPermanent =
    lower.includes("tiên quyết") ||
    lower.includes("học trước") ||
    lower.includes("vượt quá số tín chỉ") ||
    lower.includes("tín chỉ tối đa") ||
    lower.includes("học phí") ||
    lower.includes("công nợ") ||
    lower.includes("không đủ điều kiện") ||
    lower.includes("cấm thi") ||
    lower.includes("kỷ luật");
  if (isPermanent) {
    return { ok: false, retryable: false, state: "err", isGateWait: false, isConflict: false, isCoReq: false, msg: rawMsg };
  }

  // 7. Mặc định: lỗi không xác định
  return { ok: false, retryable: true, state: "err", isGateWait: false, isConflict: false, isCoReq: false, msg: rawMsg };
}

// =============================================================================
// FETCH LAYER
// =============================================================================

/**
 * Fetch Chuong trinh khung tu dkhp.iuh.edu.vn.
 * Returns JSON object if ok, null if not authenticated, throws on network error.
 */
async function fetchChuongTrinhKhung() {
  let res, text;
  try {
    ({ res, text } = await dkhpSafeRequest(
      "/ChuongTrinhKhung/GetChuongTrinhKhung",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: "",
      },
      15000,
      true
    ));
  } catch (err) {
    console.error("[DKHP] Lỗi mạng khi fetchChuongTrinhKhung:", err);
    return null;
  }

  if (!res || !res.ok) {
    console.warn("[DKHP] HTTP error:", res?.status, res?.statusText);
    return null;
  }

  // Response text đã được đọc trong dkhpSafeRequest
  if (!text) return null;

  // Neu response chua HTML tag (trang login) => chua dang nhap
  if (text.includes("<!DOCTYPE") || text.includes("<html") || text.includes("frmLogin")) {
    console.warn("[DKHP] Server tra ve HTML (trang login), chua dang nhap.");
    return null;
  }

  try {
    return JSON.parse(text);
  } catch (e) {
    console.error("[DKHP] Khong parse duoc JSON:", e, "Response:", text.substring(0, 200));
    return null;
  }
}

// =============================================================================
// RENDER LAYER
// =============================================================================

/**
 * Chuyển đổi chuỗi tiếng Việt có dấu sang không dấu để tìm kiếm thuận tiện hơn.
 */
function removeVietnameseTones(str) {
  if (!str) return "";
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

function escapeHtml(str) {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function matchHp(hp, queryNorm) {
  if (!queryNorm) return true;
  const tenNorm = removeVietnameseTones(hp.TenMonHoc || "");
  const maMH = (hp.MaMonHoc || "").toLowerCase();
  const maHP = (hp.MaHocPhan || "").toLowerCase();
  return (
    tenNorm.includes(queryNorm) ||
    maMH.includes(queryNorm) ||
    maHP.includes(queryNorm)
  );
}

// Map luu thong tin mon hoc va quan he phu thuoc nguoc (mon nay la dieu kien cua mon nao)
let _ctkCourseMap = {};
let _ctkReverseDepMap = {};

/**
 * Tach danh sach ma mon hoc / ma hoc phan tu chuoi HocPhanTruoc / TienQuyet / SongHanh.
 */
function extractCourseCodes(raw) {
  if (!raw) return [];
  const matches = String(raw).match(/\d{4,}/g);
  return matches ? Array.from(new Set(matches)) : [];
}

/**
 * Xay dung index tra cuu nhanh mon hoc theo MaMonHoc / MaHocPhan va bang phu thuoc nguoc.
 */
function buildCtkIndex(data) {
  _ctkCourseMap = {};
  _ctkReverseDepMap = {};
  if (!data || !Array.isArray(data.ChuongTrinhHocKy)) return;

  const allCourses = [];
  data.ChuongTrinhHocKy.forEach((hocKy) => {
    const soHK = hocKy.HocKy || "?";
    (hocKy.HocPhanBatBuoc || []).forEach((hp) => {
      const enriched = { ...hp, _hocKy: soHK, _isBatBuoc: true };
      allCourses.push(enriched);
      if (hp.MaMonHoc) _ctkCourseMap[String(hp.MaMonHoc).trim()] = enriched;
      if (hp.MaHocPhan) _ctkCourseMap[String(hp.MaHocPhan).trim()] = enriched;
    });
    (hocKy.HocPhanTuChon || []).forEach((hp) => {
      const enriched = { ...hp, _hocKy: soHK, _isBatBuoc: false };
      allCourses.push(enriched);
      if (hp.MaMonHoc) _ctkCourseMap[String(hp.MaMonHoc).trim()] = enriched;
      if (hp.MaHocPhan) _ctkCourseMap[String(hp.MaHocPhan).trim()] = enriched;
    });
  });

  function registerDep(reqCode, targetCourse, type) {
    const key = String(reqCode).trim();
    if (!key) return;
    if (!_ctkReverseDepMap[key]) _ctkReverseDepMap[key] = [];
    const targetCode = String(targetCourse.MaMonHoc || targetCourse.MaHocPhan || "").trim();
    const exists = _ctkReverseDepMap[key].some(
      (item) => item.code === targetCode && item.type === type
    );
    if (!exists) {
      _ctkReverseDepMap[key].push({
        code: targetCode,
        maHP: targetCourse.MaHocPhan || "",
        tenMH: targetCourse.TenMonHoc || "",
        hocKy: targetCourse._hocKy,
        type,
      });
    }
  }

  allCourses.forEach((hp) => {
    extractCourseCodes(hp.HocPhanTruoc).forEach((c) => registerDep(c, hp, "a"));
    extractCourseCodes(hp.HocPhanTienQuyet).forEach((c) => registerDep(c, hp, "b"));
    extractCourseCodes(hp.HocPhanSongHanh).forEach((c) => registerDep(c, hp, "c"));
  });
}

function getReverseDepsForCourse(hp) {
  const result = [];
  const seen = new Set();
  const keys = [hp.MaMonHoc, hp.MaHocPhan].filter(Boolean).map((k) => String(k).trim());
  keys.forEach((k) => {
    (_ctkReverseDepMap[k] || []).forEach((dep) => {
      const id = `${dep.code}_${dep.type}`;
      if (!seen.has(id)) {
        seen.add(id);
        result.push(dep);
      }
    });
  });
  return result;
}

const CTK_TYPE_META = {
  a: { color: "#f6ad55", label: "Học trước (a)" },
  b: { color: "#fc8181", label: "Tiên quyết (b)" },
  c: { color: "#68d391", label: "Song hành (c)" },
};

function renderCourseCodeBadge(code, type, interactive = true) {
  const meta = CTK_TYPE_META[type] || { color: "#a0aec0", label: type };
  const safeCode = escapeHtml(String(code).trim());
  if (!interactive) {
    return `<span class="ctk-code-badge ctk-code-badge-static">${safeCode} <span style="color:${meta.color};font-size:11px;font-weight:700">(${type})</span></span>`;
  }
  return `<span class="ctk-code-badge" data-ctk-code="${safeCode}" data-ctk-rel="${escapeHtml(meta.label)}">${safeCode} <span style="color:${meta.color};font-size:11px;font-weight:700">(${type})</span></span>`;
}

function renderPrerequisitesHtml(hp, interactive = true) {
  const parts = [];
  const addGroup = (raw, type) => {
    if (!raw) return;
    const codes = extractCourseCodes(raw);
    if (codes.length > 0) {
      codes.forEach((c) => parts.push(renderCourseCodeBadge(c, type, interactive)));
    } else {
      parts.push(renderCourseCodeBadge(raw, type, interactive));
    }
  };
  addGroup(hp.HocPhanTruoc, "a");
  addGroup(hp.HocPhanTienQuyet, "b");
  addGroup(hp.HocPhanSongHanh, "c");
  return parts.join(" ");
}

function renderReverseDepsHtml(hp, interactive = true) {
  const deps = getReverseDepsForCourse(hp);
  if (deps.length === 0) return "";
  return deps.map((d) => renderCourseCodeBadge(d.code, d.type, interactive)).join(" ");
}

function getTrangThaiBadgeHtml(hp) {
  const isDat = hp.IsDat;
  const isDangDK = hp.IDDangKyHocPhan > 0 && !isDat;
  if (isDat) {
    return `<span style="background:rgba(104,211,145,0.2);color:#68d391;padding:2px 7px;border-radius:99px;font-size:11px;white-space:nowrap;">✅ Đã đạt</span>`;
  }
  if (isDangDK) {
    return `<span style="background:rgba(99,179,237,0.2);color:#63b3ed;padding:2px 7px;border-radius:99px;font-size:11px;white-space:nowrap;">Đang học</span>`;
  }
  return `<span style="background:rgba(160,174,192,0.15);color:#718096;padding:2px 7px;border-radius:99px;font-size:11px;white-space:nowrap;">Chưa học</span>`;
}

/**
 * Ve bang Chuong trinh khung vao #ctk-table-body.
 * Ho tro tim kiem theo ten mon hoc, ma mon hoc, ma hoc phan.
 */
function renderChuongTrinhKhung(data, searchQuery) {
  const tbody = document.getElementById("ctk-table-body");
  const summaryRequired = document.getElementById("ctk-summary-required");
  const summaryDone = document.getElementById("ctk-summary-done");
  const searchCountEl = document.getElementById("ctk-search-count");
  if (!tbody || !data) return;

  buildCtkIndex(data);
  ensureCtkTooltipInitialized();

  if (typeof searchQuery !== "string") {
    searchQuery = document.getElementById("ctk-search-input")?.value || "";
  }

  tbody.innerHTML = "";

  // Tinh tong so mon va so mon da dat tren toan bo chuong trinh khung
  let fullTotal = 0;
  let fullDone = 0;
  let computedTotalTC = 0;
  (data.ChuongTrinhHocKy || []).forEach((hocKy) => {
    const hkTc = Number(hocKy.SoTinChiHocKy || 0);
    let hkCoursesTc = 0;
    (hocKy.HocPhanBatBuoc || []).forEach((hp) => {
      fullTotal++;
      if (hp.IsDat) fullDone++;
      hkCoursesTc += parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0;
    });
    (hocKy.HocPhanTuChon || []).forEach((hp) => {
      fullTotal++;
      if (hp.IsDat) fullDone++;
      hkCoursesTc += parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0;
    });
    computedTotalTC += hkTc > 0 ? hkTc : hkCoursesTc;
  });

  const requiredTC = Number(data.TongSoTCYeuCau || 0) || computedTotalTC;
  if (summaryRequired)
    summaryRequired.textContent = `Tổng yêu cầu: ${requiredTC} TC`;
  if (summaryDone)
    summaryDone.textContent = `Đã đạt: ${fullDone}/${fullTotal} môn`;

  const queryNorm = removeVietnameseTones(searchQuery.trim());
  const isSearching = queryNorm.length > 0;
  let matchCount = 0;

  (data.ChuongTrinhHocKy || []).forEach((hocKy) => {
    const soHK = hocKy.HocKy || "?";
    const soTcHK = hocKy.SoTinChiHocKy || 0;

    const bbList = (hocKy.HocPhanBatBuoc || []).filter((hp) =>
      matchHp(hp, queryNorm)
    );
    const tcList = (hocKy.HocPhanTuChon || []).filter((hp) =>
      matchHp(hp, queryNorm)
    );

    // Neu dang tim kiem va khong co mon nao khop trong hoc ky nay thi an ca hoc ky
    if (isSearching && bbList.length === 0 && tcList.length === 0) {
      return;
    }

    const hkRow = document.createElement("tr");
    hkRow.innerHTML = `
      <td colspan="8" style="
        background: var(--primary, #4a90e2);
        color: white;
        font-weight: 700;
        padding: 10px 16px;
        font-size: 13px;
        letter-spacing: 0.5px;
        text-transform: uppercase;
      ">
        Học kỳ ${soHK} &mdash; Tổng: ${soTcHK} TC
      </td>`;
    tbody.appendChild(hkRow);

    if (bbList.length > 0) {
      const groupRow = document.createElement("tr");
      groupRow.innerHTML = `<td colspan="8" style="background:rgba(255,255,255,0.05);padding:6px 16px;font-size:12px;color:var(--text-muted,#aaa);font-style:italic;font-weight:bold;">Học phần bắt buộc</td>`;
      tbody.appendChild(groupRow);
      bbList.forEach((hp, i) => {
        tbody.appendChild(buildHpRow(hp, i, true));
        matchCount++;
      });
    }

    if (tcList.length > 0) {
      const groupRow = document.createElement("tr");
      groupRow.innerHTML = `<td colspan="8" style="background:rgba(255,255,255,0.05);padding:6px 16px;font-size:12px;color:var(--text-muted,#aaa);font-style:italic;font-weight:bold;">Học phần tự chọn</td>`;
      tbody.appendChild(groupRow);
      tcList.forEach((hp, i) => {
        tbody.appendChild(buildHpRow(hp, i, false));
        matchCount++;
      });
    }
  });

  if (searchCountEl) {
    if (isSearching) {
      searchCountEl.style.display = "inline";
      searchCountEl.textContent = `(Khớp: ${matchCount} môn)`;
    } else {
      searchCountEl.style.display = "none";
    }
  }

  if (isSearching && matchCount === 0) {
    const emptyRow = document.createElement("tr");
    emptyRow.innerHTML = `
      <td colspan="8" style="text-align: center; padding: 48px 20px; color: var(--text-muted);">
        <p style="font-size: 32px; margin-bottom: 8px;">🔍</p>
        <p style="font-size: 15px; font-weight: 500; color: var(--text-main); margin-bottom: 4px;">Không tìm thấy môn học nào</p>
        <p style="font-size: 13px; color: var(--text-muted);">Không có môn học nào phù hợp với từ khóa "<b>${escapeHtml(searchQuery.trim())}</b>"</p>
      </td>`;
    tbody.appendChild(emptyRow);
  }
}

function buildHpRow(hp, index, isBatBuoc) {
  const tr = document.createElement("tr");
  const isDat = hp.IsDat;
  const isDangDK = hp.IDDangKyHocPhan > 0 && !isDat;

  if (isDat) {
    tr.style.opacity = "0.6";
  } else if (isDangDK) {
    tr.style.background = "rgba(99, 179, 237, 0.08)";
  }

  const prerequisites = renderPrerequisitesHtml(hp);
  const reverseDeps = renderReverseDepsHtml(hp);
  const trangThaiBadge = getTrangThaiBadgeHtml(hp);

  const tenMH = hp.KhongTinhDiemTBC
    ? `${hp.TenMonHoc} <span style="color:#fc8181;font-weight:700">*</span>`
    : (hp.TenMonHoc || "");

  const maMH = escapeHtml(hp.MaMonHoc || "");
  const maHP = escapeHtml(hp.MaHocPhan || "");
  const rawCode = String(hp.MaMonHoc || hp.MaHocPhan || "").trim();

  let planBtnHtml = "";
  if (!isDat && !isDangDK && rawCode) {
    const isPlanned = typeof isCoursePlannedInActiveDot === "function" && isCoursePlannedInActiveDot(rawCode);
    planBtnHtml = `
      <div style="margin-top:4px;">
        <button
          type="button"
          class="ctk-plan-toggle-btn"
          data-plan-code="${escapeHtml(rawCode)}"
          style="
            background: ${isPlanned ? "rgba(16,185,129,0.2)" : "rgba(59,130,246,0.14)"};
            color: ${isPlanned ? "#34d399" : "#60a5fa"};
            border: 1px solid ${isPlanned ? "rgba(16,185,129,0.45)" : "rgba(59,130,246,0.35)"};
            border-radius: 6px;
            padding: 2px 7px;
            font-size: 10.5px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
          "
          title="${isPlanned ? "Bấm để bỏ khỏi Clipboard Lịch học dự kiến" : "Clip môn này vào Clipboard bên Lịch học dự kiến"}"
        >${isPlanned ? "📋 Đã Clip" : "➕ Clip"}</button>
      </div>`;
  }

  tr.innerHTML = `
    <td class="text-center" style="color:var(--text-muted);font-size:12px;">${index + 1}</td>
    <td style="font-family:monospace;font-size:12px;">${maMH}</td>
    <td style="text-align:left;padding-left:12px;">${tenMH}</td>
    <td style="font-family:monospace;font-size:11px;color:var(--text-muted);">${maHP}</td>
    <td class="text-center" style="font-weight:600;">${hp.DVHT ?? ""}</td>
    <td style="font-size:12px;color:var(--text-muted);">${prerequisites}</td>
    <td style="font-size:12px;color:var(--text-muted);">${reverseDeps}</td>
    <td class="text-center">${trangThaiBadge}${planBtnHtml}</td>`;

  const planBtn = tr.querySelector(".ctk-plan-toggle-btn");
  if (planBtn) {
    planBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (typeof toggleCourseInActivePlanFromCtk === "function") {
        toggleCourseInActivePlanFromCtk(rawCode);
      }
    });
  }

  return tr;
}

// =============================================================================
// HOVER (0.5s) POPUP TOOLTIP CHO MA MON DIEU KIEN / MO KHOA
// =============================================================================

let _ctkTooltipInitialized = false;
let _ctkHoverTimer = null;
let _ctkHideTimer = null;
let _ctkActiveHoverEl = null;

function ensureCtkTooltipInitialized() {
  if (_ctkTooltipInitialized) return;
  _ctkTooltipInitialized = true;

  if (!document.getElementById("ctk-hover-tooltip-style")) {
    const style = document.createElement("style");
    style.id = "ctk-hover-tooltip-style";
    style.textContent = `
      .ctk-code-badge {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 2px 6px;
        margin: 2px 3px 2px 0;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px dashed rgba(160, 174, 192, 0.4);
        font-family: monospace;
        font-size: 11.5px;
        color: var(--text-main);
        cursor: help;
        transition: background 0.2s, border-color 0.2s, box-shadow 0.2s;
      }
      .ctk-code-badge:not(.ctk-code-badge-static):hover {
        background: rgba(99, 179, 237, 0.16);
        border-color: var(--primary, #4a90e2);
      }
      .ctk-code-badge-static {
        cursor: default;
        border-style: solid;
        border-color: rgba(160, 174, 192, 0.25);
      }
      @keyframes ctkHoverWaitPulse {
        0% { box-shadow: 0 0 0 0 rgba(74, 144, 226, 0.55); }
        100% { box-shadow: 0 0 0 5px rgba(74, 144, 226, 0.25); }
      }
      .ctk-code-pending {
        animation: ctkHoverWaitPulse 0.5s linear forwards;
        border-color: var(--primary, #4a90e2) !important;
      }
      #ctk-hover-tooltip {
        position: fixed;
        z-index: 10050;
        display: none;
        background: var(--bg-card, #1e2533);
        border: 1px solid var(--primary, #4a90e2);
        border-radius: 10px;
        box-shadow: 0 14px 38px rgba(0, 0, 0, 0.65);
        padding: 12px 14px;
        max-width: min(860px, calc(100vw - 24px));
        min-width: min(520px, calc(100vw - 24px));
        color: var(--text-main);
        pointer-events: auto;
      }
      #ctk-hover-tooltip .ctk-tt-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 8px;
        padding-bottom: 6px;
        border-bottom: 1px solid var(--border-color, rgba(255,255,255,0.1));
        font-size: 12px;
        color: var(--text-muted);
      }
      #ctk-hover-tooltip .ctk-tt-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
      }
      #ctk-hover-tooltip .ctk-tt-table th {
        background: rgba(255, 255, 255, 0.06);
        color: var(--text-muted);
        font-weight: 600;
        padding: 6px 8px;
        border: 1px solid var(--border-color, rgba(255,255,255,0.12));
        text-align: center;
        white-space: nowrap;
      }
      #ctk-hover-tooltip .ctk-tt-table td {
        padding: 8px 10px;
        border: 1px solid var(--border-color, rgba(255,255,255,0.12));
        text-align: center;
        vertical-align: middle;
      }
    `;
    document.head.appendChild(style);
  }

  let tooltip = document.getElementById("ctk-hover-tooltip");
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.id = "ctk-hover-tooltip";
    document.body.appendChild(tooltip);
  }

  tooltip.addEventListener("mouseenter", () => {
    if (_ctkHideTimer) {
      clearTimeout(_ctkHideTimer);
      _ctkHideTimer = null;
    }
  });

  tooltip.addEventListener("mouseleave", () => {
    hideCtkCourseTooltip();
  });

  document.addEventListener("mouseover", (e) => {
    // Bo qua moi su kien hover ben trong popup tooltip de khong lam tat/ghi de tooltip dang hien
    if (e.target.closest("#ctk-hover-tooltip")) {
      if (_ctkHideTimer) {
        clearTimeout(_ctkHideTimer);
        _ctkHideTimer = null;
      }
      return;
    }

    const target = e.target.closest("[data-ctk-code]");
    if (!target) return;
    if (target === _ctkActiveHoverEl) return;

    if (_ctkHoverTimer) {
      clearTimeout(_ctkHoverTimer);
      _ctkHoverTimer = null;
    }
    if (_ctkHideTimer) {
      clearTimeout(_ctkHideTimer);
      _ctkHideTimer = null;
    }
    if (_ctkActiveHoverEl) {
      _ctkActiveHoverEl.classList.remove("ctk-code-pending");
    }

    _ctkActiveHoverEl = target;
    target.classList.add("ctk-code-pending");

    // Hover 0.5s (500ms) moi hien popup
    _ctkHoverTimer = setTimeout(() => {
      target.classList.remove("ctk-code-pending");
      showCtkCourseTooltip(target);
    }, 500);
  });

  document.addEventListener("mouseout", (e) => {
    if (e.target.closest("#ctk-hover-tooltip")) return;

    const target = e.target.closest("[data-ctk-code]");
    if (!target || target !== _ctkActiveHoverEl) return;
    if (e.relatedTarget && target.contains(e.relatedTarget)) return;

    if (_ctkHoverTimer) {
      clearTimeout(_ctkHoverTimer);
      _ctkHoverTimer = null;
    }
    target.classList.remove("ctk-code-pending");
    _ctkActiveHoverEl = null;

    // Neu di chuot sang thang popup tooltip thi khong bat timer an
    if (e.relatedTarget && e.relatedTarget.closest("#ctk-hover-tooltip")) {
      return;
    }

    _ctkHideTimer = setTimeout(() => {
      hideCtkCourseTooltip();
    }, 220);
  });

  window.addEventListener(
    "scroll",
    () => {
      if (_ctkHoverTimer) {
        clearTimeout(_ctkHoverTimer);
        _ctkHoverTimer = null;
      }
      if (_ctkActiveHoverEl) {
        _ctkActiveHoverEl.classList.remove("ctk-code-pending");
        _ctkActiveHoverEl = null;
      }
      hideCtkCourseTooltip();
    },
    true
  );
}

function hideCtkCourseTooltip() {
  const tooltip = document.getElementById("ctk-hover-tooltip");
  if (tooltip) {
    tooltip.style.display = "none";
  }
}

function showCtkCourseTooltip(anchorEl) {
  const code = anchorEl.getAttribute("data-ctk-code");
  const relLabel = anchorEl.getAttribute("data-ctk-rel") || "";
  if (!code) return;

  const tooltip = document.getElementById("ctk-hover-tooltip");
  if (!tooltip) return;

  const hp = _ctkCourseMap[code];
  if (!hp) {
    tooltip.innerHTML = `
      <div class="ctk-tt-header">
        <span>🔍 Mã học phần / môn học: <b>${escapeHtml(code)}</b></span>
      </div>
      <div style="padding: 8px 4px; font-size: 12.5px; color: var(--text-muted);">
        Không tìm thấy thông tin chi tiết của mã <b>${escapeHtml(code)}</b> trong Chương trình khung.
      </div>
    `;
  } else {
    const loaiText = hp._isBatBuoc ? "Học phần bắt buộc" : "Học phần tự chọn";
    const tenMH = hp.KhongTinhDiemTBC
      ? `${escapeHtml(hp.TenMonHoc || "")} <span style="color:#fc8181;font-weight:700">*</span>`
      : escapeHtml(hp.TenMonHoc || "");

    const prereqHtml = renderPrerequisitesHtml(hp, false) || `<span style="color:var(--text-muted)">—</span>`;
    const reverseHtml = renderReverseDepsHtml(hp, false) || `<span style="color:var(--text-muted)">—</span>`;
    const statusHtml = getTrangThaiBadgeHtml(hp);

    // Hien thi kem ten cac mon dieu kien de sinh vien doc nhanh khong can tra cuu nhieu tang
    const prereqNames = [];
    const collectNames = (raw, type) => {
      extractCourseCodes(raw).forEach((c) => {
        const refCourse = _ctkCourseMap[c];
        if (refCourse) {
          const meta = CTK_TYPE_META[type];
          prereqNames.push(
            `<span style="display:inline-block;margin-right:10px;">• <b>${escapeHtml(c)}</b>: ${escapeHtml(refCourse.TenMonHoc || "")} <span style="color:${meta.color}">(${type})</span></span>`
          );
        }
      });
    };
    collectNames(hp.HocPhanTruoc, "a");
    collectNames(hp.HocPhanTienQuyet, "b");
    collectNames(hp.HocPhanSongHanh, "c");

    const reverseDeps = getReverseDepsForCourse(hp);
    const reverseNames = reverseDeps.map((d) => {
      const meta = CTK_TYPE_META[d.type] || { color: "#a0aec0" };
      return `<span style="display:inline-block;margin-right:10px;">• <b>${escapeHtml(d.code)}</b>: ${escapeHtml(d.tenMH)} (HK ${escapeHtml(String(d.hocKy))}) <span style="color:${meta.color}">(${d.type})</span></span>`;
    });

    tooltip.innerHTML = `
      <div class="ctk-tt-header">
        <span>📌 Thông tin học phần ${relLabel ? `&mdash; <b style="color:var(--primary)">${escapeHtml(relLabel)}</b>` : ""}</span>
        <span style="font-style:italic;">${loaiText}</span>
      </div>
      <table class="ctk-tt-table">
        <thead>
          <tr>
            <th>HK</th>
            <th>Mã MH</th>
            <th style="text-align:left;">Tên môn học</th>
            <th>Mã HP</th>
            <th>TC</th>
            <th>Tiên quyết <span style="color:#fc8181">(b)</span> / Trước <span style="color:#f6ad55">(a)</span> / Song hành <span style="color:#68d391">(c)</span></th>
            <th>Là ĐK của môn</th>
            <th>Trạng thái</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="font-weight:700;color:var(--primary);">HK ${escapeHtml(String(hp._hocKy ?? "?"))}</td>
            <td style="font-family:monospace;font-weight:600;">${escapeHtml(hp.MaMonHoc || "")}</td>
            <td style="text-align:left;font-weight:600;min-width:160px;">${tenMH}</td>
            <td style="font-family:monospace;color:var(--text-muted);">${escapeHtml(hp.MaHocPhan || "")}</td>
            <td style="font-weight:700;">${escapeHtml(String(hp.DVHT ?? ""))}</td>
            <td>${prereqHtml}</td>
            <td>${reverseHtml}</td>
            <td>${statusHtml}</td>
          </tr>
        </tbody>
      </table>
      ${
        prereqNames.length > 0
          ? `<div style="margin-top:8px;font-size:11.5px;color:var(--text-muted);line-height:1.5;">
              <b style="color:var(--text-main);">🔗 Môn điều kiện cần học:</b> ${prereqNames.join(" ")}
            </div>`
          : ""
      }
      ${
        reverseNames.length > 0
          ? `<div style="margin-top:4px;font-size:11.5px;color:var(--text-muted);line-height:1.5;">
              <b style="color:var(--text-main);">🔓 Mở khóa cho môn:</b> ${reverseNames.join(" ")}
            </div>`
          : ""
      }
    `;
  }

  tooltip.style.display = "block";
  const rect = anchorEl.getBoundingClientRect();
  const ttRect = tooltip.getBoundingClientRect();

  let top = rect.top - ttRect.height - 10;
  if (top < 12) {
    top = rect.bottom + 10;
  }
  if (top + ttRect.height > window.innerHeight - 12) {
    top = Math.max(12, window.innerHeight - ttRect.height - 12);
  }

  let left = rect.left + rect.width / 2 - ttRect.width / 2;
  if (left < 12) left = 12;
  if (left + ttRect.width > window.innerWidth - 12) {
    left = Math.max(12, window.innerWidth - ttRect.width - 12);
  }

  tooltip.style.top = `${Math.round(top)}px`;
  tooltip.style.left = `${Math.round(left)}px`;
}

// =============================================================================
// TAB CONTROLLER
// =============================================================================

let _ctkCache = null;
let _ctkSearchBound = false;

function initCtkSearch() {
  if (_ctkSearchBound) return;
  const input = document.getElementById("ctk-search-input");
  const clearBtn = document.getElementById("ctk-search-clear");
  if (!input) return;
  _ctkSearchBound = true;

  input.addEventListener("input", () => {
    const q = input.value;
    if (clearBtn) clearBtn.style.display = q ? "block" : "none";
    if (_ctkCache) {
      renderChuongTrinhKhung(_ctkCache, q);
    }
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      input.value = "";
      clearBtn.style.display = "none";
      input.focus();
      if (_ctkCache) {
        renderChuongTrinhKhung(_ctkCache, "");
      }
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initCtkSearch);
} else {
  initCtkSearch();
}

async function loadCtkTab(forceRefresh = false) {
  initCtkSearch();
  const loadingEl = document.getElementById("ctk-loading");
  const authGateEl = document.getElementById("ctk-auth-gate");
  const tableSectionEl = document.getElementById("ctk-table-section");

  function showOnly(el) {
    [loadingEl, authGateEl, tableSectionEl].forEach((e) => {
      if (e) e.style.display = "none";
    });
    if (el) el.style.display = "block";
  }

  await queryActiveProfileFromOpenDkhpTab(false);

  if (!forceRefresh) {
    if (_ctkCache && (!_activeOwnerMssv || !_ctkOwnerMssv || _ctkOwnerMssv === _activeOwnerMssv)) {
      showOnly(tableSectionEl);
      renderChuongTrinhKhung(_ctkCache);
      return;
    }

    const stored = await new Promise((resolve) =>
      chrome.storage.local.get(["iuh_ctk_data", "iuh_ctk_owner_mssv"], resolve)
    );
    const storedCtkOwner = String(stored.iuh_ctk_owner_mssv || "").trim();
    const ownerMatches =
      !_activeOwnerMssv || !storedCtkOwner || storedCtkOwner === _activeOwnerMssv;
    if (stored.iuh_ctk_data && ownerMatches) {
      _ctkCache = stored.iuh_ctk_data;
      _ctkOwnerMssv = storedCtkOwner || _activeOwnerMssv || "";
      buildCtkIndex(_ctkCache);
      sanitizePlannedCoursesAgainstCtk(_ctkCache, _activeOwnerMssv);
      showOnly(tableSectionEl);
      renderChuongTrinhKhung(_ctkCache);
      return;
    }
  }

  showOnly(loadingEl);

  try {
    const data = await fetchChuongTrinhKhung();

    if (data === null) {
      if (_ctkCache && (!_activeOwnerMssv || _ctkOwnerMssv === _activeOwnerMssv)) {
        console.warn("[DKHP] Lỗi xác thực hoặc hết phiên DKHP. Đang hiển thị dữ liệu CTK đã lưu.");
        showOnly(tableSectionEl);
      } else {
        showOnly(authGateEl);
      }
      return;
    }

    _ctkCache = data;
    _ctkOwnerMssv = _activeOwnerMssv || "";
    buildCtkIndex(data);
    chrome.storage.local.set({
      iuh_ctk_data: data,
      iuh_ctk_owner_mssv: _ctkOwnerMssv,
    });
    sanitizePlannedCoursesAgainstCtk(data, _activeOwnerMssv);
    saveLhpPlannerState();

    showOnly(tableSectionEl);
    renderChuongTrinhKhung(data);
  } catch (err) {
    console.error("[DKHP] Lỗi fetch Chương trình khung:", err);
    if (_ctkCache) {
      alert("Lỗi mạng: Không thể lấy dữ liệu mới.");
      showOnly(tableSectionEl);
    } else {
      showOnly(authGateEl);
    }
  }
}

// =============================================================================
// LHP — FETCH LAYER
// =============================================================================

async function _dkhpPost(path, body = "", timeoutMs = 15000) {
  console.log("[DKHP] POST →", path, "| body:", body || "(empty)");

  let res;
  let text;
  try {
    // Ưu tiên proxy 100% qua tab DKHP (same-origin) để giữ session tuyệt đối an toàn
    ({ res, text } = await dkhpSafeRequest(
      path,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
        },
        body,
      },
      timeoutMs,
      true
    ));
  } catch (networkErr) {
    console.error("[DKHP] Lỗi mạng hoặc quá thời gian chờ (timeout):", networkErr);
    dkhpNoteResult(false);
    return null;
  }

  if (!res) {
    dkhpNoteResult(false);
    return null;
  }

  console.log("[DKHP] HTTP", res.status, res.statusText, "| content-type:", res.headers.get("content-type"));
  console.log("[DKHP] Response body (400 ký tự đầu):", text.substring(0, 400));

  if (res.status === 403 || text.includes("Web Application Firewall")) {
    console.warn("[DKHP] Bị WAF chặn (403) — dừng mọi tác vụ tự động để bảo vệ phiên.");
    dkhpNoteResult(false, true);
    return null;
  }

  // Máy chủ quá tải giờ cao điểm (500, 502, 503) -> Giữ trạng thái retryable, không ngắt phiên
  if (res.status >= 500 && res.status < 600) {
    console.warn(`[DKHP] Máy chủ quá tải (HTTP ${res.status}). Giữ phiên và tiếp tục chu kỳ sau...`);
    dkhpNoteResult(false, false, true);
    return { serverBusy: true, message: `Máy chủ quá tải (HTTP ${res.status})` };
  }

  if (!res.ok) {
    console.warn("[DKHP] HTTP error:", res.status, "— body logged above");
    dkhpNoteResult(false);
    return null;
  }

  if (text.includes("<!DOCTYPE") || text.includes("<html") || text.includes("frmLogin")) {
    console.warn("[DKHP] Server trả HTML (trang login) — chưa đăng nhập hoặc session hết hạn.");
    dkhpNoteResult(false);
    return null;
  }

  try {
    const parsed = JSON.parse(text);
    dkhpNoteResult(true);
    return parsed;
  } catch (e) {
    console.error("[DKHP] Không parse được JSON:", e);
    dkhpNoteResult(false);
    return null;
  }
}

/**
 * Danh sách các đợt đăng ký (idDot) theo chuẩn PMT-EMS của IUH.
 * Không gọi GET /DangKyHocPhan để tránh làm ASP.NET reset/invalidate session.
 * Công thức idDot: 58 = HK1 (2024 - 2025), mỗi năm học gồm 3 học kỳ (HK1, HK2, HK3).
 */
function getDanhSachDotDangKy() {
  return [
    { value: "66", text: "HK3 (2026 - 2027)" },
    { value: "65", text: "HK2 (2026 - 2027)" },
    { value: "64", text: "HK1 (2026 - 2027)" },
    { value: "63", text: "HK3 (2025 - 2026)" },
    { value: "62", text: "HK2 (2025 - 2026)" },
    { value: "61", text: "HK1 (2025 - 2026)" },
    { value: "60", text: "HK3 (2024 - 2025)" },
    { value: "59", text: "HK2 (2024 - 2025)" },
    { value: "58", text: "HK1 (2024 - 2025)" },
  ];
}

function _formatDotNetDate(raw) {
  if (!raw) return "";
  const str = String(raw).trim();
  const m = str.match(/\/Date\((\d+)\)\//);
  if (m) {
    const d = new Date(parseInt(m[1], 10));
    if (!isNaN(d.getTime())) {
      const dd = String(d.getDate()).padStart(2, "0");
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const yyyy = d.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    }
  }
  return str;
}

/**
 * Tải danh sách lớp học phần đã đăng ký theo idDot qua API AJAX chuẩn của DKHP,
 * đi qua First-Party Tab Proxy (dkhpSafeRequest) nếu có tab DKHP đang mở.
 */
async function fetchAndParseLopDaDkFromHtml(idDot) {
  try {
    const apiRes = await _dkhpPost(
      "/DangKyHocPhan/GetDanhSachLopHocPhanDaDangKy",
      `idDot=${encodeURIComponent(Number(idDot))}`,
      15000
    );

    if (Array.isArray(apiRes)) {
      const mapped = apiRes
        .filter((item) => item && (item.MaLopHocPhan || item.TenMonHoc || item.IdLopHocPhanString))
        .map((item) => {
          const maLHP = String(item.MaLopHocPhan || item.MaLHP || "").trim();
          const maHP = String(
            item.MaHocPhan || (maLHP.length >= 10 ? maLHP.substring(0, 10) : "")
          ).trim();
          const idEnc = String(
            item.IdLopHocPhanString || item.IDLopHocPhanEncrypted || ""
          ).trim();
          return {
            IdLopHocPhanString: idEnc,
            IDLopHocPhanEncrypted: idEnc,
            IDDangKyHocPhan: item.IDDangKyHocPhan || 0,
            MaLopHocPhan: maLHP,
            MaLHP: maLHP,
            MaHocPhan: maHP,
            TenMonHoc: String(item.TenMonHoc || "").trim(),
            LopDuKien: String(item.LopDuKien || "").trim(),
            SoTinChi: Number(item.SoTinChi || 0) || 3,
            MaNhomThucHanh:
              item.MaNhomThucHanh != null ? Number(item.MaNhomThucHanh) || 0 : 0,
            HocPhi: Number(item.HocPhi || 0) || 0,
            TrangThaiDK: String(
              item.TrangThaiDangKy || item.TrangThaiDK || item.TenNguonDangKy || ""
            ).trim(),
            NgayDangKy: _formatDotNetDate(item.NgayDangKy),
            TrangThaiLopHocPhan: String(
              item.TrangThaiLopHocPhan || item.TrangThai || "Đã đăng ký"
            ).trim(),
          };
        });
      console.log(`[DKHP] Đã tải ${mapped.length} môn từ GetDanhSachLopHocPhanDaDangKy (đợt ${idDot}).`);
      return mapped;
    }

    if (apiRes && apiRes.serverBusy) {
      return null;
    }

    const { res, text } = await dkhpSafeRequest(
      "/DangKyHocPhan",
      {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      },
      15000,
      false
    );

    if (!res || !res.ok || !text) return null;
    if (text.includes("frmLogin") || !text.includes("lopDaDK")) return null;

    const parser = new DOMParser();
    const doc = parser.parseFromString(text, "text/html");
    const table = doc.getElementById("lopDaDK");
    if (!table) return [];

    const rows = [];
    const trs = table.querySelectorAll("tbody tr");
    trs.forEach((tr) => {
      const tds = tr.querySelectorAll("td");
      if (tds.length < 3) return;

      // Trích xuất mã ID mã hóa và tổ thực hành từ hàm XemLichHoc('...', nhomTH)
      const xemMatch = tr.innerHTML.match(/XemLichHoc\s*\(\s*['"]([^'"]+)['"]\s*,\s*(\d+)\s*\)/i);
      const idEncrypted = xemMatch ? xemMatch[1] : "";
      const nhomFromXem = xemMatch ? parseInt(xemMatch[2], 10) : 0;

      // Cột chuẩn IUH DKHP:
      // Col 0: Thao tác (XemLichHoc), Col 1: STT, Col 2: Mã LHP, Col 3: Tên môn học
      // Col 4: Lớp DK, Col 5: Số TC, Col 6: Nhóm TH, Col 7: Học phí, Col 10: Trạng thái ĐK, Col 11: Ngày ĐK, Col 12: Trạng thái LHP
      let maLHP = tds[2] ? tds[2].textContent.trim() : "";
      let tenMon = tds[3] ? tds[3].textContent.trim() : "";
      let lopDuKien = tds[4] ? tds[4].textContent.trim() : "";
      let soTC = tds[5] ? parseInt(tds[5].textContent.trim(), 10) || 0 : 0;
      let maNhomTH = tds[6] && tds[6].textContent.trim() ? parseInt(tds[6].textContent.trim(), 10) || 0 : nhomFromXem;
      let hocPhi = tds[7] ? parseInt(tds[7].textContent.replace(/[,.]/g, "").trim(), 10) || 0 : 0;
      let trangThaiDK = tds[10] ? tds[10].textContent.trim() : "";
      let ngayDK = tds[11] ? tds[11].textContent.trim() : "";
      let trangThaiLHP = tds[12] ? tds[12].textContent.trim() : "Đã đăng ký";

      // Fallback quét tự do nếu cấu trúc bảng bị xê dịch
      if (!maLHP || !tenMon) {
        tds.forEach((td, idx) => {
          const txt = td.textContent.trim();
          const m12 = txt.match(/\b\d{10,12}\b/);
          if (m12 && !maLHP) maLHP = m12[0];
          if (!tenMon && idx >= 1 && idx <= 3 && txt.length > 4 && !/^\d+$/.test(txt)) tenMon = txt;
          if (/^\d{1,2}$/.test(txt) && Number(txt) > 0 && Number(txt) <= 12 && soTC === 0 && idx >= 2 && idx <= 5) soTC = Number(txt);
          if (txt.toLowerCase().includes("nhóm") || txt.toLowerCase().includes("tổ")) {
            const tm = txt.match(/\d+/);
            if (tm && !maNhomTH) maNhomTH = Number(tm[0]);
          }
          const feeMatch = txt.replace(/[,.]/g, "").match(/\b\d{6,8}\b/);
          if (feeMatch && hocPhi === 0) hocPhi = Number(feeMatch[0]);
          if (txt.match(/^[A-Z0-9]{5,15}$/) && !maLHP.includes(txt) && !lopDuKien && idx >= 2) lopDuKien = txt;
        });
      }

      if (maLHP || tenMon) {
        rows.push({
          IdLopHocPhanString: idEncrypted,
          IDLopHocPhanEncrypted: idEncrypted,
          MaLopHocPhan: maLHP,
          MaLHP: maLHP,
          TenMonHoc: tenMon,
          LopDuKien: lopDuKien,
          SoTinChi: soTC || 3,
          MaNhomThucHanh: maNhomTH,
          HocPhi: hocPhi,
          TrangThaiDK: trangThaiDK,
          NgayDangKy: ngayDK,
          TrangThaiLopHocPhan: trangThaiLHP || "Đã đăng ký",
        });
      }
    });

    console.log(`[DKHP] Đã bóc tách ${rows.length} môn từ HTML /DangKyHocPhan ngầm thành công!`);
    return rows;
  } catch (err) {
    console.warn("[DKHP] Lỗi fetchAndParseLopDaDkFromHtml:", err);
    return null;
  }
}

/** Lấy danh sách lớp học phần đã ĐK trong học kỳ chỉ định (idDot) */
async function fetchLopHocPhanDaDangKy(idDot) {
  // 1. Đồng bộ trực tiếp từ tab dkhp.iuh.edu.vn đang mở (nếu có)
  try {
    const tabs = await findDkhpTabsOrdered();
    for (const tab of tabs) {
      if (!tab.id) continue;
      const resp = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { action: "getLopDaDK", idDot }, (r) => {
          if (chrome.runtime.lastError || !r) resolve(null);
          else resolve(r);
        });
      });
      if (resp && Array.isArray(resp.rows) && resp.rows.length > 0) {
        console.log(`[DKHP] Đã kéo ${resp.rows.length} môn từ bảng #lopDaDK trên tab ID ${tab.id}!`);
        return resp.rows;
      }
    }
  } catch (_) {}

  // 2. Không cần mở tab: Gửi GET /DangKyHocPhan ngầm và parse bảng #lopDaDK
  // (Đã được bảo vệ an toàn 100% nhờ declarativeNetRequest tĩnh trong rules.json)
  const backgroundRows = await fetchAndParseLopDaDkFromHtml(idDot);
  if (Array.isArray(backgroundRows) && backgroundRows.length > 0) {
    return backgroundRows;
  }

  // 3. Lấy từ storage đã được lưu trước đó
  const stored = await new Promise((resolve) =>
    chrome.storage.local.get(["iuh_lhp_data_by_dot", "iuh_lhp_data"], resolve)
  );
  if (stored.iuh_lhp_data_by_dot?.[idDot]?.rows?.length > 0) {
    return stored.iuh_lhp_data_by_dot[idDot].rows;
  }
  if (stored.iuh_lhp_data?.length > 0) {
    return stored.iuh_lhp_data;
  }

  return [];
}


/** Lấy chi tiết lịch học của 1 lớp. */
async function fetchChiTietLopHocPhan(idLHPEncrypted, maNhomTH) {
  const body = `idLopHocPhan=${encodeURIComponent(idLHPEncrypted)}&maNhomTH=${encodeURIComponent(maNhomTH)}`;
  return _dkhpPost("/DangKyHocPhan/GetChiTietLopHocPhan", body);
}

/**
 * Lấy danh sách môn học phần đang mở đăng ký từ DKHP.
 * TẠM VÔ HIỆU: endpoint này chưa được xác minh trên DKHP thật (tên endpoint đoán).
 * Bật lại (đặt true) sau khi xác nhận bằng DevTools > Network.
 */
const DKHP_OPEN_COURSES_ENDPOINT_VERIFIED = false;
async function fetchDanhSachMonHocPhanDangKy(idDot, hinhThuc = 1) {
  if (!DKHP_OPEN_COURSES_ENDPOINT_VERIFIED) return [];
  let stored = await chrome.storage.local.get(["iuh_dkhp_idsv", "iuh_dkhp_active_profile"]);
  let idSv = stored?.iuh_dkhp_idsv ? String(stored.iuh_dkhp_idsv).trim() : "";
  if (!idSv || (_activeOwnerMssv && stored?.iuh_dkhp_active_profile?.mssv !== _activeOwnerMssv)) {
    const prof = await queryActiveProfileFromOpenDkhpTab(true);
    idSv = prof?.idSv ? String(prof.idSv).trim() : idSv;
  }
  if (!idSv) return [];
  const body = `Id=${encodeURIComponent(idSv)}&dotDangKy=${encodeURIComponent(Number(idDot))}&hinhThuc=${encodeURIComponent(hinhThuc)}&khoaHocDangKy=0`;
  return _dkhpPost("/DangKyHocPhan/GetDanhSachMonHocPhanDangKy", body);
}

/**
 * Chuẩn hóa cặp mã maMonHoc (6 chữ số, VD: "003281") và maHocPhan (10 chữ số, VD: "4203003281")
 * để gửi đúng định dạng mà /DangKyHocPhan/GetDanhSachLopHocPhan yêu cầu.
 */
function resolveDkhpCourseCodes(maMonHoc, maHocPhan = "", maLHP = "") {
  let rawMH = String(maMonHoc || "").trim();
  let rawHP = String(maHocPhan || "").trim();
  let rawLHP = String(maLHP || "").trim();

  const hp =
    _ctkCourseMap[rawMH] ||
    _ctkCourseMap[rawHP] ||
    (rawLHP.length >= 10 ? _ctkCourseMap[rawLHP.substring(0, 10)] : null) ||
    (rawMH.length >= 10 ? _ctkCourseMap[rawMH.substring(0, 10)] : null) ||
    (rawHP.length >= 10 ? _ctkCourseMap[rawHP.substring(0, 10)] : null);

  if (hp) {
    if (hp.MaMonHoc) rawMH = String(hp.MaMonHoc).trim();
    if (hp.MaHocPhan) rawHP = String(hp.MaHocPhan).trim();
  } else {
    const tenDigit =
      (rawHP.length >= 10 ? rawHP.substring(0, 10) : "") ||
      (rawMH.length >= 10 ? rawMH.substring(0, 10) : "") ||
      (rawLHP.length >= 10 ? rawLHP.substring(0, 10) : "");
    if (tenDigit && /^\d{10}$/.test(tenDigit)) {
      rawHP = tenDigit;
      if (!rawMH || rawMH.length > 6) {
        rawMH = tenDigit.substring(4, 10);
      }
    } else if (rawMH && /^\d{6}$/.test(rawMH) && (!rawHP || rawHP.length < 10)) {
      rawHP = `4203${rawMH}`;
    }
  }

  return {
    maMonHoc: rawMH || rawHP,
    maHocPhan: rawHP || rawMH,
  };
}

/** Lấy danh sách lớp học phần đang mở của 1 môn học từ DKHP */
async function fetchDanhSachLopHocPhan(maMonHoc, idDot, maHocPhan = "", maLHP = "") {
  const codes = resolveDkhpCourseCodes(maMonHoc, maHocPhan, maLHP);
  const body = `maMonHoc=${encodeURIComponent(codes.maMonHoc)}&idDot=${encodeURIComponent(Number(idDot))}&dsHocPhanDuocHoc=${encodeURIComponent(codes.maHocPhan)}&khoaHocDangKy=0&isLHPKhongTrungLich=false`;
  return _dkhpPost("/DangKyHocPhan/GetDanhSachLopHocPhan", body);
}

/**
 * Kiểm tra đợt đăng ký có đang mở cho phép đăng ký hay không.
 * Server trả về chuỗi rỗng "" nếu cho phép, hoặc chuỗi thông báo lỗi nếu chưa mở / hạn chế.
 */
async function checkDotChoPhepDangKy(idDot) {
  try {
    const { res, text } = await dkhpSafeRequest(
      "/DangKyHocPhan/CheckDotChoPhepDangKy",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: `idDot=${encodeURIComponent(Number(idDot))}`,
      },
      12000,
      true
    );
    if (!res) {
      dkhpNoteResult(false);
      return null;
    }
    if (res.status === 403 || text.includes("Web Application Firewall")) {
      dkhpNoteResult(false, true);
      return null;
    }
    if (res.status >= 500 && res.status < 600) {
      dkhpNoteResult(false, false, true);
      return { unauthenticated: false, allowed: false, message: `Máy chủ bận (HTTP ${res.status})` };
    }
    if (!res.ok) {
      dkhpNoteResult(false);
      return null;
    }
    if (text.includes("<!DOCTYPE") || text.includes("<html") || text.includes("frmLogin")) {
      dkhpNoteResult(false);
      return { unauthenticated: true, message: "Chưa đăng nhập dkhp.iuh.edu.vn" };
    }
    dkhpNoteResult(true);
    let clean = text.trim();
    try {
      const parsed = JSON.parse(clean);
      if (typeof parsed === "string") clean = parsed.trim();
    } catch (_) {}
    return { unauthenticated: false, allowed: clean.length === 0, message: clean };
  } catch (err) {
    console.warn("[DKHP] Lỗi CheckDotChoPhepDangKy:", err);
    dkhpNoteResult(false);
    return null;
  }
}

/**
 * Kiểm tra khác địa điểm / phòng học buổi học trước khi gửi lệnh đăng ký (giống dangkyHP() của trường).
 */
async function checkKhacDiaDiemPhongBuoiHoc(idEncrypted, nhomTH = "") {
  const thVal = nhomTH && Number(nhomTH) > 0 ? String(nhomTH) : "";
  const body = `idLopHocPhan=${encodeURIComponent(idEncrypted)}&nhomThucHanh=${encodeURIComponent(thVal)}`;
  return _dkhpPost("/DangKyHocPhan/CheckKhacDiaDiemPhongBuoiHoc", body, 15000);
}

/**
 * Gửi lệnh Đăng ký Lớp học phần trực tiếp lên /DangKyHocPhan/DangKyHocPhan.
 * Không yêu cầu CAPTCHA. Trả về { check: true/false, message: "..." }.
 */
async function dangKyLopHocPhanApi(idEncrypted, loaiDangKy = 1, idDot = 64, nhomTH = "") {
  const thVal = nhomTH && Number(nhomTH) > 0 ? String(nhomTH) : "";
  const body =
    `idLopHocPhan=${encodeURIComponent(idEncrypted)}` +
    `&loaiDangky=${encodeURIComponent(Number(loaiDangKy || 1))}` +
    `&idDot=${encodeURIComponent(Number(idDot))}` +
    `&nhomThucHanh=${encodeURIComponent(thVal)}`;
  return _dkhpPost("/DangKyHocPhan/DangKyHocPhan", body, 20000);
}

const LHP_COLORS = [
  "#3B82F6",
  "#EF4444",
  "#F59E0B",
  "#10B981",
  "#8B5CF6",
  "#06B6D4",
  "#F97316",
  "#EC4899",
  "#14B8A6",
  "#6366F1",
];

// =============================================================================
// PLANNER STATE & STORAGE
// =============================================================================

let _lhpDotsCache = null;
let _lhpDataByDotCache = {};
let _lhpPlannedByDot = {}; // { [idDot]: Array<PlannedCourseItem> }
let _lhpOpenCoursesByDot = {}; // { [`${idDot}_${hinhThuc}`]: Array<OpenCourse> }
let _lhpOpenClassesByCourse = {}; // { [`${idDot}_${maMH}`]: Array<OpenClass> }
let _lhpClassDetailCache = {}; // { [idEncrypted]: Array<RawSchedule> }
let _lhpCustomRatesByDot = {}; // { [idDot]: { rateLT, rateTH } }
let _lhpLtThSplitOverrides = {}; // { [courseCode]: { tcLT, tcTH } }

let _lhpActiveSourceTab = "pinned"; // Mặc định: 'pinned' (Clipboard các môn đã clip từ CTK) | 'suggest' | 'hybrid'
let _lhpExpandedCourseCode = null;
let _lhpGhostSchedules = [];
let _lhpSelectBound = false;
let _isFetchingLhp = false;

// Định danh tài khoản DKHP đang hoạt động & cơ chế cô lập dữ liệu theo MSSV
let _activeOwnerMssv = "";
let _activeDkhpProfile = null; // { mssv, hoTen, idSv, updatedAt }
let _ctkOwnerMssv = "";
let _dashProfileReconcileTail = Promise.resolve();

// Quản lý bộ đếm tự động refresh sĩ số lớp học phần (chu kỳ 2 phút = 120s)
let _lhpSiSoAutoRefreshEnabled = true;
let _lhpSiSoRefreshIntervalId = null;
let _lhpSiSoCountdownSec = 120;
let _lhpSiSoTimerCourseKey = null;
let _lhpLastSiSoUpdatedAt = {}; // { [classCacheKey]: "HH:MM:SS" }

function getActiveLhpDot() {
  const selectEl = document.getElementById("lhp-semester-select");
  if (selectEl && selectEl.value) return String(selectEl.value);
  return "64";
}

function getAcademicYearStartFromDot(idDot) {
  const num = parseInt(idDot, 10);
  if (isNaN(num)) return 2026;
  // idDot 58,59,60 = 2024-2025 (2024); 61,62,63 = 2025-2026 (2025); 64,65,66 = 2026-2027 (2026)
  return 2024 + Math.floor((num - 58) / 3);
}

function getDotTextById(idDot) {
  const dots = _lhpDotsCache || getDanhSachDotDangKy();
  const found = dots.find((d) => String(d.value) === String(idDot));
  return found ? found.text : `Đợt ${idDot}`;
}

function updateActiveAccountBadgeUI(profile) {
  const badge = document.getElementById("dkhp-active-account-badge");
  if (!badge) return;
  if (!profile || !profile.mssv) {
    badge.style.display = "none";
    badge.textContent = "";
    return;
  }
  const mssv = String(profile.mssv).trim();
  const hoTen = String(profile.hoTen || "").trim();
  const idSv = String(profile.idSv || "").trim();
  const mockTag = profile.isMock
    ? `<span style="background:rgba(245,158,11,0.22);color:#fbbf24;border:1px solid rgba(245,158,11,0.45);padding:0 4px;border-radius:4px;font-size:10px;font-weight:700;">MOCK</span>`
    : `<span class="lhp-account-dot" aria-hidden="true"></span>`;
  badge.style.display = "inline-flex";
  badge.innerHTML = `${mockTag}<span>${escapeHtml(mssv)}${hoTen ? ` · ${escapeHtml(hoTen)}` : ""}</span>`;
  badge.title = `Đang thao tác trên ${profile.isMock ? "Local Mock Simulator (localhost:3080)" : "cổng DKHP chính thức"}: ${mssv}${hoTen ? ` — ${hoTen}` : ""}${idSv ? ` (_iDSV: ${idSv})` : ""}`;
}

function resetInMemoryWorkspaceForOwner(newMssv, snap = null) {
  if (typeof stopDashboardSniperMode === "function") {
    stopDashboardSniperMode();
  }
  if (typeof _autoRegStatusByCourseId === "object" && _autoRegStatusByCourseId) {
    Object.keys(_autoRegStatusByCourseId).forEach((k) => delete _autoRegStatusByCourseId[k]);
  }
  _lhpExpandedCourseCode = null;
  _lhpGhostSchedules = [];
  _lhpLastSiSoUpdatedAt = {};

  _activeOwnerMssv = String(newMssv || "").trim();
  _lhpPlannedByDot = snap?.plannedByDot ? JSON.parse(JSON.stringify(snap.plannedByDot)) : {};
  _lhpDataByDotCache = snap?.dataByDot ? JSON.parse(JSON.stringify(snap.dataByDot)) : {};
  _lhpCustomRatesByDot = snap?.customRatesByDot ? { ...snap.customRatesByDot } : {};
  _lhpLtThSplitOverrides = snap?.ltThOverrides ? { ...snap.ltThOverrides } : {};
  _lhpOpenCoursesByDot = {};
  _lhpOpenClassesByCourse = {};

  _ctkCache = snap?.ctkData || null;
  _ctkOwnerMssv = _ctkCache ? _activeOwnerMssv : "";
  _ctkCourseMap = {};
  _ctkReverseDepMap = {};
  if (_ctkCache) {
    buildCtkIndex(_ctkCache);
  }
}

function hasAnyStoredPlannerData(localObj) {
  const planned = localObj?.iuh_lhp_planned_by_dot || {};
  const hasPlanned = Object.keys(planned).some(
    (k) => Array.isArray(planned[k]) && planned[k].length > 0
  );
  const hasDataByDot = Object.keys(localObj?.iuh_lhp_data_by_dot || {}).length > 0;
  return hasPlanned || hasDataByDot || Boolean(localObj?.iuh_ctk_data);
}

function reconcileDashboardWorkspaceWithMssv(detected) {
  const run = async () => {
    if (!detected || !detected.mssv) return _activeDkhpProfile;
    const newMssv = String(detected.mssv).trim();
    if (!/^\d{7,10}$/.test(newMssv)) return _activeDkhpProfile;

    const [local, sync] = await Promise.all([
      new Promise((r) =>
        chrome.storage.local.get(
          [
            "iuh_lhp_owner_mssv",
            "iuh_ctk_owner_mssv",
            "iuh_lhp_profiles_by_mssv",
            "iuh_lhp_planned_by_dot",
            "iuh_lhp_data_by_dot",
            "iuh_lhp_data",
            "iuh_ctk_data",
            "iuh_lhp_custom_rates_by_dot",
            "iuh_lhp_lt_th_overrides",
            "iuh_dkhp_active_profile",
            "iuh_dkhp_idsv",
          ],
          r
        )
      ),
      new Promise((r) => chrome.storage.sync.get(["iuhUser"], r)),
    ]);

    const prevOwner = String(local?.iuh_lhp_owner_mssv || "").trim();
    const syncUser = String(sync?.iuhUser || "").trim();
    const profiles = { ...(local?.iuh_lhp_profiles_by_mssv || {}) };
    const existingSnap = profiles[newMssv] || null;

    if (prevOwner && prevOwner !== newMssv) {
      const prevSnap = profiles[prevOwner] || {};
      const prevMeta =
        local?.iuh_dkhp_active_profile?.mssv === prevOwner
          ? local.iuh_dkhp_active_profile
          : null;
      profiles[prevOwner] = {
        ...prevSnap,
        mssv: prevOwner,
        hoTen: prevMeta?.hoTen || prevSnap.hoTen || "",
        idSv: prevMeta?.idSv || prevSnap.idSv || "",
        plannedByDot: local?.iuh_lhp_planned_by_dot || {},
        dataByDot: local?.iuh_lhp_data_by_dot || {},
        ctkData:
          local?.iuh_ctk_owner_mssv === prevOwner
            ? local?.iuh_ctk_data || null
            : prevSnap.ctkData || null,
        customRatesByDot: local?.iuh_lhp_custom_rates_by_dot || {},
        ltThOverrides: local?.iuh_lhp_lt_th_overrides || {},
        updatedAt: Date.now(),
      };

      const resolvedIdSv = String(detected.idSv || existingSnap?.idSv || "").trim();
      const resolvedHoTen = String(detected.hoTen || existingSnap?.hoTen || "").trim();
      const nextSnap = {
        mssv: newMssv,
        hoTen: resolvedHoTen,
        idSv: resolvedIdSv,
        plannedByDot: existingSnap?.plannedByDot || {},
        dataByDot: existingSnap?.dataByDot || {},
        ctkData: existingSnap?.ctkData || null,
        customRatesByDot: existingSnap?.customRatesByDot || {},
        ltThOverrides: existingSnap?.ltThOverrides || {},
        updatedAt: Date.now(),
      };
      profiles[newMssv] = nextSnap;

      const nextProfile = {
        mssv: newMssv,
        hoTen: resolvedHoTen,
        idSv: resolvedIdSv,
        updatedAt: Date.now(),
      };

      await new Promise((r) =>
        chrome.storage.local.set(
          {
            iuh_lhp_owner_mssv: newMssv,
            iuh_ctk_owner_mssv: nextSnap.ctkData ? newMssv : "",
            iuh_lhp_profiles_by_mssv: profiles,
            iuh_lhp_planned_by_dot: nextSnap.plannedByDot,
            iuh_lhp_data_by_dot: nextSnap.dataByDot,
            iuh_lhp_data: [],
            iuh_ctk_data: nextSnap.ctkData,
            iuh_lhp_custom_rates_by_dot: nextSnap.customRatesByDot,
            iuh_lhp_lt_th_overrides: nextSnap.ltThOverrides,
            iuh_lhp_open_courses_by_dot: {},
            iuh_lhp_open_classes_by_course: {},
            iuh_dkhp_idsv: resolvedIdSv,
            iuh_dkhp_active_profile: nextProfile,
          },
          r
        )
      );

      _activeDkhpProfile = nextProfile;
      resetInMemoryWorkspaceForOwner(newMssv, nextSnap);
      updateActiveAccountBadgeUI(nextProfile);
      return nextProfile;
    }

    if (!prevOwner) {
      if (hasAnyStoredPlannerData(local)) {
        if (syncUser && /^\d{7,10}$/.test(syncUser) && syncUser === newMssv) {
          const resolvedIdSv = String(
            detected.idSv || local?.iuh_dkhp_idsv || existingSnap?.idSv || ""
          ).trim();
          const resolvedHoTen = String(detected.hoTen || existingSnap?.hoTen || "").trim();
          const nextProfile = {
            mssv: newMssv,
            hoTen: resolvedHoTen,
            idSv: resolvedIdSv,
            updatedAt: Date.now(),
          };
          const adoptedSnap = {
            ...(existingSnap || {}),
            ...nextProfile,
            plannedByDot: local?.iuh_lhp_planned_by_dot || {},
            dataByDot: local?.iuh_lhp_data_by_dot || {},
            ctkData: local?.iuh_ctk_data || null,
            customRatesByDot: local?.iuh_lhp_custom_rates_by_dot || {},
            ltThOverrides: local?.iuh_lhp_lt_th_overrides || {},
          };
          profiles[newMssv] = adoptedSnap;

          await new Promise((r) =>
            chrome.storage.local.set(
              {
                iuh_lhp_owner_mssv: newMssv,
                iuh_ctk_owner_mssv: adoptedSnap.ctkData ? newMssv : "",
                iuh_lhp_profiles_by_mssv: profiles,
                iuh_dkhp_idsv: resolvedIdSv,
                iuh_dkhp_active_profile: nextProfile,
              },
              r
            )
          );
          _activeDkhpProfile = nextProfile;
          resetInMemoryWorkspaceForOwner(newMssv, adoptedSnap);
          updateActiveAccountBadgeUI(nextProfile);
          return nextProfile;
        }

        const archiveKey =
          syncUser && /^\d{7,10}$/.test(syncUser) ? syncUser : "__unassigned__";
        profiles[archiveKey] = {
          ...(profiles[archiveKey] || {}),
          mssv: archiveKey,
          plannedByDot: local?.iuh_lhp_planned_by_dot || {},
          dataByDot: local?.iuh_lhp_data_by_dot || {},
          ctkData: local?.iuh_ctk_data || null,
          customRatesByDot: local?.iuh_lhp_custom_rates_by_dot || {},
          ltThOverrides: local?.iuh_lhp_lt_th_overrides || {},
          updatedAt: Date.now(),
        };
      }

      const resolvedIdSv = String(detected.idSv || existingSnap?.idSv || "").trim();
      const resolvedHoTen = String(detected.hoTen || existingSnap?.hoTen || "").trim();
      const nextSnap = {
        ...(existingSnap || {}),
        mssv: newMssv,
        hoTen: resolvedHoTen,
        idSv: resolvedIdSv,
        plannedByDot: existingSnap?.plannedByDot || {},
        dataByDot: existingSnap?.dataByDot || {},
        ctkData: existingSnap?.ctkData || null,
        customRatesByDot: existingSnap?.customRatesByDot || {},
        ltThOverrides: existingSnap?.ltThOverrides || {},
        updatedAt: Date.now(),
      };
      profiles[newMssv] = nextSnap;
      const nextProfile = {
        mssv: newMssv,
        hoTen: resolvedHoTen,
        idSv: resolvedIdSv,
        updatedAt: Date.now(),
      };

      await new Promise((r) =>
        chrome.storage.local.set(
          {
            iuh_lhp_owner_mssv: newMssv,
            iuh_ctk_owner_mssv: nextSnap.ctkData ? newMssv : "",
            iuh_lhp_profiles_by_mssv: profiles,
            iuh_lhp_planned_by_dot: nextSnap.plannedByDot,
            iuh_lhp_data_by_dot: nextSnap.dataByDot,
            iuh_lhp_data: [],
            iuh_ctk_data: nextSnap.ctkData,
            iuh_lhp_custom_rates_by_dot: nextSnap.customRatesByDot,
            iuh_lhp_lt_th_overrides: nextSnap.ltThOverrides,
            iuh_lhp_open_courses_by_dot: {},
            iuh_lhp_open_classes_by_course: {},
            iuh_dkhp_idsv: resolvedIdSv,
            iuh_dkhp_active_profile: nextProfile,
          },
          r
        )
      );
      _activeDkhpProfile = nextProfile;
      resetInMemoryWorkspaceForOwner(newMssv, nextSnap);
      updateActiveAccountBadgeUI(nextProfile);
      return nextProfile;
    }

    // Cùng MSSV
    const prevActive =
      local?.iuh_dkhp_active_profile?.mssv === newMssv
        ? local.iuh_dkhp_active_profile
        : null;
    const mergedIdSv = String(
      detected.idSv || prevActive?.idSv || existingSnap?.idSv || local?.iuh_dkhp_idsv || ""
    ).trim();
    const mergedHoTen = String(
      detected.hoTen || prevActive?.hoTen || existingSnap?.hoTen || ""
    ).trim();
    const nextProfile = {
      mssv: newMssv,
      hoTen: mergedHoTen,
      idSv: mergedIdSv,
      updatedAt: Date.now(),
    };

    if (_activeOwnerMssv !== newMssv) {
      resetInMemoryWorkspaceForOwner(newMssv, {
        plannedByDot: local?.iuh_lhp_planned_by_dot || existingSnap?.plannedByDot || {},
        dataByDot: local?.iuh_lhp_data_by_dot || existingSnap?.dataByDot || {},
        ctkData:
          local?.iuh_ctk_owner_mssv === newMssv
            ? local?.iuh_ctk_data || existingSnap?.ctkData || null
            : existingSnap?.ctkData || null,
        customRatesByDot:
          local?.iuh_lhp_custom_rates_by_dot || existingSnap?.customRatesByDot || {},
        ltThOverrides:
          local?.iuh_lhp_lt_th_overrides || existingSnap?.ltThOverrides || {},
      });
    }

    _activeDkhpProfile = nextProfile;
    updateActiveAccountBadgeUI(nextProfile);
    const patch = { iuh_dkhp_active_profile: nextProfile };
    if (mergedIdSv) patch.iuh_dkhp_idsv = mergedIdSv;
    await new Promise((r) => chrome.storage.local.set(patch, r));
    return nextProfile;
  };

  const p = _dashProfileReconcileTail.then(run, run);
  _dashProfileReconcileTail = p.catch(() => {});
  return p;
}

async function queryActiveProfileFromOpenDkhpTab(ensureIdSv = false) {
  try {
    const tabs = await findDkhpTabsOrdered();
    for (const tab of tabs) {
      if (!tab.id) continue;
      const resp = await new Promise((resolve) => {
        try {
          chrome.tabs.sendMessage(
            tab.id,
            { action: "getActiveDkhpProfile", ensureIdSv },
            (r) => {
              if (chrome.runtime.lastError || !r) resolve(null);
              else resolve(r);
            }
          );
        } catch (_) {
          resolve(null);
        }
      });
      if (resp && resp.ok && resp.profile?.mssv) {
        return await reconcileDashboardWorkspaceWithMssv(resp.profile);
      }
    }
  } catch (_) {}

  const stored = await new Promise((r) =>
    chrome.storage.local.get(["iuh_dkhp_active_profile", "iuh_lhp_owner_mssv"], r)
  );
  if (stored?.iuh_dkhp_active_profile?.mssv) {
    return await reconcileDashboardWorkspaceWithMssv(stored.iuh_dkhp_active_profile);
  }
  return _activeDkhpProfile;
}

/**
 * Hậu kiểm nghiệp vụ các môn trong Clipboard với Chương trình khung thực tế của TKSV hiện tại:
 * - Loại bỏ môn không tồn tại trong CTK của TKSV đang đăng nhập (khác ngành/khóa).
 * - Loại bỏ môn clip học mới từ CTK (source === "ctk") nhưng TKSV hiện tại đã học Đạt (IsDat === true).
 */
function sanitizePlannedCoursesAgainstCtk(ctkData, ownerMssv = "") {
  if (!ctkData) return false;
  if (Object.keys(_ctkCourseMap).length === 0) {
    buildCtkIndex(ctkData);
  }
  if (Object.keys(_ctkCourseMap).length === 0) return false;

  let removedCount = 0;
  Object.keys(_lhpPlannedByDot || {}).forEach((dotKey) => {
    const list = _lhpPlannedByDot[dotKey];
    if (!Array.isArray(list) || list.length === 0) return;

    const filtered = list.filter((item) => {
      const mh = String(item.maMonHoc || "").trim();
      const hpCode = String(item.maHocPhan || "").trim();
      const lhpPrefix =
        item.maLHP && String(item.maLHP).trim().length >= 10
          ? String(item.maLHP).trim().substring(0, 10)
          : "";
      const hp =
        _ctkCourseMap[mh] ||
        _ctkCourseMap[hpCode] ||
        (lhpPrefix ? _ctkCourseMap[lhpPrefix] : null);

      if (!hp) {
        removedCount++;
        return false;
      }
      if (hp.IsDat && item.source === "ctk" && (!item.schedules || item.schedules.length === 0)) {
        removedCount++;
        return false;
      }
      return true;
    });

    _lhpPlannedByDot[dotKey] = filtered;
  });

  if (removedCount > 0) {
    console.info(
      `[DKHP Isolation] Đã lọc bỏ ${removedCount} môn không hợp lệ nghiệp vụ khỏi Clipboard của MSSV ${ownerMssv || _activeOwnerMssv || "hiện tại"}.`
    );
    saveLhpPlannerState();
    return true;
  }
  return false;
}

function saveLhpPlannerState() {
  const intendedOwner = _activeOwnerMssv;
  chrome.storage.local.get(
    ["iuh_lhp_owner_mssv", "iuh_lhp_profiles_by_mssv"],
    (stored) => {
      const liveOwner = String(stored?.iuh_lhp_owner_mssv || "").trim();
      // Write-Guard: Chặn tab cũ ghi đè nhầm nếu một tab khác vừa đăng nhập sang TKSV khác
      if (liveOwner && intendedOwner && liveOwner !== intendedOwner) {
        console.warn(
          `[DKHP Isolation] Hủy ghi từ RAM của MSSV ${intendedOwner} vì phiên hiện hành đã chuyển sang ${liveOwner}.`
        );
        const snap = stored?.iuh_lhp_profiles_by_mssv?.[liveOwner] || null;
        resetInMemoryWorkspaceForOwner(liveOwner, snap);
        refreshLhpPlannerView(getActiveLhpDot());
        return;
      }

      const ownerKey = intendedOwner || liveOwner;
      const payload = {
        iuh_lhp_planned_by_dot: _lhpPlannedByDot,
        iuh_lhp_custom_rates_by_dot: _lhpCustomRatesByDot,
        iuh_lhp_lt_th_overrides: _lhpLtThSplitOverrides,
        iuh_lhp_open_courses_by_dot: _lhpOpenCoursesByDot,
        iuh_lhp_open_classes_by_course: _lhpOpenClassesByCourse,
        iuh_lhp_class_detail_cache: _lhpClassDetailCache,
      };

      if (ownerKey && /^\d{7,10}$/.test(ownerKey)) {
        const profiles = { ...(stored?.iuh_lhp_profiles_by_mssv || {}) };
        profiles[ownerKey] = {
          ...(profiles[ownerKey] || {}),
          mssv: ownerKey,
          hoTen: _activeDkhpProfile?.hoTen || profiles[ownerKey]?.hoTen || "",
          idSv: _activeDkhpProfile?.idSv || profiles[ownerKey]?.idSv || "",
          plannedByDot: _lhpPlannedByDot,
          dataByDot: _lhpDataByDotCache,
          ctkData:
            _ctkOwnerMssv === ownerKey
              ? _ctkCache || profiles[ownerKey]?.ctkData || null
              : profiles[ownerKey]?.ctkData || null,
          customRatesByDot: _lhpCustomRatesByDot,
          ltThOverrides: _lhpLtThSplitOverrides,
          updatedAt: Date.now(),
        };
        payload.iuh_lhp_profiles_by_mssv = profiles;
        payload.iuh_lhp_owner_mssv = ownerKey;
      }

      chrome.storage.local.set(payload);
    }
  );
}

function isCoursePlannedInActiveDot(code) {
  if (!code) return false;
  const dot = getActiveLhpDot();
  const list = _lhpPlannedByDot[dot] || [];
  const norm = String(code).trim();
  return list.some(
    (item) =>
      String(item.maMonHoc || "").trim() === norm ||
      String(item.maHocPhan || "").trim() === norm
  );
}

function toggleCourseInActivePlanFromCtk(code) {
  if (!code) return;
  const dot = getActiveLhpDot();
  if (!_lhpPlannedByDot[dot]) _lhpPlannedByDot[dot] = [];
  const list = _lhpPlannedByDot[dot];
  const norm = String(code).trim();

  const existingIdx = list.findIndex(
    (item) =>
      String(item.maMonHoc || "").trim() === norm ||
      String(item.maHocPhan || "").trim() === norm
  );

  if (existingIdx >= 0) {
    list.splice(existingIdx, 1);
  } else {
    const hp = _ctkCourseMap[norm];
    if (!hp) return;
    const soTC = parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0;
    const split = getCourseLtThCredits(hp, soTC);
    list.push({
      id: `plan_${norm}_${Date.now()}`,
      maMonHoc: String(hp.MaMonHoc || norm).trim(),
      maHocPhan: String(hp.MaHocPhan || norm).trim(),
      maLHP: String(hp.MaHocPhan || hp.MaMonHoc || norm).trim(),
      tenMonHoc: hp.TenMonHoc || "(Không tên)",
      lopDuKien: "Chưa chọn lớp (Dự kiến)",
      soTC,
      tcLT: split.tcLT,
      tcTH: split.tcTH,
      nhomTH: null,
      schedules: [],
      source: "ctk",
    });
  }

  saveLhpPlannerState();
  if (_ctkCache) {
    renderChuongTrinhKhung(_ctkCache);
  }
  refreshLhpPlannerView(dot);
}

// =============================================================================
// TÁCH TÍN CHỈ LT / TH & SUY LUẬN ĐƠN GIÁ HỌC PHÍ (+10%/NĂM)
// =============================================================================

/**
 * Tách số tín chỉ Lý thuyết (tcLT) và Thực hành (tcTH) của 1 môn học.
 * Ưu tiên:
 * 1. Override do người dùng chỉnh tay (_lhpLtThSplitOverrides)
 * 2. Dữ liệu SoTinChiLT / SoTinChiTH hoặc SoTietLT / 15 và SoTietTH / 30 từ Chương trình khung
 * 3. Suy luận từ lịch học (có tiết TH hay không) hoặc MaNhomThucHanh
 */
function getCourseLtThCredits(courseOrCode, fallbackTotalTC = 0, schedulesOrRow = null) {
  let hp = null;
  let codeKey = "";

  if (courseOrCode && typeof courseOrCode === "object") {
    codeKey = String(
      courseOrCode.MaMonHoc ||
        courseOrCode.maMonHoc ||
        courseOrCode.MaHocPhan ||
        courseOrCode.maHocPhan ||
        courseOrCode.MaLopHocPhan ||
        ""
    ).trim();
    hp =
      _ctkCourseMap[String(courseOrCode.MaMonHoc || "").trim()] ||
      _ctkCourseMap[String(courseOrCode.MaHocPhan || "").trim()] ||
      courseOrCode;
  } else if (courseOrCode) {
    codeKey = String(courseOrCode).trim();
    hp = _ctkCourseMap[codeKey] || null;
  }

  // Nếu chưa tìm thấy trong _ctkCourseMap bằng mã (do row chỉ có MaLopHocPhan 12 số hoặc TenMonHoc)
  if (!hp && courseOrCode && typeof courseOrCode === "object") {
    const rawLhp = String(courseOrCode.MaLopHocPhan || courseOrCode.MaLHP || "").trim();
    // Mã HP của IUH thường là 10 chữ số đầu của Mã LHP 12 chữ số
    if (rawLhp.length >= 10) {
      const prefix10 = rawLhp.substring(0, 10);
      if (_ctkCourseMap[prefix10]) {
        hp = _ctkCourseMap[prefix10];
        codeKey = String(hp.MaMonHoc || hp.MaHocPhan || prefix10).trim();
      }
    }
    if (!hp && courseOrCode.TenMonHoc) {
      const targetName = removeVietnameseTones(courseOrCode.TenMonHoc).trim();
      const matched = Object.values(_ctkCourseMap).find(
        (c) => removeVietnameseTones(c.TenMonHoc || "").trim() === targetName
      );
      if (matched) {
        hp = matched;
        codeKey = String(matched.MaMonHoc || matched.MaHocPhan || "").trim();
      }
    }
  }

  const totalTC =
    parseInt(
      fallbackTotalTC ||
        hp?.DVHT ||
        hp?.SoTinChi ||
        courseOrCode?.SoTinChi ||
        courseOrCode?.soTC ||
        0,
      10
    ) || 0;

  if (totalTC <= 0) {
    return { tcLT: 0, tcTH: 0, totalTC: 0 };
  }

  // 1. Kiểm tra override thủ công của người dùng
  if (codeKey && _lhpLtThSplitOverrides[codeKey]) {
    const ov = _lhpLtThSplitOverrides[codeKey];
    if (ov.tcLT + ov.tcTH === totalTC) {
      return { tcLT: ov.tcLT, tcTH: ov.tcTH, totalTC };
    }
  }

  // 2. Kiểm tra trường SoTinChiLT / SoTinChiTH hoặc SoTietLyThuyet / SoTietThucHanh trong CTK
  if (hp) {
    if (hp.SoTinChiTH != null || hp.SoTinChiLT != null) {
      const tcTH = Math.min(totalTC, Math.max(0, Number(hp.SoTinChiTH) || 0));
      const tcLT = Math.max(0, totalTC - tcTH);
      return { tcLT, tcTH, totalTC };
    }
    if (
      hp.SoTietThucHanh != null ||
      hp.SoTietTH != null ||
      hp.TietTH != null ||
      hp.SoTietLyThuyet != null ||
      hp.SoTietLT != null ||
      hp.TietLT != null
    ) {
      const tietTH = Number(hp.SoTietThucHanh ?? hp.SoTietTH ?? hp.TietTH ?? 0);
      const tietLT = Number(hp.SoTietLyThuyet ?? hp.SoTietLT ?? hp.TietLT ?? 0);
      if (tietTH > 0 || tietLT > 0) {
        let tcTH = Math.round(tietTH / 30);
        if (tietTH > 0 && tcTH === 0) tcTH = 1;
        tcTH = Math.min(totalTC, Math.max(0, tcTH));
        const tcLT = Math.max(0, totalTC - tcTH);
        return { tcLT, tcTH, totalTC };
      }
    }
    const rawSoTC = typeof hp.SoTinChi === "string" ? hp.SoTinChi : "";
    const parenMatch = rawSoTC.match(/^\d+\s*\(\s*(\d+)\s*,\s*(\d+)/);
    if (parenMatch) {
      const pLT = parseInt(parenMatch[1], 10) || 0;
      const pTH = parseInt(parenMatch[2], 10) || 0;
      if (pLT + pTH === totalTC) {
        return { tcLT: pLT, tcTH: pTH, totalTC };
      }
      if (pTH > 0 && pLT + Math.round(pTH / 2) === totalTC) {
        const tcTH = Math.round(pTH / 2);
        return { tcLT: Math.max(0, totalTC - tcTH), tcTH, totalTC };
      }
    }
  }

  // 3. Suy luận từ tên môn / Nhóm TH / Lịch học
  const tenNorm = removeVietnameseTones(
    hp?.TenMonHoc || courseOrCode?.TenMonHoc || courseOrCode?.tenMonHoc || ""
  );
  if (
    tenNorm.includes("giao duc the chat") ||
    tenNorm.includes("thi nghiem") ||
    tenNorm.includes("thuc hanh") ||
    tenNorm.includes("do an") ||
    tenNorm.includes("khoa luan") ||
    tenNorm.includes("thuc tap")
  ) {
    return { tcLT: 0, tcTH: totalTC, totalTC };
  }

  const rowObj =
    schedulesOrRow && !Array.isArray(schedulesOrRow)
      ? schedulesOrRow
      : courseOrCode && typeof courseOrCode === "object"
      ? courseOrCode
      : null;

  const hasNhomTH =
    rowObj &&
    ((rowObj.MaNhomThucHanh != null && Number(rowObj.MaNhomThucHanh) > 0) ||
      (rowObj.nhomTH != null && Number(rowObj.nhomTH) > 0));

  const schedArray = Array.isArray(schedulesOrRow)
    ? schedulesOrRow
    : Array.isArray(rowObj?.schedules)
    ? rowObj.schedules
    : [];

  const hasThSchedule = schedArray.some((s) => s.isLT === false);
  const hasLtSchedule = schedArray.some((s) => s.isLT !== false);

  if (hasThSchedule && !hasLtSchedule) {
    return { tcLT: 0, tcTH: totalTC, totalTC };
  }

  if (hasNhomTH || hasThSchedule) {
    const tcTH = totalTC > 1 ? 1 : totalTC;
    const tcLT = Math.max(0, totalTC - tcTH);
    return { tcLT, tcTH, totalTC };
  }

  return { tcLT: totalTC, tcTH: 0, totalTC };
}

/**
 * Suy luận đơn giá 1 TC Lý thuyết (rateLT) và 1 TC Thực hành (rateTH) từ 1 tập các môn đã ĐK (có cột HocPhi).
 * Quy tắc:
 * - Tìm môn thuần LT (tcTH === 0, tcLT > 0) => rateLT = HocPhi / tcLT
 * - Sau đó tìm môn có TH (tcTH > 0) => rateTH = (HocPhi - tcLT * rateLT) / tcTH
 */
function solveDotTuitionRates(bundledDotData) {
  if (!bundledDotData) return null;
  const rows = Array.isArray(bundledDotData)
    ? bundledDotData
    : bundledDotData.rows || [];
  const allSchedules = Array.isArray(bundledDotData.schedules)
    ? bundledDotData.schedules
    : [];

  if (rows.length === 0) return null;

  const analyzed = rows
    .map((row) => {
      const hocPhi = Number(row.HocPhi || 0);
      const soTC = parseInt(row.SoTinChi || row.SoTC || row.DVHT || 0, 10) || 0;
      const rowScheds = allSchedules.filter(
        (s) => s.tenMon === (row.TenMonHoc || "")
      );
      const split = getCourseLtThCredits(row, soTC, rowScheds.length ? rowScheds : row);
      return {
        tenMon: row.TenMonHoc || "",
        hocPhi,
        soTC,
        tcLT: split.tcLT,
        tcTH: split.tcTH,
      };
    })
    .filter((item) => item.hocPhi > 0 && item.soTC > 0);

  if (analyzed.length === 0) return null;

  let rateLT = null;
  let pureLtCourseName = "";

  // Bước 1: Chọn môn thuần LT (tcTH === 0, tcLT > 0)
  const pureLt = analyzed.find((c) => c.tcTH === 0 && c.tcLT > 0);
  if (pureLt) {
    rateLT = Math.round(pureLt.hocPhi / pureLt.tcLT);
    pureLtCourseName = pureLt.tenMon;
  }

  // Bước 2: Từ tiền của LT => suy ra tiền của TH trên môn có TH (tcTH > 0)
  let rateTH = null;
  let thCourseName = "";

  if (rateLT !== null) {
    const withTh = analyzed.find(
      (c) => c.tcTH > 0 && c.hocPhi - c.tcLT * rateLT > 0
    );
    if (withTh) {
      const candidateTH = Math.round(
        (withTh.hocPhi - withTh.tcLT * rateLT) / withTh.tcTH
      );
      // Nếu candidateTH hợp lý (> 0)
      if (candidateTH > 0) {
        rateTH = candidateTH;
        thCourseName = withTh.tenMon;
      }
    }
  } else {
    // Nếu trong kỳ chỉ toàn môn thuần TH
    const pureTh = analyzed.find((c) => c.tcLT === 0 && c.tcTH > 0);
    if (pureTh) {
      rateTH = Math.round(pureTh.hocPhi / pureTh.tcTH);
      thCourseName = pureTh.tenMon;
    }
  }

  return {
    rateLT,
    rateTH,
    pureLtCourseName,
    thCourseName,
  };
}

/**
 * Suy luận đơn giá LT / TH cho học kỳ targetIdDot:
 * 1. Nếu người dùng đã chỉnh tay cho đợt này => dùng giá chỉnh tay.
 * 2. Thử suy luận trực tiếp từ các môn đã ĐK của chính đợt targetIdDot.
 * 3. Nếu chưa đủ (ví dụ kỳ mới chưa ĐK hoặc thiếu môn TH), lấy từ học kỳ trước trong CÙNG NĂM HỌC (x1.0).
 * 4. Nếu vẫn chưa có, lấy từ năm học trước gần nhất và nhân lũy tiến +10%/năm ((1.1)^yearDiff).
 */
function inferTuitionRatesForDot(targetIdDot) {
  const dotStr = String(targetIdDot);

  // Kiểm tra override thủ công
  if (
    _lhpCustomRatesByDot[dotStr] &&
    _lhpCustomRatesByDot[dotStr].rateLT > 0 &&
    _lhpCustomRatesByDot[dotStr].rateTH > 0
  ) {
    return {
      rateLT: _lhpCustomRatesByDot[dotStr].rateLT,
      rateTH: _lhpCustomRatesByDot[dotStr].rateTH,
      isCustom: true,
      sourceNote: "Đơn giá tùy chỉnh thủ công",
    };
  }

  const targetYear = getAcademicYearStartFromDot(dotStr);
  const allCachedDots = Object.keys(_lhpDataByDotCache)
    .map((d) => ({
      dot: String(d),
      year: getAcademicYearStartFromDot(d),
      solved: solveDotTuitionRates(_lhpDataByDotCache[d]),
    }))
    .filter((entry) => entry.solved && (entry.solved.rateLT || entry.solved.rateTH));

  // Sắp xếp ưu tiên:
  // 1. Chính đợt đang chọn
  // 2. Cùng năm học (year === targetYear), đợt gần nhất
  // 3. Khác năm học, khoảng cách năm nhỏ nhất (ưu tiên năm trước suy lên)
  allCachedDots.sort((a, b) => {
    if (a.dot === dotStr) return -1;
    if (b.dot === dotStr) return 1;
    const diffYearA = Math.abs(targetYear - a.year);
    const diffYearB = Math.abs(targetYear - b.year);
    if (diffYearA !== diffYearB) return diffYearA - diffYearB;
    return Number(b.dot) - Number(a.dot);
  });

  let baseLT = null;
  let baseLTYear = targetYear;
  let baseLTDot = null;
  let baseLTCourse = "";

  let baseTH = null;
  let baseTHYear = targetYear;
  let baseTHDot = null;
  let baseTHCourse = "";

  for (const item of allCachedDots) {
    if (baseLT === null && item.solved.rateLT > 0) {
      baseLT = item.solved.rateLT;
      baseLTYear = item.year;
      baseLTDot = item.dot;
      baseLTCourse = item.solved.pureLtCourseName;
    }
    if (baseTH === null && item.solved.rateTH > 0) {
      baseTH = item.solved.rateTH;
      baseTHYear = item.year;
      baseTHDot = item.dot;
      baseTHCourse = item.solved.thCourseName;
    }
    if (baseLT !== null && baseTH !== null) break;
  }

  // Mặc định chuẩn IUH nếu chưa từng tải bất kỳ học kỳ nào có học phí
  if (baseLT === null && baseTH === null) {
    const defaultLT = 900000;
    const defaultTH = 1230000;
    return {
      rateLT: defaultLT,
      rateTH: defaultTH,
      isCustom: false,
      sourceNote: "Mặc định ước tính (Hãy tải 1 kỳ đã học để tự động suy luận chính xác)",
    };
  }

  const scaleByYearDiff = (val, fromYear) => {
    const yearDiff = targetYear - fromYear;
    if (yearDiff === 0) return val;
    const scaled = val * Math.pow(1.1, yearDiff);
    return Math.round(scaled / 1000) * 1000;
  };

  let finalLT = baseLT !== null ? scaleByYearDiff(baseLT, baseLTYear) : null;
  let finalTH = baseTH !== null ? scaleByYearDiff(baseTH, baseTHYear) : null;

  // Nếu có LT nhưng chưa tìm được môn TH nào để tách (hoặc TH <= LT), dùng hệ số TH/LT (~1.37x chuẩn IUH, TH luôn đắt hơn LT)
  if (finalLT !== null && (finalTH === null || finalTH <= finalLT)) {
    finalTH = Math.round((finalLT * 1.37) / 1000) * 1000;
  } else if (finalTH !== null && finalLT === null) {
    finalLT = Math.round((finalTH / 1.37) / 1000) * 1000;
  }

  const yearDiffLT = targetYear - baseLTYear;
  const dotLabel = baseLTDot ? getDotTextById(baseLTDot) : "";
  let noteParts = [];

  if (baseLTDot === dotStr) {
    noteParts.push(`Suy luận trực tiếp từ ${dotLabel} (Môn LT: ${baseLTCourse || "Auto"}${baseTHCourse ? `, Môn TH: ${baseTHCourse}` : ""})`);
  } else if (yearDiffLT === 0) {
    noteParts.push(`Cơ sở từ ${dotLabel} (Cùng năm học, giữ nguyên đơn giá)`);
  } else if (yearDiffLT > 0) {
    const pct = Math.round((Math.pow(1.1, yearDiffLT) - 1) * 100);
    noteParts.push(`Cơ sở từ ${dotLabel} (+${pct}% theo quy tắc +10%/năm học)`);
  } else {
    const pct = Math.round((1 - Math.pow(1.1, yearDiffLT)) * 100);
    noteParts.push(`Quy đổi lùi từ ${dotLabel} (-${pct}% theo quy tắc 10%/năm học)`);
  }

  return {
    rateLT: finalLT,
    rateTH: finalTH,
    isCustom: false,
    sourceNote: noteParts.join(" • "),
  };
}

// =============================================================================
// KIỂM TRA ĐIỀU KIỆN TIÊN QUYẾT (b) / HỌC TRƯỚC (a) / SONG HÀNH (c)
// =============================================================================

function evaluateCoursePrerequisites(hp, activeIdDot) {
  if (!hp) return { ok: true, warnings: [], missingSongHanhCodes: [] };

  const warnings = [];
  const missingSongHanhCodes = [];
  const plannedList = _lhpPlannedByDot[activeIdDot] || [];
  const regData = _lhpDataByDotCache[activeIdDot];
  const regRows = Array.isArray(regData?.rows) ? regData.rows : [];

  const isCodeInCurrentSemester = (code) => {
    const norm = String(code).trim();
    const inPlanned = plannedList.some(
      (p) =>
        String(p.maMonHoc || "").trim() === norm ||
        String(p.maHocPhan || "").trim() === norm
    );
    if (inPlanned) return true;
    return regRows.some((r) => {
      const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
      return lhp.startsWith(norm);
    });
  };

  // 1. Tiên quyết (b): Phải Đạt (IsDat === true)
  extractCourseCodes(hp.HocPhanTienQuyet).forEach((code) => {
    const ref = _ctkCourseMap[code];
    if (ref && !ref.IsDat) {
      warnings.push({
        type: "b",
        code,
        tenMon: ref.TenMonHoc || code,
        label: `Chưa đạt Tiên quyết (b): ${ref.TenMonHoc || code}`,
      });
    }
  });

  // 2. Học trước (a): Phải Đạt hoặc Đã từng học (IDDangKyHocPhan > 0)
  extractCourseCodes(hp.HocPhanTruoc).forEach((code) => {
    const ref = _ctkCourseMap[code];
    if (ref && !ref.IsDat && !(ref.IDDangKyHocPhan > 0)) {
      warnings.push({
        type: "a",
        code,
        tenMon: ref.TenMonHoc || code,
        label: `Chưa học môn Trước (a): ${ref.TenMonHoc || code}`,
      });
    }
  });

  // 3. Song hành (c): Phải Đạt, Đang học, hoặc được ghim cùng kỳ này
  extractCourseCodes(hp.HocPhanSongHanh).forEach((code) => {
    const ref = _ctkCourseMap[code];
    if (ref && !ref.IsDat && !(ref.IDDangKyHocPhan > 0) && !isCodeInCurrentSemester(code)) {
      missingSongHanhCodes.push(code);
      warnings.push({
        type: "c",
        code,
        tenMon: ref.TenMonHoc || code,
        label: `Cần học Song hành (c): ${ref.TenMonHoc || code}`,
      });
    }
  });

  return {
    ok: warnings.length === 0,
    warnings,
    missingSongHanhCodes,
  };
}

// =============================================================================
// KIỂM TRA TRÙNG LỊCH & PHÂN LOẠI GHIM ƯỚM ĐỔI LỚP (SWAP PREVIEW)
// =============================================================================

function getSubjectIdentityKeys(obj) {
  if (!obj) return { codes: [], nameNorm: "" };
  const codes = new Set();
  const rawLhp = String(obj.maLHP || obj.MaLopHocPhan || obj.MaLHP || "").trim();
  const rawHp = String(obj.maHocPhan || obj.MaHocPhan || "").trim();
  const rawMh = String(obj.maMonHoc || obj.MaMonHoc || "").trim();
  const rawTen = String(obj.tenMon || obj.tenMonHoc || obj.TenMonHoc || "").trim();

  [rawHp, rawMh].forEach((c) => {
    if (!c) return;
    codes.add(c);
    if (c.length >= 10 && /^\d+$/.test(c)) {
      codes.add(c.substring(0, 10));
      codes.add(c.substring(4, 10));
    }
  });

  if (rawLhp) {
    if (rawLhp.length >= 10 && /^\d+$/.test(rawLhp.substring(0, 10))) {
      codes.add(rawLhp.substring(0, 10));
      codes.add(rawLhp.substring(4, 10));
    } else if (rawLhp.length === 6 && /^\d{6}$/.test(rawLhp)) {
      codes.add(rawLhp);
      codes.add(`4203${rawLhp}`);
    }
  }

  const nameNorm = rawTen ? removeVietnameseTones(rawTen).toLowerCase().trim() : "";
  return { codes: Array.from(codes), nameNorm };
}

function isSameSubjectIdentity(a, b) {
  if (!a || !b) return false;
  const idA = getSubjectIdentityKeys(a);
  const idB = getSubjectIdentityKeys(b);
  if (idA.codes.length > 0 && idB.codes.length > 0) {
    const setB = new Set(idB.codes);
    if (idA.codes.some((k) => setB.has(k))) return true;
  }
  if (idA.nameNorm && idB.nameNorm && idA.nameNorm === idB.nameNorm) {
    return true;
  }
  return false;
}

function findRegisteredRowForCourse(courseOrItem, regRows) {
  if (!courseOrItem || !Array.isArray(regRows) || regRows.length === 0) return null;
  return regRows.find((r) => isSameSubjectIdentity(courseOrItem, r)) || null;
}

/**
 * Phân loại 1 môn trong Clipboard so với danh sách Đã ĐK chính thức:
 * - "planned": Môn chưa đăng ký chính thức (vẽ khối Dự kiến mới, cộng TC & học phí).
 * - "exact_registered": Môn đã ĐK chính thức và cùng Mã LHP + Tổ TH (hoặc chưa xếp ca) -> Không vẽ lặp trên TKB.
 * - "swap_preview": Môn đã ĐK chính thức nhưng ghim thử Mã LHP khác hoặc Tổ TH khác -> Vẽ khối ⇄ Ướm đổi, không cộng trùng TC.
 */
function classifyPlannedAgainstRegistered(item, regRows) {
  const regRow = findRegisteredRowForCourse(item, regRows);
  if (!regRow) {
    return {
      mode: "planned",
      regRow: null,
      regMaLHP: "",
      regNhomTH: 0,
      sameClassDiffGroup: false,
    };
  }

  const regMaLHP = String(regRow.MaLopHocPhan || regRow.MaLHP || "").trim();
  const regNhomTH = Number(regRow.MaNhomThucHanh || 0) || 0;
  const itemMaLHP = String(item?.maLHP || "").trim();
  const itemNhomTH = Number(item?.nhomTH || 0) || 0;
  const hasSchedules = Array.isArray(item?.schedules) && item.schedules.length > 0;
  const isSpecificClassOrCustom =
    item?.source === "custom" ||
    (itemMaLHP.length >= 11 &&
      itemMaLHP !== String(item?.maHocPhan || "").trim() &&
      itemMaLHP !== String(item?.maMonHoc || "").trim());

  if (
    hasSchedules &&
    isSpecificClassOrCustom &&
    (itemMaLHP !== regMaLHP || itemNhomTH !== regNhomTH)
  ) {
    return {
      mode: "swap_preview",
      regRow,
      regMaLHP,
      regNhomTH,
      sameClassDiffGroup: itemMaLHP === regMaLHP && itemNhomTH !== regNhomTH,
    };
  }

  return {
    mode: "exact_registered",
    regRow,
    regMaLHP,
    regNhomTH,
    sameClassDiffGroup: false,
  };
}

function checkScheduleConflicts(candidateBlocks, existingBlocks, ignoreCourseCode = null) {
  const conflicts = [];
  for (const cand of candidateBlocks) {
    for (const ex of existingBlocks) {
      if (isSameSubjectIdentity(cand, ex)) {
        continue;
      }
      if (
        ignoreCourseCode &&
        (String(ex.maMonHoc || "") === String(ignoreCourseCode) ||
          String(ex.maHocPhan || "") === String(ignoreCourseCode) ||
          String(ex.maLHP || "") === String(ignoreCourseCode))
      ) {
        continue;
      }
      if (Number(cand.col) === Number(ex.col)) {
        const timeOverlap = !(Number(cand.end) < Number(ex.start) || Number(cand.start) > Number(ex.end));
        if (timeOverlap) {
          // Kiểm tra xem 2 môn có trùng khoảng tuần/ngày học hay không (tránh báo trùng lịch giả giữa các môn học cuốn chiếu khác tuần)
          let dateOverlap = true;
          if (cand.startDate && cand.endDate && ex.startDate && ex.endDate) {
            dateOverlap = !(cand.endDate < ex.startDate || cand.startDate > ex.endDate);
          }
          if (dateOverlap) {
            conflicts.push({
              col: cand.col,
              start: Math.max(cand.start, ex.start),
              end: Math.min(cand.end, ex.end),
              withCourse: ex.tenMon,
              detail: `Thứ ${cand.col === 8 ? "CN" : cand.col} (T${cand.start}-${cand.end}) trùng với ${ex.tenMon}`,
            });
          }
        }
      }
    }
  }
  return conflicts;
}

// =============================================================================
// LHP — FETCH DATA CHO ĐỢT ĐĂNG KÝ
// =============================================================================

/**
 * Lọc sạch các tiết lịch học không đúng với nhóm thực hành đã đăng ký (hoặc bị sót/trùng từ trước).
 */
function sanitizeSchedulesAgainstRows(schedules, rows) {
  if (!Array.isArray(schedules) || !Array.isArray(rows)) return schedules || [];
  const rowMap = new Map();
  rows.forEach((r) => {
    const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
    const ten = removeVietnameseTones(String(r.TenMonHoc || "").trim().toLowerCase());
    const nhomTH = r.MaNhomThucHanh != null ? Number(r.MaNhomThucHanh) : 0;
    if (lhp) rowMap.set(lhp, { nhomTH, ten });
    if (ten) rowMap.set(ten, { nhomTH, ten });
  });

  return schedules.filter((s) => {
    const lhp = String(s.maLHP || "").trim();
    const ten = removeVietnameseTones(String(s.tenMon || "").trim().toLowerCase());
    const info = rowMap.get(lhp) || rowMap.get(ten);
    if (!info) return true;
    // Nếu là tiết thực hành mà sinh viên đã có Tổ TH cụ thể (> 0), chỉ giữ đúng tổ đó
    if (!s.isLT && info.nhomTH > 0 && s.nhomTH != null && Number(s.nhomTH) > 0) {
      return Number(s.nhomTH) === info.nhomTH;
    }
    return true;
  });
}

/**
 * Tải toàn bộ dữ liệu LHP đã đăng ký + Chi tiết lịch học cho 1 đợt đăng ký (idDot).
 * ĐỒNG BỘ 100% QUA TAB DKHP ĐANG MỞ (Content Script Proxy).
 * Tuyệt đối không gửi request fetch ngầm từ Dashboard tránh bị Chrome strip cookie và server reset session.
 */
async function fetchFullLhpDataForDot(idDot, onProgress, forceRefresh = false) {
  // 1. Đồng bộ an toàn 100% qua Content Script của tab DKHP đang mở
  try {
    const tabs = await findDkhpTabsOrdered();
    for (const tab of tabs) {
      if (!tab.id) continue;
      if (typeof onProgress === "function") {
        onProgress(1, 1, "Đang đồng bộ trực tiếp từ tab DKHP...");
      }
      const resp = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { action: "syncFullLhp", idDot, forceRefresh }, (r) => {
          if (chrome.runtime.lastError || !r) resolve(null);
          else resolve(r);
        });
      });
      if (resp && resp.ok && resp.data && Array.isArray(resp.data.rows)) {
        if (resp.data.rows.length > 0 || resp.data.emptyConfirmed) {
          console.log(`[DKHP] Đồng bộ LHP thành công từ tab DKHP (ID ${tab.id}): ${resp.data.rows.length} môn, ${resp.data.schedules.length} lịch.`);
          return resp.data;
        }
      }
    }
  } catch (err) {
    console.warn("[DKHP] Lỗi giao tiếp với tab DKHP:", err);
  }

  // 2. Không có tab DKHP nào phản hồi: LẤY TỪ STORAGE AN TOÀN (Tuyệt đối KHÔNG gửi fetch ngầm cross-site gây mất session)
  console.log("[DKHP] Không tìm thấy tab DKHP mở sẵn. Tải dữ liệu từ bộ nhớ đệm an toàn...");
  const stored = await new Promise((resolve) =>
    chrome.storage.local.get(["iuh_lhp_data_by_dot", "iuh_lhp_data"], resolve)
  );
  if (stored.iuh_lhp_data_by_dot?.[idDot]?.rows?.length > 0) {
    return stored.iuh_lhp_data_by_dot[idDot];
  }
  if (stored.iuh_lhp_data?.length > 0) {
    return {
      rows: stored.iuh_lhp_data,
      schedules: [],
      fetchedAt: Date.now(),
    };
  }

  return null;
}

function parseRawScheduleList(schedules, tenMon, color, selectedNhomTH = null, extraMeta = {}) {
  if (!Array.isArray(schedules)) return [];
  const result = [];
  const seenSlotKeys = new Set();

  schedules.forEach((sched) => {
    const lichHoc = sched.LichHoc || "";
    const phong = sched.Phong || "";
    const giangVien = sched.GiangVien || "";
    const rawGroup = sched.NhomThucHanh ?? sched.Nhom ?? sched.NhomTH ?? sched.MaNhom;
    let nhomTH = rawGroup != null && String(rawGroup).trim() !== "" && !isNaN(Number(rawGroup)) ? Number(rawGroup) : null;
    if (nhomTH === null && lichHoc) {
      const gMatch = lichHoc.match(/(?:Nhóm|Tổ)\s*(\d+)/i);
      if (gMatch) nhomTH = Number(gMatch[1]);
    }
    const isLT = sched.IsLyThuyet !== undefined
      ? Boolean(sched.IsLyThuyet)
      : (nhomTH === null || nhomTH === 0 || /LT/i.test(lichHoc) || !/\b(TH|Thực hành|Tổ|Nhóm)\b/i.test(lichHoc));

    // Nếu lớp có nhiều tổ thực hành và người dùng đã chọn 1 tổ TH cụ thể, chỉ lấy lịch LT + đúng tổ TH đó
    if (
      !isLT &&
      selectedNhomTH != null &&
      Number(selectedNhomTH) > 0 &&
      nhomTH != null &&
      nhomTH > 0 &&
      nhomTH !== Number(selectedNhomTH)
    ) {
      return;
    }

    if (!lichHoc) return;

    // Regex hỗ trợ cả Thứ 2-7, CN, Chủ nhật, dấu gạch nối unicode (en-dash, em-dash) và có/không chữ Thứ
    const match = lichHoc.match(/(?:Thứ\s*(\d+)|(CN|Chủ\s*nhật))\s*\(\s*(?:Tiết\s*|T)?(\d+)\s*[-–—]+>?\s*(?:Tiết\s*|T)?(\d+)\s*\)/i);
    if (match) {
      let col = 2;
      if (match[1]) {
        col = parseInt(match[1], 10);
      } else if (match[2]) {
        col = 8; // Chủ nhật gán col = 8
      }
      const start = parseInt(match[3], 10);
      const end = parseInt(match[4], 10);

      // Trích xuất khoảng ngày học UTC (tránh lệch timezone)
      let startDate = null;
      let endDate = null;
      const timeStr = String(sched.ThoiGian || sched.TuNgayDenNgay || "");
      const tuStr = String(sched.TuNgay || "");
      const denStr = String(sched.DenNgay || "");
      const dMatches = (timeStr + " " + tuStr + " " + denStr).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/g);
      if (dMatches && dMatches.length >= 2) {
        const p1 = dMatches[0].split("/");
        const p2 = dMatches[dMatches.length - 1].split("/");
        startDate = Date.UTC(parseInt(p1[2], 10), parseInt(p1[1], 10) - 1, parseInt(p1[0], 10));
        endDate = Date.UTC(parseInt(p2[2], 10), parseInt(p2[1], 10) - 1, parseInt(p2[0], 10));
      }

      // Gộp các dòng lịch trùng Thứ + Tiết của cùng 1 môn (do DKHP tách nhiều dải tuần)
      const dedupKey = `${col}_${start}_${end}_${isLT ? "LT" : "TH"}_${nhomTH || 0}`;
      if (seenSlotKeys.has(dedupKey)) return;
      seenSlotKeys.add(dedupKey);

      result.push({
        col,
        start,
        end,
        startDate,
        endDate,
        tenMon,
        phong,
        giangVien,
        color,
        isLT,
        nhomTH,
        ...extraMeta,
      });
    }
  });

  return result;
}

// =============================================================================
// LHP — RENDER VÙNG TÍNH HỌC PHÍ LT/TH + LỊCH TUẦN + BẢNG TỔNG HỢP
// =============================================================================

function refreshLhpPlannerView(targetIdDot = null) {
  const activeIdDot = targetIdDot ? String(targetIdDot) : getActiveLhpDot();
  const bundled = _lhpDataByDotCache[activeIdDot] || { rows: [], schedules: [] };
  if (Array.isArray(bundled.rows) && Array.isArray(bundled.schedules)) {
    bundled.schedules = sanitizeSchedulesAgainstRows(bundled.schedules, bundled.rows);
  }
  renderLopHocPhanDaDangKy(bundled, activeIdDot);
  renderLhpLeftCourseList(activeIdDot);
}

function renderLhpTuitionCard(activeIdDot, regRows, plannedList, ratesInfo) {
  const card = document.getElementById("lhp-tuition-card");
  if (!card) return;

  const { rateLT, rateTH, isCustom, sourceNote } = ratesInfo;

  let regTcLT = 0;
  let regTcTH = 0;
  let regFeeActual = 0;

  const regKeys = new Set();
  (regRows || []).forEach((row) => {
    const lhp = String(row.MaLopHocPhan || row.MaLHP || "").trim();
    const mh = String(row.MaMonHoc || "").trim();
    if (lhp) regKeys.add(lhp);
    if (mh) regKeys.add(mh);
    if (lhp.length >= 10) regKeys.add(lhp.substring(0, 10));
    if (lhp.length >= 10) regKeys.add(lhp.substring(4, 10));

    const soTC = parseInt(row.SoTinChi || row.SoTC || row.DVHT || 0, 10) || 0;
    const split = getCourseLtThCredits(row, soTC, row);
    regTcLT += split.tcLT;
    regTcTH += split.tcTH;
    const actualFee = Number(row.HocPhi || 0);
    if (actualFee > 0) {
      regFeeActual += actualFee;
    } else {
      regFeeActual += split.tcLT * rateLT + split.tcTH * rateTH;
    }
  });

  let planTcLT = 0;
  let planTcTH = 0;
  let planFeeEst = 0;
  let newPlannedCount = 0;
  let swapPreviewCount = 0;

  plannedList.forEach((item) => {
    const rel = classifyPlannedAgainstRegistered(item, regRows);
    if (rel.mode !== "planned") {
      if (rel.mode === "swap_preview") swapPreviewCount++;
      return; // Không nhân đôi tín chỉ & học phí cho môn đã ĐK chính thức (kể cả khi đang ướm đổi lớp)
    }
    newPlannedCount++;
    const split = getCourseLtThCredits(item, item.soTC || 0, item);
    planTcLT += split.tcLT;
    planTcTH += split.tcTH;
    planFeeEst += split.tcLT * rateLT + split.tcTH * rateTH;
  });

  const totalTC = regTcLT + regTcTH + planTcLT + planTcTH;
  const totalFee = regFeeActual + planFeeEst;

  card.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px;">
      <div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <h3 style="margin:0; font-size:15px; color:var(--text-main);">💰 Dự tính Học phí &amp; Tín chỉ (Lý thuyết / Thực hành)</h3>
        </div>
        <div style="font-size:11.5px; color:var(--text-muted); margin-top:4px;">
          📐 <b>Nguồn đơn giá:</b> ${escapeHtml(sourceNote)}
        </div>
      </div>

      <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; background:rgba(15,23,42,0.55); padding:6px 10px; border-radius:8px; border:1px solid var(--border-color);">
        <label style="font-size:11.5px; color:var(--text-muted); display:flex; align-items:center; gap:6px;">
          <span>📖 1 TC LT:</span>
          <input type="number" id="lhp-rate-lt-input" class="lhp-rate-input" step="10000" value="${rateLT}" title="Đơn giá 1 tín chỉ Lý thuyết (VNĐ)" />
          <span>đ</span>
        </label>
        <label style="font-size:11.5px; color:var(--text-muted); display:flex; align-items:center; gap:6px;">
          <span>🔬 1 TC TH:</span>
          <input type="number" id="lhp-rate-th-input" class="lhp-rate-input" step="10000" value="${rateTH}" title="Đơn giá 1 tín chỉ Thực hành (VNĐ)" />
          <span>đ</span>
        </label>
        ${
          isCustom
            ? `<button type="button" id="btn-reset-tuition-rate" class="lhp-mini-btn" title="Khôi phục đơn giá suy luận tự động">🔄 Auto</button>`
            : ""
        }
      </div>
    </div>

    <div class="lhp-tuition-grid">
      <div class="lhp-tuition-stat">
        <div style="font-size:11.5px; color:var(--text-muted);">Tổng Tín Chỉ (LT + TH)</div>
        <div style="font-size:18px; font-weight:800; color:var(--text-main); margin-top:3px;">
          ${totalTC} TC
        </div>
        <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
          📖 <b>${regTcLT + planTcLT}</b> TC LT &bull; 🔬 <b>${regTcTH + planTcTH}</b> TC TH
        </div>
      </div>

      <div class="lhp-tuition-stat">
        <div style="font-size:11.5px; color:var(--text-muted);">✅ Đã ĐK chính thức (${regRows.length} môn)</div>
        <div style="font-size:17px; font-weight:700; color:#60a5fa; margin-top:3px;">
          ${regFeeActual.toLocaleString("vi-VN")} đ
        </div>
        <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
          ${regTcLT + regTcTH} TC (${regTcLT} LT + ${regTcTH} TH)
        </div>
      </div>

      <div class="lhp-tuition-stat">
        <div style="font-size:11.5px; color:var(--text-muted);">📌 Dự kiến xếp thêm (${newPlannedCount} môn${swapPreviewCount > 0 ? ` · ⇄ ${swapPreviewCount} ướm đổi` : ""})</div>
        <div style="font-size:17px; font-weight:700; color:#34d399; margin-top:3px;">
          +${planFeeEst.toLocaleString("vi-VN")} đ
        </div>
        <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
          ${planTcLT + planTcTH} TC (${planTcLT} LT + ${planTcTH} TH)
        </div>
      </div>

      <div class="lhp-tuition-stat" style="border-color:rgba(245,158,11,0.45); background:rgba(245,158,11,0.07);">
        <div style="font-size:11.5px; color:#fbbf24; font-weight:600;">∑ Tổng Học Phí Kỳ Này</div>
        <div style="font-size:19px; font-weight:800; color:#fbbf24; margin-top:3px;">
          ${totalFee.toLocaleString("vi-VN")} đ
        </div>
        <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
          Chênh lệch TH/LT: +${Math.max(0, rateTH - rateLT).toLocaleString("vi-VN")} đ/TC
        </div>
      </div>
    </div>
  `;

  const ltInput = document.getElementById("lhp-rate-lt-input");
  const thInput = document.getElementById("lhp-rate-th-input");
  const resetBtn = document.getElementById("btn-reset-tuition-rate");

  const handleRateChange = () => {
    const newLT = Math.max(0, parseInt(ltInput?.value || "0", 10) || 0);
    const newTH = Math.max(0, parseInt(thInput?.value || "0", 10) || 0);
    if (newLT > 0 && newTH > 0) {
      _lhpCustomRatesByDot[String(activeIdDot)] = { rateLT: newLT, rateTH: newTH };
      saveLhpPlannerState();
      refreshLhpPlannerView(activeIdDot);
    }
  };

  if (ltInput) ltInput.addEventListener("change", handleRateChange);
  if (thInput) thInput.addEventListener("change", handleRateChange);
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      delete _lhpCustomRatesByDot[String(activeIdDot)];
      saveLhpPlannerState();
      refreshLhpPlannerView(activeIdDot);
    });
  }
}

/** Render bảng Lớp học phần (Đã đăng ký + Dự kiến) + Thẻ Học Phí + Lịch học tuần */
function renderLopHocPhanDaDangKy(data, explicitDot = null) {
  const activeIdDot = explicitDot ? String(explicitDot) : getActiveLhpDot();
  const tbody = document.getElementById("lhp-table-body");
  const summary = document.getElementById("lhp-summary");
  const clearBtn = document.getElementById("btn-clear-planned-lhp");
  const pinnedTabCountEl = document.getElementById("lhp-pinned-count-tab");
  if (!tbody) return;

  ensureCtkTooltipInitialized();

  const isBundled =
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    Array.isArray(data.rows);
  const regRows = isBundled
    ? (Array.isArray(data.rows) ? data.rows : [])
    : Array.isArray(data)
    ? data
    : data?.data || data?.Data || [];
  const rawRegSchedules = isBundled && Array.isArray(data.schedules) ? data.schedules : [];
  let regSchedules = sanitizeSchedulesAgainstRows(rawRegSchedules, regRows);

  // Tự động khôi phục lịch học nếu danh sách regRows có môn mà regSchedules chưa có
  regRows.forEach((r, idx) => {
    const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
    const ten = r.TenMonHoc || "";
    const idEnc = r.IdLopHocPhanString || r.IDLopHocPhanEncrypted || "";
    const hasSched = regSchedules.some(
      (s) => (s.maLHP && s.maLHP === lhp) || (s.tenMon && s.tenMon === ten)
    );
    if (!hasSched && idEnc) {
      const seedDetail = _lhpClassDetailCache[idEnc] || [];
      if (seedDetail.length > 0) {
        const parsed = parseRawScheduleList(
          seedDetail,
          ten,
          LHP_COLORS[idx % LHP_COLORS.length],
          r.MaNhomThucHanh,
          {
            statusType: "registered",
            maLHP: lhp,
            maMonHoc: lhp.length >= 10 ? lhp.substring(0, 10) : lhp,
          }
        );
        regSchedules.push(...parsed);
      }
    }
  });

  const plannedList = _lhpPlannedByDot[activeIdDot] || [];
  if (pinnedTabCountEl) pinnedTabCountEl.textContent = String(plannedList.length);
  if (clearBtn) {
    clearBtn.style.display = plannedList.length > 0 ? "inline-block" : "none";
  }

  const ratesInfo = inferTuitionRatesForDot(activeIdDot);
  renderLhpTuitionCard(activeIdDot, regRows, plannedList, ratesInfo);

  if (data && typeof data === "object" && data.profile?.mssv) {
    updateActiveAccountBadgeUI(data.profile);
  }

  // Phân loại toàn bộ các môn trong Clipboard so với danh sách Đã ĐK chính thức
  const plannedRelations = new Map();
  const swapByRegRow = new Map();
  plannedList.forEach((item) => {
    const rel = classifyPlannedAgainstRegistered(item, regRows);
    plannedRelations.set(item.id, rel);
    if (rel.mode === "swap_preview" && rel.regRow) {
      swapByRegRow.set(rel.regRow, { item, rel });
    }
  });

  // Khớp ca giữ nguyên (VD cùng tiết LT khi chỉ ướm đổi Tổ TH) để tránh vẽ 2 khối trùng khít nhau
  const makeSlotSig = (s) =>
    `${Number(s.col)}_${Number(s.start)}_${Number(s.end)}_${s.isLT === false ? "TH" : "LT"}`;
  const sharedSwapSlotByPlannedId = new Map();

  // Kết hợp lịch học Đã ĐK + lịch học Dự kiến mới + lịch Ướm đổi lớp (swap_preview)
  const combinedSchedules = [];

  regSchedules.forEach((s) => {
    const matchedRegRow = findRegisteredRowForCourse(s, regRows);
    const activeSwap = matchedRegRow ? swapByRegRow.get(matchedRegRow) : null;
    if (!activeSwap) {
      combinedSchedules.push({
        ...s,
        statusType: "registered",
      });
      return;
    }

    const sig = makeSlotSig(s);
    const swapHasIdenticalSlot = (activeSwap.item.schedules || []).some(
      (sw) => makeSlotSig(sw) === sig
    );

    if (swapHasIdenticalSlot) {
      if (!sharedSwapSlotByPlannedId.has(activeSwap.item.id)) {
        sharedSwapSlotByPlannedId.set(activeSwap.item.id, new Set());
      }
      sharedSwapSlotByPlannedId.get(activeSwap.item.id).add(sig);
      combinedSchedules.push({
        ...s,
        statusType: "registered",
        isSharedWithSwap: true,
      });
    } else {
      combinedSchedules.push({
        ...s,
        statusType: "registered",
        isSupersededBySwap: true,
      });
    }
  });

  plannedList.forEach((item, idx) => {
    const rel = plannedRelations.get(item.id) || classifyPlannedAgainstRegistered(item, regRows);
    if (rel.mode === "exact_registered") return; // Không nhân đôi lịch nếu cùng đúng lớp & tổ TH đã ĐK

    const color = item.color || LHP_COLORS[(regRows.length + idx) % LHP_COLORS.length];
    const sharedSet = sharedSwapSlotByPlannedId.get(item.id) || null;

    (item.schedules || []).forEach((s) => {
      if (rel.mode === "swap_preview" && sharedSet && sharedSet.has(makeSlotSig(s))) {
        return; // Ca LT không đổi đã được giữ trên khối Đã ĐK
      }
      combinedSchedules.push({
        ...s,
        tenMon: item.tenMonHoc,
        color,
        statusType: rel.mode === "swap_preview" ? "swap_preview" : "planned",
        plannedId: item.id,
        maMonHoc: item.maMonHoc,
        maHocPhan: item.maHocPhan,
        maLHP: item.maLHP,
        swapFromMaLHP: rel.regMaLHP || "",
        swapFromNhomTH: rel.regNhomTH || 0,
        sameClassDiffGroup: Boolean(rel.sameClassDiffGroup),
      });
    });
  });

  renderLhpCalendar(combinedSchedules, _lhpGhostSchedules, activeIdDot);

  tbody.innerHTML = "";

  if (regRows.length === 0 && plannedList.length === 0) {
    const dotText = getDotTextById(activeIdDot);
    tbody.innerHTML = `
      <tr>
        <td colspan="10" style="text-align:center;padding:28px;color:var(--text-muted);">
          Chưa có môn đã đăng ký hoặc môn dự kiến nào trong <b>${escapeHtml(dotText)}</b>.<br/>
          💡 Hãy chọn môn ở <b>Cột bên trái</b> để xếp thử lịch và tính học phí, hoặc nhấn <b>"🔄 Tải lại từ DKHP"</b>.
        </td>
      </tr>`;
    if (summary) summary.textContent = `${dotText}: 0 môn — 0 TC`;
    return;
  }

  let stt = 1;
  let totalTC = 0;

  // 1. Render các môn Đã ĐK chính thức
  regRows.forEach((row) => {
    const soTC = parseInt(row.SoTinChi || row.SoTC || row.DVHT || 0, 10) || 0;
    totalTC += soTC;
    const split = getCourseLtThCredits(row, soTC, row);
    const hocPhi =
      Number(row.HocPhi || 0) > 0
        ? Number(row.HocPhi)
        : split.tcLT * ratesInfo.rateLT + split.tcTH * ratesInfo.rateTH;

    const maLHP = row.MaLopHocPhan || row.MaLHP || "";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td style="text-align:center;">${stt++}</td>
      <td style="text-align:center;">
        <span style="background:rgba(59,130,246,0.18);color:#60a5fa;border:1px solid rgba(59,130,246,0.4);padding:2px 7px;border-radius:99px;font-size:11px;font-weight:600;white-space:nowrap;">
          ✅ Đã ĐK
        </span>
      </td>
      <td style="font-family:monospace;font-size:12px;font-weight:600;">${escapeHtml(maLHP)}</td>
      <td style="text-align:left;padding-left:10px;font-weight:600;">${escapeHtml(row.TenMonHoc || "")}</td>
      <td style="text-align:left;font-size:12px;">${escapeHtml(row.LopDuKien || row.LopHocDuKien || "")}</td>
      <td style="text-align:center;font-weight:600;">
        ${soTC} <span style="font-size:11px;color:var(--text-muted);font-weight:400;">(${split.tcLT}LT/${split.tcTH}TH)</span>
      </td>
      <td style="text-align:center;">${row.MaNhomThucHanh != null && row.MaNhomThucHanh > 0 ? `Tổ ${row.MaNhomThucHanh}` : "—"}</td>
      <td style="text-align:right;font-size:12px;font-weight:600;color:#60a5fa;">
        ${hocPhi.toLocaleString("vi-VN")} đ
      </td>
      <td style="font-size:11.5px;color:var(--text-muted);">
        ${escapeHtml(row.TrangThaiLopHocPhan || row.TrangThaiLHP || "Đã đăng ký")}
      </td>
      <td style="text-align:center;">
        <button type="button" class="lhp-mini-btn btn-copy-single-lhp" data-code="${escapeHtml(maLHP)}" aria-label="Sao chép mã lớp học phần ${escapeHtml(maLHP)}" title="Copy Mã LHP">📋</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // 2. Render các môn Đang ghim Dự kiến & Ướm đổi lớp
  plannedList.forEach((item) => {
    const rel = plannedRelations.get(item.id) || classifyPlannedAgainstRegistered(item, regRows);
    const alreadyReg = rel.mode !== "planned";
    const isSwap = rel.mode === "swap_preview";
    const soTC = parseInt(item.soTC || 0, 10) || 0;
    if (!alreadyReg) {
      totalTC += soTC;
    }
    const split = getCourseLtThCredits(item, soTC, item);
    const estFee = split.tcLT * ratesInfo.rateLT + split.tcTH * ratesInfo.rateTH;
    const hp =
      _ctkCourseMap[String(item.maMonHoc || "").trim()] ||
      _ctkCourseMap[String(item.maHocPhan || "").trim()] ||
      null;
    const prereqEval = evaluateCoursePrerequisites(hp, activeIdDot);

    const schedSummary =
      (item.schedules || [])
        .map(
          (s) =>
            `T${s.col === 8 ? "CN" : s.col}(T${s.start}-${s.end}${s.isLT === false ? " TH" : " LT"})`
        )
        .join(", ") || "Chưa gán tiết";

    let statusHtml = "";
    if (isSwap) {
      const fromShort = rel.regMaLHP ? `..${rel.regMaLHP.slice(-2)}` : "lớp cũ";
      const toShort = item.maLHP ? `..${String(item.maLHP).slice(-2)}` : "lớp mới";
      const swapDesc = rel.sameClassDiffGroup
        ? `Đổi Tổ ${rel.regNhomTH || "—"} → Tổ ${item.nhomTH || "—"}`
        : `Đổi ${fromShort}${rel.regNhomTH ? `(Tổ ${rel.regNhomTH})` : ""} → ${toShort}${item.nhomTH ? `(Tổ ${item.nhomTH})` : ""}`;
      statusHtml += `<div style="color:#38bdf8;font-weight:600;font-size:11.5px;">⇄ ${escapeHtml(swapDesc)}</div>`;
      statusHtml += `<div style="color:var(--text-muted);font-size:10.5px;">Chỉ ướm lịch · Không tự hủy lớp ĐK</div>`;

      const conflictList = checkScheduleConflicts(
        item.schedules || [],
        combinedSchedules,
        item.maMonHoc || item.maHocPhan
      );
      if (conflictList.length > 0) {
        statusHtml += `<div style="color:#f87171;font-weight:600;font-size:11px;margin-top:2px;">⚠️ ${escapeHtml(conflictList[0].detail)}</div>`;
      }
    } else if (alreadyReg) {
      statusHtml = `<span style="color:#60a5fa;font-weight:600;font-size:11.5px;">✓ Trùng lớp đã đăng ký chính thức</span>`;
    } else {
      const conflictList = checkScheduleConflicts(
        item.schedules || [],
        combinedSchedules,
        item.maMonHoc || item.maHocPhan
      );

      if (conflictList.length > 0) {
        statusHtml += `<div style="color:#f87171;font-weight:600;font-size:11px;">⚠️ ${escapeHtml(conflictList[0].detail)}</div>`;
      }
      if (!prereqEval.ok) {
        statusHtml += prereqEval.warnings
          .map(
            (w) =>
              `<div style="font-size:11px;margin-top:2px;">⚠️ ${renderCourseCodeBadge(w.code, w.type, true)}</div>`
          )
          .join(" ");
      }
      if (!statusHtml) {
        statusHtml = `<span style="color:#34d399;font-size:11.5px;">✓ Hợp lệ</span>`;
      }
    }

    const codeKey = String(item.maMonHoc || item.maHocPhan || "").trim();
    const badgeBg = isSwap
      ? "rgba(14,165,233,0.16)"
      : alreadyReg
      ? "rgba(59,130,246,0.18)"
      : "rgba(16,185,129,0.16)";
    const badgeColor = isSwap ? "#38bdf8" : alreadyReg ? "#60a5fa" : "#34d399";
    const badgeBorder = isSwap
      ? "1px dashed rgba(56,189,248,0.65)"
      : alreadyReg
      ? "1px solid rgba(59,130,246,0.4)"
      : "1px dashed rgba(52,211,153,0.6)";
    const badgeLabel = isSwap ? "⇄ Ướm đổi" : alreadyReg ? "✅ Đã ĐK" : "📌 Dự kiến";

    const tr = document.createElement("tr");
    tr.style.background = isSwap
      ? "rgba(14, 165, 233, 0.05)"
      : alreadyReg
      ? "rgba(59, 130, 246, 0.04)"
      : "rgba(16, 185, 129, 0.04)";
    tr.innerHTML = `
      <td style="text-align:center;">${stt++}</td>
      <td style="text-align:center;">
        <span style="background:${badgeBg};color:${badgeColor};border:${badgeBorder};padding:2px 7px;border-radius:99px;font-size:11px;font-weight:600;white-space:nowrap;">
          ${badgeLabel}
        </span>
      </td>
      <td style="font-family:monospace;font-size:12px;font-weight:600;color:${badgeColor};">
        ${escapeHtml(item.maLHP || item.maHocPhan || item.maMonHoc || "")}
      </td>
      <td style="text-align:left;padding-left:10px;font-weight:600;">
        ${escapeHtml(item.tenMonHoc || "")}
      </td>
      <td style="text-align:left;font-size:11.5px;">
        <div><b>${escapeHtml(item.lopDuKien || "Dự kiến")}</b></div>
        <div style="color:var(--text-muted);">${escapeHtml(schedSummary)}</div>
      </td>
      <td style="text-align:center;font-weight:600;">
        <button
          type="button"
          class="lhp-mini-btn btn-toggle-lt-th"
          data-code="${escapeHtml(codeKey)}"
          data-total-tc="${soTC}"
          title="Bấm để đổi tỷ lệ Tín chỉ Lý thuyết / Thực hành của môn này"
          style="padding:2px 6px;font-size:11px;"
        >
          ${soTC} TC (${split.tcLT}LT/${split.tcTH}TH) ✎
        </button>
      </td>
      <td style="text-align:center;">${item.nhomTH ? `Tổ ${item.nhomTH}` : "—"}</td>
      <td style="text-align:right;font-size:12px;font-weight:700;color:${alreadyReg ? "var(--text-muted)" : "#34d399"};" title="${alreadyReg ? "Môn đã tính trong học phí Đã ĐK chính thức (không cộng trùng)" : ""}">
        ${alreadyReg ? "Đã tính ở ĐK" : `~${estFee.toLocaleString("vi-VN")} đ`}
      </td>
      <td style="font-size:11.5px;">${statusHtml}</td>
      <td style="text-align:center;white-space:nowrap;">
        ${
          alreadyReg
            ? ""
            : `<button type="button" class="lhp-mini-btn btn-autoreg-single-lhp" data-code="${escapeHtml(item.maMonHoc || item.maHocPhan || "")}" style="background:rgba(16,185,129,0.18);color:#34d399;border-color:rgba(16,185,129,0.4);" title="Tự động đăng ký môn này lên cổng DKHP">🚀 ĐK</button>`
        }
        <button type="button" class="lhp-mini-btn btn-copy-single-lhp" data-code="${escapeHtml(item.maLHP || item.maHocPhan || "")}" aria-label="Sao chép mã lớp học phần ${escapeHtml(item.maLHP || item.maHocPhan || "")}" title="Copy Mã LHP">📋</button>
        <button type="button" class="lhp-mini-btn danger btn-unpin-planned" data-id="${escapeHtml(item.id)}" title="${isSwap ? "Bỏ ghim lớp ướm đổi này" : "Bỏ ghim môn dự kiến này"}">✕</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (summary) {
    summary.textContent = `${regRows.length} đã ĐK + ${plannedList.length} dự kiến — Tổng ${totalTC} TC`;
  }

  // Gắn sự kiện cho các nút trong bảng
  tbody.querySelectorAll(".btn-autoreg-single-lhp").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-code") || "";
      openLhpAutoRegModal(code);
    });
  });

  tbody.querySelectorAll(".btn-copy-single-lhp").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-code") || "";
      if (code) {
        navigator.clipboard.writeText(code);
        const old = btn.textContent;
        btn.textContent = "✅";
        setTimeout(() => (btn.textContent = old), 1000);
      }
    });
  });

  tbody.querySelectorAll(".btn-unpin-planned").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-id");
      removePlannedItemById(activeIdDot, id);
    });
  });

  tbody.querySelectorAll(".btn-toggle-lt-th").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-code");
      const tot = parseInt(btn.getAttribute("data-total-tc") || "0", 10);
      if (!code || tot <= 0) return;
      const cur = getCourseLtThCredits(code, tot);
      // Xoay vòng số TC Thực hành: 0 -> 1 -> ... -> tot -> 0
      const nextTH = (cur.tcTH + 1) % (tot + 1);
      const nextLT = tot - nextTH;
      _lhpLtThSplitOverrides[code] = { tcLT: nextLT, tcTH: nextTH };
      saveLhpPlannerState();
      refreshLhpPlannerView(activeIdDot);
    });
  });
}

function removePlannedItemById(activeIdDot, plannedId) {
  const list = _lhpPlannedByDot[activeIdDot] || [];
  _lhpPlannedByDot[activeIdDot] = list.filter((item) => item.id !== plannedId);
  saveLhpPlannerState();
  refreshLhpPlannerView(activeIdDot);
  if (_ctkCache) renderChuongTrinhKhung(_ctkCache);
}

/**
 * Xóa lịch của 1 môn trên Thời khóa biểu nhưng VẪN GIỮ môn đó trong Clipboard
 */
function clearSinglePlannedScheduleKeepClipboard(activeIdDot, plannedId) {
  const list = _lhpPlannedByDot[activeIdDot] || [];
  const target = list.find((item) => item.id === plannedId);
  if (!target) return;
  target.schedules = [];
  target.lopDuKien = "Chưa chọn lớp (Clipboard)";
  target.nhomTH = null;
  target.idEncrypted = "";
  target.maLHP = target.maHocPhan || target.maMonHoc;
  saveLhpPlannerState();
  refreshLhpPlannerView(activeIdDot);
}

/**
 * Xóa TOÀN BỘ lịch dự kiến trên Thời khóa biểu nhưng VẪN GIỮ NGUYÊN danh sách môn trong Clipboard
 */
function clearAllPlannedSchedulesKeepClipboard(activeIdDot) {
  const list = _lhpPlannedByDot[activeIdDot] || [];
  if (list.length === 0) return;
  list.forEach((item) => {
    item.schedules = [];
    item.lopDuKien = "Chưa chọn lớp (Clipboard)";
    item.nhomTH = null;
    item.idEncrypted = "";
    item.maLHP = item.maHocPhan || item.maMonHoc;
  });
  _lhpGhostSchedules = [];
  saveLhpPlannerState();
  refreshLhpPlannerView(activeIdDot);
}

// =============================================================================
// LHP — CALENDAR UI (3 LỚP TRẠNG THÁI: ĐÃ ĐK / DỰ KIẾN / GHOST + BÁO TRÙNG)
// =============================================================================

function renderLhpCalendar(allSchedules = [], ghostSchedules = [], activeIdDot = null) {
  const container = document.getElementById("lhp-calendar-container");
  if (!container) return;

  const rawSchedules = Array.isArray(allSchedules) ? allSchedules : [];
  const safeSchedules = [];
  const seenRenderKeys = new Set();
  rawSchedules.forEach((ev) => {
    const key = `${ev.statusType || "reg"}_${ev.tenMon || ""}_${ev.col}_${ev.start}_${ev.end}_${ev.isLT === false ? "TH" : "LT"}`;
    if (seenRenderKeys.has(key)) return;
    seenRenderKeys.add(key);
    safeSchedules.push(ev);
  });

  const transferReport =
    typeof detectCampusTransfers === "function"
      ? detectCampusTransfers(safeSchedules)
      : { hasWarning: false, transfers: [], involvedKeySet: new Set() };

  const transferBannerHtml = transferReport.hasWarning
    ? `<div id="lhp-campus-transfer-banner" class="lhp-campus-transfer-banner" role="alert">
        <div class="lhp-campus-transfer-header">
          <span class="lhp-campus-transfer-title">🏃 Cảnh báo 'chạy cơ sở'</span>
          <span class="lhp-campus-transfer-count">${transferReport.transfers.length} lượt chuyển</span>
        </div>
        <ul class="lhp-campus-transfer-list">
          ${transferReport.transfers
            .map((t) => {
              const fromRoom = t.fromBlock?.phong || "Chưa rõ";
              const toRoom = t.toBlock?.phong || "Chưa rõ";
              const gapCls = t.isOverlap
                ? "is-overlap"
                : t.isTight
                ? "is-tight"
                : "";
              return `<li><b>${escapeHtml(t.dayLabel)}</b>: ${escapeHtml(
                t.fromCampus?.shortName || ""
              )} (${escapeHtml(fromRoom)}, T${t.fromBlock?.start}-${
                t.fromBlock?.end
              }) → ${escapeHtml(t.toCampus?.shortName || "")} (${escapeHtml(
                toRoom
              )}, T${t.toBlock?.start}-${
                t.toBlock?.end
              }) · <span class="lhp-campus-gap ${gapCls}">${escapeHtml(
                t.gapLabel
              )}</span></li>`;
            })
            .join("")}
        </ul>
      </div>`
    : "";

  const hasPlannedBlocks = safeSchedules.some(
    (s) => s.statusType === "planned" || s.statusType === "swap_preview"
  );

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin: 0 0 12px 2px;">
      <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <h3 style="margin: 0; font-size: 15.5px; color: var(--text-main);">🗓️ Thời khóa biểu tuần</h3>
        <button
          type="button"
          id="btn-export-lhp-png"
          class="lhp-mini-btn"
          title="Xuất Thời khóa biểu tuần ra ảnh PNG (Canvas 2D)"
        >🖼️ Tải ảnh TKB (.png)</button>
        ${
          hasPlannedBlocks
            ? `<button
                type="button"
                id="btn-cal-clear-keep-clipboard"
                class="lhp-mini-btn danger"
                style="padding:3px 9px; font-size:11px;"
                title="Gỡ toàn bộ các ca dự kiến / ướm đổi trên lịch nhưng vẫn giữ nguyên môn học trong Clipboard"
              >
                🧹 Clear lịch dự kiến (Giữ Clipboard)
              </button>`
            : ""
        }
      </div>
      <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap; font-size:11.5px; color:var(--text-muted);">
        <span style="display:inline-flex;align-items:center;gap:5px;">
          <span style="width:12px;height:12px;border-radius:3px;background:rgba(30,58,138,0.75);border:1px solid rgba(96,165,250,0.5);border-left:3px solid #60a5fa;display:inline-block;box-sizing:border-box;"></span>
          Đã ĐK
        </span>
        <span style="display:inline-flex;align-items:center;gap:5px;">
          <span style="width:12px;height:12px;border-radius:3px;background:rgba(6,78,59,0.65);border:1.5px dashed #34d399;display:inline-block;box-sizing:border-box;"></span>
          Dự kiến mới
        </span>
        <span style="display:inline-flex;align-items:center;gap:5px;">
          <span style="width:12px;height:12px;border-radius:3px;background:rgba(12,74,110,0.75);border:1.5px dashed #38bdf8;display:inline-block;box-sizing:border-box;"></span>
          ⇄ Ướm đổi lớp
        </span>
        <span style="display:inline-flex;align-items:center;gap:5px;">
          <span style="width:12px;height:12px;border-radius:3px;background:rgba(153,27,27,0.65);border:1.5px solid #f87171;display:inline-block;box-sizing:border-box;"></span>
          ⚠️ Trùng tiết
        </span>
      </div>
    </div>
    ${transferBannerHtml}
    <div id="lhp-calendar-grid" style="
      display: grid;
      grid-template-columns: 48px repeat(7, 1fr);
      grid-template-rows: 30px repeat(15, 38px);
      gap: 1px;
      background: var(--border-color);
      border: 1px solid var(--border-color);
      border-radius: 8px;
      overflow: hidden;
      font-size: 12px;
      position: relative;
    ">
      <div style="background: var(--bg-surface); grid-column: 1; grid-row: 1;"></div>
      <div style="background: var(--bg-surface); grid-column: 2; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Thứ 2</div>
      <div style="background: var(--bg-surface); grid-column: 3; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Thứ 3</div>
      <div style="background: var(--bg-surface); grid-column: 4; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Thứ 4</div>
      <div style="background: var(--bg-surface); grid-column: 5; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Thứ 5</div>
      <div style="background: var(--bg-surface); grid-column: 6; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Thứ 6</div>
      <div style="background: var(--bg-surface); grid-column: 7; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Thứ 7</div>
      <div style="background: var(--bg-surface); grid-column: 8; grid-row: 1; text-align: center; font-weight: 600; padding-top: 6px;">Chủ nhật</div>
    </div>
  `;

  const btnExportPng = document.getElementById("btn-export-lhp-png");
  if (btnExportPng) {
    btnExportPng.addEventListener("click", async () => {
      if (typeof exportTimetablePng !== "function") {
        console.warn("[LHP] exportTimetablePng chưa được nạp.");
        return;
      }
      const resolvedDot = activeIdDot || getActiveLhpDot();
      const rawDotText =
        typeof getDotTextById === "function" ? getDotTextById(resolvedDot) : "";
      const subtitle =
        typeof formatSemesterDisplayName === "function"
          ? formatSemesterDisplayName(rawDotText)
          : rawDotText;
      const oldText = btnExportPng.textContent;
      btnExportPng.disabled = true;
      btnExportPng.textContent = "⏳ Đang xuất PNG...";
      try {
        await exportTimetablePng(safeSchedules, {
          dotId: resolvedDot,
          dotText: rawDotText,
          subtitle,
          transfers: transferReport.transfers,
        });
      } catch (err) {
        console.error("[LHP] Lỗi xuất ảnh PNG TKB:", err);
      } finally {
        btnExportPng.disabled = false;
        btnExportPng.textContent = oldText;
      }
    });
  }

  const btnClearCal = document.getElementById("btn-cal-clear-keep-clipboard");
  if (btnClearCal) {
    btnClearCal.addEventListener("click", () => {
      clearAllPlannedSchedulesKeepClipboard(activeIdDot || getActiveLhpDot());
    });
  }

  const grid = document.getElementById("lhp-calendar-grid");
  if (!grid) return;

  for (let t = 1; t <= 15; t++) {
    const timeCell = document.createElement("div");
    timeCell.style.cssText = `background: var(--bg-surface); grid-column: 1; grid-row: ${t + 1}; display: flex; align-items: center; justify-content: center; font-weight: 500; color: var(--text-muted); border-right: 1px solid var(--border-color); font-size: 11px;`;
    timeCell.textContent = `T${t}`;
    grid.appendChild(timeCell);

    for (let d = 2; d <= 8; d++) {
      const cell = document.createElement("div");
      cell.style.cssText = `background: var(--bg-card); grid-column: ${d}; grid-row: ${t + 1};`;
      grid.appendChild(cell);
    }
  }

  const safeGhosts = Array.isArray(ghostSchedules) ? ghostSchedules : [];

  // Phát hiện các cặp bị trùng lịch giữa CÁC MÔN KHÁC NHAU (không bao giờ báo trùng với chính môn đang ướm đổi)
  const hasConflictWithOthers = (ev, idx) => {
    return safeSchedules.some((other, oIdx) => {
      if (oIdx === idx) return false;
      if (isSameSubjectIdentity(ev, other)) return false;
      if (Number(ev.col) !== Number(other.col)) return false;
      const timeOverlap = !(Number(ev.end) < Number(other.start) || Number(ev.start) > Number(other.end));
      if (!timeOverlap) return false;
      if (ev.startDate && ev.endDate && other.startDate && other.endDate) {
        return !(ev.endDate < other.startDate || ev.startDate > other.endDate);
      }
      return true;
    });
  };

  // Tính chia cột 50/50 khi 2 khối bất kỳ trong cùng 1 ngày có giao tiết để không đè khuất nhau
  const splitRoles = new Array(safeSchedules.length).fill("");
  for (let i = 0; i < safeSchedules.length; i++) {
    for (let j = i + 1; j < safeSchedules.length; j++) {
      const a = safeSchedules[i];
      const b = safeSchedules[j];
      if (Number(a.col) !== Number(b.col)) continue;
      const overlaps = !(Number(a.end) < Number(b.start) || Number(a.start) > Number(b.end));
      if (!overlaps) continue;
      if (!splitRoles[i] && !splitRoles[j]) {
        const aIsReg = a.statusType === "registered";
        const bIsReg = b.statusType === "registered";
        if (bIsReg && !aIsReg) {
          splitRoles[j] = "left";
          splitRoles[i] = "right";
        } else {
          splitRoles[i] = "left";
          splitRoles[j] = "right";
        }
      } else if (splitRoles[i] === "left" && !splitRoles[j]) {
        splitRoles[j] = "right";
      } else if (splitRoles[i] === "right" && !splitRoles[j]) {
        splitRoles[j] = "left";
      }
    }
  }

  safeSchedules.forEach((ev, idx) => {
    const isSwap = ev.statusType === "swap_preview";
    const isPlanned = ev.statusType === "planned";
    const isRemovable = isPlanned || isSwap;
    const isConflict = hasConflictWithOthers(ev, idx);
    const loai = ev.isLT === false ? "TH" : "LT";
    const rawLhp = String(ev.maLHP || "").trim();
    const shortLhp = rawLhp.length >= 11 ? rawLhp.slice(-2) : "";

    let variantCls = "cal-block--registered";
    if (isConflict) {
      variantCls = "cal-block--conflict";
    } else if (isSwap) {
      variantCls = "cal-block--swap";
    } else if (isPlanned) {
      variantCls = "cal-block--planned";
    } else if (ev.isSupersededBySwap) {
      variantCls = "cal-block--registered cal-block--superseded";
    }

    const splitCls =
      splitRoles[idx] === "left"
        ? "cal-block--split-left"
        : splitRoles[idx] === "right"
        ? "cal-block--split-right"
        : "";

    let tagText = "";
    if (isConflict) {
      tagText = `⚠️ Trùng${shortLhp ? ` · ..${shortLhp}` : ""}`;
    } else if (isSwap) {
      tagText =
        ev.sameClassDiffGroup && ev.nhomTH
          ? `⇄ Tổ ${ev.nhomTH}`
          : `⇄ Đổi ${shortLhp ? `..${shortLhp}` : "lớp"}${ev.nhomTH ? `·T${ev.nhomTH}` : ""}`;
    } else if (isPlanned) {
      tagText = `📌 ${shortLhp ? `..${shortLhp}` : "Dự kiến"}${ev.nhomTH ? `·T${ev.nhomTH}` : ""}`;
    } else if (ev.isSupersededBySwap) {
      tagText = `Đang ĐK${shortLhp ? ` · ..${shortLhp}` : ""}${ev.nhomTH ? `·T${ev.nhomTH}` : ""}`;
    } else if (ev.isSharedWithSwap) {
      tagText = `Giữ ${loai}${shortLhp ? ` · ..${shortLhp}` : ""}`;
    } else {
      tagText = `${loai}${ev.nhomTH ? ` · Tổ ${ev.nhomTH}` : ""}${shortLhp ? ` · ..${shortLhp}` : ""}`;
    }

    const blockTransferKey =
      typeof makeScheduleBlockKey === "function"
        ? makeScheduleBlockKey(ev)
        : `${ev.statusType || "reg"}_${ev.tenMon || ""}_${ev.col}_${ev.start}_${ev.end}_${loai}`;
    const isTransferInvolved =
      !ev.isSupersededBySwap &&
      transferReport.involvedKeySet &&
      transferReport.involvedKeySet.has(blockTransferKey);
    const transferCls = isTransferInvolved ? "cal-block--campus-transfer" : "";

    const block = document.createElement("div");
    block.className = `cal-block ${variantCls} ${splitCls} ${transferCls}`.trim();
    block.style.gridColumn = String(ev.col);
    block.style.gridRow = `${ev.start + 1} / ${ev.end + 2}`;

    const modeTitle = isSwap
      ? `[⇄ ƯỚM ĐỔI LỚP${ev.swapFromMaLHP ? ` từ ${ev.swapFromMaLHP}` : ""}] `
      : isPlanned
      ? "[📌 DỰ KIẾN] "
      : ev.isSupersededBySwap
      ? "[ĐANG ĐK - Sẽ thay nếu đổi lớp] "
      : "[✅ ĐÃ ĐK] ";

    block.title = `${modeTitle}${ev.tenMon} (${loai})\nMã LHP: ${rawLhp || "—"}${ev.nhomTH ? ` (Tổ ${ev.nhomTH})` : ""}\nPhòng: ${ev.phong || "—"}\nGV: ${ev.giangVien || "—"}\nTiết: ${ev.start}-${ev.end}${isConflict ? "\n⚠️ CẢNH BÁO: Bị trùng tiết học với môn khác!" : ""}${isTransferInvolved ? "\n🏃 CẢNH BÁO: Có chuyển cơ sở khác địa điểm trong ngày!" : ""}`;

    block.innerHTML = `
      <div class="cal-block-top">
        <span class="cal-block-tag">${escapeHtml(tagText)}</span>
        ${
          isRemovable && ev.plannedId
            ? `<button type="button" class="cal-unpin-btn" data-id="${escapeHtml(ev.plannedId)}" aria-label="Gỡ ca ${escapeHtml(ev.tenMon || "")}" title="${isSwap ? "Hủy ướm đổi lớp này (quay về lớp đang ĐK)" : "Gỡ ca học dự kiến này khỏi lịch (vẫn giữ môn trong Clipboard)"}">✕</button>`
            : ""
        }
      </div>
      <div class="cal-block-title">${escapeHtml(ev.tenMon || "")}</div>
      <div class="cal-block-meta">📍 ${escapeHtml(ev.phong || "Chưa rõ")} &bull; ${loai}</div>
      ${
        isTransferInvolved
          ? `<div class="cal-campus-badge-row"><span class="cal-campus-badge">🏃 Chạy cơ sở</span></div>`
          : ""
      }
    `;

    const unpinBtn = block.querySelector(".cal-unpin-btn");
    if (unpinBtn) {
      unpinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isSwap) {
          removePlannedItemById(activeIdDot || getActiveLhpDot(), ev.plannedId);
        } else {
          clearSinglePlannedScheduleKeepClipboard(activeIdDot || getActiveLhpDot(), ev.plannedId);
        }
      });
    }

    grid.appendChild(block);
  });

  // Vẽ các khối Ghost Preview khi rê chuột
  safeGhosts.forEach((gh) => {
    const conflicts = checkScheduleConflicts([gh], safeSchedules, gh.maMonHoc);
    const isConflict = conflicts.length > 0;
    const loai = gh.isLT === false ? "TH" : "LT";

    const ghostEl = document.createElement("div");
    ghostEl.className = "cal-block-ghost";
    ghostEl.style.cssText = `
      grid-column: ${gh.col};
      grid-row: ${gh.start + 1} / ${gh.end + 2};
      background: ${isConflict ? "rgba(239, 68, 68, 0.55)" : "rgba(52, 211, 153, 0.45)"};
      border: 2px dashed ${isConflict ? "#f87171" : "#34d399"};
      color: #fff;
      margin: 2px;
      border-radius: 6px;
      padding: 5px 6px;
      z-index: 25;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    `;
    ghostEl.innerHTML = `
      <div style="font-weight:700;font-size:11px;line-height:1.2;">
        ${isConflict ? "⚠️ TRÙNG: " : "👻 Xem thử: "}${escapeHtml(gh.tenMon || "")}
      </div>
      <div style="font-size:10px;">📍 ${escapeHtml(gh.phong || "Dự kiến")} (${loai})</div>
    `;
    grid.appendChild(ghostEl);
  });
}

// =============================================================================
// LHP — CỘT TRÁI (35%): CHỌN MÔN & LỚP DỰ KIẾN (HYBRID DKHP + CTK + SMART SUGGEST)
// =============================================================================

function getUnifiedCandidateCourses(activeIdDot) {
  // Đảm bảo đã xây dựng index CTK nếu có cache
  if (_ctkCache && Object.keys(_ctkCourseMap).length === 0) {
    buildCtkIndex(_ctkCache);
  }

  const hinhThucEl = document.getElementById("lhp-hinhthuc-select");
  const hinhThuc = hinhThucEl ? hinhThucEl.value : "1";
  const openKey = `${activeIdDot}_${hinhThuc}`;
  const openCourses = _lhpOpenCoursesByDot[openKey] || [];

  const statusEl = document.getElementById("lhp-source-status");
  if (statusEl) {
    if (openCourses.length > 0) {
      statusEl.innerHTML = `<span style="color:#34d399;">● Đã nạp ${openCourses.length} môn mở từ DKHP</span>`;
    } else {
      statusEl.innerHTML = `<span>Nguồn: Chương trình khung (Hybrid)</span>`;
    }
  }

  const courseList = [];
  const seenCodes = new Set();

  // 1. Đưa các môn mở trực tiếp trên DKHP vào trước (nếu có)
  openCourses.forEach((oc) => {
    const maMH = String(oc.MaMonHoc || oc.MaHocPhan || "").trim();
    const maHP = String(oc.MaHocPhan || oc.MaMonHoc || "").trim();
    if (!maMH && !maHP) return;
    const key = maMH || maHP;
    if (seenCodes.has(key)) return;
    seenCodes.add(key);
    if (maHP) seenCodes.add(maHP);

    const ctkRef = _ctkCourseMap[maMH] || _ctkCourseMap[maHP] || null;
    const soTC = parseInt(oc.SoTinChi || oc.DVHT || ctkRef?.DVHT || 0, 10) || 0;
    courseList.push({
      maMonHoc: maMH || maHP,
      maHocPhan: maHP || maMH,
      tenMonHoc: oc.TenMonHoc || ctkRef?.TenMonHoc || "(Không tên)",
      soTC,
      hocKy: ctkRef?._hocKy ?? oc.HocKy ?? "?",
      isBatBuoc: ctkRef ? ctkRef._isBatBuoc : Boolean(oc.IsBatBuoc ?? true),
      isDat: Boolean(ctkRef?.IsDat),
      isOpenOnDkhp: true,
      ctkHp: ctkRef,
    });
  });

  // 2. Bổ sung toàn bộ môn từ Chương trình khung (_ctkCache)
  if (_ctkCache && Array.isArray(_ctkCache.ChuongTrinhHocKy)) {
    _ctkCache.ChuongTrinhHocKy.forEach((hk) => {
      const soHK = hk.HocKy || "?";
      const pushFromCtk = (hp, isBB) => {
        const maMH = String(hp.MaMonHoc || "").trim();
        const maHP = String(hp.MaHocPhan || "").trim();
        const key = maMH || maHP;
        if (!key || seenCodes.has(key) || (maHP && seenCodes.has(maHP))) return;
        seenCodes.add(key);
        if (maHP) seenCodes.add(maHP);

        const enriched = _ctkCourseMap[maMH] || _ctkCourseMap[maHP] || { ...hp, _hocKy: soHK, _isBatBuoc: isBB };
        courseList.push({
          maMonHoc: maMH || maHP,
          maHocPhan: maHP || maMH,
          tenMonHoc: hp.TenMonHoc || "(Không tên)",
          soTC: parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0,
          hocKy: soHK,
          isBatBuoc: isBB,
          isDat: Boolean(hp.IsDat),
          isOpenOnDkhp: false,
          ctkHp: enriched,
        });
      };

      (hk.HocPhanBatBuoc || []).forEach((hp) => pushFromCtk(hp, true));
      (hk.HocPhanTuChon || []).forEach((hp) => pushFromCtk(hp, false));
    });
  }

  return courseList;
}

function renderLhpLeftCourseList(activeIdDot = null) {
  const dot = activeIdDot ? String(activeIdDot) : getActiveLhpDot();
  const listContainer = document.getElementById("lhp-course-list");
  if (!listContainer) return;

  const searchInput = document.getElementById("lhp-course-search");
  const hidePassedChk = document.getElementById("lhp-hide-passed-chk");
  const queryNorm = removeVietnameseTones((searchInput?.value || "").trim());
  const hidePassed = hidePassedChk ? hidePassedChk.checked : true;

  let courses = getUnifiedCandidateCourses(dot);

  if (courses.length === 0) {
    listContainer.innerHTML = `
      <div style="text-align:center; padding:32px 14px; color:var(--text-muted); font-size:12.5px;">
        <p style="font-size:28px; margin:0 0 8px 0;">📂</p>
        <p style="margin:0 0 10px 0;">Chưa có dữ liệu Chương trình khung trong bộ nhớ đệm.</p>
        <button type="button" id="btn-load-ctk-for-planner" class="btn-primary" style="padding:7px 14px; font-size:12px;">
          📥 Tải Chương trình khung ngay
        </button>
      </div>
    `;
    const btnLoadCtk = document.getElementById("btn-load-ctk-for-planner");
    if (btnLoadCtk) {
      btnLoadCtk.addEventListener("click", async () => {
        btnLoadCtk.disabled = true;
        btnLoadCtk.textContent = "⏳ Đang tải CTK...";
        const data = await fetchChuongTrinhKhung();
        if (data) {
          _ctkCache = data;
          _ctkOwnerMssv = _activeOwnerMssv || "";
          buildCtkIndex(data);
          chrome.storage.local.set({
            iuh_ctk_data: data,
            iuh_ctk_owner_mssv: _ctkOwnerMssv,
          });
          sanitizePlannedCoursesAgainstCtk(data, _activeOwnerMssv);
          saveLhpPlannerState();
          refreshLhpPlannerView(dot);
        } else {
          alert("Vui lòng đăng nhập trang dkhp.iuh.edu.vn trước khi tải.");
          btnLoadCtk.disabled = false;
          btnLoadCtk.textContent = "📥 Tải Chương trình khung ngay";
        }
      });
    }
    return;
  }

  const plannedList = _lhpPlannedByDot[dot] || [];
  const regRows = _lhpDataByDotCache[dot]?.rows || [];

  const isCoursePinned = (c) =>
    plannedList.some(
      (p) =>
        p.maMonHoc === c.maMonHoc ||
        p.maHocPhan === c.maHocPhan ||
        p.maMonHoc === c.maHocPhan
    );

  const isCourseRegistered = (c) =>
    regRows.some((r) => {
      const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
      return (
        (c.maHocPhan && lhp.startsWith(c.maHocPhan)) ||
        removeVietnameseTones(r.TenMonHoc || "") === removeVietnameseTones(c.tenMonHoc)
      );
    });

  // Lọc theo tab nguồn ('hybrid' | 'suggest' | 'pinned')
  if (_lhpActiveSourceTab === "pinned") {
    courses = courses.filter((c) => isCoursePinned(c));
  } else if (_lhpActiveSourceTab === "suggest") {
    courses = courses
      .filter((c) => !c.isDat && !isCourseRegistered(c))
      .map((c) => {
        const revCount = c.ctkHp ? getReverseDepsForCourse(c.ctkHp).length : 0;
        const prereq = evaluateCoursePrerequisites(c.ctkHp, dot);
        return { ...c, _revCount: revCount, _prereqOk: prereq.ok };
      })
      .sort((a, b) => {
        if (a._prereqOk !== b._prereqOk) return a._prereqOk ? -1 : 1;
        if (b._revCount !== a._revCount) return b._revCount - a._revCount;
        if (a.isBatBuoc !== b.isBatBuoc) return a.isBatBuoc ? -1 : 1;
        return (parseInt(a.hocKy, 10) || 99) - (parseInt(b.hocKy, 10) || 99);
      });
  } else {
    if (hidePassed) {
      courses = courses.filter((c) => !c.isDat || isCoursePinned(c));
    }
  }

  // Lọc theo từ khóa tìm kiếm
  if (queryNorm) {
    courses = courses.filter((c) => {
      const nameNorm = removeVietnameseTones(c.tenMonHoc || "");
      const mh = (c.maMonHoc || "").toLowerCase();
      const hp = (c.maHocPhan || "").toLowerCase();
      const hk = `hk${c.hocKy}`;
      return (
        nameNorm.includes(queryNorm) ||
        mh.includes(queryNorm) ||
        hp.includes(queryNorm) ||
        hk.includes(queryNorm)
      );
    });
  }

  listContainer.innerHTML = "";

  if (courses.length === 0) {
    if (_lhpActiveSourceTab === "pinned") {
      listContainer.innerHTML = `
        <div style="text-align:center; padding:34px 16px; color:var(--text-muted); font-size:12.5px; line-height:1.55;">
          <p style="font-size:32px; margin:0 0 8px 0;">📋</p>
          <p style="font-size:14px; font-weight:700; color:var(--text-main); margin:0 0 6px 0;">
            Clipboard đang trống
          </p>
          <p style="margin:0 0 14px 0;">
            Hãy qua tab <b>📂 Chương trình khung</b> và bấm nút <b>➕ Clip</b> ở những môn bạn cần đăng ký kỳ tới, chúng sẽ hiện ngay tại đây để bạn xếp lịch &amp; tính học phí!
          </p>
          <button
            type="button"
            id="btn-empty-clipboard-goto-ctk"
            class="btn-primary"
            style="padding:8px 16px; font-size:12.5px; border-radius:8px; cursor:pointer;"
          >
            📂 Mở Chương trình khung để Clip môn
          </button>
        </div>
      `;
      const gotoBtn = document.getElementById("btn-empty-clipboard-goto-ctk");
      if (gotoBtn) {
        gotoBtn.addEventListener("click", () => {
          const navCtk = document.getElementById("nav-ctk");
          if (navCtk) navCtk.click();
        });
      }
    } else {
      listContainer.innerHTML = `
        <div style="text-align:center; padding:28px 12px; color:var(--text-muted); font-size:12.5px;">
          Không có môn học nào khớp với bộ lọc hiện tại.
        </div>
      `;
    }
    return;
  }

  const ratesInfo = inferTuitionRatesForDot(dot);

  courses.forEach((course) => {
    const codeKey = course.maMonHoc || course.maHocPhan;
    const pinnedItem = plannedList.find(
      (p) =>
        p.maMonHoc === course.maMonHoc ||
        p.maHocPhan === course.maHocPhan ||
        p.maMonHoc === course.maHocPhan
    );
    const pinned = Boolean(pinnedItem);
    const registered = isCourseRegistered(course);
    const pinnedRel = pinnedItem
      ? classifyPlannedAgainstRegistered(pinnedItem, regRows)
      : null;
    const isSwapPinned = pinnedRel?.mode === "swap_preview";
    const isExpanded = _lhpExpandedCourseCode === codeKey;

    const split = getCourseLtThCredits(course.ctkHp || course, course.soTC);
    const estCourseFee = split.tcLT * ratesInfo.rateLT + split.tcTH * ratesInfo.rateTH;
    const prereqEval = evaluateCoursePrerequisites(course.ctkHp, dot);
    const reverseDeps = course.ctkHp ? getReverseDepsForCourse(course.ctkHp) : [];

    const prereqHtml = course.ctkHp ? renderPrerequisitesHtml(course.ctkHp, true) : "";
    const reverseHtml = course.ctkHp ? renderReverseDepsHtml(course.ctkHp, true) : "";

    const card = document.createElement("div");
    card.className = `lhp-course-card ${pinned ? "is-pinned" : ""} ${registered ? "is-registered" : ""} ${isExpanded ? "expanded" : ""}`;

    card.innerHTML = `
      <div class="lhp-course-header" role="button" tabindex="0" aria-expanded="${isExpanded ? "true" : "false"}">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
          <div style="font-weight:700; font-size:13px; color:var(--text-main); line-height:1.35;">
            ${course.isOpenOnDkhp ? `<span title="Môn đang mở ĐK trên DKHP" style="color:#34d399;">●</span> ` : ""}
            ${escapeHtml(course.tenMonHoc)}
          </div>
          <span style="background:rgba(255,255,255,0.07); color:var(--text-main); padding:2px 7px; border-radius:6px; font-size:11px; font-weight:700; white-space:nowrap;">
            HK${escapeHtml(String(course.hocKy))} &bull; ${course.soTC} TC
          </span>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:11px; color:var(--text-muted);">
          <span>
            Mã: <b style="font-family:monospace;color:var(--text-main);">${escapeHtml(course.maHocPhan || course.maMonHoc)}</b>
            &bull; 📖 ${split.tcLT} LT + 🔬 ${split.tcTH} TH
            &bull; <span style="color:#34d399;font-weight:600;">~${estCourseFee.toLocaleString("vi-VN")}đ</span>
          </span>
          <span>
            ${
              registered && isSwapPinned
                ? `<span style="color:#60a5fa;font-weight:700;">✅ Đã ĐK</span> <span style="color:#38bdf8;font-weight:700;">&bull; ⇄ Ướm đổi</span>`
                : registered
                ? `<span style="color:#60a5fa;font-weight:700;">✅ Đã ĐK</span>`
                : pinned
                ? `<span style="color:#34d399;font-weight:700;">📌 Đã ghim</span>`
                : `<span style="color:var(--primary);">${isExpanded ? "▲ Thu gọn" : "▼ Chọn lớp / Xếp ca"}</span>`
            }
          </span>
        </div>

        ${
          prereqHtml || reverseHtml
            ? `<div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:11px; padding-top:2px;">
                ${prereqHtml ? `<span>ĐK: ${prereqHtml}</span>` : ""}
                ${reverseHtml ? `<span>🔓 Mở khóa (${reverseDeps.length}): ${reverseHtml}</span>` : ""}
              </div>`
            : ""
        }
      </div>

      ${
        !prereqEval.ok
          ? `<div style="margin:0 12px 10px; background:rgba(245,158,11,0.12); border-left:3px solid #f59e0b; padding:5px 8px; border-radius:4px; font-size:11px; color:#fbbf24;">
              ${prereqEval.warnings.map((w) => `<div>⚠️ ${escapeHtml(w.label)}</div>`).join("")}
              ${
                prereqEval.missingSongHanhCodes.length > 0
                  ? `<button type="button" class="lhp-mini-btn btn-pin-song-hanh" data-codes="${escapeHtml(prereqEval.missingSongHanhCodes.join(","))}" style="margin-top:4px; padding:2px 7px; font-size:10.5px;">
                      ➕ Ghim luôn môn Song hành (c) đi kèm
                    </button>`
                  : ""
              }
            </div>`
          : ""
      }

      <div class="lhp-course-body" id="lhp-course-body-${escapeHtml(codeKey)}"></div>
    `;

    const headerEl = card.querySelector(".lhp-course-header");
    const toggleCourseCard = (e) => {
      if (e.target.closest("[data-ctk-code]") || e.target.closest(".btn-pin-song-hanh")) {
        return;
      }
      _lhpExpandedCourseCode = _lhpExpandedCourseCode === codeKey ? null : codeKey;
      renderLhpLeftCourseList(dot);
    };
    headerEl.addEventListener("click", toggleCourseCard);
    headerEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        toggleCourseCard(e);
      } else if (e.key === " ") {
        e.preventDefault();
      }
    });
    headerEl.addEventListener("keyup", (e) => {
      if (e.key === " ") {
        toggleCourseCard(e);
      }
    });

    const btnSongHanh = card.querySelector(".btn-pin-song-hanh");
    if (btnSongHanh) {
      btnSongHanh.addEventListener("click", (e) => {
        e.stopPropagation();
        const codes = (btnSongHanh.getAttribute("data-codes") || "").split(",").filter(Boolean);
        codes.forEach((c) => {
          if (!isCoursePlannedInActiveDot(c)) {
            toggleCourseInActivePlanFromCtk(c);
          }
        });
      });
    }

    listContainer.appendChild(card);

    if (isExpanded) {
      const bodyEl = card.querySelector(".lhp-course-body");
      renderExpandedCourseBody(bodyEl, course, dot);
    }
  });
}

/**
 * Làm mới sĩ số các lớp học phần của môn đang mở (tự động mỗi 2 phút hoặc khi bấm nút).
 * Trả về { ok, reason } để UI khôi phục trạng thái nút hoặc cảnh báo nếu hết phiên.
 */
async function refreshCourseSiSo(course, activeIdDot, bodyEl) {
  const setStatusNote = (msg, color) => {
    if (bodyEl && document.body.contains(bodyEl)) {
      const statusNote = bodyEl.querySelector(".lhp-siso-status-note");
      if (statusNote) {
        statusNote.textContent = msg;
        statusNote.style.color = color;
      }
    }
  };

  // Không chen request khi đang tải dữ liệu / đang chạy đăng ký / đã bị WAF chặn
  if (_isFetchingLhp || _autoRegIsRunning || _dkhpBlocked) {
    const busyMsg = _dkhpBlocked
      ? "⛔ Tạm dừng do cổng DKHP chặn (WAF)"
      : "⏳ Hệ thống đang xử lý tác vụ khác, thử lại sau...";
    setStatusNote(busyMsg, _dkhpBlocked ? "#f87171" : "#fbbf24");
    return { ok: false, reason: "busy" };
  }
  const codeKey = course.maMonHoc || course.maHocPhan;
  const classCacheKey = `${activeIdDot}_${codeKey}`;
  const currentList = _lhpOpenClassesByCourse[classCacheKey];
  if (!Array.isArray(currentList) || currentList.length === 0) {
    return { ok: false, reason: "empty" };
  }

  // Gọi API lấy lại sĩ số mới nhất từ DKHP (đi qua First-Party Tab Proxy nếu có tab DKHP mở)
  const prevMap = {};
  currentList.forEach((c) => {
    const k = c.MaLopHocPhan || c.MaLHP;
    if (k) prevMap[k] = Number(c.SiSoDangKy ?? c.SoLuongDangKy ?? 0);
  });

  const raw = await fetchDanhSachLopHocPhan(
    course.maMonHoc,
    activeIdDot,
    course.maHocPhan
  );
  if (raw === null) {
    setStatusNote("⚠️ Hết phiên DKHP hoặc chưa mở tab dkhp.iuh.edu.vn", "#f87171");
    return { ok: false, reason: "unauthenticated" };
  }
  if (raw && raw.serverBusy) {
    setStatusNote(`⏳ ${raw.message || "Máy chủ bận"}`, "#fbbf24");
    return { ok: false, reason: "serverBusy" };
  }

  const freshList = Array.isArray(raw) ? raw : raw.data || raw.Data || [];
  if (freshList.length > 0) {
    freshList.forEach((c) => {
      const k = c.MaLopHocPhan || c.MaLHP;
      if (k && prevMap[k] !== undefined) {
        c._prevSiSo = prevMap[k];
      }
    });
    _lhpOpenClassesByCourse[classCacheKey] = freshList;
    _lhpLastSiSoUpdatedAt[classCacheKey] = new Date().toLocaleTimeString("vi-VN");
    _lhpSiSoCountdownSec = 120;
    saveLhpPlannerState();
    if (bodyEl && document.body.contains(bodyEl)) {
      const classesArea = bodyEl.querySelector(".lhp-open-classes-area");
      renderOpenClassesForCourse(classesArea, course, activeIdDot, freshList, bodyEl, true);
    }
    return { ok: true };
  }
  setStatusNote("⚠️ Chưa có danh sách lớp mới từ DKHP", "#fbbf24");
  return { ok: false, reason: "empty_response" };
}

function startOrUpdateSiSoAutoRefreshTimer(bodyEl, course, activeIdDot, resetCountdown = false) {
  const timerCourseKey = `${activeIdDot}_${course.maMonHoc || course.maHocPhan}`;
  if (_lhpSiSoRefreshIntervalId) {
    clearInterval(_lhpSiSoRefreshIntervalId);
    _lhpSiSoRefreshIntervalId = null;
  }

  if (resetCountdown || _lhpSiSoTimerCourseKey !== timerCourseKey || _lhpSiSoCountdownSec <= 0) {
    _lhpSiSoCountdownSec = 120;
  }
  _lhpSiSoTimerCourseKey = timerCourseKey;

  _lhpSiSoRefreshIntervalId = setInterval(() => {
    if (!bodyEl || !document.body.contains(bodyEl)) {
      clearInterval(_lhpSiSoRefreshIntervalId);
      _lhpSiSoRefreshIntervalId = null;
      return;
    }
    if (!_lhpSiSoAutoRefreshEnabled) return;

    _lhpSiSoCountdownSec = Math.max(0, _lhpSiSoCountdownSec - 1);
    const cdEl = bodyEl.querySelector(".lhp-siso-countdown");
    if (cdEl) {
      const mm = String(Math.floor(_lhpSiSoCountdownSec / 60)).padStart(2, "0");
      const ss = String(_lhpSiSoCountdownSec % 60).padStart(2, "0");
      cdEl.textContent = `${mm}:${ss}`;
    }

    if (_lhpSiSoCountdownSec <= 0) {
      _lhpSiSoCountdownSec = 120;
      refreshCourseSiSo(course, activeIdDot, bodyEl);
    }
  }, 1000);
}

function renderExpandedCourseBody(bodyEl, course, activeIdDot) {
  if (!bodyEl) return;
  const codeKey = course.maMonHoc || course.maHocPhan;
  const classCacheKey = `${activeIdDot}_${codeKey}`;
  const cachedClasses = _lhpOpenClassesByCourse[classCacheKey] || null;

  const plannedList = _lhpPlannedByDot[activeIdDot] || [];
  const regRows = _lhpDataByDotCache[activeIdDot]?.rows || [];
  const currentRegRow = findRegisteredRowForCourse(course, regRows);
  const currentRegMaLHP = currentRegRow
    ? String(currentRegRow.MaLopHocPhan || currentRegRow.MaLHP || "").trim()
    : "";
  const currentRegNhomTH = currentRegRow
    ? Number(currentRegRow.MaNhomThucHanh || 0) || 0
    : 0;
  const existingPlanned = plannedList.find(
    (p) => p.maMonHoc === course.maMonHoc || p.maHocPhan === course.maHocPhan
  );
  const existingRel = existingPlanned
    ? classifyPlannedAgainstRegistered(existingPlanned, regRows)
    : null;
  const hasActiveSwapOnCourse = existingRel?.mode === "swap_preview";

  bodyEl.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:10px; flex-wrap:wrap;">
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" class="lhp-mini-btn btn-fetch-course-classes">
          🔍 ${cachedClasses ? "Quét lại từ DKHP" : "Quét Lớp mở DKHP"}
        </button>
      </div>
      ${
        existingPlanned
          ? `<button type="button" class="lhp-mini-btn danger btn-unpin-course">✕ Bỏ ghim môn này</button>`
          : `<button type="button" class="lhp-mini-btn btn-quick-pin-no-slot">📌 Ghim môn (Chưa xếp ca)</button>`
      }
    </div>

    <div class="lhp-open-classes-area"></div>

    <!-- Bộ tạo ca học giả lập (Dùng khi trường chưa mở lớp hoặc muốn tự ướm lịch) -->
    <div style="margin-top:10px; padding-top:10px; border-top:1px solid var(--border-color);">
      <div style="font-size:11.5px; font-weight:700; color:var(--text-main); margin-bottom:6px;">
        🛠️ Tự xếp ca học dự kiến (Khi DKHP chưa mở lớp):
      </div>
      <div style="display:grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap:6px; margin-bottom:6px;">
        <select class="sim-thu" style="background:var(--bg-dark);color:var(--text-main);border:1px solid var(--border-color);border-radius:6px;padding:4px 6px;font-size:11.5px;">
          <option value="2">Thứ 2</option>
          <option value="3">Thứ 3</option>
          <option value="4">Thứ 4</option>
          <option value="5">Thứ 5</option>
          <option value="6">Thứ 6</option>
          <option value="7">Thứ 7</option>
          <option value="8">Chủ nhật</option>
        </select>
        <select class="sim-start" title="Tiết bắt đầu" style="background:var(--bg-dark);color:var(--text-main);border:1px solid var(--border-color);border-radius:6px;padding:4px 6px;font-size:11.5px;">
          ${Array.from({ length: 15 }, (_, i) => `<option value="${i + 1}" ${i + 1 === 1 ? "selected" : ""}>Từ T${i + 1}</option>`).join("")}
        </select>
        <select class="sim-end" title="Tiết kết thúc" style="background:var(--bg-dark);color:var(--text-main);border:1px solid var(--border-color);border-radius:6px;padding:4px 6px;font-size:11.5px;">
          ${Array.from({ length: 15 }, (_, i) => `<option value="${i + 1}" ${i + 1 === 3 ? "selected" : ""}>Đến T${i + 1}</option>`).join("")}
        </select>
        <select class="sim-loai" style="background:var(--bg-dark);color:var(--text-main);border:1px solid var(--border-color);border-radius:6px;padding:4px 6px;font-size:11.5px;">
          <option value="LT">📖 LT</option>
          <option value="TH">🔬 TH</option>
        </select>
      </div>
      <div style="display:flex; gap:6px; align-items:center;">
        <input type="text" class="sim-phong" placeholder="Phòng / Ghi chú (VD: X10.01)" style="flex:1; background:var(--bg-dark); color:var(--text-main); border:1px solid var(--border-color); border-radius:6px; padding:5px 8px; font-size:11.5px;" />
        <button type="button" class="lhp-mini-btn btn-add-sim-slot" style="background:rgba(16,185,129,0.2);color:#34d399;border-color:rgba(16,185,129,0.45);">
          ➕ Thêm ca &amp; Ghim
        </button>
      </div>
    </div>
  `;

  const classesArea = bodyEl.querySelector(".lhp-open-classes-area");
  renderOpenClassesForCourse(classesArea, course, activeIdDot, cachedClasses, bodyEl);

  // Nút tải danh sách lớp thật từ DKHP
  const btnFetchClasses = bodyEl.querySelector(".btn-fetch-course-classes");
  if (btnFetchClasses) {
    btnFetchClasses.addEventListener("click", async () => {
      btnFetchClasses.disabled = true;
      btnFetchClasses.textContent = "⏳ Đang tải từ DKHP...";
      try {
        const raw = await fetchDanhSachLopHocPhan(
          course.maMonHoc,
          activeIdDot,
          course.maHocPhan
        );
        if (raw === null) {
          alert("Chưa đăng nhập DKHP hoặc phiên làm việc đã hết hạn. Vui lòng giữ 1 tab dkhp.iuh.edu.vn đã đăng nhập.");
          return;
        }
        const list = Array.isArray(raw) ? raw : raw.data || raw.Data || [];
        _lhpOpenClassesByCourse[classCacheKey] = list;
        _lhpLastSiSoUpdatedAt[classCacheKey] = new Date().toLocaleTimeString("vi-VN");
        _lhpSiSoCountdownSec = 120;
        saveLhpPlannerState();
        renderExpandedCourseBody(bodyEl, course, activeIdDot);
      } finally {
        if (document.body.contains(btnFetchClasses)) {
          btnFetchClasses.disabled = false;
          btnFetchClasses.textContent = `🔍 ${cachedClasses ? "Quét lại từ DKHP" : "Quét Lớp mở DKHP"}`;
        }
      }
    });
  }

  // Nút ghim môn không cần ca học
  const btnQuickPin = bodyEl.querySelector(".btn-quick-pin-no-slot");
  if (btnQuickPin) {
    btnQuickPin.addEventListener("click", () => {
      pinOrUpdatePlannedCourse(activeIdDot, course, {
        maLHP: course.maHocPhan || course.maMonHoc,
        lopDuKien: "Dự kiến (Chưa xếp ca)",
        nhomTH: null,
        schedules: [],
        source: "ctk",
      });
    });
  }

  const btnUnpin = bodyEl.querySelector(".btn-unpin-course");
  if (btnUnpin && existingPlanned) {
    btnUnpin.addEventListener("click", () => {
      removePlannedItemById(activeIdDot, existingPlanned.id);
    });
  }

  // Bộ xếp ca giả lập + Ghost preview
  const thuEl = bodyEl.querySelector(".sim-thu");
  const startEl = bodyEl.querySelector(".sim-start");
  const endEl = bodyEl.querySelector(".sim-end");
  const loaiEl = bodyEl.querySelector(".sim-loai");
  const phongEl = bodyEl.querySelector(".sim-phong");
  const btnAddSim = bodyEl.querySelector(".btn-add-sim-slot");

  const getSimBlock = () => {
    const col = parseInt(thuEl.value, 10);
    const s = parseInt(startEl.value, 10);
    const e = Math.max(s, parseInt(endEl.value, 10));
    const isLT = loaiEl.value !== "TH";
    return {
      col,
      start: s,
      end: e,
      tenMon: course.tenMonHoc,
      phong: phongEl.value.trim() || "Giả lập",
      giangVien: "Tự xếp",
      isLT,
      nhomTH: isLT ? null : 1,
      maMonHoc: course.maMonHoc,
    };
  };

  if (btnAddSim) {
    btnAddSim.addEventListener("mouseenter", () => {
      _lhpGhostSchedules = [getSimBlock()];
      const bundled = _lhpDataByDotCache[activeIdDot] || { rows: [], schedules: [] };
      renderLopHocPhanDaDangKy(bundled, activeIdDot);
    });
    btnAddSim.addEventListener("mouseleave", () => {
      _lhpGhostSchedules = [];
      const bundled = _lhpDataByDotCache[activeIdDot] || { rows: [], schedules: [] };
      renderLopHocPhanDaDangKy(bundled, activeIdDot);
    });
    btnAddSim.addEventListener("click", () => {
      _lhpGhostSchedules = [];
      const newBlock = getSimBlock();
      const prevSchedules = existingPlanned ? [...(existingPlanned.schedules || [])] : [];
      prevSchedules.push(newBlock);

      pinOrUpdatePlannedCourse(activeIdDot, course, {
        maLHP: existingPlanned?.maLHP || course.maHocPhan || course.maMonHoc,
        lopDuKien: "Lịch tự xếp giả lập",
        nhomTH: newBlock.isLT ? existingPlanned?.nhomTH || null : 1,
        schedules: prevSchedules,
        source: "custom",
      });
    });
  }
}

function renderOpenClassesForCourse(container, course, activeIdDot, classes, bodyEl = null, resetCountdown = false) {
  if (!container) return;
  const codeKey = course.maMonHoc || course.maHocPhan;
  const classCacheKey = `${activeIdDot}_${codeKey}`;

  if (!classes) {
    container.innerHTML = `
      <div style="font-size:11.5px; color:var(--text-muted); padding:6px 2px; line-height:1.5;">
        💡 Nhấn <b>"🔍 Quét Lớp mở DKHP"</b> để lấy lớp thực tế từ trường, hoặc dùng bộ <b>Tự xếp ca học dự kiến</b> bên dưới.
      </div>
    `;
    return;
  }

  if (classes.length === 0) {
    container.innerHTML = `
      <div style="font-size:11.5px; color:#fbbf24; background:rgba(245,158,11,0.1); padding:8px 10px; border-radius:6px; line-height:1.5;">
        ⚠️ Hiện tại cổng DKHP chưa mở lớp học phần nào cho môn này ở đợt đang chọn.<br/>
        👉 Bạn có thể dùng bộ <b>Tự xếp ca học dự kiến</b> bên dưới!
      </div>
    `;
    return;
  }

  const plannedList = _lhpPlannedByDot[activeIdDot] || [];
  const regRows = _lhpDataByDotCache[activeIdDot]?.rows || [];
  const currentRegRow = findRegisteredRowForCourse(course, regRows);
  const currentRegMaLHP = currentRegRow
    ? String(currentRegRow.MaLopHocPhan || currentRegRow.MaLHP || "").trim()
    : "";
  const currentRegNhomTH = currentRegRow
    ? Number(currentRegRow.MaNhomThucHanh || 0) || 0
    : 0;
  const existingPlanned = plannedList.find(
    (p) => p.maMonHoc === course.maMonHoc || p.maHocPhan === course.maHocPhan
  );
  const existingRel = existingPlanned
    ? classifyPlannedAgainstRegistered(existingPlanned, regRows)
    : null;
  const hasActiveSwapOnCourse = existingRel?.mode === "swap_preview";

  const lastUpdated = _lhpLastSiSoUpdatedAt[classCacheKey] || new Date().toLocaleTimeString("vi-VN");
  const mm = String(Math.floor(_lhpSiSoCountdownSec / 60)).padStart(2, "0");
  const ss = String(_lhpSiSoCountdownSec % 60).padStart(2, "0");

  container.innerHTML = `
    <!-- Thanh trạng thái Sĩ số & Tự động Refresh mỗi 2 phút (120s) -->
    <div style="
      display:flex;
      justify-content:space-between;
      align-items:center;
      flex-wrap:wrap;
      gap:6px;
      background:rgba(15,23,42,0.75);
      border:1px solid var(--border-color);
      border-radius:7px;
      padding:6px 10px;
      margin-bottom:8px;
      font-size:11px;
    ">
      <div style="display:flex; align-items:center; gap:6px; color:var(--text-muted); flex-wrap:wrap;">
        <span>👥 <b>${classes.length} lớp</b></span>
        <span>&bull; Cập nhật: <b class="lhp-siso-status-note" style="color:var(--text-main);">${escapeHtml(lastUpdated)}</b></span>
      </div>
      <div style="display:flex; align-items:center; gap:8px;">
        <label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer; color:#60a5fa; font-weight:600;" title="Tự động quét lại sĩ số lớp mỗi 2 phút (120 giây)">
          <input type="checkbox" class="chk-auto-siso" ${_lhpSiSoAutoRefreshEnabled ? "checked" : ""} style="accent-color:#3b82f6; cursor:pointer;" />
          <span>⏱️ Auto 2p (<span class="lhp-siso-countdown" style="font-family:monospace;">${mm}:${ss}</span>)</span>
        </label>
        <button type="button" class="lhp-mini-btn btn-manual-refresh-siso" style="padding:2px 7px; font-size:10.5px;" title="Làm mới sĩ số ngay lập tức">
          🔄 Sĩ số
        </button>
      </div>
    </div>
    <div class="lhp-classes-items-wrap"></div>
  `;

  const chkAuto = container.querySelector(".chk-auto-siso");
  if (chkAuto) {
    chkAuto.addEventListener("change", () => {
      _lhpSiSoAutoRefreshEnabled = chkAuto.checked;
    });
  }

  const btnManualRefresh = container.querySelector(".btn-manual-refresh-siso");
  if (btnManualRefresh) {
    btnManualRefresh.addEventListener("click", async () => {
      btnManualRefresh.disabled = true;
      btnManualRefresh.textContent = "⏳...";
      try {
        await refreshCourseSiSo(course, activeIdDot, bodyEl || container.parentElement);
      } finally {
        if (document.body.contains(btnManualRefresh)) {
          btnManualRefresh.disabled = false;
          btnManualRefresh.textContent = "🔄 Sĩ số";
        }
      }
    });
  }

  if (bodyEl) {
    startOrUpdateSiSoAutoRefreshTimer(bodyEl, course, activeIdDot, resetCountdown);
  }

  const listWrap = container.querySelector(".lhp-classes-items-wrap");

  classes.forEach((cls, clsIdx) => {
    const idEncrypted = cls.IdLopHocPhanString || cls.IDLopHocPhanEncrypted || cls.Id || "";
    const maLHP = cls.MaLopHocPhan || cls.MaLHP || "";
    const lopDK = cls.LopDuKien || cls.LopHocDuKien || cls.TenLop || "";
    const siSoNum = Number(cls.SiSoDangKy ?? cls.SoLuongDangKy ?? 0);
    const tongSoNum = Number(cls.SiSoToiDa ?? cls.SoLuongToiDa ?? 80);
    const trangThai = cls.TrangThaiLopHocPhan || cls.TrangThai || "";

    const pct = tongSoNum > 0 ? Math.min(100, Math.round((siSoNum / tongSoNum) * 100)) : 0;
    const conTrong = Math.max(0, tongSoNum - siSoNum);
    const isFull = siSoNum >= tongSoNum;
    const isNearFull = !isFull && pct >= 80;

    const capColor = isFull ? "#f87171" : isNearFull ? "#fbbf24" : "#34d399";
    const capBg = isFull
      ? "rgba(239,68,68,0.16)"
      : isNearFull
      ? "rgba(245,158,11,0.16)"
      : "rgba(16,185,129,0.15)";

    let deltaHtml = "";
    if (cls._prevSiSo !== undefined && cls._prevSiSo !== siSoNum) {
      const diff = siSoNum - cls._prevSiSo;
      deltaHtml =
        diff > 0
          ? `<span style="color:#f87171;font-weight:700;font-size:10px;margin-left:4px;" title="Tăng ${diff} SV vừa đăng ký">▲+${diff}</span>`
          : `<span style="color:#34d399;font-weight:700;font-size:10px;margin-left:4px;" title="Giảm ${Math.abs(diff)} SV vừa hủy">▼${diff}</span>`;
    }

    const isSelected = existingPlanned && existingPlanned.maLHP === maLHP;
    const isRegThisClass = Boolean(currentRegRow && currentRegMaLHP === maLHP);
    const rawDetail = idEncrypted ? _lhpClassDetailCache[idEncrypted] : null;

    // Tìm danh sách các Tổ Thực Hành (NhomThucHanh > 0) nếu đã tải chi tiết lịch
    const thGroups = [];
    if (Array.isArray(rawDetail)) {
      rawDetail.forEach((s) => {
        const g = Number(s.NhomThucHanh || 0);
        if (g > 0 && !thGroups.includes(g)) thGroups.push(g);
      });
      thGroups.sort((a, b) => a - b);
    }

    let selectedNhomTH = isSelected
      ? existingPlanned.nhomTH
      : isRegThisClass && currentRegNhomTH > 0
      ? currentRegNhomTH
      : thGroups.length > 0
      ? thGroups[0]
      : 0;

    const itemEl = document.createElement("div");

    const buildClassContent = () => {
      const isExactRegMatch =
        isRegThisClass &&
        (thGroups.length === 0 || Number(selectedNhomTH || 0) === currentRegNhomTH);
      const isSelectedExactGroup =
        Boolean(isSelected) &&
        (thGroups.length === 0 ||
          Number(existingPlanned?.nhomTH || 0) === Number(selectedNhomTH || 0));

      itemEl.className = [
        "lhp-class-option",
        isRegThisClass ? "is-registered-current" : "",
        isSelected && !isExactRegMatch
          ? currentRegRow
            ? "is-swap-selected"
            : "selected"
          : "",
      ]
        .filter(Boolean)
        .join(" ");

      const parsedBlocks = Array.isArray(rawDetail)
        ? parseRawScheduleList(rawDetail, course.tenMonHoc, "#38BDF8", selectedNhomTH, {
            maMonHoc: course.maMonHoc,
            maHocPhan: course.maHocPhan,
            maLHP,
          })
        : [];

      const schedLines = parsedBlocks.map((b) => {
        const thuLabel = b.col === 8 ? "Chủ nhật" : `Thứ ${b.col}`;
        const badgeType = b.isLT
          ? `<span style="background:rgba(59,130,246,0.2);color:#60a5fa;padding:1px 5px;border-radius:4px;font-weight:700;font-size:10px;">📖 LT</span>`
          : `<span style="background:rgba(16,185,129,0.2);color:#34d399;padding:1px 5px;border-radius:4px;font-weight:700;font-size:10px;">🔬 TH Tổ ${b.nhomTH || selectedNhomTH || 1}</span>`;
        return `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; padding:3px 0; border-bottom:1px dashed rgba(255,255,255,0.05);">
            <div>
              ${badgeType}
              <b style="color:var(--text-main); margin-left:4px;">${thuLabel} (Tiết ${b.start}–${b.end})</b>
              &bull; 📍 <span style="color:#fbbf24;">${escapeHtml(b.phong || "?")}</span>
            </div>
            <div style="color:var(--text-main); font-weight:600; white-space:nowrap;">
              👨‍🏫 ${escapeHtml(b.giangVien || "Chưa phân công")}
            </div>
          </div>
        `;
      });

      let pinBtnLabel = "📌 Ghim lớp này";
      let pinBtnStyle = "";
      let pinBtnDisabledAttr = "";
      if (isExactRegMatch) {
        if (hasActiveSwapOnCourse) {
          pinBtnLabel = "↩ Giữ lớp đang học";
          pinBtnStyle = "background:rgba(59,130,246,0.2);color:#93c5fd;border-color:rgba(96,165,250,0.45);";
        } else {
          pinBtnLabel = "✓ Lớp đang học";
          pinBtnStyle = "background:rgba(59,130,246,0.14);color:#93c5fd;border-color:rgba(96,165,250,0.3);";
          pinBtnDisabledAttr = "disabled";
        }
      } else if (currentRegRow) {
        if (isSelectedExactGroup) {
          pinBtnLabel = "⇄ Đang ướm đổi (Cập nhật)";
          pinBtnStyle = "background:rgba(14,165,233,0.24);color:#7dd3fc;border-color:rgba(56,189,248,0.65);";
        } else if (isRegThisClass && selectedNhomTH) {
          pinBtnLabel = `⇄ Ướm đổi sang Tổ ${selectedNhomTH}`;
          pinBtnStyle = "background:rgba(14,165,233,0.16);color:#38bdf8;border-color:rgba(56,189,248,0.5);";
        } else {
          pinBtnLabel = "⇄ Ghim ướm đổi";
          pinBtnStyle = "background:rgba(14,165,233,0.16);color:#38bdf8;border-color:rgba(56,189,248,0.5);";
        }
      } else if (isSelectedExactGroup) {
        pinBtnLabel = "✅ Đang ghim (Cập nhật)";
        pinBtnStyle = "background:rgba(16,185,129,0.25);color:#34d399;";
      }

      const regClassBadgeHtml = isRegThisClass
        ? `<span style="background:rgba(59,130,246,0.22);color:#93c5fd;border:1px solid rgba(96,165,250,0.45);padding:1px 6px;border-radius:99px;font-size:10px;font-weight:700;margin-left:5px;white-space:nowrap;">Đang ĐK${currentRegNhomTH ? ` · Tổ ${currentRegNhomTH}` : ""}</span>`
        : "";

      itemEl.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
          <div style="font-size:12px; font-weight:700; color:var(--text-main); display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
            <span style="color:var(--text-muted); font-size:11px;">#${clsIdx + 1}</span>
            <span style="font-family:monospace; color:#60a5fa; margin-left:3px;">${escapeHtml(maLHP)}</span>
            ${lopDK ? `<span style="color:var(--text-muted);margin:0 3px;">&mdash;</span><span style="color:#f8fafc;">${escapeHtml(lopDK)}</span>` : ""}
            ${regClassBadgeHtml}
          </div>
          <div style="display:flex; align-items:center; gap:5px;">
            <span style="background:${capBg}; color:${capColor}; border:1px solid ${capColor}55; padding:2px 7px; border-radius:99px; font-size:11px; font-weight:700;">
              👥 ${siSoNum}/${tongSoNum} (${isFull ? "Hết chỗ" : `Còn ${conTrong}`})${deltaHtml}
            </span>
          </div>
        </div>

        <!-- Thanh tiến độ Sĩ số lớp -->
        <div style="width:100%; height:5px; background:rgba(255,255,255,0.08); border-radius:99px; overflow:hidden; margin-top:6px;">
          <div style="width:${pct}%; height:100%; background:${capColor}; transition:width 0.3s ease;"></div>
        </div>

        ${
          rawDetail
            ? `
              <div style="font-size:11px; color:var(--text-muted); margin-top:6px; line-height:1.45;">
                ${schedLines.join("") || "Chưa có thông tin tiết học"}
              </div>
              ${
                thGroups.length > 0
                  ? `<div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap; margin-top:8px;">
                      <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                        <span style="font-size:11px; color:var(--text-muted);">Chọn Tổ TH:</span>
                        ${thGroups
                          .map(
                            (g) =>
                              `<button type="button" class="lhp-th-pill ${Number(selectedNhomTH) === g ? "active" : ""}" data-th="${g}">Tổ ${g}${isRegThisClass && currentRegNhomTH === g ? " (ĐK)" : ""}</button>`
                          )
                          .join("")}
                      </div>
                      <button type="button" class="lhp-mini-btn btn-pin-this-class" ${pinBtnDisabledAttr} style="${pinBtnStyle}">
                        ${pinBtnLabel}
                      </button>
                    </div>`
                  : `<div style="display:flex; justify-content:flex-end; margin-top:8px;">
                      <button type="button" class="lhp-mini-btn btn-pin-this-class" ${pinBtnDisabledAttr} style="${pinBtnStyle}">
                        ${pinBtnLabel}
                      </button>
                    </div>`
              }
            `
            : `
              <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px;">
                <span style="font-size:11px; color:var(--text-muted);">Trạng thái: ${escapeHtml(trangThai || "Đang mở")}</span>
                <button type="button" class="lhp-mini-btn btn-load-class-detail">📅 Xem GV, Giờ học &amp; Tổ TH</button>
              </div>
            `
        }
      `;

      // Sự kiện tải chi tiết lịch của lớp
      const btnDetail = itemEl.querySelector(".btn-load-class-detail");
      if (btnDetail && idEncrypted) {
        btnDetail.addEventListener("click", async () => {
          btnDetail.disabled = true;
          btnDetail.textContent = "⏳ Đang tải lịch...";
          try {
            const detailData = await fetchChiTietLopHocPhan(idEncrypted, -1);
            if (detailData && !detailData.serverBusy) {
              const list =
                detailData.ListLichHoc || (Array.isArray(detailData) ? detailData : []);
              _lhpClassDetailCache[idEncrypted] = list;
              saveLhpPlannerState();
              renderOpenClassesForCourse(container, course, activeIdDot, classes, bodyEl, false);
            }
          } finally {
            if (document.body.contains(btnDetail)) {
              btnDetail.disabled = false;
              btnDetail.textContent = "📅 Xem GV, Giờ học & Tổ TH";
            }
          }
        });
      }

      // Sự kiện đổi Tổ TH
      itemEl.querySelectorAll(".lhp-th-pill").forEach((pill) => {
        pill.addEventListener("click", () => {
          selectedNhomTH = parseInt(pill.getAttribute("data-th") || "0", 10);
          buildClassContent();
        });
      });

      // Hover Ghost Preview
      if (parsedBlocks.length > 0 && !isExactRegMatch) {
        itemEl.onmouseenter = () => {
          _lhpGhostSchedules = parsedBlocks;
          const bundled = _lhpDataByDotCache[activeIdDot] || { rows: [], schedules: [] };
          renderLopHocPhanDaDangKy(bundled, activeIdDot);
        };
        itemEl.onmouseleave = () => {
          _lhpGhostSchedules = [];
          const bundled = _lhpDataByDotCache[activeIdDot] || { rows: [], schedules: [] };
          renderLopHocPhanDaDangKy(bundled, activeIdDot);
        };
      } else {
        itemEl.onmouseenter = null;
        itemEl.onmouseleave = null;
      }

      // Nút Ghim lớp / Ướm đổi / Khôi phục lớp đang học
      const btnPinClass = itemEl.querySelector(".btn-pin-this-class");
      if (btnPinClass) {
        btnPinClass.addEventListener("click", () => {
          _lhpGhostSchedules = [];
          if (isExactRegMatch && existingPlanned) {
            removePlannedItemById(activeIdDot, existingPlanned.id);
            return;
          }
          pinOrUpdatePlannedCourse(activeIdDot, course, {
            maLHP,
            idEncrypted,
            lopDuKien: lopDK || "Lớp mở DKHP",
            nhomTH: selectedNhomTH || null,
            schedules: parsedBlocks,
            source: "dkhp",
          });
        });
      }
    };

    buildClassContent();
    listWrap.appendChild(itemEl);
  });
}

function pinOrUpdatePlannedCourse(activeIdDot, course, classPayload) {
  if (!_lhpPlannedByDot[activeIdDot]) _lhpPlannedByDot[activeIdDot] = [];
  const list = _lhpPlannedByDot[activeIdDot];

  const split = getCourseLtThCredits(
    course.ctkHp || course,
    course.soTC,
    classPayload.schedules
  );

  const idx = list.findIndex(
    (p) => p.maMonHoc === course.maMonHoc || p.maHocPhan === course.maHocPhan
  );

  const newItem = {
    id: idx >= 0 ? list[idx].id : `plan_${course.maMonHoc}_${Date.now()}`,
    maMonHoc: course.maMonHoc,
    maHocPhan: course.maHocPhan,
    maLHP: classPayload.maLHP || course.maHocPhan || course.maMonHoc,
    idEncrypted: classPayload.idEncrypted || "",
    tenMonHoc: course.tenMonHoc,
    lopDuKien: classPayload.lopDuKien || "Dự kiến",
    soTC: course.soTC,
    tcLT: split.tcLT,
    tcTH: split.tcTH,
    nhomTH: classPayload.nhomTH,
    schedules: classPayload.schedules || [],
    source: classPayload.source || "ctk",
  };

  if (idx >= 0) {
    list[idx] = newItem;
  } else {
    list.push(newItem);
  }

  saveLhpPlannerState();
  refreshLhpPlannerView(activeIdDot);
  if (_ctkCache) renderChuongTrinhKhung(_ctkCache);
}

// =============================================================================
// LHP — TAB CONTROLLER & SỰ KIỆN TƯƠNG TÁC
// =============================================================================

function initLhpSemesterSelect() {
  if (_lhpSelectBound) return;
  const selectEl = document.getElementById("lhp-semester-select");
  if (!selectEl) return;
  _lhpSelectBound = true;

  selectEl.addEventListener("change", () => {
    const selectedDot = selectEl.value;
    if (selectedDot) {
      chrome.storage.local.set({ iuh_lhp_selected_dot: selectedDot });
      loadLhpTab(false, selectedDot);
    }
  });

  // Nút chuyển nhanh sang Chương trình khung để Clip môn
  const btnGotoCtk = document.getElementById("btn-goto-ctk-from-clipboard");
  if (btnGotoCtk) {
    btnGotoCtk.addEventListener("click", () => {
      const navCtk = document.getElementById("nav-ctk");
      if (navCtk) navCtk.click();
    });
  }

  // Bộ chọn nguồn môn học (Clipboard / Gợi ý / Tất cả)
  const sourceTabs = document.querySelectorAll("#lhp-source-tabs .lhp-source-tab");
  sourceTabs.forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      sourceTabs.forEach((b) => b.classList.remove("active"));
      tabBtn.classList.add("active");
      _lhpActiveSourceTab = tabBtn.getAttribute("data-source") || "pinned";
      renderLhpLeftCourseList(getActiveLhpDot());
    });
  });

  // Ô tìm kiếm môn bên trái
  const searchInput = document.getElementById("lhp-course-search");
  const clearSearchBtn = document.getElementById("lhp-course-search-clear");
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      if (clearSearchBtn) {
        clearSearchBtn.style.display = searchInput.value ? "block" : "none";
      }
      renderLhpLeftCourseList(getActiveLhpDot());
    });
  }
  if (clearSearchBtn && searchInput) {
    clearSearchBtn.addEventListener("click", () => {
      searchInput.value = "";
      clearSearchBtn.style.display = "none";
      renderLhpLeftCourseList(getActiveLhpDot());
    });
  }

  const hidePassedChk = document.getElementById("lhp-hide-passed-chk");
  if (hidePassedChk) {
    hidePassedChk.addEventListener("change", () => {
      renderLhpLeftCourseList(getActiveLhpDot());
    });
  }

  const hinhThucEl = document.getElementById("lhp-hinhthuc-select");
  if (hinhThucEl) {
    hinhThucEl.addEventListener("change", () => {
      renderLhpLeftCourseList(getActiveLhpDot());
    });
  }

  // Nút Quét DS môn mở từ DKHP
  const btnFetchOpen = document.getElementById("btn-fetch-open-courses");
  if (btnFetchOpen) {
    btnFetchOpen.addEventListener("click", async () => {
      if (_isFetchingLhp) return;
      if (!DKHP_OPEN_COURSES_ENDPOINT_VERIFIED) {
        alert(
          "Tính năng quét danh sách môn mở toàn đợt đang tạm tắt để bảo vệ phiên đăng nhập (endpoint chưa được xác minh).\n\nHãy dùng danh sách Chương trình khung, rồi bấm \"Quét Lớp mở của môn này\" cho từng môn."
        );
        return;
      }
      const dot = getActiveLhpDot();
      const hinhThuc = hinhThucEl ? hinhThucEl.value : "1";
      btnFetchOpen.disabled = true;
      btnFetchOpen.textContent = "⏳ Đang quét DKHP...";
      try {
        const res = await fetchDanhSachMonHocPhanDangKy(dot, hinhThuc);
        if (res === null) {
          alert("Lỗi xác thực: Vui lòng đăng nhập dkhp.iuh.edu.vn trước khi quét.");
        } else {
          const list = Array.isArray(res) ? res : res.data || res.Data || [];
          _lhpOpenCoursesByDot[`${dot}_${hinhThuc}`] = list;
          saveLhpPlannerState();
          renderLhpLeftCourseList(dot);
          if (list.length === 0) {
            alert(
              `Cổng DKHP hiện trả về 0 môn mở cho ${getDotTextById(dot)}. Hệ thống đã tự động giữ danh sách Chương trình khung để bạn xếp lịch trước!`
            );
          }
        }
      } finally {
        btnFetchOpen.disabled = false;
        btnFetchOpen.textContent = "⚡ Quét lớp mở DKHP";
      }
    });
  }

  // Nút Copy toàn bộ Mã LHP dự kiến
  const btnCopyAll = document.getElementById("btn-copy-planned-lhp");
  if (btnCopyAll) {
    btnCopyAll.addEventListener("click", () => {
      const dot = getActiveLhpDot();
      const planned = _lhpPlannedByDot[dot] || [];
      const reg = _lhpDataByDotCache[dot]?.rows || [];
      const codes = [
        ...planned.map((p) => p.maLHP || p.maHocPhan || p.maMonHoc),
        ...reg.map((r) => r.MaLopHocPhan || r.MaLHP),
      ].filter(Boolean);

      if (codes.length === 0) {
        alert("Chưa có Mã LHP nào trong học kỳ này để sao chép.");
        return;
      }
      navigator.clipboard.writeText(codes.join("\n"));
      const oldHtml = btnCopyAll.innerHTML;
      btnCopyAll.innerHTML = `<span class="icon">✅</span> Đã copy (${codes.length} mã)`;
      setTimeout(() => (btnCopyAll.innerHTML = oldHtml), 1800);
    });
  }

  // Nút Clear lịch dự kiến (All) nhưng giữ nguyên danh sách môn trong Clipboard
  const btnClearPlanned = document.getElementById("btn-clear-planned-lhp");
  if (btnClearPlanned) {
    btnClearPlanned.addEventListener("click", () => {
      const dot = getActiveLhpDot();
      clearAllPlannedSchedulesKeepClipboard(dot);
    });
  }

  // Nút Mở Trung tâm Tự động Đăng ký trên cổng DKHP
  const btnOpenAutoReg = document.getElementById("btn-open-autoreg-modal");
  if (btnOpenAutoReg) {
    btnOpenAutoReg.addEventListener("click", () => {
      openLhpAutoRegModal(null);
    });
  }

  const btnClipboardAutoReg = document.getElementById("btn-clipboard-autoreg");
  if (btnClipboardAutoReg) {
    btnClipboardAutoReg.addEventListener("click", () => {
      openLhpAutoRegModal(null);
    });
  }

  initLhpAutoRegModalControls();

  // Nút Mô phỏng GPA kỳ này (Liên thông sang tab Kết quả học tập)
  const btnSimGpa = document.getElementById("btn-sim-planned-gpa");
  if (btnSimGpa) {
    btnSimGpa.addEventListener("click", () => {
      const dot = getActiveLhpDot();
      const planned = _lhpPlannedByDot[dot] || [];
      const reg = _lhpDataByDotCache[dot]?.rows || [];
      if (planned.length === 0 && reg.length === 0) {
        alert("Hãy ghim ít nhất 1 môn dự kiến ở cột bên trái trước khi đẩy sang Bảng điểm mô phỏng GPA!");
        return;
      }
      if (typeof window.pushPlannedCoursesToGradeSimulator === "function") {
        window.pushPlannedCoursesToGradeSimulator(
          dot,
          getDotTextById(dot),
          planned,
          reg
        );
      }
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initLhpSemesterSelect);
} else {
  initLhpSemesterSelect();
}

function renderSemesterOptions(dots, activeIdDot) {
  const selectEl = document.getElementById("lhp-semester-select");
  if (!selectEl || !Array.isArray(dots) || dots.length === 0) return;

  selectEl.innerHTML = "";
  dots.forEach((dot) => {
    const opt = document.createElement("option");
    opt.value = dot.value;
    opt.textContent = dot.text;
    if (dot.value === String(activeIdDot)) {
      opt.selected = true;
    }
    selectEl.appendChild(opt);
  });
  selectEl.value = String(activeIdDot);
}

async function loadLhpTab(forceRefresh = false, targetIdDot = null) {
  initLhpSemesterSelect();
  if (_isFetchingLhp) {
    console.warn("[DKHP] Đang tải dữ liệu LHP, bỏ qua thao tác trùng lặp để tránh xung đột session.");
    return;
  }

  const selectEl = document.getElementById("lhp-semester-select");
  const refreshBtn = document.getElementById("btn-refresh-lhp");
  const loadingEl = document.getElementById("lhp-loading");
  const authGateEl = document.getElementById("lhp-auth-gate");
  const tableSectionEl = document.getElementById("lhp-table-section");
  const placeholderEl = document.getElementById("lhp-placeholder");

  function showOnly(el) {
    [loadingEl, authGateEl, tableSectionEl, placeholderEl].forEach((e) => {
      if (e) e.style.display = "none";
    });
    if (el) el.style.display = "block";
  }

  if (!_lhpDotsCache) {
    _lhpDotsCache = getDanhSachDotDangKy();
  }

  // 1. Đồng bộ định danh TKSV đang đăng nhập trên DKHP & thực thi cô lập kho dữ liệu theo MSSV
  await queryActiveProfileFromOpenDkhpTab(false);

  // 2. Đọc toàn bộ state từ chrome.storage.local
  const stored = await new Promise((resolve) =>
    chrome.storage.local.get(
      [
        "iuh_lhp_owner_mssv",
        "iuh_ctk_owner_mssv",
        "iuh_dkhp_active_profile",
        "iuh_lhp_selected_dot",
        "iuh_lhp_data_by_dot",
        "iuh_lhp_planned_by_dot",
        "iuh_lhp_custom_rates_by_dot",
        "iuh_lhp_lt_th_overrides",
        "iuh_lhp_open_courses_by_dot",
        "iuh_lhp_open_classes_by_course",
        "iuh_lhp_class_detail_cache",
        "iuh_ctk_data",
      ],
      resolve
    )
  );

  const storedOwner = String(stored.iuh_lhp_owner_mssv || "").trim();
  const storedCtkOwner = String(stored.iuh_ctk_owner_mssv || "").trim();
  const ownerSwitched = Boolean(storedOwner && storedOwner !== _activeOwnerMssv);

  if (stored.iuh_dkhp_active_profile?.mssv) {
    _activeDkhpProfile = stored.iuh_dkhp_active_profile;
    updateActiveAccountBadgeUI(_activeDkhpProfile);
  }

  if (ownerSwitched) {
    resetInMemoryWorkspaceForOwner(storedOwner, null);
  } else if (storedOwner && !_activeOwnerMssv) {
    _activeOwnerMssv = storedOwner;
  }

  const ctkMatchesOwner =
    !_activeOwnerMssv || !storedCtkOwner || storedCtkOwner === _activeOwnerMssv;
  if (stored.iuh_ctk_data && !_ctkCache && ctkMatchesOwner) {
    _ctkCache = stored.iuh_ctk_data;
    _ctkOwnerMssv = storedCtkOwner || _activeOwnerMssv || "";
    buildCtkIndex(_ctkCache);
  }

  // Nạp trực tiếp từ storage theo chủ sở hữu hiện tại (KHÔNG gộp đè RAM cũ lên storage mới)
  if (stored.iuh_lhp_data_by_dot) {
    _lhpDataByDotCache = ownerSwitched
      ? { ...stored.iuh_lhp_data_by_dot }
      : { ...stored.iuh_lhp_data_by_dot, ..._lhpDataByDotCache };
  }
  if (stored.iuh_lhp_planned_by_dot !== undefined) {
    _lhpPlannedByDot = stored.iuh_lhp_planned_by_dot || {};
  }
  if (stored.iuh_lhp_custom_rates_by_dot) {
    _lhpCustomRatesByDot = ownerSwitched
      ? { ...stored.iuh_lhp_custom_rates_by_dot }
      : { ...stored.iuh_lhp_custom_rates_by_dot, ..._lhpCustomRatesByDot };
  }
  if (stored.iuh_lhp_lt_th_overrides) {
    _lhpLtThSplitOverrides = ownerSwitched
      ? { ...stored.iuh_lhp_lt_th_overrides }
      : { ...stored.iuh_lhp_lt_th_overrides, ..._lhpLtThSplitOverrides };
  }
  if (stored.iuh_lhp_open_courses_by_dot && !ownerSwitched) {
    _lhpOpenCoursesByDot = { ...stored.iuh_lhp_open_courses_by_dot, ..._lhpOpenCoursesByDot };
  }
  if (stored.iuh_lhp_open_classes_by_course && !ownerSwitched) {
    _lhpOpenClassesByCourse = { ...stored.iuh_lhp_open_classes_by_course, ..._lhpOpenClassesByCourse };
    Object.keys(_lhpOpenClassesByCourse).forEach((k) => {
      const list = _lhpOpenClassesByCourse[k];
      if (Array.isArray(list) && list.some((c) => c && c._isMock)) delete _lhpOpenClassesByCourse[k];
    });
  }
  if (stored.iuh_lhp_class_detail_cache) {
    _lhpClassDetailCache = { ...stored.iuh_lhp_class_detail_cache, ..._lhpClassDetailCache };
  }

  if (_ctkCache) {
    sanitizePlannedCoursesAgainstCtk(_ctkCache, _activeOwnerMssv);
  }

  let activeIdDot = targetIdDot;
  if (!activeIdDot) {
    if (
      stored.iuh_lhp_selected_dot &&
      _lhpDotsCache.some((d) => String(d.value) === String(stored.iuh_lhp_selected_dot))
    ) {
      activeIdDot = String(stored.iuh_lhp_selected_dot);
    } else if (
      selectEl &&
      selectEl.value &&
      _lhpDotsCache.some((d) => String(d.value) === String(selectEl.value))
    ) {
      activeIdDot = String(selectEl.value);
    } else {
      const cachedDots = Object.keys(_lhpDataByDotCache);
      activeIdDot = cachedDots.length > 0 ? cachedDots[0] : "64";
    }
  } else {
    activeIdDot = String(activeIdDot);
  }

  chrome.storage.local.set({ iuh_lhp_selected_dot: activeIdDot });
  renderSemesterOptions(_lhpDotsCache, activeIdDot);

  const dotObj = _lhpDotsCache.find((d) => String(d.value) === activeIdDot);
  const dotText = dotObj ? dotObj.text : `Đợt ${activeIdDot}`;

  const cachedRows = _lhpDataByDotCache[activeIdDot]?.rows;
  if (!forceRefresh && Array.isArray(cachedRows) && cachedRows.length > 0) {
    showOnly(tableSectionEl);
    refreshLhpPlannerView(activeIdDot);
    return;
  }

  if (forceRefresh) {
    console.log(`[DKHP] forceRefresh = true: Đồng bộ lại danh sách LHP đợt ${activeIdDot} (giữ nguyên cache Clipboard)...`);
  }

  _isFetchingLhp = true;
  if (refreshBtn) refreshBtn.disabled = true;
  if (selectEl) selectEl.disabled = true;
  showOnly(loadingEl);

  const loadingTextEl = loadingEl ? loadingEl.querySelector("p") : null;
  if (loadingTextEl) {
    loadingTextEl.textContent = `⏳ Đang tải danh sách môn học (${dotText})...`;
  }

  try {
    const bundledData = await fetchFullLhpDataForDot(
      activeIdDot,
      (idx, total, tenMon) => {
        if (loadingTextEl) {
          loadingTextEl.textContent = `⏳ Đang tải lịch học (${idx}/${total}): ${tenMon}...`;
        }
      },
      forceRefresh
    );

    if (bundledData === null) {
      console.warn(`[DKHP] Không tải được dữ liệu mới từ máy chủ cho đợt ${activeIdDot}. Sử dụng dữ liệu hiện có.`);
      showOnly(tableSectionEl);
      refreshLhpPlannerView(activeIdDot);
      return;
    }

    if (forceRefresh) {
      const freshDetailStored = await new Promise((resolve) =>
        chrome.storage.local.get("iuh_lhp_class_detail_cache", resolve)
      );
      if (freshDetailStored?.iuh_lhp_class_detail_cache) {
        _lhpClassDetailCache = {
          ..._lhpClassDetailCache,
          ...freshDetailStored.iuh_lhp_class_detail_cache,
        };
      }
    }

    if (bundledData.profile?.mssv) {
      await reconcileDashboardWorkspaceWithMssv(bundledData.profile);
    }

    _lhpDataByDotCache[activeIdDot] = bundledData;
    chrome.storage.local.set({
      iuh_lhp_data_by_dot: _lhpDataByDotCache,
      iuh_lhp_data: bundledData.rows,
    });
    saveLhpPlannerState();

    showOnly(tableSectionEl);
    refreshLhpPlannerView(activeIdDot);
  } catch (err) {
    console.error("[DKHP] Lỗi fetch LHP cho đợt", activeIdDot, err);
    showOnly(tableSectionEl);
    refreshLhpPlannerView(activeIdDot);
  } finally {
    _isFetchingLhp = false;
    if (refreshBtn) refreshBtn.disabled = false;
    if (selectEl) selectEl.disabled = false;
  }
}

// =============================================================================
// LHP — TRUNG TÂM TỰ ĐỘNG ĐĂNG KÝ HỌC PHẦN (AUTO-ĐKHP & SNIPER ENGINE)
// =============================================================================

function appendAutoRegLog(message, level = "info") {
  const box = document.getElementById("lhp-autoreg-log-box");
  if (!box) return;
  const timeStr = new Date().toLocaleTimeString("vi-VN", { hour12: false });
  const color =
    level === "ok"
      ? "#34d399"
      : level === "err"
      ? "#f87171"
      : level === "warn"
      ? "#fbbf24"
      : "#93c5fd";
  const line = document.createElement("div");
  line.style.cssText = `padding: 2px 0; border-bottom: 1px dashed rgba(255,255,255,0.05); color: ${color};`;
  line.innerHTML = `<span style="color:#64748b;">[${timeStr}]</span> ${escapeHtml(message)}`;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

function updateAutoRegRowBadge(plannedId) {
  const badge = document.querySelector(
    `.autoreg-status-pill[data-id="${CSS.escape(String(plannedId))}"]`
  );
  if (!badge) return;
  const st = _autoRegStatusByCourseId[plannedId] || {
    state: "idle",
    msg: "⏸️ Chờ lệnh",
  };
  badge.textContent = st.msg;
  if (st.state === "ok") {
    badge.style.background = "rgba(16,185,129,0.2)";
    badge.style.color = "#34d399";
    badge.style.borderColor = "rgba(16,185,129,0.45)";
  } else if (st.state === "running") {
    badge.style.background = "rgba(59,130,246,0.2)";
    badge.style.color = "#60a5fa";
    badge.style.borderColor = "rgba(59,130,246,0.45)";
  } else if (st.state === "wait") {
    badge.style.background = "rgba(245,158,11,0.18)";
    badge.style.color = "#fbbf24";
    badge.style.borderColor = "rgba(245,158,11,0.45)";
  } else if (st.state === "err") {
    badge.style.background = "rgba(239,68,68,0.18)";
    badge.style.color = "#f87171";
    badge.style.borderColor = "rgba(239,68,68,0.45)";
  } else {
    badge.style.background = "rgba(148,163,184,0.12)";
    badge.style.color = "#94a3b8";
    badge.style.borderColor = "rgba(148,163,184,0.28)";
  }
}

function updateAutoRegButtonsUI() {
  const btnNow = document.getElementById("btn-autoreg-run-now");
  const btnSniper = document.getElementById("btn-autoreg-toggle-sniper");
  if (btnNow) {
    btnNow.disabled = _autoRegIsRunning;
    btnNow.innerHTML = _autoRegIsRunning
      ? "⏳ Đang gửi lệnh ĐK..."
      : "⚡ Đăng ký ngay (Direct API Siêu tốc)";
  }
  if (btnSniper) {
    if (_autoRegSniperTimerId) {
      btnSniper.innerHTML = `⏹️ Dừng Canh Slot (Thử lại sau ${_autoRegSniperRemainSec}s)`;
      btnSniper.style.background = "rgba(239, 68, 68, 0.22)";
      btnSniper.style.color = "#f87171";
      btnSniper.style.borderColor = "rgba(239, 68, 68, 0.5)";
    } else {
      btnSniper.innerHTML = "🎯 Bật Canh Slot / Tự động thử lại";
      btnSniper.style.background = "rgba(245, 158, 11, 0.18)";
      btnSniper.style.color = "#fbbf24";
      btnSniper.style.borderColor = "rgba(245, 158, 11, 0.45)";
    }
  }
}

function openLhpAutoRegModal(focusCourseCode = null) {
  initLhpAutoRegModalControls();
  const modal = document.getElementById("lhp-autoreg-modal");
  if (!modal) return;

  const activeIdDot = getActiveLhpDot();
  const hinhThucEl = document.getElementById("lhp-hinhthuc-select");
  const hinhThucText =
    hinhThucEl?.options[hinhThucEl.selectedIndex]?.text || "📘 Học mới";
  const subtitle = document.getElementById("lhp-autoreg-subtitle");
  if (subtitle) {
    subtitle.innerHTML = `Đợt đăng ký: <b style="color:#60a5fa;">${escapeHtml(getDotTextById(activeIdDot))} (idDot=${escapeHtml(activeIdDot)})</b> &bull; Hình thức: <b style="color:#34d399;">${escapeHtml(hinhThucText)}</b>`;
  }

  renderLhpAutoRegModalTable(activeIdDot, focusCourseCode);
  modal.style.display = "flex";
}

function renderLhpAutoRegModalTable(activeIdDot, focusCourseCode = null) {
  const tbody = document.getElementById("lhp-autoreg-tbody");
  if (!tbody) return;
  tbody.innerHTML = "";

  const plannedList = _lhpPlannedByDot[activeIdDot] || [];
  if (plannedList.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align:center; padding:32px 16px; color:var(--text-muted);">
          📋 <b>Clipboard của bạn đang trống.</b><br/>
          Hãy chọn môn từ tab <b>Chương trình khung (➕ Clip)</b> hoặc ghim lớp ở cột bên trái trước khi chạy Tự động Đăng ký.
        </td>
      </tr>
    `;
    return;
  }

  const normFocus = focusCourseCode ? String(focusCourseCode).trim() : null;

  plannedList.forEach((item) => {
    const codeKey = item.maMonHoc || item.maHocPhan;
    const classCacheKey = `${activeIdDot}_${codeKey}`;
    const openClasses = _lhpOpenClassesByCourse[classCacheKey] || [];
    const matchedCls = openClasses.find(
      (c) => String(c.MaLopHocPhan || "").trim() === String(item.maLHP || "").trim()
    );

    let siSoBadge = `<span style="color:var(--text-muted);font-size:11px;">Sẽ tự dò khi chạy</span>`;
    if (matchedCls) {
      const s = Number(matchedCls.SiSoDangKy ?? 0);
      const t = Number(matchedCls.SiSoToiDa ?? 80);
      const trangThai = String(matchedCls.TrangThai || matchedCls.TrangThaiLopHocPhan || "");
      const isLocked = trangThai.toLowerCase().includes("khóa");
      const isFull = (t > 0 && s >= t) || isLocked;
      siSoBadge = `<span style="color:${isFull ? "#f87171" : "#34d399"};font-weight:700;font-size:11.5px;">👥 ${s}/${t}${isLocked ? " (Khóa)" : ""}</span>`;
    } else if (Array.isArray(item.schedules) && item.schedules.length > 0) {
      siSoBadge = `<span style="color:#60a5fa;font-size:11px;">📅 Đã xếp ${item.schedules.length} ca</span>`;
    }

    const regRows = _lhpDataByDotCache[activeIdDot]?.rows || [];
    const rel = classifyPlannedAgainstRegistered(item, regRows);
    const isAlreadyRegOrSwap = rel.mode !== "planned";

    const isChecked =
      !isAlreadyRegOrSwap &&
      (!normFocus ||
        String(item.maMonHoc || "").trim() === normFocus ||
        String(item.maHocPhan || "").trim() === normFocus ||
        String(item.maLHP || "").trim() === normFocus);

    const st =
      _autoRegStatusByCourseId[item.id] ||
      (rel.mode === "swap_preview"
        ? { state: "wait", msg: "⇄ Đang ướm đổi (Không tự hủy)" }
        : isAlreadyRegOrSwap
        ? { state: "ok", msg: "✅ Đã có lớp ĐK" }
        : { state: "idle", msg: "⏸️ Chờ lệnh" });

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td style="text-align:center;">
        <input type="checkbox" class="autoreg-item-chk" data-id="${escapeHtml(item.id)}" ${isChecked ? "checked" : ""} style="accent-color:var(--primary);cursor:pointer;width:15px;height:15px;" />
      </td>
      <td style="text-align:left;">
        <div style="font-weight:700; color:var(--text-main); font-size:13px;">${escapeHtml(item.tenMonHoc)}</div>
        <div style="font-size:11px; color:var(--text-muted);">
          Mã MH: <span style="font-family:monospace;">${escapeHtml(item.maMonHoc)}</span>
          &bull; Mã HP: <span style="font-family:monospace;">${escapeHtml(item.maHocPhan)}</span>
          &bull; ${item.soTC || 0} TC (${item.tcLT || 0}LT/${item.tcTH || 0}TH)
        </div>
      </td>
      <td>
        <input
          type="text"
          class="autoreg-malhp-input"
          data-id="${escapeHtml(item.id)}"
          value="${escapeHtml(item.maLHP || item.maHocPhan || "")}"
          placeholder="Nhập Mã LHP 12 số..."
          style="width:145px; background:var(--bg-dark); color:#60a5fa; font-family:monospace; font-weight:700; border:1px solid var(--border-color); border-radius:6px; padding:5px 8px; font-size:12px;"
          title="Nhập Mã LHP 12 chữ số muốn đăng ký (hoặc để Mã HP 10 số để hệ thống tự chọn lớp mở còn chỗ)"
        />
      </td>
      <td>
        <input
          type="number"
          class="autoreg-nhomth-input"
          data-id="${escapeHtml(item.id)}"
          value="${item.nhomTH ? escapeHtml(String(item.nhomTH)) : ""}"
          min="0"
          max="20"
          placeholder="Không TH"
          style="width:85px; background:var(--bg-dark); color:#34d399; font-weight:700; border:1px solid var(--border-color); border-radius:6px; padding:5px 8px; font-size:12px; text-align:center;"
          title="Nhập số Tổ Thực hành (1, 2, 3...) hoặc để trống nếu môn chỉ có Lý thuyết"
        />
      </td>
      <td style="text-align:center;">
        <div data-siso-id="${escapeHtml(item.id)}">${siSoBadge}</div>
        <div data-lopdk-id="${escapeHtml(item.id)}" style="font-size:10.5px; color:var(--text-muted);">${escapeHtml(item.lopDuKien || "")}</div>
      </td>
      <td>
        <span
          class="autoreg-status-pill"
          data-id="${escapeHtml(item.id)}"
          style="display:inline-block; padding:3px 9px; border-radius:99px; font-size:11.5px; font-weight:700; border:1px solid rgba(148,163,184,0.28); background:rgba(148,163,184,0.12); color:#94a3b8;"
        >
          ${escapeHtml(st.msg)}
        </span>
      </td>
    `;

    tbody.appendChild(tr);
    updateAutoRegRowBadge(item.id);
  });

  // Lắng nghe chỉnh sửa Mã LHP / Tổ TH ngay trong bảng Modal
  tbody.querySelectorAll(".autoreg-malhp-input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const id = inp.getAttribute("data-id");
      const target = (_lhpPlannedByDot[activeIdDot] || []).find((x) => x.id === id);
      if (target) {
        const newCode = inp.value.trim();
        if (newCode && newCode !== target.maLHP) {
          target.maLHP = newCode;
          target.idEncrypted = ""; // Để tự động phân giải lại IdLopHocPhanString mới
          saveLhpPlannerState();
          refreshLhpPlannerView(activeIdDot);
        }
      }
    });
  });

  tbody.querySelectorAll(".autoreg-nhomth-input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const id = inp.getAttribute("data-id");
      const target = (_lhpPlannedByDot[activeIdDot] || []).find((x) => x.id === id);
      if (target) {
        const val = parseInt(inp.value.trim(), 10);
        target.nhomTH = !isNaN(val) && val > 0 ? val : null;
        saveLhpPlannerState();
        refreshLhpPlannerView(activeIdDot);
      }
    });
  });
}

function updateAutoRegRowLiveMeta(item, matchedCls = null) {
  if (!item || !item.id) return;
  const escId = CSS.escape(String(item.id));
  const lhpInp = document.querySelector(`.autoreg-malhp-input[data-id="${escId}"]`);
  if (lhpInp && item.maLHP && document.activeElement !== lhpInp) {
    lhpInp.value = String(item.maLHP);
  }
  const thInp = document.querySelector(`.autoreg-nhomth-input[data-id="${escId}"]`);
  if (thInp && item.nhomTH && document.activeElement !== thInp) {
    thInp.value = String(item.nhomTH);
  }
  const lopDkEl = document.querySelector(`[data-lopdk-id="${escId}"]`);
  if (lopDkEl && (matchedCls?.LopDuKien || item.lopDuKien)) {
    lopDkEl.textContent = String(matchedCls?.LopDuKien || item.lopDuKien || "");
  }
  const siSoEl = document.querySelector(`[data-siso-id="${escId}"]`);
  if (siSoEl && matchedCls) {
    const s = Number(matchedCls.SiSoDangKy ?? 0);
    const t = Number(matchedCls.SiSoToiDa ?? 80);
    const trangThai = String(matchedCls.TrangThai || matchedCls.TrangThaiLopHocPhan || "");
    const isLocked = trangThai.toLowerCase().includes("khóa");
    const isFull = (t > 0 && s >= t) || isLocked;
    siSoEl.innerHTML = `<span style="color:${isFull ? "#f87171" : "#34d399"};font-weight:700;font-size:11.5px;">👥 ${s}/${t}${isLocked ? " (Khóa)" : ""}</span>`;
  }
}

function isClassOpenForRegistration(cls) {
  if (!cls || !cls.IdLopHocPhanString) return false;
  const rawStatus = removeVietnameseTones(String(cls.TrangThai || cls.TrangThaiLopHocPhan || ""));
  if (rawStatus.includes("da khoa") || rawStatus.includes("tam khoa") || rawStatus.includes("huy")) {
    return false;
  }
  const siSo = Number(cls.SiSoDangKy ?? 0);
  const toiDa = Number(cls.SiSoToiDa ?? 0);
  // Loại bỏ các lớp nháp có sĩ số 0/0
  if (toiDa <= 0 && siSo <= 0) return false;
  return toiDa <= 0 || siSo < toiDa;
}

function addCourseToRegisteredCache(activeIdDot, item, targetMaLHP, curGroup, chosenCls) {
  const dot = String(activeIdDot);
  if (!_lhpDataByDotCache[dot]) {
    _lhpDataByDotCache[dot] = {
      idDot: dot,
      rows: [],
      schedules: [],
      updatedAt: new Date().toISOString(),
    };
  }
  const regObj = _lhpDataByDotCache[dot];
  if (!Array.isArray(regObj.rows)) regObj.rows = [];
  if (!Array.isArray(regObj.schedules)) regObj.schedules = [];

  const existingRowIdx = regObj.rows.findIndex(
    (r) => (r.MaLopHocPhan || r.MaLHP) === targetMaLHP
  );

  const newRow = {
    IdLopHocPhanString: item.idEncrypted || chosenCls?.IdLopHocPhanString || "",
    MaLopHocPhan: targetMaLHP,
    TenMonHoc: item.tenMonHoc || chosenCls?.TenMonHoc || "(Không tên)",
    MaMonHoc: item.maMonHoc || "",
    MaHocPhan: item.maHocPhan || "",
    MaNhomThucHanh: curGroup || item.nhomTH || 0,
    SoTinChi: item.soTC || chosenCls?.SoTinChi || 3,
    LopDuKien: item.lopDuKien || chosenCls?.LopDuKien || "",
    TrangThaiLopHocPhan: "Đã đăng ký",
    schedules: item.schedules || [],
  };

  if (existingRowIdx >= 0) {
    regObj.rows[existingRowIdx] = { ...regObj.rows[existingRowIdx], ...newRow };
  } else {
    regObj.rows.push(newRow);
  }

  if (Array.isArray(item.schedules) && item.schedules.length > 0) {
    regObj.schedules = [
      ...regObj.schedules.filter((s) => s.maLHP !== targetMaLHP),
      ...item.schedules,
    ];
  }

  chrome.storage.local.set({
    iuh_lhp_data_by_dot: _lhpDataByDotCache,
    iuh_lhp_data: regObj.rows,
  });

  refreshLhpPlannerView(dot);
}

/**
 * Thực thi đăng ký 1 môn học từ Clipboard qua Direct API
 */
async function executeSingleCourseAutoReg(item, activeIdDot, hinhThuc, autoPickOpenClass) {
  const existingRegRow = findRegisteredRowForCourse(
    item,
    _lhpDataByDotCache[activeIdDot]?.rows || []
  );
  if (existingRegRow) {
    const regCode = existingRegRow.MaLopHocPhan || existingRegRow.MaLHP || "";
    const msg = `Môn đã có lớp Đang ĐK (${regCode}) — chế độ Ướm đổi không tự động hủy lớp cũ`;
    _autoRegStatusByCourseId[item.id] = {
      state: "wait",
      msg: "⇄ Đang ướm đổi (Không tự hủy)",
    };
    updateAutoRegRowBadge(item.id);
    appendAutoRegLog(`${item.tenMonHoc}: ${msg}`, "warn");
    return { ok: false, retryable: false, msg };
  }

  _autoRegStatusByCourseId[item.id] = {
    state: "running",
    msg: "⏳ Đang dò lớp...",
  };
  updateAutoRegRowBadge(item.id);

  let targetMaLHP = String(item.maLHP || "").trim();
  let nhomTH =
    item.nhomTH !== null && item.nhomTH !== undefined && item.nhomTH !== ""
      ? Number(item.nhomTH)
      : 0;

  // Kiểm tra Mã LHP hiện tại có phải mã LHP 12 số cụ thể hay chỉ là Mã HP 10 số / Mã MH 6 số
  const isSpecificLhpCode =
    targetMaLHP.length >= 11 &&
    targetMaLHP !== String(item.maHocPhan || "").trim() &&
    targetMaLHP !== String(item.maMonHoc || "").trim();

  // Luôn gọi GetDanhSachLopHocPhan để lấy IdLopHocPhanString mới nhất theo phiên và kiểm tra sĩ số trực tiếp
  const rawClasses = await fetchDanhSachLopHocPhan(
    item.maMonHoc,
    activeIdDot,
    item.maHocPhan,
    targetMaLHP
  );

  if (rawClasses === null) {
    const msg = "Chưa đăng nhập dkhp.iuh.edu.vn hoặc phiên hết hạn";
    _autoRegStatusByCourseId[item.id] = { state: "err", msg: "❌ Chưa đăng nhập" };
    updateAutoRegRowBadge(item.id);
    appendAutoRegLog(`${item.tenMonHoc}: ${msg}`, "err");
    return { ok: false, unauthenticated: true, retryable: false, msg };
  }

  const classList = Array.isArray(rawClasses)
    ? rawClasses
    : rawClasses.data || rawClasses.Data || [];

  // Lưu danh sách lớp thực tế vào cache để cập nhật sĩ số
  const classCacheKey = `${activeIdDot}_${item.maMonHoc || item.maHocPhan}`;
  if (classList.length > 0) {
    _lhpOpenClassesByCourse[classCacheKey] = classList;
    _lhpLastSiSoUpdatedAt[classCacheKey] = new Date().toLocaleTimeString("vi-VN");
    saveLhpPlannerState();
  }

  if (classList.length === 0) {
    const msg = "Cổng DKHP chưa mở lớp cho môn này";
    _autoRegStatusByCourseId[item.id] = {
      state: "wait",
      msg: "⏳ Chưa mở lớp (Đang chờ)",
    };
    updateAutoRegRowBadge(item.id);
    appendAutoRegLog(`${item.tenMonHoc}: ${msg}`, "warn");
    return { ok: false, retryable: true, msg };
  }

  let chosenCls = null;
  if (isSpecificLhpCode) {
    chosenCls = classList.find(
      (c) => String(c.MaLopHocPhan || "").trim() === targetMaLHP
    );
  }

  if (chosenCls) {
    updateAutoRegRowLiveMeta(item, chosenCls);
    if (!isClassOpenForRegistration(chosenCls)) {
      const siSo = Number(chosenCls.SiSoDangKy ?? 0);
      const toiDa = Number(chosenCls.SiSoToiDa ?? 0);
      const rawStatus = removeVietnameseTones(String(chosenCls.TrangThai || chosenCls.TrangThaiLopHocPhan || ""));
      const isLocked = rawStatus.includes("da khoa") || rawStatus.includes("tam khoa") || rawStatus.includes("huy");
      if (!autoPickOpenClass) {
        const msg = isLocked
          ? `Lớp ${targetMaLHP} đang khóa (${siSo}/${toiDa})`
          : `Lớp ${targetMaLHP} đã đầy (${siSo}/${toiDa})`;
        _autoRegStatusByCourseId[item.id] = {
          state: "wait",
          msg: isLocked ? `🔒 Khóa (${siSo}/${toiDa})` : `🎯 Đầy ${siSo}/${toiDa} (Chờ slot)`,
        };
        updateAutoRegRowBadge(item.id);
        appendAutoRegLog(`${item.tenMonHoc}: ${msg}`, "warn");
        return { ok: false, retryable: true, msg };
      }
      // Tự động tìm lớp khác còn chỗ và chưa khóa
      const altCls = classList.find((c) => isClassOpenForRegistration(c));
      if (altCls) {
        chosenCls = altCls;
        targetMaLHP = String(altCls.MaLopHocPhan || "");
        appendAutoRegLog(
          `${item.tenMonHoc}: Lớp cũ đầy/khóa, tự động chuyển sang lớp còn chỗ ${targetMaLHP} (${altCls.SiSoDangKy}/${altCls.SiSoToiDa})`,
          "warn"
        );
      }
    }
  } else if (autoPickOpenClass) {
    chosenCls = classList.find((c) => isClassOpenForRegistration(c)) || classList[0];
    if (chosenCls) {
      targetMaLHP = String(chosenCls.MaLopHocPhan || "");
      appendAutoRegLog(
        `${item.tenMonHoc}: Tự động chọn lớp mở ${targetMaLHP} (Sĩ số ${chosenCls.SiSoDangKy ?? 0}/${chosenCls.SiSoToiDa ?? "?"})`,
        "info"
      );
    }
  }

  if (!chosenCls || !chosenCls.IdLopHocPhanString) {
    const msg = isSpecificLhpCode
      ? `Không tìm thấy Mã LHP ${targetMaLHP} trên DKHP`
      : "Chưa chọn Mã LHP 12 số cụ thể";
    _autoRegStatusByCourseId[item.id] = { state: "err", msg: `❌ ${msg}` };
    updateAutoRegRowBadge(item.id);
    appendAutoRegLog(`${item.tenMonHoc}: ${msg}`, "err");
    return { ok: false, retryable: true, msg };
  }

  updateAutoRegRowLiveMeta(item, chosenCls);

  if (!isClassOpenForRegistration(chosenCls)) {
    const siSo = Number(chosenCls.SiSoDangKy ?? 0);
    const toiDa = Number(chosenCls.SiSoToiDa ?? 0);
    const rawStatus = removeVietnameseTones(String(chosenCls.TrangThai || chosenCls.TrangThaiLopHocPhan || ""));
    const isLocked = rawStatus.includes("da khoa") || rawStatus.includes("tam khoa") || rawStatus.includes("huy");
    const msg = isLocked
      ? `Lớp ${targetMaLHP} đang khóa (${siSo}/${toiDa})`
      : `Tất cả lớp của môn (${targetMaLHP}) hiện đã đầy (${siSo}/${toiDa})`;
    _autoRegStatusByCourseId[item.id] = {
      state: "wait",
      msg: isLocked ? `🔒 Khóa (${siSo}/${toiDa})` : `🎯 Đầy ${siSo}/${toiDa} (Canh slot)`,
    };
    updateAutoRegRowBadge(item.id);
    appendAutoRegLog(`${item.tenMonHoc}: ${msg}`, "warn");
    return { ok: false, retryable: true, msg };
  }

  const idEncrypted = String(chosenCls.IdLopHocPhanString);
  item.idEncrypted = idEncrypted;
  item.maLHP = targetMaLHP;
  if (chosenCls.LopDuKien) item.lopDuKien = chosenCls.LopDuKien;
  updateAutoRegRowLiveMeta(item, chosenCls);
  saveLhpPlannerState();

  // Kiểm tra chi tiết lớp để lấy danh sách các Tổ Thực hành khả dụng
  let availableGroups = [];
  if (item._noThConfirmed !== targetMaLHP) {
    try {
      const detail = await fetchChiTietLopHocPhan(idEncrypted, -1);
      if (detail && Array.isArray(detail.DSNhomThucHanh) && detail.DSNhomThucHanh.length > 0) {
        availableGroups = detail.DSNhomThucHanh.map((g) => Number(g.MaNhom || 1)).filter((n) => n > 0);
        if ((!nhomTH || nhomTH <= 0) && availableGroups.length > 0) {
          nhomTH = availableGroups[0];
          item.nhomTH = nhomTH;
          updateAutoRegRowLiveMeta(item, chosenCls);
          appendAutoRegLog(
            `${item.tenMonHoc}: Tự động chọn Tổ Thực hành ${nhomTH}`,
            "info"
          );
        }
      } else {
        item._noThConfirmed = targetMaLHP;
      }
    } catch (_) {}
  }

  // Danh sách Tổ TH cần thử theo thứ tự ưu tiên
  let groupsToTry = [nhomTH];
  if (availableGroups.length > 0 && autoPickOpenClass) {
    groupsToTry = [nhomTH, ...availableGroups.filter((g) => g !== nhomTH)];
  }

  let finalRes = null;
  for (let gIdx = 0; gIdx < groupsToTry.length; gIdx++) {
    const curGroup = groupsToTry[gIdx];

    // Bước kiểm tra địa điểm phòng học (tương đương dangkyHP() của trường)
    try {
      await checkKhacDiaDiemPhongBuoiHoc(idEncrypted, curGroup);
    } catch (_) {}

    _autoRegStatusByCourseId[item.id] = {
      state: "running",
      msg: `🚀 Đang gửi lệnh ĐK${curGroup > 0 ? ` (Tổ ${curGroup})` : ""}...`,
    };
    updateAutoRegRowBadge(item.id);

    // Gửi lệnh đăng ký chính thức lên /DangKyHocPhan/DangKyHocPhan
    const regRes = await dangKyLopHocPhanApi(
      idEncrypted,
      hinhThuc,
      activeIdDot,
      curGroup
    );

    const classification = classifyDkhpRegResponse(regRes, targetMaLHP);
    finalRes = classification;

    if (classification.ok) {
      if (curGroup > 0) item.nhomTH = curGroup;
      addCourseToRegisteredCache(activeIdDot, item, targetMaLHP, curGroup, chosenCls);
      _autoRegStatusByCourseId[item.id] = {
        state: "ok",
        msg: `✅ Thành công (${targetMaLHP}${curGroup > 0 ? ` - T${curGroup}` : ""})`,
      };
      updateAutoRegRowBadge(item.id);
      appendAutoRegLog(
        `🎉 ${item.tenMonHoc}: Đăng ký thành công [${targetMaLHP}]${curGroup > 0 ? ` (Tổ ${curGroup})` : ""}!`,
        "ok"
      );
      return { ok: true, retryable: false, isCoReq: false, msg: classification.msg };
    }

    // Nếu lỗi do đầy/hết chỗ ở Tổ TH này và còn Tổ TH khác dự phòng -> xoay vòng thử tiếp
    if (classification.state === "wait" && gIdx < groupsToTry.length - 1) {
      appendAutoRegLog(
        `${item.tenMonHoc} [${targetMaLHP} - Tổ ${curGroup}]: ${classification.msg} -> Đang tự động thử tiếp Tổ ${groupsToTry[gIdx + 1]}...`,
        "warn"
      );
      await new Promise((r) => setTimeout(r, 200));
      continue;
    }
    break;
  }

  _autoRegStatusByCourseId[item.id] = {
    state: finalRes.state,
    msg: `${finalRes.state === "ok" ? "✅" : finalRes.state === "wait" ? "⏳" : "❌"} ${finalRes.msg}`,
  };
  updateAutoRegRowBadge(item.id);
  appendAutoRegLog(
    `${item.tenMonHoc} [${targetMaLHP}]: ${finalRes.msg}`,
    finalRes.state === "ok" ? "ok" : finalRes.state === "wait" ? "warn" : "err"
  );
  return {
    ok: finalRes.ok,
    retryable: finalRes.retryable,
    isCoReq: finalRes.isCoReq,
    msg: finalRes.msg,
  };
}

async function runDashboardBatchAutoReg(isSniperTick = false) {
  if (_autoRegIsRunning) return;

  const activeIdDot = getActiveLhpDot();
  const hinhThucEl = document.getElementById("lhp-hinhthuc-select");
  const hinhThuc = hinhThucEl ? hinhThucEl.value : "1";
  const autoPickChk = document.getElementById("lhp-autoreg-autopick-chk");
  const autoPickOpenClass = autoPickChk ? autoPickChk.checked : true;

  const plannedList = _lhpPlannedByDot[activeIdDot] || [];
  const checkedIds = new Set(
    Array.from(document.querySelectorAll(".autoreg-item-chk:checked")).map((el) =>
      el.getAttribute("data-id")
    )
  );
  const targetItems = plannedList.filter((item) => checkedIds.has(item.id));

  if (targetItems.length === 0) {
    if (!isSniperTick) {
      appendAutoRegLog("⚠️ Vui lòng tích chọn ít nhất 1 môn học trong bảng để đăng ký.", "warn");
    }
    return;
  }

  _autoRegIsRunning = true;
  updateAutoRegButtonsUI();

  if (!isSniperTick) {
    appendAutoRegLog(
      `🚀 Bắt đầu tiến trình Đăng ký Siêu tốc cho ${targetItems.length} môn (${getDotTextById(activeIdDot)})...`,
      "info"
    );
  }

  let anySuccess = false;
  let remainingRetryable = 0;
  const failedWithCoReqItems = [];

  try {
    // 1. Kiểm tra trạng thái mở cổng: Mỗi tick sniper chỉ gửi 1 request nhẹ kiểm tra cổng thay vì spam hàng chục request
    const dotStatus = await checkDotChoPhepDangKy(activeIdDot);
    if (dotStatus && dotStatus.unauthenticated) {
      appendAutoRegLog(
        "🔐 Phiên đăng nhập dkhp.iuh.edu.vn đã hết hạn! Vui lòng đăng nhập lại.",
        "err"
      );
      stopDashboardSniperMode();
      return;
    }

    if (dotStatus && !dotStatus.allowed && dotStatus.message) {
      const lower = dotStatus.message.toLowerCase();
      // Nếu cổng chưa đến thời gian mở -> Giữ trạng thái sniper chờ đợi (Gate-Wait), không spam chi tiết từng môn
      if (lower.includes("thời gian") || lower.includes("chưa mở") || lower.includes("chưa đến giờ")) {
        appendAutoRegLog(
          `⏳ Cổng DKHP đợt ${getDotTextById(activeIdDot)} chưa mở: "${dotStatus.message}" — Đang trong chế độ Canh cổng, tiếp tục chờ...`,
          "warn"
        );
        return;
      }
    }

    // 2. Chạy Pass 1 cho các môn được chọn
    for (const item of targetItems) {
      if (_autoRegStatusByCourseId[item.id]?.state === "ok") continue;

      const res = await executeSingleCourseAutoReg(
        item,
        activeIdDot,
        hinhThuc,
        autoPickOpenClass
      );
      if (res.unauthenticated) {
        stopDashboardSniperMode();
        break;
      }
      if (res.ok) {
        anySuccess = true;
      } else {
        if (res.isCoReq) failedWithCoReqItems.push(item);
        if (res.retryable) remainingRetryable++;
      }
      if (dkhpShouldAbortSniper()) {
        appendAutoRegLog(
          _dkhpBlocked
            ? "🛑 Cổng DKHP chặn yêu cầu (WAF/403). Đã dừng tự động để bảo vệ phiên đăng nhập."
            : `🛑 ${DKHP_MAX_FAIL_STREAK} lần lỗi liên tiếp từ DKHP. Đã dừng tự động để bảo vệ phiên đăng nhập.`,
          "err"
        );
        stopDashboardSniperMode();
        break;
      }
      await new Promise((r) => setTimeout(r, 180));
    }

    // 3. Pass 2 (Song hành): Nếu có môn thành công và có môn trước đó bị lỗi do yêu cầu môn song hành -> Chạy lại ngay lập tức
    if (anySuccess && failedWithCoReqItems.length > 0) {
      appendAutoRegLog(
        `🔄 Có môn đã đăng ký thành công! Đang kích hoạt Lượt 2 (Pass 2) để tự động đăng ký lại các môn có ràng buộc Song hành...`,
        "info"
      );
      for (const coReqItem of failedWithCoReqItems) {
        if (_autoRegStatusByCourseId[coReqItem.id]?.state === "ok") continue;
        const res2 = await executeSingleCourseAutoReg(
          coReqItem,
          activeIdDot,
          hinhThuc,
          autoPickOpenClass
        );
        if (res2.ok) {
          anySuccess = true;
          remainingRetryable = Math.max(0, remainingRetryable - 1);
        }
        await new Promise((r) => setTimeout(r, 180));
      }
    }
  } finally {
    _autoRegIsRunning = false;
    updateAutoRegButtonsUI();
  }

  if (anySuccess) {
    appendAutoRegLog(
      "🔄 Có môn đăng ký thành công! Đang đồng bộ lại Thời khóa biểu chính thức từ DKHP...",
      "ok"
    );
    await loadLhpTab(true, activeIdDot);
    renderLhpAutoRegModalTable(activeIdDot);
  }

  if (_autoRegSniperTimerId && remainingRetryable === 0) {
    stopDashboardSniperMode();
    appendAutoRegLog(
      "🎉 Toàn bộ các môn được chọn đã xử lý hoàn tất! Tự động dừng chế độ Canh Slot.",
      "ok"
    );
  }
}

function stopDashboardSniperMode() {
  if (_autoRegSniperTimerId) {
    clearInterval(_autoRegSniperTimerId);
    _autoRegSniperTimerId = null;
  }
  if (_autoRegSniperCountdownId) {
    clearInterval(_autoRegSniperCountdownId);
    _autoRegSniperCountdownId = null;
  }
  _autoRegSniperRemainSec = 0;
  releaseSniperLock(DKHP_SNIPER_OWNER_DASHBOARD);
  updateAutoRegButtonsUI();
}

async function toggleDashboardSniperMode() {
  if (_sniperToggling) return;
  _sniperToggling = true;

  try {
    if (_autoRegSniperTimerId) {
      stopDashboardSniperMode();
      appendAutoRegLog("⏹️ Đã dừng chế độ Canh Slot / Tự động thử lại.", "warn");
      return;
    }

    const intervalSelect = document.getElementById("lhp-autoreg-interval-select");
    const intervalSec = Math.max(
      DKHP_SNIPER_MIN_SEC,
      parseInt(intervalSelect?.value || String(DKHP_SNIPER_MIN_SEC), 10) || DKHP_SNIPER_MIN_SEC
    );

    // Chỉ cho phép 1 sniper chạy tại một thời điểm (tránh chồng request lên cùng 1 session)
    const gotLock = await acquireSniperLock(DKHP_SNIPER_OWNER_DASHBOARD, intervalSec);
    if (!gotLock) {
      appendAutoRegLog(
        "⚠️ Đang có một Canh Slot khác chạy (trên trang DKHP). Hãy dừng nó trước khi bật ở đây.",
        "warn"
      );
      return;
    }
    dkhpResetGuards();
    _autoRegSniperRemainSec = intervalSec;

    appendAutoRegLog(
      `🎯 Đã kích hoạt Chế độ Canh Slot (Sniper Mode) — Tự động quét sĩ số & gửi lệnh ĐK mỗi ${intervalSec} giây!`,
      "ok"
    );

    _autoRegSniperCountdownId = setInterval(() => {
      if (_autoRegIsRunning) return;
      _autoRegSniperRemainSec = Math.max(1, _autoRegSniperRemainSec - 1);
      updateAutoRegButtonsUI();
    }, 1000);

    _autoRegSniperTimerId = setInterval(async () => {
      if (dkhpShouldAbortSniper()) {
        stopDashboardSniperMode();
        return;
      }
      _autoRegSniperRemainSec = intervalSec;
      updateAutoRegButtonsUI();
      heartbeatSniperLock(DKHP_SNIPER_OWNER_DASHBOARD);
      runDashboardBatchAutoReg(true);
    }, intervalSec * 1000);

    // Lượt đầu: chạy như lượt thường
    runDashboardBatchAutoReg(false);

    updateAutoRegButtonsUI();
  } finally {
    _sniperToggling = false;
  }
}
function openDkhpPortalWithAutoStart(mode = "api") {
  const activeIdDot = getActiveLhpDot();
  const hinhThucEl = document.getElementById("lhp-hinhthuc-select");
  const hinhThuc = hinhThucEl ? hinhThucEl.value : "1";
  const autoPickChk = document.getElementById("lhp-autoreg-autopick-chk");
  const autoPick = autoPickChk ? autoPickChk.checked : true;

  saveLhpPlannerState();
  chrome.storage.local.set(
    {
      iuh_lhp_selected_dot: activeIdDot,
      iuh_dkhp_autostart_pending: {
        active: true,
        mode, // 'api' | 'dom' | 'sniper'
        idDot: activeIdDot,
        hinhThuc,
        autoPick,
        timestamp: Date.now(),
      },
    },
    async () => {
      let targetBase = DKHP_BASE;
      const openTabs = await findDkhpTabsOrdered();
      if (openTabs.length > 0 && openTabs[0].url) {
        try {
          const u = new URL(openTabs[0].url);
          targetBase = u.origin;
        } catch (_) {}
      } else if (_activeDkhpProfile?.isMock && _activeDkhpProfile?.origin) {
        targetBase = _activeDkhpProfile.origin;
      }
      const targetUrl = `${targetBase}/DangKyHocPhan`;
      appendAutoRegLog(
        `🌐 Đang mở trang ${targetUrl} (Chế độ: ${mode === "dom" ? "Tự động Click DOM" : "API Siêu tốc trên cổng"})...`,
        "info"
      );
      window.open(targetUrl, "_blank");
    }
  );
}

function initLhpAutoRegModalControls() {
  if (_autoRegModalBound) return;
  const modal = document.getElementById("lhp-autoreg-modal");
  if (!modal) return;
  _autoRegModalBound = true;

  const closeBtn = document.getElementById("btn-close-autoreg-modal");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      modal.style.display = "none";
    });
  }

  modal.addEventListener("click", (e) => {
    if (e.target === modal) {
      modal.style.display = "none";
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal.style.display !== "none" && modal.style.display !== "") {
      modal.style.display = "none";
    }
  });

  const checkAll = document.getElementById("lhp-autoreg-check-all");
  if (checkAll) {
    checkAll.addEventListener("change", () => {
      document.querySelectorAll(".autoreg-item-chk").forEach((chk) => {
        chk.checked = checkAll.checked;
      });
    });
  }

  const btnRunNow = document.getElementById("btn-autoreg-run-now");
  if (btnRunNow) {
    btnRunNow.addEventListener("click", () => {
      runDashboardBatchAutoReg(false);
    });
  }

  const btnToggleSniper = document.getElementById("btn-autoreg-toggle-sniper");
  if (btnToggleSniper) {
    btnToggleSniper.addEventListener("click", () => {
      toggleDashboardSniperMode();
    });
  }

  const btnOpenPortalApi = document.getElementById("btn-autoreg-open-portal-api");
  if (btnOpenPortalApi) {
    btnOpenPortalApi.addEventListener("click", () => {
      openDkhpPortalWithAutoStart("api");
    });
  }

  const btnOpenPortalDom = document.getElementById("btn-autoreg-open-portal-dom");
  if (btnOpenPortalDom) {
    btnOpenPortalDom.addEventListener("click", () => {
      openDkhpPortalWithAutoStart("dom");
    });
  }

  const btnClearLog = document.getElementById("btn-autoreg-clear-log");
  if (btnClearLog) {
    btnClearLog.addEventListener("click", () => {
      const box = document.getElementById("lhp-autoreg-log-box");
      if (box) box.innerHTML = `<div style="color:#64748b;">Đã xóa nhật ký.</div>`;
    });
  }
}

// =============================================================================
// DASHBOARD SESSION HEARTBEAT MONITOR (GIỮ PHIÊN DKHP & SV.IUH.EDU.VN)
// =============================================================================
let _dashHeartbeatTimerId = null;

function updateDashboardHeartbeatBadge(status, labelText) {
  const badges = [
    document.getElementById("dkhp-heartbeat-badge"),
    document.getElementById("ctk-heartbeat-badge"),
  ].filter(Boolean);
  badges.forEach((badge) => {
    badge.textContent = labelText;
    if (status === "ok") {
      badge.style.background = "rgba(16, 185, 129, 0.16)";
      badge.style.color = "#34d399";
      badge.style.borderColor = "rgba(16, 185, 129, 0.45)";
    } else if (status === "warn") {
      badge.style.background = "rgba(245, 158, 11, 0.16)";
      badge.style.color = "#fbbf24";
      badge.style.borderColor = "rgba(245, 158, 11, 0.45)";
    } else {
      badge.style.background = "rgba(239, 68, 68, 0.16)";
      badge.style.color = "#f87171";
      badge.style.borderColor = "rgba(239, 68, 68, 0.45)";
    }
  });
}

async function pingDashboardSessionHeartbeats(force = false) {
  if (_autoRegIsRunning || _isFetchingLhp || _dkhpBlocked) return;

  const dkhpTabs = await findDkhpTabsOrdered();
  let dkhpAlive = false;
  let dkhpExpired = false;

  for (const tab of dkhpTabs) {
    if (!tab.id) continue;
    const resp = await new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(
          tab.id,
          { action: "dkhpHeartbeatPing", force },
          (r) => {
            if (chrome.runtime.lastError || !r) resolve(null);
            else resolve(r);
          }
        );
      } catch (_) {
        resolve(null);
      }
    });
    if (resp && resp.ok) {
      dkhpAlive = true;
      if (resp.profile?.mssv) {
        await reconcileDashboardWorkspaceWithMssv(resp.profile);
      }
      break;
    }
    if (resp && resp.unauthenticated) {
      dkhpExpired = true;
    }
  }

  // Ping thêm các tab sv.iuh.edu.vn đang mở (nếu có)
  try {
    const svTabs = await new Promise((resolve) => {
      chrome.tabs.query({ url: "*://sv.iuh.edu.vn/*" }, (t) => resolve(t || []));
    });
    for (const tab of svTabs) {
      if (!tab.id) continue;
      chrome.tabs.sendMessage(tab.id, { action: "svHeartbeatPing", force }, () => {
        const ignore = chrome.runtime.lastError;
      });
    }
  } catch (_) {}

  const timeStr = new Date().toLocaleTimeString("vi-VN", { hour12: false });
  if (dkhpAlive) {
    updateDashboardHeartbeatBadge("ok", `💓 DKHP: Sống (${timeStr})`);
  } else if (dkhpExpired) {
    updateDashboardHeartbeatBadge("err", "💔 DKHP: Cần đăng nhập lại");
  } else if (dkhpTabs.length === 0) {
    updateDashboardHeartbeatBadge("warn", "⚠️ Chưa mở tab DKHP");
  } else {
    updateDashboardHeartbeatBadge("warn", "⚠️ Tab DKHP cần F5 lại");
  }
}

function initDashboardSessionHeartbeat() {
  if (_dashHeartbeatTimerId) return;

  const bindBadgeClick = (id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        el.textContent = "💓 Đang ping giữ phiên...";
        pingDashboardSessionHeartbeats(true);
      });
    }
  };
  bindBadgeClick("dkhp-heartbeat-badge");
  bindBadgeClick("ctk-heartbeat-badge");

  chrome.storage.local.get(
    ["iuh_dkhp_last_heartbeat", "iuh_dkhp_active_profile", "iuh_lhp_owner_mssv"],
    (res) => {
      const ts = res?.iuh_dkhp_last_heartbeat;
      if (ts && Date.now() - ts < 5 * 60 * 1000) {
        const tStr = new Date(ts).toLocaleTimeString("vi-VN", { hour12: false });
        updateDashboardHeartbeatBadge("ok", `💓 DKHP: Sống (${tStr})`);
      }
      if (res?.iuh_lhp_owner_mssv && !_activeOwnerMssv) {
        _activeOwnerMssv = String(res.iuh_lhp_owner_mssv).trim();
      }
      if (res?.iuh_dkhp_active_profile?.mssv) {
        _activeDkhpProfile = res.iuh_dkhp_active_profile;
        updateActiveAccountBadgeUI(_activeDkhpProfile);
      }
    }
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.iuh_dkhp_last_heartbeat?.newValue) {
      const tStr = new Date(changes.iuh_dkhp_last_heartbeat.newValue).toLocaleTimeString("vi-VN", { hour12: false });
      updateDashboardHeartbeatBadge("ok", `💓 DKHP: Sống (${tStr})`);
    }
    if (changes.iuh_dkhp_active_profile?.newValue?.mssv) {
      _activeDkhpProfile = changes.iuh_dkhp_active_profile.newValue;
      updateActiveAccountBadgeUI(_activeDkhpProfile);
    }
    if (changes.iuh_lhp_owner_mssv?.newValue) {
      const nextOwner = String(changes.iuh_lhp_owner_mssv.newValue).trim();
      if (nextOwner && nextOwner !== _activeOwnerMssv) {
        chrome.storage.local.get(["iuh_lhp_profiles_by_mssv"], (st) => {
          const snap = st?.iuh_lhp_profiles_by_mssv?.[nextOwner] || null;
          resetInMemoryWorkspaceForOwner(nextOwner, snap);
          refreshLhpPlannerView(getActiveLhpDot());
          const ctkSection = document.getElementById("ctk-table-section");
          const ctkAuthGate = document.getElementById("ctk-auth-gate");
          if (_ctkCache) {
            renderChuongTrinhKhung(_ctkCache);
          } else if (ctkSection && ctkSection.style.display !== "none" && ctkAuthGate) {
            loadCtkTab(true);
          }
        });
      }
    }
  });

  _dashHeartbeatTimerId = setInterval(() => {
    pingDashboardSessionHeartbeats(false);
  }, 3 * 60 * 1000);
  setTimeout(() => pingDashboardSessionHeartbeats(false), 1500);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initDashboardSessionHeartbeat);
} else {
  initDashboardSessionHeartbeat();
}


