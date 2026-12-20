// campus-timetable.js
// UMD module: IUH Campus Classifier, Cross-Campus Transfer Detector & Canvas 2D Export Layout Builder.
// Works in Browser (<script>), Service Worker (importScripts), and Node.js (require).

(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    Object.keys(exportsObj).forEach((key) => {
      root[key] = exportsObj[key];
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const IUH_CAMPUSES = Object.freeze({
    0: Object.freeze({
      campus: 0,
      code: "NONE",
      shortName: "Online/Chưa rõ",
      address: "",
    }),
    1: Object.freeze({
      campus: 1,
      code: "CS1",
      shortName: "CS1 Trụ sở chính",
      address: "12 Nguyễn Văn Bảo, P. Hạnh Thông, TP.HCM",
    }),
    2: Object.freeze({
      campus: 2,
      code: "CS2",
      shortName: "CS2 Phạm Văn Chiêu (GDQP)",
      address: "20 Đường số 53, P. An Hội Tây, TP.HCM",
    }),
    3: Object.freeze({
      campus: 3,
      code: "CS3",
      shortName: "CS3 Nguyễn Văn Dung",
      address: "10 Nguyễn Văn Dung, P. An Nhơn, TP.HCM",
    }),
    4: Object.freeze({
      campus: 4,
      code: "CS4",
      shortName: "CS4 GDTC (Nhà thiếu nhi Gò Vấp)",
      address: "27 Đường số 9, P. An Hội Đông, TP.HCM",
    }),
  });

  const UNKNOWN_CAMPUS = Object.freeze({
    campus: 0,
    code: "UNKNOWN",
    shortName: "Chưa rõ cơ sở",
    address: "",
  });

  const DAY_LABELS = Object.freeze({
    2: "Thứ 2",
    3: "Thứ 3",
    4: "Thứ 4",
    5: "Thứ 5",
    6: "Thứ 6",
    7: "Thứ 7",
    8: "Chủ nhật",
  });

  const ONLINE_OR_PLACEHOLDER_RE =
    /(?:^|[\s,(.\-_])(?:chưa\s*rõ|giả\s*lập|online|trực\s*tuyến|zoom|ms\s*teams|microsoft\s*teams|google\s*meet|e-?learning|tự\s*học)(?=$|[\s,).\-\/_])/i;

  const EMPTY_PLACEHOLDER_RE = /^[-–—._\s/]+$/;

  const ROOM_PREFIX_RE =
    /^(?:(?:cs\s*\d|cơ\s*sở\s*\d|phòng(?:\s*máy|\s*học|\s*tn|\s*th|\s*thí\s*nghiệm|\s*thực\s*hành)?|p(?=\.|\s)|nhà|dãy|tòa(?:\s*nhà)?|lầu\s*\d+|tầng\s*\d+|hội\s*trường|ht|lab|xưởng)\s*[-–:.,]*\s*)+/i;

  const CAMPUS_2_QP_ROOM_RE = /(?:^|[\s,.\-:_/])QP(?:[A-Z0-9.\-]*(?![\p{L}]))/iu;
  const CAMPUS_2_KEYWORD_RE =
    /\b(?:GDQP|CS\s*2)\b|quốc\s*phòng|phạm\s*văn\s*chiêu|đường\s*số\s*53|an\s*hội\s*tây|cơ\s*sở\s*2/i;

  // Never match bare "Gò Vấp" (Campus 1 is also in Gò Vấp).
  const CAMPUS_4_KEYWORD_RE =
    /\b(?:GDTC|CS\s*4|NTN\s*Gò\s*Vấp)\b|nhà\s*thiếu\s*nhi|27\s*đường\s*số\s*9|an\s*hội\s*đông|giáo\s*dục\s*thể\s*chất|sân\s*tập|hồ\s*bơi|bơi\s*lội|thể\s*dục|cơ\s*sở\s*4/i;

  const CAMPUS_3_KEYWORD_RE =
    /nguyễn\s*văn\s*dung|an\s*nhơn|\bCS\s*3\b|cơ\s*sở\s*3/i;
  const CAMPUS_3_BUILDING_RE =
    /(?:^|[\s,.\-:(\/])([MN])(?=\d|(?![\p{L}]))/iu;

  const CAMPUS_1_KEYWORD_RE =
    /nguyễn\s*văn\s*bảo|hạnh\s*thông|hội\s*trường\s*(?:a7|e4)|\bCS\s*1\b|cơ\s*sở\s*1/i;
  const CAMPUS_1_BUILDING_RE =
    /(?:^|[\s,.\-:(\/])([ABCDEFHTVX])(?=\d|(?![\p{L}]))/iu;

  function stripRoomWrapperPrefixes(room) {
    return String(room || "")
      .trim()
      .replace(ROOM_PREFIX_RE, "")
      .trim();
  }

  /**
   * Classify an IUH room string (+ optional course context) into one of the 4 IUH campuses or 0.
   * Strict precedence:
   *   1. Online / Placeholder / Empty -> 0 (NONE)
   *   2. Campus 2 (QP / GDQP / Phạm Văn Chiêu)
   *   3. Campus 4 (GDTC / Nhà thiếu nhi Gò Vấp / 27 Đường số 9 / An Hội Đông)
   *   4. Campus 3 (M, N / Nguyễn Văn Dung / An Nhơn)
   *   5. Campus 1 (A, B, C, D, E, F, H, T, V, X / Nguyễn Văn Bảo / Hạnh Thông)
   *   6. Unknown -> 0 (UNKNOWN)
   */
  function classifyCampus(room, context = {}) {
    const rawRoom = String(room || "").trim();
    if (
      !rawRoom ||
      EMPTY_PLACEHOLDER_RE.test(rawRoom) ||
      ONLINE_OR_PLACEHOLDER_RE.test(rawRoom)
    ) {
      return { ...IUH_CAMPUSES[0] };
    }

    const strippedRoom = stripRoomWrapperPrefixes(rawRoom);
    const ctxText = [
      context && context.tenMon,
      context && context.subject,
      context && context.note,
      context && context.loai,
    ]
      .filter(Boolean)
      .join(" ")
      .trim();
    const combinedText = ctxText ? `${rawRoom} ${ctxText}` : rawRoom;

    // 2. Campus 2 — Cơ sở Phạm Văn Chiêu (GDQP)
    if (
      CAMPUS_2_QP_ROOM_RE.test(rawRoom) ||
      (strippedRoom && CAMPUS_2_QP_ROOM_RE.test(strippedRoom)) ||
      CAMPUS_2_KEYWORD_RE.test(combinedText)
    ) {
      return { ...IUH_CAMPUSES[2] };
    }

    // 3. Campus 4 — Địa điểm học GDTC
    if (CAMPUS_4_KEYWORD_RE.test(combinedText)) {
      return { ...IUH_CAMPUSES[4] };
    }

    // 4. Campus 3 — Cơ sở Nguyễn Văn Dung
    if (
      CAMPUS_3_KEYWORD_RE.test(combinedText) ||
      (strippedRoom && CAMPUS_3_BUILDING_RE.test(strippedRoom)) ||
      CAMPUS_3_BUILDING_RE.test(rawRoom)
    ) {
      return { ...IUH_CAMPUSES[3] };
    }

    // 5. Campus 1 — Trụ sở chính Nguyễn Văn Bảo
    if (
      CAMPUS_1_KEYWORD_RE.test(combinedText) ||
      (strippedRoom && CAMPUS_1_BUILDING_RE.test(strippedRoom)) ||
      CAMPUS_1_BUILDING_RE.test(rawRoom)
    ) {
      return { ...IUH_CAMPUSES[1] };
    }

    // 6. Unknown
    return { ...UNKNOWN_CAMPUS };
  }

  function hasValidDateRange(item) {
    return Boolean(
      item &&
        item.startDate !== null &&
        item.startDate !== undefined &&
        item.startDate !== "" &&
        item.endDate !== null &&
        item.endDate !== undefined &&
        item.endDate !== "" &&
        Number.isFinite(Number(item.startDate)) &&
        Number.isFinite(Number(item.endDate))
    );
  }

  function datesOverlap(a, b) {
    if (hasValidDateRange(a) && hasValidDateRange(b)) {
      return !(
        Number(a.endDate) < Number(b.startDate) ||
        Number(a.startDate) > Number(b.endDate)
      );
    }
    return true;
  }

  function makeScheduleBlockKey(s) {
    if (!s) return "";
    const statusType = s.statusType || "reg";
    const tenMon = s.tenMon || s.subject || "";
    const col = Number(s.col);
    const start = Number(s.start);
    const end = Number(s.end);
    const loai = s.isLT === false ? "TH" : "LT";
    return `${statusType}_${tenMon}_${col}_${start}_${end}_${loai}`;
  }

  function formatGapLabel(periodGap) {
    if (periodGap < 0) return "Trùng tiết khác cơ sở";
    if (periodGap === 0) return "Chuyển gấp (liền tiết, 0 tiết nghỉ)";
    if (periodGap === 1) return "Chuyển gấp (1 tiết nghỉ)";
    return `Cách ${periodGap} tiết`;
  }

  /**
   * Detect cross-campus transitions on the same day across physical IUH campuses.
   * Excludes superseded swap blocks, online/unknown blocks (campus === 0),
   * disjoint date ranges (via backward scan), and same-campus pairs.
   */
  function detectCampusTransfers(schedules) {
    const list = Array.isArray(schedules) ? schedules : [];
    const byDay = new Map();

    list.forEach((item) => {
      if (!item || item.isSupersededBySwap === true) return;
      const col = Number(item.col);
      if (!Number.isFinite(col) || col < 2 || col > 8) return;
      if (!byDay.has(col)) byDay.set(col, []);
      byDay.get(col).push(item);
    });

    const transfers = [];
    const involvedKeySet = new Set();

    const sortedDays = Array.from(byDay.keys()).sort((a, b) => a - b);
    sortedDays.forEach((col) => {
      const dayLabel = DAY_LABELS[col] || `Thứ ${col}`;
      const dayBlocks = byDay.get(col).slice().sort((a, b) => {
        const ds = Number(a.start) - Number(b.start);
        if (ds !== 0) return ds;
        return Number(a.end) - Number(b.end);
      });

      const prevPhysical = [];

      dayBlocks.forEach((curr) => {
        const currRoom = curr.phong !== undefined ? curr.phong : curr.room;
        const currInfo = classifyCampus(currRoom, {
          tenMon: curr.tenMon || curr.subject || "",
          note: curr.note || "",
          loai: curr.isLT === false ? "TH" : "LT",
        });

        if (!currInfo || currInfo.campus <= 0) {
          return;
        }

        // Backward scan for the most recent preceding physical block with overlapping dates
        for (let i = prevPhysical.length - 1; i >= 0; i--) {
          const prevEntry = prevPhysical[i];
          if (!datesOverlap(prevEntry.block, curr)) {
            continue;
          }

          if (prevEntry.info.campus !== currInfo.campus) {
            const periodGap =
              Number(curr.start) - Number(prevEntry.block.end) - 1;
            const gapLabel = formatGapLabel(periodGap);
            const prevKey = makeScheduleBlockKey(prevEntry.block);
            const currKey = makeScheduleBlockKey(curr);
            const involvedBlockKeys = [prevKey, currKey];

            involvedKeySet.add(prevKey);
            involvedKeySet.add(currKey);

            transfers.push({
              dayCol: col,
              dayLabel,
              fromCampus: prevEntry.info,
              toCampus: currInfo,
              fromBlock: {
                tenMon:
                  prevEntry.block.tenMon || prevEntry.block.subject || "",
                phong:
                  prevEntry.block.phong !== undefined
                    ? prevEntry.block.phong
                    : prevEntry.block.room || "",
                start: Number(prevEntry.block.start),
                end: Number(prevEntry.block.end),
                maLHP: prevEntry.block.maLHP || "",
                statusType: prevEntry.block.statusType || "registered",
              },
              toBlock: {
                tenMon: curr.tenMon || curr.subject || "",
                phong: currRoom || "",
                start: Number(curr.start),
                end: Number(curr.end),
                maLHP: curr.maLHP || "",
                statusType: curr.statusType || "registered",
              },
              periodGap,
              gapLabel,
              isOverlap: periodGap < 0,
              isTight: periodGap <= 1,
              involvedBlockKeys,
            });
          }
          break;
        }

        prevPhysical.push({ block: curr, info: currInfo });
      });
    });

    return {
      hasWarning: transfers.length > 0,
      transfers,
      involvedKeySet,
    };
  }

  function formatYearFirstSubtitle(rawText) {
    const s = String(rawText || "").trim();
    if (!s) return "";
    const hk = s.match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
    const yr = s.match(/(\d{4})[\s\-–_]+(\d{4})/);
    if (yr && hk) {
      return `${yr[1]} - ${yr[2]} · Kỳ ${hk[1]}`;
    }
    if (yr) {
      const rest = s
        .replace(/\(\s*\d{4}[\s\-–_]+\d{4}\s*\)/g, "")
        .replace(/\d{4}[\s\-–_]+\d{4}/g, "")
        .replace(/^[\s\-–_·]+|[\s\-–_·]+$/g, "")
        .trim();
      return rest ? `${yr[1]} - ${yr[2]} · ${rest}` : `${yr[1]} - ${yr[2]}`;
    }
    if (hk) {
      return `Kỳ ${hk[1]}`;
    }
    return s;
  }

  function getThemePalette(themeName) {
    const isLight = themeName === "light";
    if (isLight) {
      return {
        theme: "light",
        background: "#f8fafc",
        cardBg: "#ffffff",
        headerBg: "#f1f5f9",
        gridBg: "#ffffff",
        timeColBg: "#f1f5f9",
        dayHeaderBg: "#f1f5f9",
        gridLine: "#cbd5e1",
        gridLineSubtle: "#e2e8f0",
        textPrimary: "#0f172a",
        textMuted: "#475569",
        accent: "#2563eb",
        warningBg: "#fef3c7",
        warningBorder: "#d97706",
        warningText: "#92400e",
        okBg: "#ecfdf5",
        okBorder: "#10b981",
        okText: "#065f46",
        transferAccent: "#d97706",
        transferBadgeBg: "rgba(245, 158, 11, 0.18)",
        transferBadgeBorder: "#d97706",
        transferBadgeText: "#92400e",
        variants: {
          registered: {
            bg: "#eff6ff",
            border: "#93c5fd",
            accentBar: "#2563eb",
            tagBg: "rgba(37, 99, 235, 0.14)",
            tagText: "#1e40af",
            text: "#0f172a",
            metaText: "#334155",
          },
          planned: {
            bg: "#ecfdf5",
            border: "#34d399",
            accentBar: "#059669",
            tagBg: "rgba(5, 150, 105, 0.14)",
            tagText: "#065f46",
            text: "#0f172a",
            metaText: "#334155",
          },
          swap_preview: {
            bg: "#e0f2fe",
            border: "#38bdf8",
            accentBar: "#0284c7",
            tagBg: "rgba(2, 132, 199, 0.15)",
            tagText: "#075985",
            text: "#0f172a",
            metaText: "#334155",
          },
          conflict: {
            bg: "#fee2e2",
            border: "#dc2626",
            accentBar: "#b91c1c",
            tagBg: "rgba(220, 38, 38, 0.16)",
            tagText: "#991b1b",
            text: "#0f172a",
            metaText: "#7f1d1d",
          },
          superseded: {
            bg: "#f1f5f9",
            border: "#94a3b8",
            accentBar: "#64748b",
            tagBg: "rgba(100, 116, 139, 0.15)",
            tagText: "#475569",
            text: "#475569",
            metaText: "#64748b",
          },
        },
      };
    }

    return {
      theme: "dark",
      background: "#0f172a",
      cardBg: "#1b2336",
      headerBg: "#1e293b",
      gridBg: "#131c2e",
      timeColBg: "#1e293b",
      dayHeaderBg: "#1e293b",
      gridLine: "#334155",
      gridLineSubtle: "#223047",
      textPrimary: "#f8fafc",
      textMuted: "#94a3b8",
      accent: "#60a5fa",
      warningBg: "rgba(245, 158, 11, 0.14)",
      warningBorder: "#f59e0b",
      warningText: "#fcd34d",
      okBg: "rgba(16, 185, 129, 0.12)",
      okBorder: "#34d399",
      okText: "#6ee7b7",
      transferAccent: "#f59e0b",
      transferBadgeBg: "rgba(245, 158, 11, 0.22)",
      transferBadgeBorder: "#fbbf24",
      transferBadgeText: "#fde68a",
      variants: {
        registered: {
          bg: "#172554",
          border: "rgba(96, 165, 250, 0.48)",
          accentBar: "#60a5fa",
          tagBg: "rgba(96, 165, 250, 0.20)",
          tagText: "#bfdbfe",
          text: "#f8fafc",
          metaText: "#cbd5e1",
        },
        planned: {
          bg: "#064e3b",
          border: "#34d399",
          accentBar: "#34d399",
          tagBg: "rgba(52, 211, 153, 0.22)",
          tagText: "#a7f3d0",
          text: "#f8fafc",
          metaText: "#cbd5e1",
        },
        swap_preview: {
          bg: "#0c4a6e",
          border: "#38bdf8",
          accentBar: "#38bdf8",
          tagBg: "rgba(56, 189, 248, 0.22)",
          tagText: "#bae6fd",
          text: "#f8fafc",
          metaText: "#cbd5e1",
        },
        conflict: {
          bg: "#7f1d1d",
          border: "#f87171",
          accentBar: "#ef4444",
          tagBg: "rgba(248, 113, 113, 0.28)",
          tagText: "#fecaca",
          text: "#f8fafc",
          metaText: "#fecaca",
        },
        superseded: {
          bg: "#1e293b",
          border: "rgba(148, 163, 184, 0.4)",
          accentBar: "#64748b",
          tagBg: "rgba(148, 163, 184, 0.16)",
          tagText: "#cbd5e1",
          text: "#cbd5e1",
          metaText: "#94a3b8",
        },
      },
    };
  }

  function isSameSubjectForConflict(a, b) {
    const aCode = String(a?.maHocPhan || a?.maMonHoc || "").trim();
    const bCode = String(b?.maHocPhan || b?.maMonHoc || "").trim();
    if (aCode && bCode && aCode === bCode) return true;
    const aName = String(a?.tenMon || a?.subject || "")
      .trim()
      .toLowerCase();
    const bName = String(b?.tenMon || b?.subject || "")
      .trim()
      .toLowerCase();
    return Boolean(aName && bName && aName === bName);
  }

  /**
   * Build deterministic Canvas 2D geometry & styled blocks for PNG timetable export.
   */
  function buildTimetableExportLayout(schedules, options = {}) {
    const width = 1440;
    const height = 960;
    const padding = 24;
    const palette = getThemePalette(options.theme === "light" ? "light" : "dark");

    const title = String(
      options.title || "THỜI KHÓA BIỂU DỰ KIẾN — IUH"
    ).trim();
    const subtitle = formatYearFirstSubtitle(options.subtitle || "");

    const rawList = Array.isArray(schedules) ? schedules : [];
    const safeSchedules = [];
    const seenKeys = new Set();
    rawList.forEach((ev) => {
      if (!ev) return;
      const col = Number(ev.col);
      const start = Number(ev.start);
      const end = Number(ev.end);
      if (
        !Number.isFinite(col) ||
        col < 2 ||
        col > 8 ||
        !Number.isFinite(start) ||
        !Number.isFinite(end)
      ) {
        return;
      }
      const key = makeScheduleBlockKey(ev);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      safeSchedules.push(ev);
    });

    // Normalize transfer report (can be passed directly or computed)
    let transferReport;
    if (Array.isArray(options.transfers)) {
      const involvedKeySet = new Set();
      options.transfers.forEach((t) => {
        (t?.involvedBlockKeys || []).forEach((k) => involvedKeySet.add(k));
      });
      transferReport = {
        hasWarning: options.transfers.length > 0,
        transfers: options.transfers,
        involvedKeySet,
      };
    } else if (
      options.transfers &&
      Array.isArray(options.transfers.transfers)
    ) {
      const involvedKeySet =
        options.transfers.involvedKeySet instanceof Set
          ? options.transfers.involvedKeySet
          : new Set(
              options.transfers.transfers.flatMap(
                (t) => t?.involvedBlockKeys || []
              )
            );
      transferReport = {
        hasWarning: options.transfers.transfers.length > 0,
        transfers: options.transfers.transfers,
        involvedKeySet,
      };
    } else {
      transferReport = detectCampusTransfers(safeSchedules);
    }

    const headerRect = {
      x: padding,
      y: 18,
      width: width - padding * 2,
      height: 64,
    };
    const footerRect = {
      x: padding,
      y: 878,
      width: width - padding * 2,
      height: 64,
    };
    const gridRect = {
      x: padding,
      y: 92,
      width: width - padding * 2,
      height: 774,
    };
    const timeColWidth = 64;
    const dayHeaderHeight = 36;
    const numDays = 7;
    const numPeriods = 15;
    const dayColWidth = (gridRect.width - timeColWidth) / numDays;
    const periodRowHeight = (gridRect.height - dayHeaderHeight) / numPeriods;

    const days = [];
    for (let c = 2; c <= 8; c++) {
      const idx = c - 2;
      days.push({
        col: c,
        label: DAY_LABELS[c],
        x: gridRect.x + timeColWidth + idx * dayColWidth,
        y: gridRect.y,
        width: dayColWidth,
        height: dayHeaderHeight,
      });
    }

    const periods = [];
    for (let p = 1; p <= numPeriods; p++) {
      periods.push({
        period: p,
        label: `T${p}`,
        x: gridRect.x,
        y: gridRect.y + dayHeaderHeight + (p - 1) * periodRowHeight,
        width: timeColWidth,
        height: periodRowHeight,
      });
    }

    // Conflict detection (non-superseded blocks of different subjects)
    const hasConflictAt = (ev, idx) =>
      safeSchedules.some((other, oIdx) => {
        if (oIdx === idx) return false;
        if (ev.isSupersededBySwap || other.isSupersededBySwap) return false;
        if (isSameSubjectForConflict(ev, other)) return false;
        if (Number(ev.col) !== Number(other.col)) return false;
        const timeOverlap = !(
          Number(ev.end) < Number(other.start) ||
          Number(ev.start) > Number(other.end)
        );
        if (!timeOverlap) return false;
        return datesOverlap(ev, other);
      });

    // Split roles for overlapping periods on the same day
    const splitRoles = new Array(safeSchedules.length).fill("");
    for (let i = 0; i < safeSchedules.length; i++) {
      for (let j = i + 1; j < safeSchedules.length; j++) {
        const a = safeSchedules[i];
        const b = safeSchedules[j];
        if (Number(a.col) !== Number(b.col)) continue;
        const overlaps = !(
          Number(a.end) < Number(b.start) || Number(a.start) > Number(b.end)
        );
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

    const blocks = safeSchedules.map((ev, idx) => {
      const col = Number(ev.col);
      const start = Math.max(1, Math.min(numPeriods, Number(ev.start)));
      const end = Math.max(start, Math.min(numPeriods, Number(ev.end)));
      const dayIdx = col - 2;

      const baseX = gridRect.x + timeColWidth + dayIdx * dayColWidth;
      const baseY =
        gridRect.y + dayHeaderHeight + (start - 1) * periodRowHeight;
      const spanPeriods = end - start + 1;
      const fullH = spanPeriods * periodRowHeight;

      const role = splitRoles[idx];
      const pad = 3;
      let bx = baseX + pad;
      let bw = dayColWidth - pad * 2;
      if (role === "left") {
        bw = dayColWidth / 2 - pad * 1.5;
      } else if (role === "right") {
        bx = baseX + dayColWidth / 2 + pad * 0.5;
        bw = dayColWidth / 2 - pad * 1.5;
      }

      const isSwap = ev.statusType === "swap_preview";
      const isPlanned = ev.statusType === "planned";
      const isConflict = hasConflictAt(ev, idx);
      let variant = "registered";
      if (isConflict) variant = "conflict";
      else if (isSwap) variant = "swap_preview";
      else if (isPlanned) variant = "planned";
      else if (ev.isSupersededBySwap) variant = "superseded";

      const loai = ev.isLT === false ? "TH" : "LT";
      const room = String(ev.phong !== undefined ? ev.phong : ev.room || "").trim();
      const tenMon = String(ev.tenMon || ev.subject || "").trim();
      const campusInfo = classifyCampus(room, {
        tenMon,
        note: ev.note || "",
        loai,
      });
      const blockKey = makeScheduleBlockKey(ev);
      const isTransferInvolved =
        !ev.isSupersededBySwap && transferReport.involvedKeySet.has(blockKey);

      const rawLhp = String(ev.maLHP || "").trim();
      const shortLhp = rawLhp.length >= 11 ? rawLhp.slice(-2) : "";
      let tagText = `${loai}${ev.nhomTH ? ` · Tổ ${ev.nhomTH}` : ""}${shortLhp ? ` · ..${shortLhp}` : ""}`;
      if (isConflict) {
        tagText = `⚠️ Trùng${shortLhp ? ` · ..${shortLhp}` : ""}`;
      } else if (isSwap) {
        tagText = `⇄ Đổi ${shortLhp ? `..${shortLhp}` : "lớp"}${ev.nhomTH ? `·T${ev.nhomTH}` : ""}`;
      } else if (isPlanned) {
        tagText = `📌 ${shortLhp ? `..${shortLhp}` : "Dự kiến"}${ev.nhomTH ? `·T${ev.nhomTH}` : ""}`;
      } else if (ev.isSupersededBySwap) {
        tagText = `Đang ĐK${shortLhp ? ` · ..${shortLhp}` : ""}`;
      }

      const campusBadgeText =
        campusInfo.campus > 0 ? campusInfo.code : "";
      const transferBadgeText = isTransferInvolved ? "🏃 Chạy cơ sở" : "";

      return {
        x: bx,
        y: baseY + pad,
        width: Math.max(20, bw),
        height: Math.max(20, fullH - pad * 2),
        col,
        start,
        end,
        tenMon,
        phong: room || "Chưa rõ",
        maLHP: rawLhp,
        giangVien: String(ev.giangVien || "").trim(),
        loai,
        statusType: ev.statusType || "registered",
        variant,
        isDashed: isPlanned || isSwap || Boolean(ev.isSupersededBySwap),
        isConflict,
        isTransferInvolved,
        campusInfo,
        campusBadgeText,
        transferBadgeText,
        tagText,
        titleText: tenMon || "(Không tên môn)",
        metaText: `📍 ${room || "Chưa rõ"} · T${start}-${end}${campusBadgeText ? ` · ${campusBadgeText}` : ""}`,
        colors: palette.variants[variant],
      };
    });

    const footerLines = [];
    if (transferReport.hasWarning) {
      footerLines.push(
        `🏃 Cảnh báo 'chạy cơ sở' (${transferReport.transfers.length} lượt):`
      );
      transferReport.transfers.slice(0, 2).forEach((t) => {
        footerLines.push(
          `${t.dayLabel}: ${t.fromCampus.code} (${t.fromBlock.phong || "?"}, T${t.fromBlock.start}-${t.fromBlock.end}) → ${t.toCampus.code} (${t.toBlock.phong || "?"}, T${t.toBlock.start}-${t.toBlock.end}) · ${t.gapLabel}`
        );
      });
      if (transferReport.transfers.length > 2) {
        footerLines.push(
          `... và ${transferReport.transfers.length - 2} lượt chuyển cơ sở khác.`
        );
      }
    } else {
      footerLines.push(
        "✅ Không phát hiện lượt chuyển cơ sở khác địa điểm trong cùng ngày."
      );
    }

    const legend = [
      { label: "Đã ĐK", color: palette.variants.registered.accentBar },
      { label: "Dự kiến", color: palette.variants.planned.accentBar },
      { label: "Ướm đổi", color: palette.variants.swap_preview.accentBar },
      { label: "Trùng tiết", color: palette.variants.conflict.accentBar },
      { label: "Chạy cơ sở", color: palette.transferAccent },
    ];

    return {
      width,
      height,
      palette,
      title,
      subtitle,
      legend,
      headerRect,
      gridRect,
      footerRect,
      timeColWidth,
      dayHeaderHeight,
      dayColWidth,
      periodRowHeight,
      days,
      periods,
      blocks,
      transferReport,
      footer: {
        hasWarning: transferReport.hasWarning,
        lines: footerLines,
        attribution: "IUH Dashboard · Canvas 2D Export",
      },
    };
  }

  return {
    IUH_CAMPUSES,
    classifyCampus,
    detectCampusTransfers,
    buildTimetableExportLayout,
    makeScheduleBlockKey,
    formatYearFirstSubtitle,
  };
});
