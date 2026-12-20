// src/shared/notify-diff.js
// Pure UMD module for Smart Background Notifications:
// - Year-First semester formatting
// - Zero-DOMParser HTML extraction for sv.iuh.edu.vn grades & weekly schedule
// - Baseline diffing (grades, two-pass 1-to-1 schedule pairing, LMS deadline reminders)
// Compatible with Node.js (require), browser (<script>), and MV3 Service Worker (importScripts).

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.IuhNotifyDiff = api;
    for (const key of Object.keys(api)) {
      if (typeof root[key] === "undefined") {
        root[key] = api[key];
      }
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_NOTIFY_SETTINGS = Object.freeze({
    enabled: true,
    intervalMinutes: 30,
    notifyNewGrades: true,
    notifyNewExams: true,
    notifyScheduleChanges: true,
    notifyLmsDeadlines: true,
    lmsRemindHours: Object.freeze([24, 3]),
  });

  function decodeHtmlEntities(str) {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : _;
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : _;
      })
      .replace(/&nbsp;/gi, " ")
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&ndash;/gi, "–")
      .replace(/&mdash;/gi, "—")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");
  }

  function stripHtmlTags(html, preserveLineBreaks = false) {
    if (!html) return "";
    let text = String(html)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ");

    if (preserveLineBreaks) {
      text = text
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n");
    } else {
      text = text.replace(/<br\s*\/?>/gi, " ");
    }

    text = decodeHtmlEntities(text.replace(/<[^>]+>/g, " "));

    if (preserveLineBreaks) {
      return text
        .split(/\r?\n/)
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
        .join("\n")
        .trim();
    }

    return text.replace(/\s+/g, " ").trim();
  }

  function extractAttr(attrStr, attrName) {
    if (!attrStr || !attrName) return "";
    const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const quoted = new RegExp(
      `(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
      "i",
    ).exec(attrStr);
    if (quoted) {
      return decodeHtmlEntities(quoted[1] !== undefined ? quoted[1] : quoted[2]);
    }
    const unquoted = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*([^\\s>]+)`, "i").exec(attrStr);
    return unquoted ? decodeHtmlEntities(unquoted[1]) : "";
  }

  function extractBalancedElementFromIndex(html, startIdx, tagName) {
    const lowerHtml = html.toLowerCase();
    const openNeedle = `<${tagName.toLowerCase()}`;
    const closeNeedle = `</${tagName.toLowerCase()}`;
    const firstCloseGt = html.indexOf(">", startIdx);
    if (firstCloseGt === -1) return null;

    let depth = 1;
    let pos = firstCloseGt + 1;

    while (depth > 0 && pos < html.length) {
      const nextOpen = lowerHtml.indexOf(openNeedle, pos);
      const nextClose = lowerHtml.indexOf(closeNeedle, pos);

      if (nextClose === -1) {
        return null;
      }

      if (nextOpen !== -1 && nextOpen < nextClose) {
        const charAfter = lowerHtml[nextOpen + openNeedle.length] || "";
        if (/[\s>/]/.test(charAfter)) {
          depth++;
        }
        pos = nextOpen + openNeedle.length;
      } else {
        const closeCharAfter = lowerHtml[nextClose + closeNeedle.length] || "";
        if (!/[\s>]/.test(closeCharAfter)) {
          pos = nextClose + closeNeedle.length;
          continue;
        }
        const closeEnd = html.indexOf(">", nextClose + closeNeedle.length);
        if (closeEnd === -1) {
          return null;
        }
        depth--;
        if (depth === 0) {
          const endIdx = closeEnd + 1;
          return {
            openTag: html.slice(startIdx, firstCloseGt + 1),
            outerHtml: html.slice(startIdx, endIdx),
            innerHtml: html.slice(firstCloseGt + 1, nextClose),
            endIdx,
          };
        }
        pos = closeEnd + 1;
      }
    }

    return null;
  }

  function normalizeYear4(rawYear) {
    const n = parseInt(String(rawYear || ""), 10);
    if (!Number.isFinite(n)) return null;
    if (n >= 100 && n < 1000) return null;
    if (n < 100) return 2000 + n;
    return n;
  }

  /**
   * Convert any IUH semester string to Year-First format: "YYYY - YYYY · Kỳ N".
   * Supports: "HK1 (2024 - 2025)", "Học kỳ 2 năm 2025-2026", "HK1_2026_-_2027",
   * "CNTT_HK1_26_27", "2025 - 2026 · Kỳ 1", etc.
   * @param {string} rawName
   * @returns {string}
   */
  function formatSemesterYearFirst(rawName) {
    const s = decodeHtmlEntities(String(rawName || "")).replace(/\s+/g, " ").trim();
    if (!s) return "";

    // 1. 4-digit year range anywhere + term anywhere
    let m = s.match(
      /(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)[^0-9]*?(20\d{2})\s*[-_–]+\s*(20\d{2})/i,
    );
    if (m) {
      return `${m[2]} - ${m[3]} · Kỳ ${parseInt(m[1], 10)}`;
    }

    // 2. Year range before term ("2025 - 2026 · Kỳ 1", "2025-2026 HK2")
    m = s.match(
      /(20\d{2})\s*[-_–]+\s*(20\d{2})[\s·\-_,]*(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i,
    );
    if (m) {
      return `${m[1]} - ${m[2]} · Kỳ ${parseInt(m[3], 10)}`;
    }

    // 3. 2-digit year range ("CNTT_HK1_26_27")
    m = s.match(
      /(?:^|[^a-zA-Z0-9])(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)\s*[-_\s]+\s*(\d{2})\s*[-_–]+\s*(\d{2})(?=$|[^0-9])/i,
    );
    if (m) {
      const y1 = normalizeYear4(m[2]);
      const y2 = normalizeYear4(m[3]);
      if (y1 && y2) {
        return `${y1} - ${y2} · Kỳ ${parseInt(m[1], 10)}`;
      }
    }

    // 4. Separate matches
    const yr = s.match(/(20\d{2})\s*[-_–]+\s*(20\d{2})/);
    const hk = s.match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
    if (yr && hk) {
      return `${yr[1]} - ${yr[2]} · Kỳ ${parseInt(hk[1], 10)}`;
    }
    if (yr) {
      const rest = s
        .replace(/\(\s*20\d{2}\s*[-_–]+\s*20\d{2}\s*\)/g, "")
        .replace(/20\d{2}\s*[-_–]+\s*20\d{2}/g, "")
        .replace(/^[\s·\-–_]+|[\s·\-–_]+$/g, "")
        .trim();
      return rest ? `${yr[1]} - ${yr[2]} · ${rest}` : `${yr[1]} - ${yr[2]}`;
    }
    if (hk) {
      return `Kỳ ${parseInt(hk[1], 10)}`;
    }

    return s;
  }

  function isSvLoginResponse(html, finalUrl = "") {
    const urlLower = String(finalUrl || "").toLowerCase();
    if (urlLower.includes("dang-nhap") || /\/login(?:\.html|\b|\/)/i.test(urlLower)) {
      return true;
    }
    const text = String(html || "");
    if (!text) return false;

    if (/<form[^>]+id=["']frmLogin["']/i.test(text)) return true;
    if (/<input[^>]+id=["']UserName["']/i.test(text)) return true;
    if (/<form[^>]+action=["'][^"']*dang-nhap[^"']*["']/i.test(text)) return true;
    if (/<input[^>]+id=["']Captcha["']/i.test(text) && /<input[^>]+type=["']password["']/i.test(text)) {
      return true;
    }
    return false;
  }

  function parseNullableScore(text) {
    const clean = String(text || "").trim().replace(/,/g, ".");
    if (!clean) return null;
    const num = parseFloat(clean);
    return Number.isFinite(num) ? num : null;
  }

  function extractTableRowsHtml(scopeHtml) {
    if (!scopeHtml) return [];
    const tbodyMatch = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(scopeHtml);
    const target = tbodyMatch ? tbodyMatch[1] : scopeHtml;
    const rows = [];
    const trRegex = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = trRegex.exec(target)) !== null) {
      rows.push({ attrs: m[1] || "", html: m[2] || "" });
    }
    return rows;
  }

  function extractCellsFromRow(rowHtml) {
    const cells = [];
    const cellRegex = /<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = cellRegex.exec(rowHtml)) !== null) {
      cells.push({
        tag: m[1].toLowerCase(),
        attrs: m[2] || "",
        html: m[3] || "",
        text: stripHtmlTags(m[3] || ""),
        title: extractAttr(m[2] || "", "title"),
        className: extractAttr(m[2] || "", "class"),
      });
    }
    return cells;
  }

  /**
   * Lightweight zero-DOMParser parser for sv.iuh.edu.vn/ket-qua-hoc-tap.html.
   * Returns explicit tri-state: { status: "OK" | "REQUIRE_LOGIN" | "PARSE_UNAVAILABLE", semesters }.
   */
  function parseGradesSummaryFromHtml(html, finalUrl = "") {
    if (isSvLoginResponse(html, finalUrl)) {
      return { status: "REQUIRE_LOGIN", semesters: [] };
    }

    const text = String(html || "");
    const tableMatch = /<table\b[^>]*\bid\s*=\s*["']?xemDiem_aaa["']?(?=[\s>])[^>]*>/i.exec(text);
    if (!tableMatch) {
      return { status: "PARSE_UNAVAILABLE", semesters: [] };
    }

    const tableEl = extractBalancedElementFromIndex(text, tableMatch.index, "table");
    if (!tableEl) {
      return { status: "PARSE_UNAVAILABLE", semesters: [] };
    }

    const rows = extractTableRowsHtml(tableEl.innerHtml);
    const semesters = [];
    let currentSemester = null;

    for (const row of rows) {
      const cells = extractCellsFromRow(row.html);
      if (cells.length === 0) continue;

      const headCell = cells.find((c) => /\brow-head\b/i.test(c.className));
      if (headCell) {
        if (currentSemester) semesters.push(currentSemester);
        const semesterName = headCell.text;
        currentSemester = {
          semesterName,
          semesterLabel: formatSemesterYearFirst(semesterName),
          subjects: [],
        };
        continue;
      }

      const hasDiemTongKet = cells.some((c) => c.title === "DiemTongKet");
      if (!hasDiemTongKet || cells.length <= 10) continue;

      if (!currentSemester) {
        currentSemester = {
          semesterName: "Khác",
          semesterLabel: "Khác",
          subjects: [],
        };
      }

      const byTitle = new Map();
      for (const c of cells) {
        if (c.title) byTitle.set(c.title, c.text);
      }

      const maHP = cells[1]?.text || "";
      const tenHP = cells[2]?.text || "";

      const tk = [];
      for (let i = 1; i <= 6; i++) {
        tk.push(parseNullableScore(byTitle.get(`DiemHeSo1${i}`)));
      }
      const th = [];
      for (let i = 1; i <= 4; i++) {
        th.push(parseNullableScore(byTitle.get(`DiemThucHanh${i}`)));
      }

      const diemGK =
        parseNullableScore(byTitle.get("DiemChuyenCan1")) ??
        parseNullableScore(byTitle.get("DiemGiuaKy")) ??
        parseNullableScore(byTitle.get("DiemGK"));
      const diemThi = parseNullableScore(byTitle.get("DiemThi"));
      const diem10 = parseNullableScore(byTitle.get("DiemTongKet"));
      const diem4 = parseNullableScore(byTitle.get("DiemTinChi"));
      const diemChu = String(byTitle.get("DiemChu") || "").trim();

      currentSemester.subjects.push({
        maHP,
        tenHP,
        tk,
        th,
        diemGK,
        diemThi,
        diem10,
        diem4,
        diemChu,
      });
    }

    if (currentSemester) semesters.push(currentSemester);

    if (semesters.length === 0) {
      return { status: "PARSE_UNAVAILABLE", semesters: [] };
    }

    return { status: "OK", semesters };
  }

  /**
   * Lightweight zero-DOMParser parser for sv.iuh.edu.vn/lich-theo-tuan.html.
   * Mirrors content.js scrapeCurrentWeek() logic.
   * Returns { status: "OK" | "REQUIRE_LOGIN" | "PARSE_UNAVAILABLE", slots }.
   */
  function parseScheduleSlotsFromHtml(html, finalUrl = "") {
    if (isSvLoginResponse(html, finalUrl)) {
      return { status: "REQUIRE_LOGIN", slots: [] };
    }

    const text = String(html || "");
    const tableMatch = /<table\b[^>]*\bclass\s*=\s*(?:"[^"]*\bfl-table\b[^"]*"|'[^']*\bfl-table\b[^']*')[^>]*>/i.exec(
      text,
    );
    if (!tableMatch) {
      return { status: "PARSE_UNAVAILABLE", slots: [] };
    }

    const tableEl = extractBalancedElementFromIndex(text, tableMatch.index, "table");
    if (!tableEl) {
      return { status: "PARSE_UNAVAILABLE", slots: [] };
    }

    const dateMap = {};
    const theadMatch = /<thead\b[^>]*>([\s\S]*?)<\/thead>/i.exec(tableEl.innerHtml);
    if (theadMatch) {
      const headRows = extractTableRowsHtml(theadMatch[1]);
      const headerCells = headRows.length > 0 ? extractCellsFromRow(headRows[0].html) : [];
      headerCells.forEach((cell, idx) => {
        const m = cell.text.match(/(\d{2})\/(\d{2})\/(\d{4})/);
        if (m) {
          dateMap[idx] = `${m[3]}-${m[2]}-${m[1]}`;
        }
      });
    }

    const slots = [];
    const tbodyMatch = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(tableEl.innerHtml);
    const bodyTarget = tbodyMatch ? tbodyMatch[1] : tableEl.innerHtml;
    const bodyRows = extractTableRowsHtml(bodyTarget);

    for (const row of bodyRows) {
      const cells = extractCellsFromRow(row.html);
      cells.forEach((cell, cellIndex) => {
        const date = dateMap[cellIndex];
        if (!date) return;

        const contentDivRegex =
          /<div\b[^>]*\bclass\s*=\s*(?:"[^"]*\bcontent\b[^"]*"|'[^']*\bcontent\b[^']*')[^>]*>/gi;
        let divMatch;
        while ((divMatch = contentDivRegex.exec(cell.html)) !== null) {
          const divEl = extractBalancedElementFromIndex(cell.html, divMatch.index, "div");
          if (!divEl) continue;
          contentDivRegex.lastIndex = divEl.endIdx;

          const openTag = divEl.openTag;
          const innerHtml = divEl.innerHtml;
          const style = extractAttr(openTag, "style");
          const dataBg = extractAttr(openTag, "data-bg");
          const plainText = stripHtmlTags(innerHtml, true);

          const anchorMatch = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(innerHtml);
          const subject = anchorMatch
            ? stripHtmlTags(anchorMatch[1])
            : plainText.split("\n")[0]?.trim() || "Môn học";

          const tietMatch = plainText.match(/Tiết:\s*(\d+)\s*-\s*(\d+)/);
          if (!tietMatch) continue;
          const startTiet = parseInt(tietMatch[1], 10);
          const endTiet = parseInt(tietMatch[2], 10);

          const room = (plainText.match(/Phòng:\s*(.+?)(?:\n|$)/)?.[1] || "Không rõ").trim();
          const teacher = (
            plainText.match(/GV:\s*(.+?)(?:\n|$)/)?.[1] || "Chưa cập nhật"
          ).trim();

          let group = "";
          const nhomSpanMatch =
            /<span\b[^>]*lang=["']lichtheotuan-nhom["'][^>]*>[\s\S]*?<\/span>([\s\S]*?)(?:<\/(?:p|div|span|td)>|\n|$)/i.exec(
              innerHtml,
            );
          if (nhomSpanMatch) {
            group = stripHtmlTags(nhomSpanMatch[1]).replace(/^:\s*/, "").trim();
          } else {
            const nhomTextMatch = plainText.match(/Nhóm:\s*(.+?)(?:\n|$)/);
            if (nhomTextMatch) group = nhomTextMatch[1].trim();
          }

          const note = (plainText.match(/Ghi chú:\s*([\s\S]*?)(?:\n\n|$)/)?.[1] || "")
            .replace(/\n/g, " ")
            .trim();

          let type = "ly-thuyet";
          const hasTamNgungClass = /\btamngung\b/i.test(innerHtml);
          if (hasTamNgungClass || plainText.includes("Tạm ngưng")) {
            type = "tam-ngung";
          } else if (
            dataBg === "208412" ||
            group !== "" ||
            plainText.includes("Lịch thi")
          ) {
            type = "thi";
          } else if (
            /#92d6ff/i.test(style) ||
            plainText.includes("Trực tuyến") ||
            room.toLowerCase().includes("zoom")
          ) {
            type = "truc-tuyen";
          } else if (/#71cb35/i.test(style) || plainText.includes("Thực hành")) {
            type = "thuc-hanh";
          }

          slots.push({
            date,
            startTiet,
            endTiet,
            subject,
            room,
            teacher,
            type,
            group,
            note,
          });
        }
      });
    }

    return { status: "OK", slots };
  }

  /**
   * Extract #firstDateOffWeek and PMT-EMS weekly schedule endpoint from lich-theo-tuan.html.
   * @param {string} html
   * @returns {{ firstDateOffWeek: string | null, endpoint: string | null, verificationToken: string | null }}
   */
  function extractScheduleAjaxMeta(html) {
    const text = String(html || "");
    if (!text) {
      return { firstDateOffWeek: null, endpoint: null, verificationToken: null };
    }

    let firstDateOffWeek = null;
    const inputMatch = /<input\b[^>]*\bid\s*=\s*["']?firstDateOffWeek["']?(?=[\s>/])[^>]*>/i.exec(
      text,
    );
    if (inputMatch) {
      const val = extractAttr(inputMatch[0], "value");
      if (val) firstDateOffWeek = val.trim();
    }
    if (!firstDateOffWeek) {
      const jsDateMatch = text.match(/firstDateOffWeek["']?\s*[:=]\s*["']([^"']+)["']/i);
      if (jsDateMatch && jsDateMatch[1]) {
        firstDateOffWeek = jsDateMatch[1].trim();
      }
    }

    let endpoint = null;
    const endpointMatch = text.match(
      /["']((?:https?:\/\/sv\.iuh\.edu\.vn)?\/?(?:SinhVienTraCuu|SinhVien)\/GetDanhSachLichTheoTuan[^"']*)["']/i,
    );
    if (endpointMatch && endpointMatch[1]) {
      const rawEp = endpointMatch[1].trim();
      endpoint = rawEp.startsWith("http")
        ? rawEp
        : rawEp.startsWith("/")
          ? rawEp
          : `/${rawEp}`;
    }

    let verificationToken = null;
    const tokenInputMatch =
      /<input\b[^>]*\bname\s*=\s*["']?__RequestVerificationToken["']?[^>]*>/i.exec(text);
    if (tokenInputMatch) {
      const val = extractAttr(tokenInputMatch[0], "value");
      if (val) verificationToken = val.trim();
    }

    return {
      firstDateOffWeek,
      endpoint,
      verificationToken,
    };
  }

  function normalizeGradeValue(v) {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const str = String(v).trim();
    if (!str) return null;
    const num = Number(str.replace(",", "."));
    return Number.isFinite(num) ? num : str;
  }

  function countNonNullScores(arr) {
    if (!Array.isArray(arr)) return 0;
    let count = 0;
    for (const item of arr) {
      if (normalizeGradeValue(item) !== null) count++;
    }
    return count;
  }

  function buildGradesLookup(snapshot) {
    const map = new Map();
    const semesters = Array.isArray(snapshot)
      ? snapshot
      : Array.isArray(snapshot?.semesters)
        ? snapshot.semesters
        : [];

    for (const sem of semesters) {
      if (!sem) continue;
      const rawSemName = sem.semesterName || sem.semesterLabel || "";
      const semesterLabel = formatSemesterYearFirst(rawSemName) || rawSemName || "Khác";
      const semesterKey = semesterLabel;

      for (const sub of Array.isArray(sem.subjects) ? sem.subjects : []) {
        if (!sub) continue;
        const maHP = String(sub.maHP || "").trim();
        const tenHP = String(sub.tenHP || "").trim();
        const idPart = maHP || tenHP;
        if (!idPart) continue;
        const key = `${semesterKey}::${idPart}`;
        map.set(key, {
          key,
          semesterKey,
          semesterLabel,
          maHP,
          tenHP,
          diem10: normalizeGradeValue(sub.diem10),
          diemThi: normalizeGradeValue(sub.diemThi),
          diemGK: normalizeGradeValue(sub.diemGK),
          diemChu: String(sub.diemChu || "").trim(),
          tkCount: countNonNullScores(sub.tk),
          thCount: countNonNullScores(sub.th),
          tk: Array.isArray(sub.tk) ? sub.tk.map(normalizeGradeValue) : [],
          th: Array.isArray(sub.th) ? sub.th.map(normalizeGradeValue) : [],
        });
      }
    }

    return map;
  }

  function arraysEqualValues(a = [], b = []) {
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      if ((a[i] ?? null) !== (b[i] ?? null)) return false;
    }
    return true;
  }

  /**
   * Diff grades snapshots.
   * First-run (!prevSnapshot) NEVER emits notifications (returns isBaselineSeed: true).
   */
  function diffGradesSnapshot(prevSnapshot, nextSnapshot) {
    if (!prevSnapshot) {
      return {
        isBaselineSeed: true,
        nextSnapshot,
        notifications: [],
      };
    }

    const prevMap = buildGradesLookup(prevSnapshot);
    const nextMap = buildGradesLookup(nextSnapshot);
    const notifications = [];

    for (const [key, nextItem] of nextMap.entries()) {
      const prevItem = prevMap.get(key);
      const changedFields = [];

      if (!prevItem) {
        if (nextItem.diem10 !== null) changedFields.push("diem10");
        if (nextItem.diemThi !== null) changedFields.push("diemThi");
        if (nextItem.diemGK !== null) changedFields.push("diemGK");
        if (nextItem.diemChu) changedFields.push("diemChu");
        if (nextItem.tkCount > 0) changedFields.push("tk");
        if (nextItem.thCount > 0) changedFields.push("th");
      } else {
        if (nextItem.diem10 !== null && nextItem.diem10 !== prevItem.diem10) {
          changedFields.push("diem10");
        }
        if (nextItem.diemThi !== null && nextItem.diemThi !== prevItem.diemThi) {
          changedFields.push("diemThi");
        }
        if (nextItem.diemGK !== null && nextItem.diemGK !== prevItem.diemGK) {
          changedFields.push("diemGK");
        }
        if (nextItem.diemChu && nextItem.diemChu !== prevItem.diemChu) {
          changedFields.push("diemChu");
        }
        if (
          nextItem.tkCount > 0 &&
          (nextItem.tkCount !== prevItem.tkCount || !arraysEqualValues(nextItem.tk, prevItem.tk))
        ) {
          changedFields.push("tk");
        }
        if (
          nextItem.thCount > 0 &&
          (nextItem.thCount !== prevItem.thCount || !arraysEqualValues(nextItem.th, prevItem.th))
        ) {
          changedFields.push("th");
        }
      }

      if (changedFields.length === 0) continue;

      const summaryParts = [];
      if (nextItem.diem10 !== null) summaryParts.push(`Hệ 10: ${nextItem.diem10}`);
      if (nextItem.diemChu) summaryParts.push(`Chữ: ${nextItem.diemChu}`);
      if (nextItem.diemThi !== null && nextItem.diem10 === null) {
        summaryParts.push(`Thi CK: ${nextItem.diemThi}`);
      }
      if (nextItem.diemGK !== null && nextItem.diem10 === null && nextItem.diemThi === null) {
        summaryParts.push(`GK: ${nextItem.diemGK}`);
      }
      if (summaryParts.length === 0 && changedFields.includes("tk")) {
        summaryParts.push(`Có điểm Thường kỳ mới (${nextItem.tkCount} cột)`);
      }
      if (summaryParts.length === 0 && changedFields.includes("th")) {
        summaryParts.push(`Có điểm Thực hành mới (${nextItem.thCount} cột)`);
      }

      const subjectLabel = nextItem.tenHP || nextItem.maHP || "Học phần";
      notifications.push({
        category: "new_grade",
        key,
        semesterKey: nextItem.semesterKey,
        semesterLabel: nextItem.semesterLabel,
        maHP: nextItem.maHP,
        tenHP: nextItem.tenHP,
        changedFields,
        diem10: nextItem.diem10,
        diemThi: nextItem.diemThi,
        diemGK: nextItem.diemGK,
        diemChu: nextItem.diemChu,
        title: `📊 Điểm mới: ${subjectLabel}`,
        message: `${nextItem.semesterLabel} · ${summaryParts.join(" · ")}`,
        url: "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html",
      });
    }

    return {
      isBaselineSeed: false,
      nextSnapshot,
      notifications,
    };
  }

  function normalizeScheduleSubject(subject) {
    return String(subject || "")
      .replace(/\[IUH\]/gi, "")
      .replace(/\(THI\)/gi, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function formatDateVi(isoDate) {
    const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoDate || "");
  }

  function describeScheduleType(type) {
    switch (type) {
      case "truc-tuyen":
        return "Trực tuyến";
      case "tam-ngung":
        return "Tạm ngưng";
      case "thuc-hanh":
        return "Thực hành";
      case "thi":
        return "Lịch thi";
      default:
        return "Lý thuyết";
    }
  }

  /**
   * Two-pass 1-to-1 pairing schedule diff:
   * - Pass 1: exact `${date}|${startTiet}-${endTiet}|${normalizeSubject(subject)}`
   * - Pass 2: remaining unmatched 1-to-1 by `${date}|${normalizeSubject(subject)}`
   * Emits `schedule_change` on room/teacher/type/time changes, and `new_exam` on unmatched `type === "thi"`.
   */
  function diffScheduleSnapshot(prevSlots, nextSlots) {
    if (!prevSlots) {
      return {
        isBaselineSeed: true,
        nextSnapshot: Array.isArray(nextSlots) ? nextSlots : [],
        notifications: [],
      };
    }

    const prevList = Array.isArray(prevSlots) ? prevSlots : [];
    const nextList = Array.isArray(nextSlots) ? nextSlots : [];

    const usedPrev = new Set();
    const usedNext = new Set();
    const pairs = [];

    // Pass 1: exact slot pairing
    const exactBuckets = new Map();
    prevList.forEach((p, idx) => {
      const k = `${p.date}|${p.startTiet}-${p.endTiet}|${normalizeScheduleSubject(p.subject)}`;
      if (!exactBuckets.has(k)) exactBuckets.set(k, []);
      exactBuckets.get(k).push(idx);
    });

    nextList.forEach((n, nIdx) => {
      const k = `${n.date}|${n.startTiet}-${n.endTiet}|${normalizeScheduleSubject(n.subject)}`;
      const queue = exactBuckets.get(k);
      if (queue && queue.length > 0) {
        const pIdx = queue.shift();
        usedPrev.add(pIdx);
        usedNext.add(nIdx);
        pairs.push({ prev: prevList[pIdx], next: n });
      }
    });

    // Pass 2: time-shift fallback pairing among remaining unmatched slots
    const dateSubjBuckets = new Map();
    prevList.forEach((p, idx) => {
      if (usedPrev.has(idx)) return;
      const k = `${p.date}|${normalizeScheduleSubject(p.subject)}`;
      if (!dateSubjBuckets.has(k)) dateSubjBuckets.set(k, []);
      dateSubjBuckets.get(k).push(idx);
    });

    nextList.forEach((n, nIdx) => {
      if (usedNext.has(nIdx)) return;
      const k = `${n.date}|${normalizeScheduleSubject(n.subject)}`;
      const queue = dateSubjBuckets.get(k);
      if (queue && queue.length > 0) {
        const pIdx = queue.shift();
        usedPrev.add(pIdx);
        usedNext.add(nIdx);
        pairs.push({ prev: prevList[pIdx], next: n });
      }
    });

    const notifications = [];

    for (const { prev, next } of pairs) {
      const changes = [];
      const prevRoom = String(prev.room || "").trim();
      const nextRoom = String(next.room || "").trim();
      const prevTeacher = String(prev.teacher || "").trim();
      const nextTeacher = String(next.teacher || "").trim();
      const prevType = String(prev.type || "");
      const nextType = String(next.type || "");

      if (prevRoom !== nextRoom) {
        changes.push(`Phòng: ${prevRoom || "—"} → ${nextRoom || "—"}`);
      }
      if (prevTeacher !== nextTeacher) {
        changes.push(`GV: ${prevTeacher || "—"} → ${nextTeacher || "—"}`);
      }
      if (prevType !== nextType) {
        changes.push(
          `Hình thức: ${describeScheduleType(prevType)} → ${describeScheduleType(nextType)}`,
        );
      }
      if (
        Number(prev.startTiet) !== Number(next.startTiet) ||
        Number(prev.endTiet) !== Number(next.endTiet)
      ) {
        changes.push(
          `Tiết: ${prev.startTiet}-${prev.endTiet} → ${next.startTiet}-${next.endTiet}`,
        );
      }

      if (changes.length > 0) {
        const dateLabel = formatDateVi(next.date);
        notifications.push({
          category: "schedule_change",
          date: next.date,
          subject: next.subject,
          startTiet: next.startTiet,
          endTiet: next.endTiet,
          room: next.room,
          teacher: next.teacher,
          type: next.type,
          changes,
          prev,
          next,
          title: `🔔 Thay đổi lịch: ${next.subject}`,
          message: `Ngày ${dateLabel} (Tiết ${next.startTiet}-${next.endTiet}) · ${changes.join(" · ")}`,
          url: "https://sv.iuh.edu.vn/lich-theo-tuan.html",
        });
      }
    }

    nextList.forEach((n, nIdx) => {
      if (usedNext.has(nIdx)) return;
      if (n.type === "thi") {
        const dateLabel = formatDateVi(n.date);
        const detailParts = [
          `Ngày ${dateLabel}`,
          `Tiết ${n.startTiet}-${n.endTiet}`,
          n.room ? `Phòng ${n.room}` : "",
          n.group ? `Nhóm ${n.group}` : "",
        ].filter(Boolean);

        notifications.push({
          category: "new_exam",
          date: n.date,
          subject: n.subject,
          startTiet: n.startTiet,
          endTiet: n.endTiet,
          room: n.room,
          teacher: n.teacher,
          group: n.group || "",
          title: `📝 Lịch thi mới: ${n.subject}`,
          message: detailParts.join(" · "),
          url: "https://sv.iuh.edu.vn/lich-theo-tuan.html",
        });
      }
    });

    return {
      isBaselineSeed: false,
      nextSnapshot: nextList,
      notifications,
    };
  }

  /**
   * Evaluate LMS deadline reminders with stale key pruning (> 7 days) & actionable filtering.
   * Deduplicates via `${event.id}:${bucketHours}h:${event.dueAtSec}`.
   */
  function evaluateLmsDeadlineReminders(
    events = [],
    sentKeysMap = {},
    nowSec = Math.floor(Date.now() / 1000),
    remindHours = DEFAULT_NOTIFY_SETTINGS.lmsRemindHours,
  ) {
    const refNow = Number.isFinite(Number(nowSec))
      ? Number(nowSec)
      : Math.floor(Date.now() / 1000);
    const staleCutoff = refNow - 7 * 86400;

    // 1. Prune stale keys older than 7 days
    const nextSentKeys = {};
    if (sentKeysMap && typeof sentKeysMap === "object") {
      for (const [key, recordedAt] of Object.entries(sentKeysMap)) {
        const m = String(key).match(/:(\d+)h:(\d+)$/);
        if (m) {
          const dueAt = parseInt(m[2], 10);
          if (Number.isFinite(dueAt) && dueAt >= staleCutoff) {
            nextSentKeys[key] = recordedAt;
          }
        } else if (typeof recordedAt === "number" && recordedAt >= staleCutoff) {
          nextSentKeys[key] = recordedAt;
        }
      }
    }

    const thresholds = (Array.isArray(remindHours) ? remindHours : [24, 3])
      .map((h) => Number(h))
      .filter((h) => Number.isFinite(h) && h > 0)
      .sort((a, b) => a - b);

    if (thresholds.length === 0) {
      return { notifications: [], nextSentKeys };
    }

    const maxWindowSec = thresholds[thresholds.length - 1] * 3600;
    const notifications = [];

    for (const ev of Array.isArray(events) ? events : []) {
      if (!ev) continue;
      if (ev.action?.actionable === false || ev.actionable === false) {
        continue;
      }

      const dueAtSec = Number(ev.dueAtSec || ev.timesort || ev.timestart || 0);
      if (!Number.isFinite(dueAtSec) || dueAtSec <= refNow) continue;

      const remainingSec = dueAtSec - refNow;
      if (remainingSec > maxWindowSec) continue;

      const bucketHours = thresholds.find((h) => remainingSec <= h * 3600);
      if (!bucketHours) continue;

      const id = ev.id !== undefined && ev.id !== null ? String(ev.id) : "";
      if (!id) continue;

      const dedupKey = `${id}:${bucketHours}h:${dueAtSec}`;
      if (nextSentKeys[dedupKey]) continue;

      nextSentKeys[dedupKey] = refNow;
      const name = stripHtmlTags(ev.name || ev.activityname || "Hoạt động LMS");
      const courseName = stripHtmlTags(
        ev.courseName || ev.course?.fullname || ev.course?.shortname || "",
      );
      const url = String(ev.action?.url || ev.url || "https://lms.iuh.edu.vn/my/").trim();
      const remHours = Math.max(1, Math.ceil(remainingSec / 3600));

      notifications.push({
        category: "lms_deadline",
        eventId: id,
        bucketHours,
        dueAtSec,
        dedupKey,
        name,
        courseName,
        title: `⏰ Deadline LMS (≤ ${bucketHours}h): ${name}`,
        message: `${courseName ? `${courseName} · ` : ""}Còn khoảng ${remHours} giờ`,
        url: url || "https://lms.iuh.edu.vn/my/",
      });
    }

    return { notifications, nextSentKeys };
  }

  return {
    DEFAULT_NOTIFY_SETTINGS,
    formatSemesterYearFirst,
    parseGradesSummaryFromHtml,
    parseScheduleSlotsFromHtml,
    extractScheduleAjaxMeta,
    diffGradesSnapshot,
    diffScheduleSnapshot,
    evaluateLmsDeadlineReminders,
  };
});
