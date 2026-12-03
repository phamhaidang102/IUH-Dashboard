// dkhp_agent.js
// Content Script hỗ trợ Tự động Đăng ký Học phần trực tiếp trên cổng https://dkhp.iuh.edu.vn/*
// Lưu ý bảo mật: Tuyệt đối KHÔNG chèn bất kỳ thẻ nào vào <head> và không dùng tên thẻ cấm của _cpc().

(function () {
  "use strict";

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function removeVietnameseTones(str) {
    if (!str) return "";
    return String(str)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase();
  }

  // State của Agent trên trang DKHP
  let _agentPlannedByDot = {};
  let _agentDataByDot = {};
  let _agentSelectedDot = "64";
  let _agentHinhThuc = "1";
  let _agentAutoPickOpenClass = true;
  let _agentIsRunning = false;
  let _agentSniperIntervalId = null;
  let _agentSniperIntervalSec = 10;
  let _agentStatusByCourseKey = {}; // { [key]: { state: 'idle'|'running'|'ok'|'wait'|'err', msg: string } }
  let _agentMinimized = false;
  let _agentSniperToggling = false;
  let _agentActiveProfile = null; // { mssv, hoTen, idSv, updatedAt }
  let _agentProfileReconcileTail = Promise.resolve();
  const _agentInstanceId = "agent_" + Math.random().toString(36).substring(2, 9);

  // ---- Bảo vệ phiên: hàng đợi request, đếm lỗi liên tiếp, khóa sniper dùng chung ----
  const AGENT_MIN_GAP_MS = 300;
  const AGENT_SNIPER_MIN_SEC = 10;
  const AGENT_MAX_FAIL_STREAK = 3;
  const AGENT_SNIPER_LOCK_KEY = "iuh_dkhp_sniper_lock";
  const AGENT_SNIPER_OWNER = "agent";
  let _agentQueueTail = Promise.resolve();
  let _agentLastRequestAt = 0;
  let _agentFailStreak = 0;
  let _agentBlocked = false;

  function agentEnqueue(task) {
    const run = async () => {
      const wait = _agentLastRequestAt + AGENT_MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await task();
      } finally {
        _agentLastRequestAt = Date.now();
      }
    };
    const p = _agentQueueTail.then(run, run);
    _agentQueueTail = p.catch(() => {});
    return p;
  }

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

  function agentShouldAbortSniper() {
    return _agentBlocked || _agentFailStreak >= AGENT_MAX_FAIL_STREAK;
  }

  async function acquireAgentSniperLock(intervalSec) {
    const staleMs = Math.max(intervalSec * 3, 30) * 1000;
    const cur = (await chrome.storage.local.get(AGENT_SNIPER_LOCK_KEY))[AGENT_SNIPER_LOCK_KEY];
    if (cur && cur.owner !== AGENT_SNIPER_OWNER && Date.now() - cur.ts < staleMs) return false;
    await chrome.storage.local.set({
      [AGENT_SNIPER_LOCK_KEY]: { owner: AGENT_SNIPER_OWNER, instanceId: _agentInstanceId, ts: Date.now() },
    });
    return true;
  }

  function heartbeatAgentSniperLock() {
    chrome.storage.local.set({
      [AGENT_SNIPER_LOCK_KEY]: { owner: AGENT_SNIPER_OWNER, instanceId: _agentInstanceId, ts: Date.now() },
    });
  }

  function releaseAgentSniperLock() {
    chrome.storage.local.get(AGENT_SNIPER_LOCK_KEY, (r) => {
      const cur = r[AGENT_SNIPER_LOCK_KEY];
      if (cur?.owner === AGENT_SNIPER_OWNER && (!cur.instanceId || cur.instanceId === _agentInstanceId)) {
        chrome.storage.local.remove(AGENT_SNIPER_LOCK_KEY);
      }
    });
  }

  window.addEventListener("pagehide", () => releaseAgentSniperLock());
  window.addEventListener("beforeunload", () => releaseAgentSniperLock());

  /**
   * Phân loại phản hồi đăng ký từ DKHP cho Agent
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
    if (regRes && typeof regRes === "object" && regRes.check === true) {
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
      (regRes && (regRes.message || regRes.Message)) || (typeof regRes === "string" ? regRes : "") || "Máy chủ từ chối đăng ký"
    ).trim();
    const lower = rawMsg.toLowerCase();

    // 1. Cổng chưa mở / ngoài thời gian (BẮT BUỘC kiểm tra TRƯỚC "không đủ điều kiện")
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

    return { ok: false, retryable: true, state: "err", isGateWait: false, isConflict: false, isCoReq: false, msg: rawMsg };
  }

  function getCourseKey(item) {
    return String(item.maMonHoc || item.maHocPhan || item.maLHP || item.id || "");
  }

  async function dkhpFormPost(path, paramsObj, timeoutMs = 15000) {
    const body = Object.entries(paramsObj || {})
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v ?? "")}`)
      .join("&");

    let res;
    let text;
    try {
      ({ res, text } = await agentEnqueue(async () => {
        return fetchWithTimeout(
          path,
          {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              "X-Requested-With": "XMLHttpRequest",
            },
            body,
          },
          timeoutMs
        );
      }));
    } catch (e) {
      _agentFailStreak++;
      throw e;
    }

    if (!res) {
      _agentFailStreak++;
      throw new Error("Không nhận được phản hồi");
    }

    if (res.status === 403 || text.includes("Web Application Firewall")) {
      _agentBlocked = true;
      _agentFailStreak++;
      throw new Error("Cổng DKHP chặn yêu cầu (WAF/403). Đã dừng tự động để bảo vệ phiên.");
    }
    if (res.status >= 500 && res.status < 600) {
      return { serverBusy: true, message: `Máy chủ quá tải (HTTP ${res.status})` };
    }
    if (!res.ok) {
      _agentFailStreak++;
      throw new Error(`HTTP ${res.status}`);
    }
    if (text.includes("<!DOCTYPE") || text.includes("<html") || text.includes("frmLogin")) {
      _agentFailStreak++;
      throw new Error("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
    }
    _agentFailStreak = 0;
    try {
      return JSON.parse(text);
    } catch (_) {
      return text;
    }
  }

  function appendAgentLog(msg, type = "info") {
    const logBox = document.getElementById("iuh-agent-log-box");
    if (!logBox) return;
    const now = new Date().toLocaleTimeString("vi-VN", { hour12: false });
    const color =
      type === "ok"
        ? "#34d399"
        : type === "err"
        ? "#f87171"
        : type === "warn"
        ? "#fbbf24"
        : "#93c5fd";
    const line = document.createElement("div");
    line.style.cssText = `padding: 2px 0; border-bottom: 1px dashed rgba(255,255,255,0.05); color: ${color};`;
    line.innerHTML = `<span style="color:#64748b;">[${now}]</span> ${escapeHtml(msg)}`;
    logBox.appendChild(line);
    logBox.scrollTop = logBox.scrollHeight;
  }

  // Chuẩn hóa cặp maMonHoc (6 chữ số) và dsHocPhanDuocHoc (10 chữ số) từ DOM trang DKHP hoặc từ dữ liệu Clipboard
  function resolveCourseParamsOnPage(item) {
    let rawMH = String(item.maMonHoc || "").trim();
    let rawHP = String(item.maHocPhan || "").trim();
    let rawLHP = String(item.maLHP || "").trim();

    // 1. Ưu tiên đọc từ bảng #monHocCho trên trang /DangKyHocPhan nếu môn đang hiển thị
    try {
      const courseRow =
        (rawMH ? document.querySelector(`#monHocCho tbody tr.monhoc_${CSS.escape(rawMH)}`) : null) ||
        Array.from(document.querySelectorAll("#monHocCho tbody tr.monhoctr")).find(
          (tr) =>
            (rawMH && tr.textContent.includes(rawMH)) ||
            (rawHP && tr.textContent.includes(rawHP)) ||
            (item.tenMonHoc && tr.textContent.includes(item.tenMonHoc))
        );
      if (courseRow) {
        const onclickAttr = courseRow.getAttribute("onclick") || "";
        const m = onclickAttr.match(/SelectMonHoc\(\s*this\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/);
        if (m) {
          rawMH = m[1].trim();
          rawHP = m[2].trim();
        }
      }
    } catch (_) {}

    // 2. Chuẩn hóa theo quy tắc mã IUH: MaMonHoc (6 số, VD: 003281), MaHocPhan (10 số: 4203 + MaMonHoc), MaLHP (12 số)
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

    const khoaHocEl = document.getElementById("cboKhoaHoc");
    const khoaHocDangKy = Number(khoaHocEl?.value || 0) || 0;

    return {
      maMonHoc: rawMH || rawHP,
      dsHocPhanDuocHoc: rawHP || rawMH,
      khoaHocDangKy,
    };
  }

  function isAgentClassOpen(cls) {
    if (!cls || !cls.IdLopHocPhanString) return false;
    const rawStatus = removeVietnameseTones(String(cls.TrangThai || cls.TrangThaiLopHocPhan || ""));
    if (rawStatus.includes("da khoa") || rawStatus.includes("tam khoa") || rawStatus.includes("huy")) {
      return false;
    }
    const siSo = Number(cls.SiSoDangKy ?? 0);
    const toiDa = Number(cls.SiSoToiDa ?? 0);
    if (toiDa <= 0 && siSo <= 0) return false;
    return toiDa <= 0 || siSo < toiDa;
  }

  // Đăng ký 1 môn bằng API trực tiếp ngay trên origin dkhp.iuh.edu.vn
  async function registerSingleCourseAjax(item, idDot, hinhThuc) {
    const key = getCourseKey(item);
    _agentStatusByCourseKey[key] = { state: "running", msg: "⏳ Đang dò lớp..." };
    updateAgentCourseRowUI(key);

    let targetMaLHP = String(item.maLHP || "").trim();
    const isSpecificLhpCode =
      targetMaLHP.length >= 11 &&
      targetMaLHP !== String(item.maHocPhan || "").trim() &&
      targetMaLHP !== String(item.maMonHoc || "").trim();

    let nhomTH =
      item.nhomTH !== null && item.nhomTH !== undefined && item.nhomTH !== ""
        ? Number(item.nhomTH)
        : 0;

    try {
      // Luôn gọi GetDanhSachLopHocPhan để lấy IdLopHocPhanString mới theo phiên hiện tại và kiểm tra sĩ số thực
      const queryParams = resolveCourseParamsOnPage(item);
      const classes = await dkhpFormPost("/DangKyHocPhan/GetDanhSachLopHocPhan", {
        maMonHoc: queryParams.maMonHoc,
        idDot: Number(idDot),
        dsHocPhanDuocHoc: queryParams.dsHocPhanDuocHoc,
        khoaHocDangKy: queryParams.khoaHocDangKy,
        isLHPKhongTrungLich: false,
      });

      if (classes && classes.serverBusy) {
        const msg = classes.message;
        _agentStatusByCourseKey[key] = { state: "wait", msg: `⏳ ${msg}` };
        updateAgentCourseRowUI(key);
        appendAgentLog(`${item.tenMonHoc}: ${msg}`, "warn");
        return { ok: false, retryable: true, msg };
      }

      const classList = Array.isArray(classes) ? classes : [];
      if (classList.length === 0) {
        const msg = "Chưa có lớp mở trên DKHP";
        _agentStatusByCourseKey[key] = { state: "wait", msg: `⚠️ ${msg}` };
        updateAgentCourseRowUI(key);
        appendAgentLog(`${item.tenMonHoc}: ${msg}`, "warn");
        return { ok: false, retryable: true, msg };
      }

      // Tìm theo Mã LHP 12 số đã ghim
      let matched = null;
      if (isSpecificLhpCode) {
        matched = classList.find(
          (c) => String(c.MaLopHocPhan || "").trim() === targetMaLHP
        );
      }

      // Nếu lớp đã ghim đầy/khóa hoặc chưa chọn lớp cụ thể, tự chọn lớp còn chỗ nếu bật _agentAutoPickOpenClass
      if (matched) {
        if (!isAgentClassOpen(matched)) {
          const siSo = Number(matched.SiSoDangKy ?? 0);
          const toiDa = Number(matched.SiSoToiDa ?? 0);
          const rawStatus = removeVietnameseTones(String(matched.TrangThai || matched.TrangThaiLopHocPhan || ""));
          const isLocked = rawStatus.includes("da khoa") || rawStatus.includes("tam khoa") || rawStatus.includes("huy");
          if (!_agentAutoPickOpenClass) {
            const msg = isLocked
              ? `Lớp ${targetMaLHP} đang khóa (${siSo}/${toiDa})`
              : `Lớp ${targetMaLHP} đã đầy (${siSo}/${toiDa})`;
            _agentStatusByCourseKey[key] = {
              state: "wait",
              msg: isLocked ? `🔒 Khóa (${siSo}/${toiDa})` : `🎯 Đầy (${siSo}/${toiDa})`,
            };
            updateAgentCourseRowUI(key);
            appendAgentLog(`${item.tenMonHoc}: ${msg}`, "warn");
            return { ok: false, retryable: true, msg };
          }
          const fallback = classList.find((c) => isAgentClassOpen(c));
          if (fallback) {
            matched = fallback;
            targetMaLHP = String(fallback.MaLopHocPhan || "");
            appendAgentLog(
              `${item.tenMonHoc}: Lớp cũ đầy/khóa, tự chuyển sang ${targetMaLHP} (${fallback.SiSoDangKy}/${fallback.SiSoToiDa})`,
              "warn"
            );
          }
        }
      } else if (_agentAutoPickOpenClass) {
        matched = classList.find((c) => isAgentClassOpen(c)) || classList[0];
        if (matched) {
          targetMaLHP = String(matched.MaLopHocPhan || "");
        }
      }

      if (!matched || !matched.IdLopHocPhanString) {
        const msg = isSpecificLhpCode
          ? `Không tìm thấy mã LHP ${targetMaLHP}`
          : "Chưa chọn mã LHP 12 số cụ thể";
        _agentStatusByCourseKey[key] = { state: "err", msg: `❌ ${msg}` };
        updateAgentCourseRowUI(key);
        appendAgentLog(`${item.tenMonHoc}: ${msg}`, "err");
        return { ok: false, retryable: true, msg };
      }

      if (!isAgentClassOpen(matched)) {
        const siSo = Number(matched.SiSoDangKy ?? 0);
        const toiDa = Number(matched.SiSoToiDa ?? 0);
        const rawStatus = removeVietnameseTones(String(matched.TrangThai || matched.TrangThaiLopHocPhan || ""));
        const isLocked = rawStatus.includes("da khoa") || rawStatus.includes("tam khoa") || rawStatus.includes("huy");
        const msg = isLocked
          ? `Lớp ${targetMaLHP} đang khóa (${siSo}/${toiDa})`
          : `Lớp ${targetMaLHP} đã đầy (${siSo}/${toiDa})`;
        _agentStatusByCourseKey[key] = {
          state: "wait",
          msg: isLocked ? `🔒 Khóa (${siSo}/${toiDa})` : `🎯 Đầy (${siSo}/${toiDa})`,
        };
        updateAgentCourseRowUI(key);
        appendAgentLog(`${item.tenMonHoc}: ${msg}`, "warn");
        return { ok: false, retryable: true, msg };
      }

      const idEncrypted = String(matched.IdLopHocPhanString);
      item.idEncrypted = idEncrypted;
      item.maLHP = targetMaLHP;

      // Kiểm tra chi tiết lớp để tự động lấy Tổ TH và các tổ khả dụng
      let availableGroups = [];
      if (item._noThConfirmed !== targetMaLHP) {
        try {
          const detail = await dkhpFormPost("/DangKyHocPhan/GetChiTietLopHocPhan", {
            idLopHocPhan: idEncrypted,
            maNhomTH: -1,
          });
          if (detail && Array.isArray(detail.DSNhomThucHanh) && detail.DSNhomThucHanh.length > 0) {
            availableGroups = detail.DSNhomThucHanh.map((g) => Number(g.MaNhom || 1)).filter((n) => n > 0);
            if ((!nhomTH || nhomTH <= 0) && availableGroups.length > 0) {
              nhomTH = availableGroups[0];
              item.nhomTH = nhomTH;
            }
          } else {
            item._noThConfirmed = targetMaLHP;
          }
        } catch (_) {}
      }

      let groupsToTry = [nhomTH];
      if (availableGroups.length > 0 && _agentAutoPickOpenClass) {
        groupsToTry = [nhomTH, ...availableGroups.filter((g) => g !== nhomTH)];
      }

      let finalRes = null;
      for (let gIdx = 0; gIdx < groupsToTry.length; gIdx++) {
        const curGroup = groupsToTry[gIdx];

        // Bước kiểm tra địa điểm phòng học
        try {
          await dkhpFormPost("/DangKyHocPhan/CheckKhacDiaDiemPhongBuoiHoc", {
            idLopHocPhan: idEncrypted,
            nhomThucHanh: curGroup > 0 ? curGroup : "",
          });
        } catch (_) {}

        _agentStatusByCourseKey[key] = {
          state: "running",
          msg: `🚀 Đang gửi ĐK${curGroup > 0 ? ` (Tổ ${curGroup})` : ""}...`,
        };
        updateAgentCourseRowUI(key);

        // Gọi endpoint đăng ký chính thức với timeout 20s
        const regRes = await dkhpFormPost(
          "/DangKyHocPhan/DangKyHocPhan",
          {
            idLopHocPhan: idEncrypted,
            loaiDangky: Number(hinhThuc || 1),
            idDot: Number(idDot),
            nhomThucHanh: curGroup > 0 ? curGroup : "",
          },
          20000
        );

        const classification = classifyDkhpRegResponse(regRes, targetMaLHP);
        finalRes = classification;

        if (classification.ok) {
          if (curGroup > 0) item.nhomTH = curGroup;
          const msg = `Đã ĐK thành công [${targetMaLHP}]${curGroup > 0 ? ` (Tổ ${curGroup})` : ""}`;
          _agentStatusByCourseKey[key] = { state: "ok", msg: `✅ ${msg}` };
          updateAgentCourseRowUI(key);
          appendAgentLog(`🎉 ${item.tenMonHoc}: ${msg}!`, "ok");
          return { ok: true, retryable: false, isCoReq: false, msg };
        }

        // Nếu lỗi do đầy/hết chỗ ở Tổ TH này và còn Tổ TH khác để thử -> xoay vòng thử tiếp
        if (classification.state === "wait" && gIdx < groupsToTry.length - 1) {
          appendAgentLog(
            `${item.tenMonHoc} [${targetMaLHP} - Tổ ${curGroup}]: ${classification.msg} -> Đang tự động thử tiếp Tổ ${groupsToTry[gIdx + 1]}...`,
            "warn"
          );
          await sleep(200);
          continue;
        }
        break;
      }

      _agentStatusByCourseKey[key] = {
        state: finalRes.state,
        msg: `${finalRes.state === "ok" ? "✅" : finalRes.state === "wait" ? "⏳" : "❌"} ${finalRes.msg}`,
      };
      updateAgentCourseRowUI(key);
      appendAgentLog(
        `${item.tenMonHoc}: ${finalRes.msg}`,
        finalRes.state === "ok" ? "ok" : finalRes.state === "wait" ? "warn" : "err"
      );
      return {
        ok: finalRes.ok,
        retryable: finalRes.retryable,
        isCoReq: finalRes.isCoReq,
        msg: finalRes.msg,
      };
    } catch (err) {
      const msg = err.message || "Lỗi kết nối";
      _agentStatusByCourseKey[key] = { state: "err", msg: `❌ ${msg}` };
      updateAgentCourseRowUI(key);
      appendAgentLog(`${item.tenMonHoc}: ${msg}`, "err");
      return { ok: false, retryable: true, msg };
    }
  }

  // Tự động thao tác DOM từng bước trên trang dkhp.iuh.edu.vn/DangKyHocPhan
  async function runDomClickAutomation() {
    if (_agentIsRunning) return;
    const list = _agentPlannedByDot[_agentSelectedDot] || [];
    const selectedItems = getCheckedClipboardItems(list);
    if (selectedItems.length === 0) {
      appendAgentLog("Chưa chọn môn nào trong Clipboard để chạy DOM.", "warn");
      return;
    }

    _agentIsRunning = true;
    updateAgentButtonsState();
    appendAgentLog(`🤖 Bắt đầu tự động thao tác DOM cho ${selectedItems.length} môn...`, "info");

    try {
      // 1. Chọn đợt đăng ký #ddk và loại đăng ký input[name="sv-dk"]
      const ddkEl = document.getElementById("ddk");
      if (ddkEl && String(ddkEl.value) !== String(_agentSelectedDot)) {
        ddkEl.value = String(_agentSelectedDot);
        ddkEl.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(1200);
      }

      const radEl = document.querySelector(
        `input[name="sv-dk"][value="${_agentHinhThuc}"]`
      );
      if (radEl && !radEl.checked) {
        radEl.click();
        await sleep(1000);
      }

      for (const item of selectedItems) {
        if (!_agentIsRunning) break;
        const key = getCourseKey(item);
        if (_agentStatusByCourseKey[key]?.state === "ok") continue;

        _agentStatusByCourseKey[key] = { state: "running", msg: "🤖 Đang chọn môn..." };
        updateAgentCourseRowUI(key);

        // Tìm dòng môn học trong bảng #monHocCho
        const resolved = resolveCourseParamsOnPage(item);
        const maMH = resolved.maMonHoc;
        const maHP = resolved.dsHocPhanDuocHoc;
        let courseRow =
          (maMH ? document.querySelector(`#monHocCho tbody tr.monhoc_${CSS.escape(maMH)}`) : null) ||
          Array.from(document.querySelectorAll("#monHocCho tbody tr.monhoctr")).find(
            (tr) =>
              (maMH && tr.textContent.includes(maMH)) ||
              (maHP && tr.textContent.includes(maHP)) ||
              (item.tenMonHoc && tr.textContent.includes(item.tenMonHoc))
          );

        if (!courseRow) {
          appendAgentLog(
            `Không thấy môn ${item.tenMonHoc} trên bảng Môn học chờ, chuyển sang gọi API trực tiếp...`,
            "warn"
          );
          await registerSingleCourseAjax(item, _agentSelectedDot, _agentHinhThuc);
          continue;
        }

        // Đánh dấu stale các hàng lớp học cũ trong #lopHocCho trước khi click
        document.querySelectorAll("#lopHocCho tbody tr").forEach((tr) => tr.setAttribute("data-iuh-stale", "1"));

        courseRow.scrollIntoView({ behavior: "smooth", block: "center" });
        courseRow.click();

        // Chờ danh sách lớp mới #lopHocCho hiển thị (kiểm tra không bị stale)
        let classRows = [];
        for (let w = 0; w < 16; w++) {
          await sleep(250);
          const matchingRows = maMH ? Array.from(document.querySelectorAll(`#lopHocCho tbody tr.mh_${CSS.escape(maMH)}`)) : [];
          if (matchingRows.length > 0) {
            classRows = matchingRows;
            break;
          }
          const freshRows = Array.from(document.querySelectorAll("#lopHocCho tbody tr.lophoctr:not([data-iuh-stale])"));
          if (freshRows.length > 0) {
            classRows = freshRows;
            break;
          }
        }

        if (classRows.length === 0) {
          _agentStatusByCourseKey[key] = {
            state: "wait",
            msg: "⚠️ Không có lớp mở trên bảng",
          };
          updateAgentCourseRowUI(key);
          appendAgentLog(`${item.tenMonHoc}: Không tìm thấy lớp mở trong #lopHocCho`, "warn");
          continue;
        }

        const targetMaLHP = String(item.maLHP || "").trim();
        const isSpecificLhp =
          targetMaLHP.length >= 11 &&
          targetMaLHP !== maHP &&
          targetMaLHP !== maMH;
        let targetRow = null;
        if (isSpecificLhp) {
          targetRow = classRows.find((tr) => tr.textContent.includes(targetMaLHP));
        }
        if (!targetRow && _agentAutoPickOpenClass) {
          targetRow =
            classRows.find((tr) => !tr.textContent.toLowerCase().includes("đã khóa")) ||
            classRows[0];
        }

        if (!targetRow) {
          _agentStatusByCourseKey[key] = {
            state: "err",
            msg: `❌ Không thấy lớp ${targetMaLHP}`,
          };
          updateAgentCourseRowUI(key);
          appendAgentLog(`${item.tenMonHoc}: Không thấy mã LHP ${targetMaLHP}`, "err");
          continue;
        }

        // Đánh dấu stale các chi tiết lớp cũ trong #chiTietLopHoc trước khi click lớp
        document.querySelectorAll("#chiTietLopHoc tbody tr").forEach((tr) => tr.setAttribute("data-iuh-stale", "1"));

        targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
        targetRow.click();

        // Chờ TimLopHocChiTiet nạp xong bảng #chiTietLopHoc và mở khóa nút #dkMonHoc
        for (let w = 0; w < 16; w++) {
          await sleep(250);
          const freshCtRows = document.querySelectorAll("#chiTietLopHoc tbody tr:not([data-iuh-stale])");
          const dkBtnCheck = document.getElementById("dkMonHoc");
          if (freshCtRows.length > 0 && dkBtnCheck && !dkBtnCheck.disabled) break;
        }
        await sleep(150);

        // Chọn nhóm thực hành nếu #selectNhomTH có option hợp lệ (> 0)
        const selectTH = document.getElementById("selectNhomTH");
        if (selectTH && selectTH.options.length > 0) {
          const validOpts = Array.from(selectTH.options).filter(
            (opt) => opt.value && Number(opt.value) > 0
          );
          if (validOpts.length > 0) {
            const desiredOpt =
              (item.nhomTH &&
                Number(item.nhomTH) > 0 &&
                validOpts.find((o) => Number(o.value) === Number(item.nhomTH))) ||
              validOpts[0];
            selectTH.value = desiredOpt.value;
            selectTH.dispatchEvent(new Event("change", { bubbles: true }));
            await sleep(250);
          }
        }

        const dkBtn = document.getElementById("dkMonHoc");
        if (dkBtn && !dkBtn.disabled) {
          dkBtn.click();

          // Chờ và tự động xử lý SweetAlert2: xác nhận địa điểm khác & đọc thông báo thật
          let popupMessage = "";
          let popupSuccess = false;
          for (let s = 0; s < 12; s++) {
            await sleep(300);
            const swalConfirm = document.querySelector(
              ".swal2-container .swal2-confirm:not(:disabled)"
            );
            const swalTitle = document.querySelector(".swal2-container #swal2-title, .swal2-container .swal2-title");
            const swalContent = document.querySelector(".swal2-container #swal2-content, .swal2-container .swal2-html-container");
            const titleText = (swalTitle?.textContent || "").toLowerCase();
            const contentText = swalContent?.textContent || "";

            if (titleText.includes("xác nhận") && swalConfirm && swalConfirm.offsetParent !== null) {
              swalConfirm.click();
              await sleep(400);
              continue;
            }

            if (contentText || titleText) {
              popupMessage = (swalTitle?.textContent ? `${swalTitle.textContent}: ` : "") + contentText;
              if (titleText.includes("thành công") || contentText.toLowerCase().includes("thành công")) {
                popupSuccess = true;
              }
              if (swalConfirm && swalConfirm.offsetParent !== null) {
                swalConfirm.click();
              }
              break;
            }
          }

          if (!popupMessage) {
            const lopDaDkTable = document.getElementById("lopDaDK");
            if (lopDaDkTable && (lopDaDkTable.textContent.includes(targetMaLHP) || lopDaDkTable.textContent.includes(item.tenMonHoc))) {
              popupSuccess = true;
              popupMessage = `Đã thấy môn [${targetMaLHP}] trong bảng Lớp đã đăng ký`;
            }
          }

          const classification = classifyDkhpRegResponse(popupSuccess ? { check: true } : popupMessage, targetMaLHP);
          _agentStatusByCourseKey[key] = {
            state: classification.state,
            msg: `${classification.state === "ok" ? "✅" : classification.state === "wait" ? "⏳" : "❌"} ${classification.msg}`,
          };
          updateAgentCourseRowUI(key);
          appendAgentLog(
            `${item.tenMonHoc}: ${classification.msg}`,
            classification.state === "ok" ? "ok" : classification.state === "wait" ? "warn" : "err"
          );
        } else {
          await registerSingleCourseAjax(item, _agentSelectedDot, _agentHinhThuc);
        }
      }
    } finally {
      _agentIsRunning = false;
      updateAgentButtonsState();
      refreshDkhpPageRegisteredTable();
    }
  }

  function refreshDkhpPageRegisteredTable() {
    try {
      const ddkEl = document.getElementById("ddk");
      if (ddkEl) {
        ddkEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } catch (_) {}
  }

  function getCheckedClipboardItems(list) {
    const panel = document.getElementById("iuh-dkhp-agent-panel");
    if (!panel) return list;
    const checkedKeys = new Set(
      Array.from(panel.querySelectorAll(".iuh-agent-item-chk:checked")).map((el) =>
        el.getAttribute("data-key")
      )
    );
    return list.filter((item) => checkedKeys.has(getCourseKey(item)));
  }

  async function runBatchDirectAjax(isSniperTick = false) {
    if (_agentIsRunning) return;
    const list = _agentPlannedByDot[_agentSelectedDot] || [];
    const selectedItems = getCheckedClipboardItems(list);

    if (selectedItems.length === 0) {
      if (!isSniperTick) {
        appendAgentLog("Vui lòng tích chọn ít nhất 1 môn trong Clipboard.", "warn");
      }
      return;
    }

    _agentIsRunning = true;
    updateAgentButtonsState();

    if (!isSniperTick) {
      appendAgentLog(
        `⚡ Bắt đầu Đăng ký Siêu tốc (API) cho ${selectedItems.length} môn...`,
        "info"
      );
    }

    let anySuccess = false;
    let remainingRetryable = 0;
    const failedWithCoReqItems = [];

    try {
      // 1. Kiểm tra trạng thái cổng đăng ký bằng 1 request nhẹ
      try {
        const dotCheck = await dkhpFormPost("/DangKyHocPhan/CheckDotChoPhepDangKy", {
          idDot: Number(_agentSelectedDot),
        });
        const checkStr = typeof dotCheck === "string" ? dotCheck.trim() : (dotCheck?.message || "");
        if (checkStr.length > 0) {
          const lower = checkStr.toLowerCase();
          if (lower.includes("thời gian") || lower.includes("chưa mở") || lower.includes("chưa đến giờ")) {
            appendAgentLog(`⏳ Cổng DKHP đợt ${_agentSelectedDot} chưa mở: "${checkStr}" — Đang tiếp tục canh...`, "warn");
            return;
          }
        }
      } catch (_) {}

      // 2. Pass 1
      for (const item of selectedItems) {
        const key = getCourseKey(item);
        if (_agentStatusByCourseKey[key]?.state === "ok") continue;

        const res = await registerSingleCourseAjax(
          item,
          _agentSelectedDot,
          _agentHinhThuc
        );
        if (res.ok) {
          anySuccess = true;
        } else {
          if (res.isCoReq) failedWithCoReqItems.push(item);
          if (res.retryable) remainingRetryable++;
        }
        if (agentShouldAbortSniper()) {
          appendAgentLog(
            _agentBlocked
              ? "🛑 Cổng DKHP chặn yêu cầu (WAF/403). Đã dừng tự động để bảo vệ phiên đăng nhập."
              : `🛑 ${AGENT_MAX_FAIL_STREAK} lần lỗi liên tiếp từ DKHP. Đã dừng tự động để bảo vệ phiên đăng nhập.`,
            "err"
          );
          stopAgentSniperMode();
          break;
        }
        await sleep(180);
      }

      // 3. Pass 2 (Song hành)
      if (anySuccess && failedWithCoReqItems.length > 0) {
        appendAgentLog(
          "🔄 Có môn đã đăng ký thành công! Đang kích hoạt Lượt 2 (Pass 2) để tự động đăng ký lại các môn có yêu cầu Song hành...",
          "info"
        );
        for (const coReqItem of failedWithCoReqItems) {
          const key = getCourseKey(coReqItem);
          if (_agentStatusByCourseKey[key]?.state === "ok") continue;
          const res2 = await registerSingleCourseAjax(
            coReqItem,
            _agentSelectedDot,
            _agentHinhThuc
          );
          if (res2.ok) {
            anySuccess = true;
            remainingRetryable = Math.max(0, remainingRetryable - 1);
          }
          await sleep(180);
        }
      }
    } finally {
      _agentIsRunning = false;
      updateAgentButtonsState();
    }

    if (anySuccess) {
      refreshDkhpPageRegisteredTable();
    }

    if (_agentSniperIntervalId && remainingRetryable === 0) {
      stopAgentSniperMode();
      appendAgentLog("🎉 Tất cả các môn đã xử lý xong, tự động dừng Canh Slot!", "ok");
    }
  }

  async function toggleAgentSniperMode() {
    if (_agentSniperToggling) return;
    _agentSniperToggling = true;

    try {
      if (_agentSniperIntervalId) {
        stopAgentSniperMode();
        appendAgentLog("⏹️ Đã dừng chế độ Canh Slot tự động.", "warn");
        return;
      }

      const secInput = document.getElementById("iuh-agent-sniper-sec");
      _agentSniperIntervalSec = Math.max(
        AGENT_SNIPER_MIN_SEC,
        parseInt(secInput?.value || String(AGENT_SNIPER_MIN_SEC), 10) || AGENT_SNIPER_MIN_SEC
      );
      if (secInput) secInput.value = String(_agentSniperIntervalSec);

      // Chỉ cho phép 1 sniper chạy tại một thời điểm (Dashboard hoặc trang DKHP)
      const gotLock = await acquireAgentSniperLock(_agentSniperIntervalSec);
      if (!gotLock) {
        appendAgentLog(
          "⚠️ Đang có một Canh Slot khác chạy (trên tab Dashboard). Hãy dừng nó trước khi bật ở đây.",
          "warn"
        );
        return;
      }
      _agentFailStreak = 0;
      _agentBlocked = false;

      appendAgentLog(
        `🎯 Đã bật Canh Slot tự động (thử lại mỗi ${_agentSniperIntervalSec} giây)...`,
        "ok"
      );
      _agentSniperIntervalId = setInterval(() => {
        if (agentShouldAbortSniper()) {
          stopAgentSniperMode();
          return;
        }
        heartbeatAgentSniperLock();
        runBatchDirectAjax(true);
      }, _agentSniperIntervalSec * 1000);
      runBatchDirectAjax(false);
      updateAgentButtonsState();
    } finally {
      _agentSniperToggling = false;
    }
  }

  function stopAgentSniperMode() {
    if (_agentSniperIntervalId) {
      clearInterval(_agentSniperIntervalId);
      _agentSniperIntervalId = null;
    }
    releaseAgentSniperLock();
    updateAgentButtonsState();
  }

  function updateAgentCourseRowUI(key) {
    const badge = document.querySelector(
      `.iuh-agent-status-badge[data-key="${CSS.escape(key)}"]`
    );
    if (!badge) return;
    const st = _agentStatusByCourseKey[key] || { state: "idle", msg: "⏸️ Chờ lệnh" };
    badge.textContent = st.msg;
    if (st.state === "ok") {
      badge.style.background = "rgba(16,185,129,0.2)";
      badge.style.color = "#34d399";
    } else if (st.state === "running") {
      badge.style.background = "rgba(59,130,246,0.2)";
      badge.style.color = "#60a5fa";
    } else if (st.state === "wait") {
      badge.style.background = "rgba(245,158,11,0.2)";
      badge.style.color = "#fbbf24";
    } else if (st.state === "err") {
      badge.style.background = "rgba(239,68,68,0.2)";
      badge.style.color = "#f87171";
    } else {
      badge.style.background = "rgba(148,163,184,0.15)";
      badge.style.color = "#94a3b8";
    }
  }

  function updateAgentButtonsState() {
    const btnFast = document.getElementById("iuh-agent-btn-fast");
    const btnDom = document.getElementById("iuh-agent-btn-dom");
    const btnSniper = document.getElementById("iuh-agent-btn-sniper");
    if (btnFast) {
      btnFast.disabled = _agentIsRunning;
      btnFast.textContent = _agentIsRunning
        ? "⏳ Đang gửi lệnh ĐK..."
        : "⚡ ĐK Siêu tốc (API)";
    }
    if (btnDom) {
      btnDom.disabled = _agentIsRunning;
    }
    if (btnSniper) {
      btnSniper.textContent = _agentSniperIntervalId
        ? `⏹️ Dừng Canh (${_agentSniperIntervalSec}s)`
        : "🎯 Canh Slot Tự Động";
      btnSniper.style.background = _agentSniperIntervalId
        ? "rgba(239,68,68,0.25)"
        : "rgba(245,158,11,0.2)";
      btnSniper.style.color = _agentSniperIntervalId ? "#f87171" : "#fbbf24";
    }
  }

  function renderAgentPanel() {
    const path = window.location.pathname.toLowerCase();
    if (!path.includes("dangkyhocphan") && !document.getElementById("monHocCho")) {
      return;
    }

    let panel = document.getElementById("iuh-dkhp-agent-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "iuh-dkhp-agent-panel";
      panel.style.cssText = `
        position: fixed; bottom: 16px; right: 16px; z-index: 999999;
        width: 410px; max-width: calc(100vw - 24px);
        background: #0f172a; color: #f8fafc;
        border: 1px solid #334155; border-radius: 14px;
        box-shadow: 0 18px 42px rgba(0,0,0,0.55);
        font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
        font-size: 12.5px; overflow: hidden;
      `;
      document.body.appendChild(panel);
    }

    const list = _agentPlannedByDot[_agentSelectedDot] || [];

    if (_agentMinimized) {
      panel.style.width = "auto";
      panel.innerHTML = `
        <button id="iuh-agent-expand-btn" type="button" style="
          background: linear-gradient(135deg, #2563eb, #10b981);
          color: #fff; border: none; padding: 10px 16px; border-radius: 12px;
          font-weight: 700; font-size: 13px; cursor: pointer; display: flex; align-items: center; gap: 8px;
        ">
          🚀 IUH Auto-ĐKHP (${list.length} môn trong Clipboard) ▲
        </button>
      `;
      panel
        .querySelector("#iuh-agent-expand-btn")
        ?.addEventListener("click", () => {
          _agentMinimized = false;
          renderAgentPanel();
        });
      return;
    }

    panel.style.width = "410px";

    const regRowsInDot = _agentDataByDot[_agentSelectedDot]?.rows || [];
    const isItemAlreadyRegInDot = (item) => {
      const hp = String(item.maHocPhan || "").trim();
      const mh = String(item.maMonHoc || "").trim();
      const lhp = String(item.maLHP || "").trim();
      const ten = removeVietnameseTones(String(item.tenMonHoc || "").trim());
      return regRowsInDot.some((r) => {
        const rLhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
        const rPrefix = rLhp.length >= 10 ? rLhp.substring(0, 10) : "";
        const rMh = rLhp.length >= 10 ? rLhp.substring(4, 10) : "";
        const rTen = removeVietnameseTones(String(r.TenMonHoc || "").trim());
        return (
          (lhp && rLhp && lhp === rLhp) ||
          (hp && rPrefix && hp === rPrefix) ||
          (mh && rMh && mh === rMh) ||
          (ten && rTen && ten === rTen)
        );
      });
    };

    const rowsHtml =
      list.length === 0
        ? `<div style="padding:18px; text-align:center; color:#94a3b8;">
            Clipboard đợt <b>${escapeHtml(_agentSelectedDot)}</b> đang trống.<br/>
            Hãy chọn môn từ <b>IUH Dashboard &rarr; Chương trình khung / Lịch dự kiến</b>.
          </div>`
        : list
            .map((item) => {
              const key = getCourseKey(item);
              const alreadyReg = isItemAlreadyRegInDot(item);
              const st =
                _agentStatusByCourseKey[key] ||
                (alreadyReg
                  ? { state: "wait", msg: "⇄ Ướm đổi (Đã ĐK)" }
                  : { state: "idle", msg: "⏸️ Chờ lệnh" });
              const isRealLhp =
                item.maLHP &&
                item.maLHP !== item.maMonHoc &&
                item.maLHP !== item.maHocPhan;
              return `
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 10px; border-bottom:1px solid rgba(255,255,255,0.06); background:rgba(30,41,59,0.5);">
                  <label style="display:flex; align-items:flex-start; gap:7px; cursor:pointer; flex:1; min-width:0; margin:0; font-weight:normal;">
                    <input type="checkbox" class="iuh-agent-item-chk" data-key="${escapeHtml(key)}" ${alreadyReg ? "" : "checked"} style="margin-top:3px; accent-color:#3b82f6;" />
                    <div style="min-width:0;">
                      <div style="font-weight:700; color:#f8fafc; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(item.tenMonHoc)}">
                        ${escapeHtml(item.tenMonHoc)}
                      </div>
                      <div style="font-size:11px; color:#94a3b8;">
                        Mã LHP: <b style="color:${isRealLhp ? "#60a5fa" : "#fbbf24"}; font-family:monospace;">${escapeHtml(item.maLHP || item.maHocPhan)}</b>
                        ${item.nhomTH ? ` &bull; <span style="color:#34d399;">Tổ TH ${escapeHtml(item.nhomTH)}</span>` : ""}
                      </div>
                    </div>
                  </label>
                  <span class="iuh-agent-status-badge" data-key="${escapeHtml(key)}" style="padding:2px 8px; border-radius:99px; font-size:11px; font-weight:700; white-space:nowrap; background:rgba(148,163,184,0.15); color:#94a3b8;">
                    ${escapeHtml(st.msg)}
                  </span>
                </div>
              `;
            })
            .join("");

    panel.innerHTML = `
      <div style="background:linear-gradient(135deg, #1e293b, #0f172a); padding:11px 14px; border-bottom:1px solid #334155; display:flex; justify-content:space-between; align-items:center;">
          <div style="display:flex; align-items:center; gap:7px; min-width:0;">
            <span style="font-size:16px;">🚀</span>
            <div style="min-width:0;">
              <div style="font-weight:800; font-size:13px; color:#f8fafc;">IUH Auto-ĐKHP Assistant</div>
              <div style="font-size:10.5px; color:#38bdf8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                ${
                  _agentActiveProfile?.mssv
                    ? `👤 ${escapeHtml(_agentActiveProfile.mssv)}${_agentActiveProfile.hoTen ? ` · ${escapeHtml(_agentActiveProfile.hoTen)}` : ""} (${list.length} môn)`
                    : `Đồng bộ trực tiếp với Clipboard (${list.length} môn)`
                }
              </div>
            </div>
          </div>
        <button id="iuh-agent-min-btn" type="button" style="background:transparent; border:1px solid #475569; color:#cbd5e1; border-radius:6px; padding:2px 8px; font-size:11px; cursor:pointer;">Thu gọn ▼</button>
      </div>

      <div style="max-height:190px; overflow-y:auto;">
        ${rowsHtml}
      </div>

      <div style="padding:10px 12px; background:#0b1120; border-top:1px solid #1e293b;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; font-size:11.5px;">
          <label style="display:flex; align-items:center; gap:5px; cursor:pointer; color:#cbd5e1; margin:0; font-weight:normal;">
            <input type="checkbox" id="iuh-agent-autopick-chk" ${_agentAutoPickOpenClass ? "checked" : ""} style="accent-color:#10b981;" />
            Tự chọn lớp còn chỗ nếu lớp ghim đầy/chưa chọn
          </label>
          <div style="display:flex; align-items:center; gap:4px; white-space:nowrap;">
            <span style="color:#94a3b8;">Canh mỗi:</span>
            <input type="number" id="iuh-agent-sniper-sec" value="${_agentSniperIntervalSec}" min="10" max="300" style="width:44px; background:#1e293b; color:#fff; border:1px solid #334155; border-radius:4px; padding:2px 4px; text-align:center; font-size:11px;" />
            <span style="color:#94a3b8;">s</span>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:6px;">
          <button id="iuh-agent-btn-fast" type="button" style="background:linear-gradient(135deg, #2563eb, #1d4ed8); color:#fff; border:none; border-radius:7px; padding:8px 10px; font-weight:700; font-size:12px; cursor:pointer;">
            ⚡ ĐK Siêu tốc (API)
          </button>
          <button id="iuh-agent-btn-sniper" type="button" style="background:rgba(245,158,11,0.2); color:#fbbf24; border:1px solid rgba(245,158,11,0.4); border-radius:7px; padding:8px 10px; font-weight:700; font-size:12px; cursor:pointer;">
            🎯 Canh Slot Tự Động
          </button>
        </div>

        <button id="iuh-agent-btn-dom" type="button" style="width:100%; background:rgba(16,185,129,0.16); color:#34d399; border:1px solid rgba(16,185,129,0.35); border-radius:7px; padding:6px 10px; font-weight:600; font-size:11.5px; cursor:pointer;">
          🤖 Tự động Click chọn từng môn trên giao diện web
        </button>

        <div id="iuh-agent-log-box" style="margin-top:8px; max-height:95px; overflow-y:auto; background:#020617; border:1px solid #1e293b; border-radius:6px; padding:6px 8px; font-family:monospace; font-size:11px; line-height:1.4;">
          <div style="color:#64748b;">Sẵn sàng hỗ trợ đăng ký học phần...</div>
        </div>
      </div>
    `;

    list.forEach((item) => updateAgentCourseRowUI(getCourseKey(item)));
    updateAgentButtonsState();

    panel.querySelector("#iuh-agent-min-btn")?.addEventListener("click", () => {
      _agentMinimized = true;
      renderAgentPanel();
    });

    panel
      .querySelector("#iuh-agent-autopick-chk")
      ?.addEventListener("change", (e) => {
        _agentAutoPickOpenClass = !!e.target.checked;
      });

    const sniperSecEl = panel.querySelector("#iuh-agent-sniper-sec");
    if (sniperSecEl) {
      const syncSniperSec = () => {
        const val = parseInt(sniperSecEl.value, 10);
        if (!isNaN(val) && val > 0) {
          _agentSniperIntervalSec = Math.max(AGENT_SNIPER_MIN_SEC, val);
        }
      };
      sniperSecEl.addEventListener("input", syncSniperSec);
      sniperSecEl.addEventListener("change", () => {
        const val = parseInt(sniperSecEl.value, 10);
        _agentSniperIntervalSec = Math.max(
          AGENT_SNIPER_MIN_SEC,
          val || AGENT_SNIPER_MIN_SEC
        );
        sniperSecEl.value = String(_agentSniperIntervalSec);
      });
    }

    panel
      .querySelector("#iuh-agent-btn-fast")
      ?.addEventListener("click", () => runBatchDirectAjax(false));

    panel
      .querySelector("#iuh-agent-btn-sniper")
      ?.addEventListener("click", () => toggleAgentSniperMode());

    panel
      .querySelector("#iuh-agent-btn-dom")
      ?.addEventListener("click", () => runDomClickAutomation());
  }

  function scrapeLopDaDK() {
    const table = document.getElementById("lopDaDK");
    if (!table) return [];
    const trs = table.querySelectorAll("tbody tr");
    if (trs.length === 0) return [];

    const rows = [];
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

    if (rows.length > 0) {
      chrome.storage.local.get("iuh_lhp_data_by_dot", (r) => {
        const cached = r?.iuh_lhp_data_by_dot || {};
        const ddkEl = document.getElementById("ddk");
        const dot =
          (ddkEl && ddkEl.value ? String(ddkEl.value).trim() : "") ||
          _agentSelectedDot ||
          "65";
        cached[dot] = cached[dot] || { idDot: String(dot), rows: [], schedules: [] };
        rows.forEach((newR) => {
          const exIdx = cached[dot].rows.findIndex(
            (e) => (e.MaLopHocPhan || e.MaLHP) === newR.MaLopHocPhan
          );
          if (exIdx >= 0) {
            cached[dot].rows[exIdx] = { ...cached[dot].rows[exIdx], ...newR };
          } else {
            cached[dot].rows.push(newR);
          }
        });
        // Lọc sạch các lịch học cũ nếu nhóm thực hành không khớp
        if (Array.isArray(cached[dot].schedules)) {
          cached[dot].schedules = cached[dot].schedules.filter((s) => {
            const row = cached[dot].rows.find((r) => (r.MaLopHocPhan || r.MaLHP) === s.maLHP);
            if (!row) return true;
            if (!s.isLT && row.MaNhomThucHanh > 0 && s.nhomTH != null && Number(s.nhomTH) > 0) {
              return Number(s.nhomTH) === Number(row.MaNhomThucHanh);
            }
            return true;
          });
        }
        chrome.storage.local.set({
          iuh_lhp_data_by_dot: cached,
          iuh_lhp_data: cached[dot].rows,
        });
      });
    }

    return rows;
  }

  function parseAgentRawScheduleList(schedules, tenMon, color, selectedNhomTH = null, extraMeta = {}) {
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

      const match = lichHoc.match(/(?:Thứ\s*(\d+)|(CN|Chủ\s*nhật))\s*\(\s*(?:Tiết\s*|T)?(\d+)\s*[-–—]+>?\s*(?:Tiết\s*|T)?(\d+)\s*\)/i);
      if (match) {
        let col = 2;
        if (match[1]) {
          col = parseInt(match[1], 10);
        } else if (match[2]) {
          col = 8;
        }
        const start = parseInt(match[3], 10);
        const end = parseInt(match[4], 10);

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

  function getSelectedDotFromDom() {
    const ddkEl = document.getElementById("ddk");
    return ddkEl && ddkEl.value ? String(ddkEl.value).trim() : "";
  }

  function formatDotNetDate(raw) {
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

  function mapApiRegisteredRows(apiList) {
    if (!Array.isArray(apiList)) return [];
    return apiList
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
          NgayDangKy: formatDotNetDate(item.NgayDangKy),
          TrangThaiLopHocPhan: String(
            item.TrangThaiLopHocPhan || item.TrangThai || "Đã đăng ký"
          ).trim(),
        };
      });
  }

  async function agentSyncFullLhp(idDot, forceRefresh = false) {
    const activeProfile = await ensureAgentStudentProfile(false);
    const domDot = getSelectedDotFromDom();
    const targetDot = Number(idDot || domDot || _agentSelectedDot || 65);
    const dotKey = String(targetDot);

    // 1. Ưu tiên gọi API AJAX chuẩn của trang trường: POST /DangKyHocPhan/GetDanhSachLopHocPhanDaDangKy
    // Hoạt động đúng ở mọi trang thuộc dkhp.iuh.edu.vn (kể cả ThongTinPortal) và đúng cho mọi idDot
    let rows = null;
    try {
      const apiData = await dkhpFormPost(
        "/DangKyHocPhan/GetDanhSachLopHocPhanDaDangKy",
        { idDot: targetDot },
        15000
      );
      if (Array.isArray(apiData)) {
        rows = mapApiRegisteredRows(apiData);
      }
    } catch (err) {
      console.warn("[DKHP Agent] Lỗi gọi GetDanhSachLopHocPhanDaDangKy:", err);
    }

    // 2. Fallback sang bóc tách bảng #lopDaDK trên DOM nếu API không trả mảng và DOM khớp idDot
    if (rows === null && (!domDot || dotKey === domDot)) {
      rows = scrapeLopDaDK();
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      if (Array.isArray(rows)) {
        const emptyStorage = await new Promise((r) =>
          chrome.storage.local.get("iuh_lhp_data_by_dot", r)
        );
        const cachedByDot = emptyStorage?.iuh_lhp_data_by_dot || {};
        cachedByDot[dotKey] = {
          idDot: dotKey,
          rows: [],
          schedules: [],
          fetchedAt: Date.now(),
        };
        chrome.storage.local.set({
          iuh_lhp_data_by_dot: cachedByDot,
          iuh_lhp_data: [],
        });
        return {
          rows: [],
          schedules: [],
          emptyConfirmed: true,
          profile: activeProfile,
          fetchedAt: Date.now(),
        };
      }
      return {
        rows: [],
        schedules: [],
        syncFailed: true,
        profile: activeProfile,
        fetchedAt: Date.now(),
      };
    }

    const storageData = await new Promise((r) =>
      chrome.storage.local.get(["iuh_lhp_class_detail_cache", "iuh_lhp_data_by_dot"], r)
    );
    // Giữ nguyên cache các lớp khác (đặc biệt lớp mở trong Clipboard), chỉ làm mới lịch của các lớp thuộc đợt đang sync khi forceRefresh = true
    const existingDetailCache = storageData?.iuh_lhp_class_detail_cache || {};
    const classDetailCache = { ...existingDetailCache };

    const LHP_COLORS = [
      "#3B82F6", "#EF4444", "#10B981", "#F59E0B", "#8B5CF6",
      "#EC4899", "#06B6D4", "#F97316", "#14B8A6", "#6366F1"
    ];
    const allSchedules = [];

    // Tải chi tiết lịch học từng lớp trong ngữ cảnh tab (FIRST-PARTY, cookies tự động đính kèm)
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const idEncrypted = row.IdLopHocPhanString || row.IDLopHocPhanEncrypted || "";
      const maNhomTH = row.MaNhomThucHanh != null ? Number(row.MaNhomThucHanh) : 0;
      const tenMon = row.TenMonHoc || "(Không tên)";
      const maLHP = row.MaLopHocPhan || row.MaLHP || "";

      let rawSchedList = forceRefresh ? null : classDetailCache[idEncrypted];
      if (!rawSchedList && idEncrypted) {
        try {
          const { res: detailRes, text: detailText } = await agentEnqueue(() =>
            fetchWithTimeout(
              "/DangKyHocPhan/GetChiTietLopHocPhan",
              {
                method: "POST",
                credentials: "include",
                headers: {
                  "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                  "X-Requested-With": "XMLHttpRequest",
                },
                body: `idLopHocPhan=${encodeURIComponent(idEncrypted)}&maNhomTH=${encodeURIComponent(maNhomTH)}`,
              },
              15000
            )
          );
          if (detailRes && detailRes.ok && detailText) {
            if (!detailText.includes("<!DOCTYPE") && !detailText.includes("frmLogin")) {
              const parsed = JSON.parse(detailText);
              rawSchedList = parsed?.ListLichHoc || (Array.isArray(parsed) ? parsed : []);
              classDetailCache[idEncrypted] = rawSchedList;
            }
          }
        } catch (e) {
          console.warn("[DKHP Agent] Lỗi tải chi tiết lớp:", tenMon, e);
        }
        if (!rawSchedList && existingDetailCache[idEncrypted]) {
          rawSchedList = existingDetailCache[idEncrypted];
        }
      }

      if (Array.isArray(rawSchedList) && rawSchedList.length > 0) {
        const parsed = parseAgentRawScheduleList(
          rawSchedList,
          tenMon,
          LHP_COLORS[i % LHP_COLORS.length],
          maNhomTH,
          {
            statusType: "registered",
            maLHP,
            maMonHoc: maLHP.length >= 10 ? maLHP.substring(0, 10) : maLHP,
          }
        );
        allSchedules.push(...parsed);
      }
    }

    const cachedByDot = storageData?.iuh_lhp_data_by_dot || {};
    cachedByDot[dotKey] = {
      idDot: dotKey,
      rows,
      schedules: allSchedules,
      fetchedAt: Date.now(),
    };

    chrome.storage.local.set({
      iuh_lhp_data_by_dot: cachedByDot,
      iuh_lhp_data: rows,
      iuh_lhp_class_detail_cache: classDetailCache,
    });

    return {
      rows,
      schedules: allSchedules,
      profile: activeProfile,
      fetchedAt: Date.now(),
    };
  }

  function extractStudentIdentityFromDoc(doc, rawHtml = "") {
    if (!doc) return { mssv: "", hoTen: "", idSv: "" };
    if (
      doc.getElementById("frmLogin") ||
      doc.getElementById("UserName")
    ) {
      return { mssv: "", hoTen: "", idSv: "" };
    }

    let mssv = "";
    let hoTen = "";
    let idSv = "";

    const bcBold = doc.querySelector("#showw-hid li.active b");
    if (bcBold && /^\d{7,10}$/.test(bcBold.textContent.trim())) {
      mssv = bcBold.textContent.trim();
    }

    if (!mssv) {
      const infoRows = doc.querySelectorAll("#sec_thongtin .info p, .info-account p");
      for (const p of infoRows) {
        const txt = (p.textContent || "").trim();
        if (/MSSV|Mã\s*sinh\s*viên/i.test(txt)) {
          const valSpan = p.querySelector(".info-account-span");
          const cand = valSpan ? valSpan.textContent.trim() : "";
          if (/^\d{7,10}$/.test(cand)) {
            mssv = cand;
            break;
          }
          const m = txt.match(/\b(\d{7,10})\b/);
          if (m) {
            mssv = m[1];
            break;
          }
        }
      }
    }

    if (!mssv) {
      const secTxt = doc.getElementById("sec_thongtin")?.textContent || rawHtml || "";
      const m = secTxt.match(/MSSV\s*:\s*(\d{7,10})/i);
      if (m) mssv = m[1].trim();
    }

    const nameEl = doc.querySelector("#showw .info h3 b, #sec_thongtin .info h3");
    if (nameEl && nameEl.textContent.trim()) {
      hoTen = nameEl.textContent.trim().replace(/\s+/g, " ");
    } else {
      const shortNameEl = doc.querySelector("#showw-hid a");
      if (shortNameEl && shortNameEl.textContent.trim()) {
        hoTen = shortNameEl.textContent.trim();
      }
    }

    if (rawHtml) {
      const mId = rawHtml.match(/var\s+_iDSV\s*=\s*['"](\d+)['"]/);
      if (mId && mId[1]) idSv = mId[1].trim();
    }
    if (!idSv) {
      const scripts = doc.querySelectorAll("script:not([src])");
      for (const sc of scripts) {
        const mId = (sc.textContent || "").match(/var\s+_iDSV\s*=\s*['"](\d+)['"]/);
        if (mId && mId[1]) {
          idSv = mId[1].trim();
          break;
        }
      }
    }

    return { mssv, hoTen, idSv };
  }

  function hasNonEmptyPlannerData(localObj) {
    const planned = localObj?.iuh_lhp_planned_by_dot || {};
    const hasPlanned = Object.keys(planned).some(
      (k) => Array.isArray(planned[k]) && planned[k].length > 0
    );
    const hasDataByDot = Object.keys(localObj?.iuh_lhp_data_by_dot || {}).length > 0;
    return hasPlanned || hasDataByDot || Boolean(localObj?.iuh_ctk_data);
  }

  function reconcileAgentWorkspaceWithMssv(detected) {
    const run = async () => {
      if (!detected || !detected.mssv) return _agentActiveProfile;
      const newMssv = String(detected.mssv).trim();
      if (!/^\d{7,10}$/.test(newMssv)) return _agentActiveProfile;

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

      // 1. Chuyển từ TKSV cũ sang TKSV mới -> Cất dữ liệu TKSV cũ & nạp dữ liệu sạch của TKSV mới
      if (prevOwner && prevOwner !== newMssv) {
        stopAgentSniperMode();
        _agentStatusByCourseKey = {};

        const prevSnap = profiles[prevOwner] || {};
        const prevProfileMeta =
          local?.iuh_dkhp_active_profile?.mssv === prevOwner
            ? local.iuh_dkhp_active_profile
            : null;
        profiles[prevOwner] = {
          ...prevSnap,
          mssv: prevOwner,
          hoTen: prevProfileMeta?.hoTen || prevSnap.hoTen || "",
          idSv: prevProfileMeta?.idSv || prevSnap.idSv || "",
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
        const nextPlanned = existingSnap?.plannedByDot || {};
        const nextDataByDot = existingSnap?.dataByDot || {};
        const nextCtk = existingSnap?.ctkData || null;
        const nextRates = existingSnap?.customRatesByDot || {};
        const nextOverrides = existingSnap?.ltThOverrides || {};

        const nextProfile = {
          mssv: newMssv,
          hoTen: resolvedHoTen,
          idSv: resolvedIdSv,
          isMock: window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1",
          origin: window.location.origin,
          updatedAt: Date.now(),
        };

        profiles[newMssv] = {
          ...(existingSnap || {}),
          ...nextProfile,
          plannedByDot: nextPlanned,
          dataByDot: nextDataByDot,
          ctkData: nextCtk,
          customRatesByDot: nextRates,
          ltThOverrides: nextOverrides,
        };

        await new Promise((r) =>
          chrome.storage.local.set(
            {
              iuh_lhp_owner_mssv: newMssv,
              iuh_ctk_owner_mssv: nextCtk ? newMssv : "",
              iuh_lhp_profiles_by_mssv: profiles,
              iuh_lhp_planned_by_dot: nextPlanned,
              iuh_lhp_data_by_dot: nextDataByDot,
              iuh_lhp_data: [],
              iuh_ctk_data: nextCtk,
              iuh_lhp_custom_rates_by_dot: nextRates,
              iuh_lhp_lt_th_overrides: nextOverrides,
              iuh_lhp_open_courses_by_dot: {},
              iuh_lhp_open_classes_by_course: {},
              iuh_dkhp_idsv: resolvedIdSv,
              iuh_dkhp_active_profile: nextProfile,
            },
            r
          )
        );

        _agentPlannedByDot = nextPlanned;
        _agentActiveProfile = nextProfile;
        renderAgentPanel();
        return nextProfile;
      }

      // 2. Dữ liệu chưa gắn nhãn ownerMssv (vừa nâng cấp hoặc clip offline trước khi mở DKHP)
      if (!prevOwner) {
        if (hasNonEmptyPlannerData(local)) {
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
            profiles[newMssv] = {
              ...(existingSnap || {}),
              ...nextProfile,
              plannedByDot: local?.iuh_lhp_planned_by_dot || {},
              dataByDot: local?.iuh_lhp_data_by_dot || {},
              ctkData: local?.iuh_ctk_data || null,
              customRatesByDot: local?.iuh_lhp_custom_rates_by_dot || {},
              ltThOverrides: local?.iuh_lhp_lt_th_overrides || {},
            };
            await new Promise((r) =>
              chrome.storage.local.set(
                {
                  iuh_lhp_owner_mssv: newMssv,
                  iuh_ctk_owner_mssv: local?.iuh_ctk_data ? newMssv : "",
                  iuh_lhp_profiles_by_mssv: profiles,
                  iuh_dkhp_idsv: resolvedIdSv,
                  iuh_dkhp_active_profile: nextProfile,
                },
                r
              )
            );
            _agentActiveProfile = nextProfile;
            renderAgentPanel();
            return nextProfile;
          }

          // Cất dữ liệu chưa rõ chủ vào ngăn riêng (iuhUser hoặc __unassigned__), mở bảng trắng cho newMssv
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
        const nextPlanned = existingSnap?.plannedByDot || {};
        const nextDataByDot = existingSnap?.dataByDot || {};
        const nextCtk = existingSnap?.ctkData || null;
        const nextRates = existingSnap?.customRatesByDot || {};
        const nextOverrides = existingSnap?.ltThOverrides || {};
        const nextProfile = {
          mssv: newMssv,
          hoTen: resolvedHoTen,
          idSv: resolvedIdSv,
          isMock: window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1",
          origin: window.location.origin,
          updatedAt: Date.now(),
        };

        profiles[newMssv] = {
          ...(existingSnap || {}),
          ...nextProfile,
          plannedByDot: nextPlanned,
          dataByDot: nextDataByDot,
          ctkData: nextCtk,
          customRatesByDot: nextRates,
          ltThOverrides: nextOverrides,
        };

        await new Promise((r) =>
          chrome.storage.local.set(
            {
              iuh_lhp_owner_mssv: newMssv,
              iuh_ctk_owner_mssv: nextCtk ? newMssv : "",
              iuh_lhp_profiles_by_mssv: profiles,
              iuh_lhp_planned_by_dot: nextPlanned,
              iuh_lhp_data_by_dot: nextDataByDot,
              iuh_lhp_data: [],
              iuh_ctk_data: nextCtk,
              iuh_lhp_custom_rates_by_dot: nextRates,
              iuh_lhp_lt_th_overrides: nextOverrides,
              iuh_lhp_open_courses_by_dot: {},
              iuh_lhp_open_classes_by_course: {},
              iuh_dkhp_idsv: resolvedIdSv,
              iuh_dkhp_active_profile: nextProfile,
            },
            r
          )
        );
        _agentPlannedByDot = nextPlanned;
        _agentActiveProfile = nextProfile;
        renderAgentPanel();
        return nextProfile;
      }

      // 3. Cùng một TKSV (prevOwner === newMssv): cập nhật bổ sung hoTen / _iDSV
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
        isMock: window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1",
        origin: window.location.origin,
        updatedAt: Date.now(),
      };

      profiles[newMssv] = {
        ...(existingSnap || {}),
        ...nextProfile,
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
      };

      const patch = {
        iuh_dkhp_active_profile: nextProfile,
        iuh_lhp_profiles_by_mssv: profiles,
      };
      if (mergedIdSv) patch.iuh_dkhp_idsv = mergedIdSv;

      await new Promise((r) => chrome.storage.local.set(patch, r));
      _agentActiveProfile = nextProfile;
      return nextProfile;
    };

    const p = _agentProfileReconcileTail.then(run, run);
    _agentProfileReconcileTail = p.catch(() => {});
    return p;
  }

  async function ensureAgentStudentProfile(fetchIdSvIfMissing = false) {
    const pLower = window.location.pathname.toLowerCase();
    if (
      pLower.includes("dang-nhap") ||
      pLower.includes("login") ||
      document.getElementById("frmLogin") ||
      document.getElementById("UserName")
    ) {
      return null;
    }

    const domIdentity = extractStudentIdentityFromDoc(document);
    let profile = domIdentity.mssv
      ? await reconcileAgentWorkspaceWithMssv(domIdentity)
      : _agentActiveProfile;

    if (fetchIdSvIfMissing && (!profile || !profile.idSv || !profile.mssv)) {
      try {
        const { res, text } = await agentEnqueue(() =>
          fetchWithTimeout(
            "/DangKyHocPhan",
            { method: "GET", credentials: "include" },
            12000
          )
        );
        if (
          res &&
          res.ok &&
          text &&
          !text.includes("frmLogin") &&
          !text.includes('id="UserName"')
        ) {
          const doc = new DOMParser().parseFromString(text, "text/html");
          const fetchedIdentity = extractStudentIdentityFromDoc(doc, text);
          const merged = {
            mssv: fetchedIdentity.mssv || domIdentity.mssv || profile?.mssv || "",
            hoTen: fetchedIdentity.hoTen || domIdentity.hoTen || profile?.hoTen || "",
            idSv: fetchedIdentity.idSv || domIdentity.idSv || profile?.idSv || "",
          };
          if (merged.mssv) {
            profile = await reconcileAgentWorkspaceWithMssv(merged);
          } else if (merged.idSv) {
            chrome.storage.local.set({ iuh_dkhp_idsv: merged.idSv });
          }
        }
      } catch (_) {}
    }

    return profile;
  }

  async function initDkhpAgent() {
    // 1. Trích xuất thụ động MSSV + Họ tên + _iDSV và cô lập không gian lưu trữ TRƯỚC KHI cào bảng #lopDaDK
    await ensureAgentStudentProfile(true);

    // 2. Tự động cào bảng lớp đã đăng ký khi mở trang dkhp.iuh.edu.vn
    scrapeLopDaDK();

    // Quan sát biến động bảng #lopDaDK (sau khi đăng ký / hủy môn) để cập nhật sang Dashboard
    const lopDaDkEl = document.getElementById("lopDaDK");
    if (lopDaDkEl) {
      const obs = new MutationObserver(() => {
        scrapeLopDaDK();
      });
      obs.observe(lopDaDkEl, { childList: true, subtree: true });
    }

    // Kiểm tra xem trang hiện tại đã có form đăng nhập (tức chưa đăng nhập / hết phiên)
    function isAgentOnLoginPage() {
      const p = window.location.pathname.toLowerCase();
      return (
        p.includes("dang-nhap") ||
        p.includes("login") ||
        Boolean(document.getElementById("frmLogin") || document.getElementById("UserName"))
      );
    }

    function getAntiForgeryToken() {
      const inp = document.querySelector('input[name="__RequestVerificationToken"]');
      return inp ? String(inp.value || "").trim() : "";
    }

    async function runDkhpHeartbeatPing(force = false) {
      if (isAgentOnLoginPage()) {
        return { ok: false, unauthenticated: true, ts: Date.now() };
      }
      const now = Date.now();
      // Nếu vừa có request hợp lệ tới DKHP trong 90s gần nhất thì ASP.NET sliding expiration đã được gia hạn
      if (!force && _agentLastRequestAt > 0 && now - _agentLastRequestAt < 90 * 1000) {
        chrome.storage.local.set({ iuh_dkhp_last_heartbeat: now });
        return { ok: true, skipped: true, ts: now };
      }
      try {
        const { res, text } = await agentEnqueue(() => {
          const token = getAntiForgeryToken();
          const hbBody = token
            ? `__RequestVerificationToken=${encodeURIComponent(token)}`
            : "";
          return fetchWithTimeout(
            "/DangKyHocPhan/CheckHanCheDangKy",
            {
              method: "POST",
              credentials: "include",
              headers: {
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                "X-Requested-With": "XMLHttpRequest",
              },
              body: hbBody,
            },
            10000
          );
        });
        const expired =
          !res ||
          !res.ok ||
          res.status === 401 ||
          (res.url && /dang-nhap|login/i.test(res.url)) ||
          text.includes("<!DOCTYPE") ||
          text.includes("<html") ||
          text.includes("frmLogin") ||
          text.includes('id="UserName"');
        if (expired) {
          return { ok: false, unauthenticated: true, ts: Date.now() };
        }
        const pingTs = Date.now();
        const liveProfile = await ensureAgentStudentProfile(false);
        chrome.storage.local.set({ iuh_dkhp_last_heartbeat: pingTs });
        console.log("[DKHP Agent Keep-Alive] Heartbeat thành công lúc", new Date(pingTs).toLocaleTimeString("vi-VN"));
        return { ok: true, ts: pingTs, profile: liveProfile };
      } catch (err) {
        return { ok: false, error: String(err), ts: Date.now() };
      }
    }

    // Giữ session ASP.NET không bị timeout sau 20 phút (chạy ngay cả khi tab DKHP đang nằm ở background)
    setInterval(() => {
      runDkhpHeartbeatPing(false);
    }, 3.5 * 60 * 1000);
    runDkhpHeartbeatPing(false);

    // Lắng nghe yêu cầu lấy dữ liệu & First-Party Proxy từ Dashboard / Background
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === "getLopDaDK") {
        (async () => {
          const domDot = getSelectedDotFromDom();
          const reqDot = request.idDot != null ? String(request.idDot).trim() : "";
          const targetDot = Number(reqDot || domDot || _agentSelectedDot || 65);
          try {
            const apiData = await dkhpFormPost(
              "/DangKyHocPhan/GetDanhSachLopHocPhanDaDangKy",
              { idDot: targetDot },
              15000
            );
            if (Array.isArray(apiData)) {
              sendResponse({ ok: true, rows: mapApiRegisteredRows(apiData) });
              return;
            }
          } catch (_) {}
          const rows = !reqDot || !domDot || reqDot === domDot ? scrapeLopDaDK() : [];
          sendResponse({ ok: true, rows });
        })();
        return true;
      }
      if (request.action === "syncFullLhp") {
        (async () => {
          try {
            const bundled = await agentSyncFullLhp(request.idDot, request.forceRefresh);
            sendResponse({ ok: true, data: bundled });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
        })();
        return true;
      }
      if (request.action === "dkhpProxyFetch") {
        (async () => {
          if (isAgentOnLoginPage()) {
            sendResponse({ ok: false, status: 401, url: window.location.href, text: "frmLogin", unauthenticated: true });
            return;
          }
          try {
            const rawPath = String(request.path || "");
            const stripped = rawPath.replace(/^https?:\/\/[^/]+/i, "");
            const safePath = stripped.startsWith("/") ? stripped : "/" + stripped;
            const method = (request.method || "POST").toUpperCase();
            const reqHeaders = { ...(request.headers || {}) };
            let reqBody = request.body !== undefined ? String(request.body) : undefined;
            if (method === "POST") {
              if (!reqHeaders["Content-Type"]) {
                reqHeaders["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
              }
              if (!reqHeaders["X-Requested-With"]) {
                reqHeaders["X-Requested-With"] = "XMLHttpRequest";
              }
              const token = getAntiForgeryToken();
              if (token && (!reqBody || !reqBody.includes("__RequestVerificationToken="))) {
                reqBody = reqBody
                  ? `${reqBody}&__RequestVerificationToken=${encodeURIComponent(token)}`
                  : `__RequestVerificationToken=${encodeURIComponent(token)}`;
              }
            }
            const timeoutMs = Number(request.timeoutMs) || 15000;
            const { res, text } = await agentEnqueue(() =>
              fetchWithTimeout(
                safePath,
                {
                  method,
                  credentials: "include",
                  headers: reqHeaders,
                  body: method === "GET" || method === "HEAD" ? undefined : reqBody,
                },
                timeoutMs
              )
            );
            const isAuthRedirect = Boolean(
              res && res.url && /dang-nhap|login/i.test(res.url)
            );
            const isHtmlLogin =
              text &&
              (text.includes("frmLogin") ||
                text.includes('id="UserName"') ||
                (/^\s*<!DOCTYPE|^\s*<html/i.test(text) && text.toLowerCase().includes("đăng nhập")));
            if (isAuthRedirect || isHtmlLogin) {
              sendResponse({
                ok: false,
                status: 401,
                statusText: "Unauthorized",
                contentType: res ? res.headers.get("content-type") || "" : "",
                url: res ? res.url || "" : "",
                text: text || "frmLogin",
                unauthenticated: true,
              });
              return;
            }
            if (res && res.ok) {
              chrome.storage.local.set({ iuh_dkhp_last_heartbeat: Date.now() });
            }
            sendResponse({
              ok: Boolean(res && res.ok),
              status: res ? res.status : 0,
              statusText: res ? res.statusText : "",
              contentType: res ? res.headers.get("content-type") || "" : "",
              url: res ? res.url || "" : "",
              text: text || "",
            });
          } catch (err) {
            sendResponse({ ok: false, status: 0, error: String(err), text: "" });
          }
        })();
        return true;
      }
      if (request.action === "getActiveDkhpProfile") {
        (async () => {
          if (isAgentOnLoginPage()) {
            sendResponse({ ok: false, unauthenticated: true, profile: null });
            return;
          }
          const profile = await ensureAgentStudentProfile(Boolean(request.ensureIdSv));
          sendResponse({ ok: Boolean(profile?.mssv), profile: profile || null });
        })();
        return true;
      }
      if (request.action === "dkhpHeartbeatPing" || request.action === "heartbeatPing") {
        (async () => {
          const result = await runDkhpHeartbeatPing(Boolean(request.force));
          sendResponse(result);
        })();
        return true;
      }
    });

    const stored = await new Promise((resolve) =>
      chrome.storage.local.get(
        [
          "iuh_lhp_planned_by_dot",
          "iuh_lhp_data_by_dot",
          "iuh_lhp_selected_dot",
          "iuh_dkhp_autostart_pending",
          "iuh_dkhp_active_profile",
        ],
        resolve
      )
    );

    if (stored.iuh_dkhp_active_profile && !_agentActiveProfile) {
      _agentActiveProfile = stored.iuh_dkhp_active_profile;
    }
    if (stored.iuh_lhp_planned_by_dot) {
      _agentPlannedByDot = stored.iuh_lhp_planned_by_dot;
    }
    if (stored.iuh_lhp_data_by_dot) {
      _agentDataByDot = stored.iuh_lhp_data_by_dot;
    }
    if (stored.iuh_lhp_selected_dot) {
      _agentSelectedDot = String(stored.iuh_lhp_selected_dot);
    } else {
      const ddkEl = document.getElementById("ddk");
      if (ddkEl && ddkEl.value) _agentSelectedDot = String(ddkEl.value);
    }

    const pending = stored.iuh_dkhp_autostart_pending;
    if (pending && pending.idDot) {
      _agentSelectedDot = String(pending.idDot);
    }
    if (pending && pending.hinhThuc) {
      _agentHinhThuc = String(pending.hinhThuc);
    }
    if (pending && typeof pending.autoPick === "boolean") {
      _agentAutoPickOpenClass = pending.autoPick;
    }

    renderAgentPanel();

    // Nếu có cờ tự động chạy từ Dashboard gửi qua thì kích hoạt ngay
    if (
      pending &&
      pending.active &&
      (window.location.pathname.toLowerCase().includes("dangkyhocphan") ||
        document.getElementById("monHocCho"))
    ) {
      chrome.storage.local.remove("iuh_dkhp_autostart_pending");
      await sleep(1000);
      if (pending.mode === "dom") {
        runDomClickAutomation();
      } else if (pending.mode === "sniper") {
        toggleAgentSniperMode();
      } else {
        runBatchDirectAjax(false);
      }
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let shouldRender = false;
    if (changes.iuh_lhp_planned_by_dot) {
      _agentPlannedByDot = changes.iuh_lhp_planned_by_dot.newValue || {};
      shouldRender = true;
    }
    if (changes.iuh_lhp_data_by_dot) {
      _agentDataByDot = changes.iuh_lhp_data_by_dot.newValue || {};
      shouldRender = true;
    }
    if (changes.iuh_dkhp_active_profile?.newValue) {
      _agentActiveProfile = changes.iuh_dkhp_active_profile.newValue;
      shouldRender = true;
    }
    if (changes.iuh_lhp_selected_dot?.newValue) {
      _agentSelectedDot = String(changes.iuh_lhp_selected_dot.newValue);
      shouldRender = true;
    }
    if (shouldRender) {
      renderAgentPanel();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDkhpAgent);
  } else {
    initDkhpAgent();
  }
})();
