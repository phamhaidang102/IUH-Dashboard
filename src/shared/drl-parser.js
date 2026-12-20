// src/shared/drl-parser.js
// Pure UMD parser & classifier for IUH Điểm rèn luyện (https://doantn.iuh.edu.vn/doanvien.html).
// Pure regex/string HTML parser (no DOM API dependency) — runs in Node.js, browser pages, and MV3 Service Workers.

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.DrlParser = api;
    Object.keys(api).forEach((key) => {
      if (typeof root[key] === "undefined") {
        root[key] = api[key];
      }
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DRL_THRESHOLDS = [
    { min: 90, label: "Xuất sắc", tier: "xuat-sac", nextThreshold: null, nextLabel: null },
    { min: 80, label: "Tốt", tier: "tot", nextThreshold: 90, nextLabel: "Xuất sắc" },
    { min: 65, label: "Khá", tier: "kha", nextThreshold: 80, nextLabel: "Tốt" },
    { min: 50, label: "Trung bình", tier: "trung-binh", nextThreshold: 65, nextLabel: "Khá" },
    { min: 35, label: "Yếu", tier: "yeu", nextThreshold: 50, nextLabel: "Trung bình" },
    { min: -Infinity, label: "Kém", tier: "kem", nextThreshold: 35, nextLabel: "Yếu" },
  ];

  function roundPoints(val) {
    return Math.round(val * 100) / 100;
  }

  function parseNumericScore(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    if (typeof raw === "number") {
      return Number.isFinite(raw) ? raw : null;
    }
    const cleaned = String(raw).replace(/,/g, ".").replace(/[^\d.-]/g, "").trim();
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  function classifyDrlScore(score) {
    const num = parseNumericScore(score);
    if (num === null) {
      return {
        score: null,
        label: "Chưa xếp loại",
        tier: "unknown",
        min: 0,
        nextThreshold: 65,
        nextLabel: "Khá",
        pointsToNext: null,
      };
    }

    for (let i = 0; i < DRL_THRESHOLDS.length; i++) {
      const rule = DRL_THRESHOLDS[i];
      if (num >= rule.min) {
        return {
          score: num,
          label: rule.label,
          tier: rule.tier,
          min: rule.min === -Infinity ? 0 : rule.min,
          nextThreshold: rule.nextThreshold,
          nextLabel: rule.nextLabel,
          pointsToNext:
            rule.nextThreshold === null ? 0 : Math.max(0, roundPoints(rule.nextThreshold - num)),
        };
      }
    }

    return {
      score: num,
      label: "Kém",
      tier: "kem",
      min: 0,
      nextThreshold: 35,
      nextLabel: "Yếu",
      pointsToNext: Math.max(0, roundPoints(35 - num)),
    };
  }

  function normalizeYearRange(yearRange) {
    const str = String(yearRange || "").trim();
    if (!str) return "";
    const match = str.match(/(\d{4})\s*[-–]\s*(\d{4})/);
    if (match) {
      return `${match[1]} - ${match[2]}`;
    }
    const shortMatch = str.match(/(\d{2})\s*[-–]\s*(\d{2})/);
    if (shortMatch) {
      return `20${shortMatch[1]} - 20${shortMatch[2]}`;
    }
    return str.replace(/\s+/g, " ");
  }

  function normalizeTermNumber(term) {
    const str = String(term ?? "").trim();
    if (!str) return "";
    const match = str.match(/(\d+)/);
    return match ? match[1] : str;
  }

  function formatDrlSemesterLabel(term, yearRange) {
    const normYear = normalizeYearRange(yearRange);
    const normTerm = normalizeTermNumber(term);

    if (normYear && normTerm) {
      return `${normYear} · Kỳ ${normTerm}`;
    }
    if (normYear) {
      return normYear;
    }
    if (normTerm) {
      return `Kỳ ${normTerm}`;
    }
    return "";
  }

  function parseDrlSemesterText(rawText) {
    const raw = String(rawText || "").replace(/\s+/g, " ").trim();
    if (!raw) {
      return { term: "", yearRange: "", semesterLabel: "" };
    }

    // Pattern: "1/2026 - 2027" or "1 2026 - 2027"
    let match = raw.match(/^(?:HK|Học\s*kỳ|Kỳ)?\s*(\d+)\s*[/|\s]\s*(\d{4}\s*[-–]\s*\d{4})/i);
    if (match) {
      const term = match[1];
      const yearRange = normalizeYearRange(match[2]);
      return { term, yearRange, semesterLabel: formatDrlSemesterLabel(term, yearRange) };
    }

    // Pattern: "Học kỳ 1 năm 2026 - 2027"
    match = raw.match(/Học\s*kỳ\s*(\d+)\s*(?:năm(?:\s*học)?)?\s*(\d{4}\s*[-–]\s*\d{4})/i);
    if (match) {
      const term = match[1];
      const yearRange = normalizeYearRange(match[2]);
      return { term, yearRange, semesterLabel: formatDrlSemesterLabel(term, yearRange) };
    }

    // Pattern: "2026 - 2027 ... Kỳ 1"
    match = raw.match(/(\d{4}\s*[-–]\s*\d{4}).*?(?:Kỳ|HK)\s*(\d+)/i);
    if (match) {
      const term = match[2];
      const yearRange = normalizeYearRange(match[1]);
      return { term, yearRange, semesterLabel: formatDrlSemesterLabel(term, yearRange) };
    }

    const yearMatch = raw.match(/(\d{4}\s*[-–]\s*\d{4})/);
    const termMatch = raw.match(/(?:Học\s*kỳ|HK|Kỳ)\s*(\d+)/i);
    const term = termMatch ? termMatch[1] : "";
    const yearRange = yearMatch ? normalizeYearRange(yearMatch[1]) : "";
    return {
      term,
      yearRange,
      semesterLabel: formatDrlSemesterLabel(term, yearRange) || raw,
    };
  }

  function decodeHtmlEntities(str) {
    if (!str) return "";
    return String(str)
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&ndash;/gi, "–")
      .replace(/&mdash;/gi, "—")
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : "";
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : "";
      });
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

  function extractBalancedElementFromMatch(html, startIdx, tagName) {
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
        return {
          outerHtml: html.slice(startIdx),
          innerHtml: html.slice(firstCloseGt + 1),
          endIdx: html.length,
        };
      }

      if (nextOpen !== -1 && nextOpen < nextClose) {
        const charAfter = lowerHtml[nextOpen + openNeedle.length] || "";
        if (/[\s>/]/.test(charAfter)) {
          depth++;
        }
        pos = nextOpen + openNeedle.length;
      } else {
        const closeEnd = html.indexOf(">", nextClose + closeNeedle.length);
        depth--;
        if (depth === 0) {
          const endIdx = closeEnd === -1 ? nextClose + closeNeedle.length : closeEnd + 1;
          return {
            outerHtml: html.slice(startIdx, endIdx),
            innerHtml: html.slice(firstCloseGt + 1, nextClose),
            endIdx,
          };
        }
        pos = (closeEnd === -1 ? nextClose + closeNeedle.length : closeEnd + 1);
      }
    }

    return null;
  }

  function extractElementById(html, id, tagName = "div") {
    if (!html || !id) return null;
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`<${tagName}\\b[^>]*\\bid\\s*=\\s*["']?${escapedId}["']?(?=[\\s>])[^>]*>`, "i");
    const match = regex.exec(html);
    if (!match) return null;
    return extractBalancedElementFromMatch(html, match.index, tagName);
  }

  function extractElementsByClass(html, className, tagName = "div") {
    if (!html || !className) return [];
    const escapedCls = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(
      `<${tagName}\\b[^>]*\\bclass\\s*=\\s*(?:"(?:[^"]*\\s)?${escapedCls}(?:\\s[^"]*)?"|'(?:[^']*\\s)?${escapedCls}(?:\\s[^']*)?')[^>]*>`,
      "gi"
    );
    const results = [];
    let match;
    while ((match = regex.exec(html)) !== null) {
      const el = extractBalancedElementFromMatch(html, match.index, tagName);
      if (el) {
        results.push(el);
        regex.lastIndex = el.endIdx;
      }
    }
    return results;
  }

  function extractAttr(attrStr, attrName) {
    if (!attrStr || !attrName) return "";
    const escapedName = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const quoted = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(
      attrStr
    );
    if (quoted) {
      return decodeHtmlEntities(quoted[1] !== undefined ? quoted[1] : quoted[2]);
    }
    const unquoted = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*([^\\s>]+)`, "i").exec(attrStr);
    return unquoted ? decodeHtmlEntities(unquoted[1]) : "";
  }

  function extractTableRows(tableHtml) {
    if (!tableHtml) return [];
    const tbodyMatch = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(tableHtml);
    const target = tbodyMatch ? tbodyMatch[1] : tableHtml;
    const rows = [];
    const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let match;
    while ((match = trRegex.exec(target)) !== null) {
      rows.push(match[1]);
    }
    return rows;
  }

  function extractRowCells(rowHtml) {
    const cells = [];
    const cellRegex = /<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let match;
    while ((match = cellRegex.exec(rowHtml)) !== null) {
      cells.push({
        tag: match[1].toLowerCase(),
        attrs: match[2] || "",
        html: match[3] || "",
        text: stripHtmlTags(match[3] || ""),
      });
    }
    return cells;
  }

  function isDrlLoginPage(html, finalUrl = "") {
    const urlLower = String(finalUrl || "").toLowerCase();
    if (urlLower.includes("login") || urlLower.includes("dang-nhap")) {
      return true;
    }
    if (!html || typeof html !== "string") {
      return true;
    }
    const hasProfile = /\bclass\s*=\s*(?:"(?:[^"]*\s)?dv-profile(?:\s[^"]*)?"|'(?:[^']*\s)?dv-profile(?:\s[^']*)?')/i.test(
      html
    );
    if (!hasProfile) {
      return true;
    }
    const hasLoginForm =
      /<form\b[^>]*(?:id\s*=\s*["']?frmLogin["']?|action\s*=\s*["'][^"']*(?:login|dang-nhap)[^"']*["'])/i.test(
        html
      ) || /<input\b[^>]*name\s*=\s*["']?password["']?/i.test(html);
    return hasLoginForm;
  }

  function parseProfile(html) {
    const profileEls = extractElementsByClass(html, "dv-profile", "div");
    if (!profileEls.length) return null;
    const block = profileEls[0].innerHtml;

    const nameEls = extractElementsByClass(block, "dv-name", "div");
    const name = nameEls.length ? stripHtmlTags(nameEls[0].innerHtml) : "";

    const subEls = extractElementsByClass(block, "dv-sub", "div");
    const subHtml = subEls.length ? subEls[0].innerHtml : "";
    const mssvMatch = /MSSV\s*:\s*(?:<[^>]+>)*\s*([A-Za-z0-9]+)/i.exec(subHtml);
    const mssv = mssvMatch ? mssvMatch[1].trim() : "";

    const statusEls = extractElementsByClass(block, "dv-status", "span");
    const bookStatus = statusEls.length ? stripHtmlTags(statusEls[0].innerHtml) : "";

    const statEls = extractElementsByClass(block, "dv-stat", "div");
    let avgScore = null;
    let classification = "";
    statEls.forEach((stat) => {
      const spanMatch = /<span\b[^>]*>([\s\S]*?)<\/span>/i.exec(stat.innerHtml);
      const bMatch = /<b\b[^>]*>([\s\S]*?)<\/b>/i.exec(stat.innerHtml);
      const label = spanMatch ? stripHtmlTags(spanMatch[1]).toLowerCase() : "";
      const val = bMatch ? stripHtmlTags(bMatch[1]) : "";
      if (label.includes("tbc") || label.includes("điểm")) {
        avgScore = parseNumericScore(val);
      } else if (label.includes("xếp loại")) {
        classification = val;
      }
    });

    if (!classification && avgScore !== null) {
      classification = classifyDrlScore(avgScore).label;
    }

    const info = {};
    const infoEls = extractElementsByClass(block, "dv-info", "div");
    infoEls.forEach((el) => {
      const spanMatch = /<span\b[^>]*>([\s\S]*?)<\/span>/i.exec(el.innerHtml);
      const bMatch = /<b\b[^>]*>([\s\S]*?)<\/b>/i.exec(el.innerHtml);
      const key = spanMatch ? stripHtmlTags(spanMatch[1]) : "";
      const val = bMatch ? stripHtmlTags(bMatch[1]) : "";
      if (key) {
        info[key] = val;
      }
    });

    return {
      name,
      mssv,
      bookStatus,
      avgScore,
      classification,
      classificationInfo: avgScore !== null ? classifyDrlScore(avgScore) : null,
      info,
    };
  }

  function parseSelectOptions(html, selectName) {
    const selectRegex = new RegExp(
      `<select\\b[^>]*\\bname\\s*=\\s*["']?${selectName}["']?[^>]*>([\\s\\S]*?)<\\/select>`,
      "i"
    );
    const selectMatch = selectRegex.exec(html);
    if (!selectMatch) return { options: [], selected: "" };

    const options = [];
    let selected = "";
    const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let match;
    while ((match = optRegex.exec(selectMatch[1])) !== null) {
      const attrs = match[1] || "";
      const value = extractAttr(attrs, "value");
      const title = extractAttr(attrs, "title");
      const rawLabel = stripHtmlTags(match[2] || "");
      const isSelected = /\bselected\b/i.test(attrs);
      if (value === "") continue;

      const normalizedYear = selectName === "namhoc" ? normalizeYearRange(title || rawLabel) : "";
      options.push({
        value,
        label: normalizedYear || rawLabel,
        rawLabel,
        title: title || rawLabel,
        yearRange: normalizedYear || undefined,
        selected: isSelected,
      });
      if (isSelected) {
        selected = value;
      }
    }

    if (!selected && options.length > 0) {
      selected = options[0].value;
    }

    return { options, selected };
  }

  function parseTab3(html) {
    const tab3El = extractElementById(html, "tab3", "div");
    const scopeHtml = tab3El ? tab3El.innerHtml : html;

    const hockySelect = parseSelectOptions(scopeHtml, "hocky");
    const namhocSelect = parseSelectOptions(scopeHtml, "namhoc");

    const filterOptions = {
      hockyOptions: hockySelect.options,
      namhocOptions: namhocSelect.options,
      selectedHocky: hockySelect.selected,
      selectedNamhoc: namhocSelect.selected,
    };

    const participatedActivities = [];
    let currentTermSummary = null;

    const tables = extractElementsByClass(scopeHtml, "tblThamgiaHoatdong", "table");
    if (tables.length > 0) {
      const rows = extractTableRows(tables[0].innerHtml);
      rows.forEach((rowHtml) => {
        const cells = extractRowCells(rowHtml);
        if (!cells.length) return;

        // Live semester summary footer row: <td colspan="3">Học kỳ 1 năm 2026 - 2027: (Kém)</td><td>2</td>
        const firstColspan = extractAttr(cells[0].attrs, "colspan");
        if (firstColspan === "3" && cells.length >= 2) {
          const summaryText = cells[0].text;
          const parsedSem = parseDrlSemesterText(summaryText);
          const score = parseNumericScore(cells[1].text);
          if (parsedSem.semesterLabel || score !== null) {
            currentTermSummary = {
              term: parsedSem.term,
              yearRange: parsedSem.yearRange,
              semesterLabel: parsedSem.semesterLabel,
              score,
              classification: classifyDrlScore(score),
              rawText: summaryText,
              source: "tab3_live",
            };
          }
          return;
        }

        // Credited activity rows have td[0] matching X.Y.Z (e.g. "5.1.1") and 5 cells
        const code = cells[0].text;
        if (/^\d+\.\d+\.\d+$/.test(code) && cells.length >= 4) {
          const title = cells[1].text;
          const semCellText = stripHtmlTags(cells[2].html, true).replace(/\n+/g, " ");
          const parsedSem = parseDrlSemesterText(semCellText);
          const points = parseNumericScore(cells[3].text);
          const note = cells[4] ? cells[4].text : "";

          participatedActivities.push({
            code,
            title,
            term: parsedSem.term,
            yearRange: parsedSem.yearRange,
            semesterLabel: parsedSem.semesterLabel,
            points: points !== null ? points : 0,
            note,
          });
        }
      });
    }

    return {
      filterOptions,
      participatedActivities,
      currentTermSummary,
    };
  }

  function parseTab4Scores(html) {
    const tab4El = extractElementById(html, "tab4", "div");
    if (!tab4El) return [];

    const tableMatch = /<table\b[^>]*>([\s\S]*?)<\/table>/i.exec(tab4El.innerHtml);
    if (!tableMatch) return [];

    const rows = extractTableRows(tableMatch[1]);
    const scores = [];

    rows.forEach((rowHtml) => {
      const cells = extractRowCells(rowHtml);
      if (cells.length < 5) return;

      const term = normalizeTermNumber(cells[1].text);
      const yearRange = normalizeYearRange(cells[2].text);
      const score = parseNumericScore(cells[3].text);
      const portalClassification = cells[4].text;
      if (!term && !yearRange && score === null) return;

      scores.push({
        term,
        yearRange,
        semesterLabel: formatDrlSemesterLabel(term, yearRange),
        score,
        classification: classifyDrlScore(score),
        portalClassification: portalClassification || classifyDrlScore(score).label,
        source: "tab4",
      });
    });

    return scores;
  }

  function parseModalsMap(scopeHtml) {
    const map = {};
    const modalRegex = /<div\b[^>]*\bid\s*=\s*["']?(myModal_\d+)["']?[^>]*>/gi;
    let match;
    while ((match = modalRegex.exec(scopeHtml)) !== null) {
      const modalId = match[1];
      const modalEl = extractBalancedElementFromMatch(scopeHtml, match.index, "div");
      if (!modalEl) continue;
      const bodies = extractElementsByClass(modalEl.innerHtml, "modal-body", "div");
      if (bodies.length > 0) {
        map[modalId] = stripHtmlTags(bodies[0].innerHtml, true);
      }
      modalRegex.lastIndex = modalEl.endIdx;
    }
    return map;
  }

  function parseTab1OpenActivities(html) {
    const tab1El = extractElementById(html, "tab1", "div");
    if (!tab1El) return [];
    const scopeHtml = tab1El.innerHtml;
    const modalsMap = parseModalsMap(scopeHtml);

    const tables = extractElementsByClass(scopeHtml, "tblDoanvien", "table");
    if (!tables.length) return [];

    const rows = extractTableRows(tables[0].innerHtml);
    const activities = [];

    rows.forEach((rowHtml) => {
      const cells = extractRowCells(rowHtml);
      if (cells.length < 6) return;

      const titleCellHtml = cells[1].html;
      const linkMatch = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(titleCellHtml);
      const linkAttrs = linkMatch ? linkMatch[1] : "";
      const dataTarget = extractAttr(linkAttrs, "data-target");
      const modalId = dataTarget ? dataTarget.replace(/^#/, "") : "";
      const rawTitle = linkMatch ? stripHtmlTags(linkMatch[2]) : cells[1].text;

      let title = rawTitle;
      let registeredCount = null;
      let capacity = null;
      const countMatch = rawTitle.match(/\((\d+)\s*\/\s*(\d+)\)\s*$/);
      if (countMatch) {
        registeredCount = parseInt(countMatch[1], 10);
        capacity = parseInt(countMatch[2], 10);
        title = rawTitle.slice(0, countMatch.index).trim();
      }

      const semesterRaw = cells[2].text;
      const parsedSem = parseDrlSemesterText(semesterRaw);
      const points = parseNumericScore(cells[3].text);
      const deadline = cells[4].text;

      const regCellHtml = cells[5].html;
      const registerBtnMatch = /<button\b[^>]*\bname\s*=\s*["']?btRegister["']?[^>]*>([\s\S]*?)<\/button>/i.exec(
        regCellHtml
      );
      const canRegister = Boolean(registerBtnMatch);
      const statusText = canRegister
        ? stripHtmlTags(registerBtnMatch[1]) || "Đăng ký"
        : cells[5].text;

      activities.push({
        modalId,
        title,
        rawTitle,
        registeredCount,
        capacity,
        semesterRaw,
        term: parsedSem.term,
        yearRange: parsedSem.yearRange,
        semesterLabel: parsedSem.semesterLabel,
        points: points !== null ? points : 0,
        deadline,
        canRegister,
        statusText,
        detailsText: modalId && modalsMap[modalId] ? modalsMap[modalId] : "",
      });
    });

    return activities;
  }

  function mergeSemesterScores(tab4Scores, currentTermSummary) {
    const merged = Array.isArray(tab4Scores) ? tab4Scores.slice() : [];
    if (currentTermSummary && currentTermSummary.semesterLabel) {
      const exists = merged.some(
        (item) =>
          item.semesterLabel === currentTermSummary.semesterLabel ||
          (item.term === currentTermSummary.term &&
            normalizeYearRange(item.yearRange) === normalizeYearRange(currentTermSummary.yearRange))
      );
      if (!exists) {
        merged.unshift({
          term: currentTermSummary.term,
          yearRange: normalizeYearRange(currentTermSummary.yearRange),
          semesterLabel: currentTermSummary.semesterLabel,
          score: currentTermSummary.score,
          classification: currentTermSummary.classification,
          portalClassification: currentTermSummary.classification
            ? currentTermSummary.classification.label
            : "",
          source: "tab3_live",
        });
      }
    }
    return merged;
  }

  function parseDrlPageHtml(html, finalUrl = "") {
    if (isDrlLoginPage(html, finalUrl)) {
      return {
        status: "REQUIRE_LOGIN",
        profile: null,
        semesterScores: [],
        currentTermSummary: null,
        participatedActivities: [],
        openActivities: [],
        filterOptions: {
          hockyOptions: [],
          namhocOptions: [],
          selectedHocky: "",
          selectedNamhoc: "",
        },
      };
    }

    const profile = parseProfile(html);
    const tab3 = parseTab3(html);
    const tab4Scores = parseTab4Scores(html);
    const semesterScores = mergeSemesterScores(tab4Scores, tab3.currentTermSummary);
    const openActivities = parseTab1OpenActivities(html);

    return {
      status: "OK",
      profile,
      semesterScores,
      currentTermSummary: tab3.currentTermSummary,
      participatedActivities: tab3.participatedActivities,
      openActivities,
      filterOptions: tab3.filterOptions,
    };
  }

  return {
    DRL_THRESHOLDS,
    classifyDrlScore,
    normalizeYearRange,
    formatDrlSemesterLabel,
    parseDrlSemesterText,
    isDrlLoginPage,
    parseDrlPageHtml,
  };
});
