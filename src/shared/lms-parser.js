// src/shared/lms-parser.js
// Pure UMD parser & helpers for Moodle 4.x LMS IUH (https://lms.iuh.edu.vn).
// Zero DOMParser dependency: safe for Node.js, browser dashboard, and MV3 Service Worker.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.IuhLmsParser = api;
    for (const key of Object.keys(api)) {
      if (typeof root[key] === "undefined") {
        root[key] = api[key];
      }
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const LMS_BASE_URL = "https://lms.iuh.edu.vn";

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
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");
  }

  function stripHtmlTags(str) {
    return decodeHtmlEntities(String(str || "").replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeYear(rawYear) {
    const n = parseInt(String(rawYear || ""), 10);
    if (!Number.isFinite(n)) return null;
    if (n >= 100 && n < 1000) return null;
    if (n < 100) return 2000 + n;
    return n;
  }

  /**
   * Extract Moodle sesskey from M.cfg JSON or logout links.
   * @param {string} html
   * @returns {string|null}
   */
  function extractMoodleSesskey(html) {
    const text = String(html || "");
    if (!text) return null;

    // Primary: M.cfg = { ... "sesskey":"5MRn9DAtdr" ... }
    const cfgMatch = text.match(/M\.cfg\s*=\s*\{[\s\S]*?"sesskey"\s*:\s*"([^"]+)"/);
    if (cfgMatch && cfgMatch[1]) {
      return cfgMatch[1].trim();
    }

    // Secondary: generic JSON sesskey key
    const jsonMatch = text.match(/"sesskey"\s*:\s*"([A-Za-z0-9_-]{4,64})"/);
    if (jsonMatch && jsonMatch[1]) {
      return jsonMatch[1].trim();
    }

    // Fallback: logout.php?sesskey=...
    const logoutMatch = text.match(/logout\.php\?[^"'\s>]*sesskey=([A-Za-z0-9_-]{4,64})/i);
    if (logoutMatch && logoutMatch[1]) {
      return logoutMatch[1].trim();
    }

    return null;
  }

  /**
   * Determine if HTML / finalUrl represents a Moodle login page rather than an authenticated view.
   * @param {string} html
   * @param {string} finalUrl
   * @returns {boolean}
   */
  function isMoodleLoginPage(html, finalUrl = "") {
    const urlStr = String(finalUrl || "");
    if (/\/login\//i.test(urlStr)) {
      return true;
    }

    const text = String(html || "");
    if (!text) return false;

    if (/<form[^>]+id=["']login["']/i.test(text)) return true;
    if (/name=["']logintoken["']/i.test(text)) return true;
    if (/<body[^>]+id=["']page-login-index["']/i.test(text)) return true;
    if (
      /<input[^>]+id=["']username["']/i.test(text) &&
      /<input[^>]+id=["']password["']/i.test(text)
    ) {
      return true;
    }

    return false;
  }

  /**
   * Check whether a Moodle /lib/ajax/service.php JSON response indicates session/auth failure.
   * Moodle frequently returns HTTP 200 with an error envelope.
   * @param {unknown} jsonPayload
   * @returns {boolean}
   */
  function isMoodleAjaxAuthError(jsonPayload) {
    if (!jsonPayload || typeof jsonPayload !== "object") return false;

    const authCodes = new Set([
      "servicerequireslogin",
      "invalidsesskey",
      "requireloginerror",
      "sessionexpired",
    ]);

    function checkEntry(entry) {
      if (!entry || typeof entry !== "object") return false;
      if (entry.error === true) return true;
      if (typeof entry.error === "string" && entry.error.trim().length > 0) return true;

      const code = String(
        entry.errorcode || (entry.exception && entry.exception.errorcode) || "",
      )
        .trim()
        .toLowerCase();
      if (authCodes.has(code)) return true;

      const msg = String(
        entry.message || (entry.exception && entry.exception.message) || "",
      ).toLowerCase();
      if (
        msg.includes("servicerequireslogin") ||
        msg.includes("invalidsesskey") ||
        msg.includes("session has timed out")
      ) {
        return true;
      }
      return false;
    }

    if (Array.isArray(jsonPayload)) {
      return jsonPayload.some(checkEntry);
    }
    return checkEntry(jsonPayload);
  }

  /**
   * Parse Moodle IUH semester/category tag into Year-First metadata.
   * Supports:
   * - HK1_2026_-_2027, HK1_2024_2025, HK2_2025-2026, HK2_2025_-_2026
   * - CNTT_HK1_26_27, HK1_26_27
   * - HK1 (2024 - 2025), Học kỳ 2 năm 2025 - 2026
   * - năm học 2025-2026 (term 0)
   * @param {string} text
   * @returns {{ yearStart: number, yearEnd: number, term: number, semesterKey: string, displayLabel: string } | null}
   */
  function parseMoodleSemesterTag(text) {
    const s = decodeHtmlEntities(String(text || "")).trim();
    if (!s) return null;

    // 1. HK<N> + 4-digit year range (e.g. HK1_2026_-_2027, HK1_2024_2025, HK2_2025-2026, HK1 (2024 - 2025))
    let m = s.match(
      /(?:HK|Học\s*kỳ)\s*(\d+)\s*[-_\s(]*(20\d{2})(?=$|[^0-9])\s*[-_–]+\s*(20\d{2})(?=$|[^0-9])/i,
    );
    if (m) {
      const term = parseInt(m[1], 10);
      const yearStart = normalizeYear(m[2]);
      const yearEnd = normalizeYear(m[3]);
      if (yearStart && yearEnd && Number.isFinite(term)) {
        return {
          yearStart,
          yearEnd,
          term,
          semesterKey: `${yearStart}-${yearEnd}-K${term}`,
          displayLabel: `${yearStart} - ${yearEnd} · Kỳ ${term}`,
        };
      }
    }

    // 2. HK<N> + 2-digit year range (e.g. CNTT_HK1_26_27, HK2_24_25)
    m = s.match(
      /(?:^|[^a-zA-Z0-9])(?:HK|Học\s*kỳ)\s*(\d+)\s*[-_\s]+\s*(\d{2})\s*[-_–]+\s*(\d{2})(?=$|[^0-9])/i,
    );
    if (m) {
      const term = parseInt(m[1], 10);
      const yearStart = normalizeYear(m[2]);
      const yearEnd = normalizeYear(m[3]);
      if (yearStart && yearEnd && Number.isFinite(term)) {
        return {
          yearStart,
          yearEnd,
          term,
          semesterKey: `${yearStart}-${yearEnd}-K${term}`,
          displayLabel: `${yearStart} - ${yearEnd} · Kỳ ${term}`,
        };
      }
    }

    // 3. Year range before HK or Học kỳ (e.g. "2025 - 2026 · Kỳ 1" or "2025-2026 HK2")
    m = s.match(
      /(?:^|[^0-9])(20\d{2})(?=$|[^0-9])\s*[-_–]+\s*(20\d{2})(?=$|[^0-9])[\s·\-_]*(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i,
    );
    if (m) {
      const yearStart = normalizeYear(m[1]);
      const yearEnd = normalizeYear(m[2]);
      const term = parseInt(m[3], 10);
      if (yearStart && yearEnd && Number.isFinite(term)) {
        return {
          yearStart,
          yearEnd,
          term,
          semesterKey: `${yearStart}-${yearEnd}-K${term}`,
          displayLabel: `${yearStart} - ${yearEnd} · Kỳ ${term}`,
        };
      }
    }

    // 4. Explicit academic year range without term (e.g. "năm học 2025-2026")
    m = s.match(/(?:^|[^0-9])(20\d{2})\s*[-_–]+\s*(20\d{2})(?=$|[^0-9])/);
    if (m) {
      const yearStart = normalizeYear(m[1]);
      const yearEnd = normalizeYear(m[2]);
      if (yearStart && yearEnd) {
        return {
          yearStart,
          yearEnd,
          term: 0,
          semesterKey: `${yearStart}-${yearEnd}`,
          displayLabel: `${yearStart} - ${yearEnd}`,
        };
      }
    }

    return null;
  }

  function extractMaLhp(text) {
    const m = String(text || "").match(/(?:^|[^0-9])(\d{12})(?=$|[^0-9])/);
    return m ? m[1] : "";
  }

  function extractCourseTitleFromName(rawName) {
    const s = stripHtmlTags(rawName);
    if (!s) return "";
    // E.g. "Tương tác người máy(420300107605)" -> "Tương tác người máy"
    const parenMatch = s.match(/^(.+?)\s*\(\d{10,14}\)\s*$/);
    if (parenMatch) return parenMatch[1].trim();
    return s;
  }

  /**
   * Parse Moodle Dashboard HTML (/my/) using regex/string scanning (zero DOMParser).
   * @param {string} html
   * @returns {{ sesskey: string|null, userId: string|null, studentName: string, courses: Array, upcomingEvents: Array }}
   */
  function parseMoodleDashboardHtml(html) {
    const text = String(html || "");
    const sesskey = extractMoodleSesskey(text);

    // Extract userId
    let userId = null;
    const uidMatch =
      text.match(/data-userid=["'](\d+)["']/i) ||
      text.match(/user\/profile\.php\?id=(\d+)/i) ||
      text.match(/user\/view\.php\?id=(\d+)/i);
    if (uidMatch && uidMatch[1]) {
      userId = uidMatch[1];
    }

    // Extract studentName
    let studentName = "";
    const loginInfoMatch = text.match(
      /<div[^>]+class=["'][^"']*logininfo[^"']*["'][^>]*>[\s\S]*?<a[^>]+user\/profile\.php[^>]*>([^<]+)<\/a>/i,
    );
    if (loginInfoMatch && loginInfoMatch[1]) {
      studentName = stripHtmlTags(loginInfoMatch[1]);
    } else {
      const welcomeMatch = text.match(/Chào mừng quay trở lại,\s*([^!<]+?)(?:!|<)/i);
      if (welcomeMatch && welcomeMatch[1]) {
        studentName = stripHtmlTags(welcomeMatch[1]);
      }
    }

    const courseMap = new Map();

    // 1. Parse #calendar-course-filter-1 <option> elements
    const selectMatch = text.match(
      /<select[^>]+id=["']calendar-course-filter-1["'][^>]*>([\s\S]*?)<\/select>/i,
    );
    if (selectMatch && selectMatch[1]) {
      const optRegex = /<option[^>]+value=["']([^"']+)["'][^>]*>([\s\S]*?)<\/option>/gi;
      let opt;
      while ((opt = optRegex.exec(selectMatch[1])) !== null) {
        const id = String(opt[1] || "").trim();
        if (!id || id === "1") continue; // value="1" is "Tất cả các khoá học"
        const rawLabel = stripHtmlTags(opt[2]);
        const maLHP = extractMaLhp(rawLabel);
        const tag = parseMoodleSemesterTag(rawLabel);
        courseMap.set(id, {
          id,
          fullname: rawLabel,
          shortname: rawLabel,
          rawLabel,
          maLHP,
          coursecategory: tag ? tag.displayLabel : "",
          semesterTag: tag,
          viewurl: `${LMS_BASE_URL}/course/view.php?id=${encodeURIComponent(id)}`,
          source: "calendar_filter",
        });
      }
    }

    // 2. Parse .dashboard-card[data-region="course-content"][data-course-id]
    const cardStartRegex = /<div[^>]+data-region=["']course-content["'][^>]*>/gi;
    const cardStarts = [];
    let cs;
    while ((cs = cardStartRegex.exec(text)) !== null) {
      cardStarts.push({ index: cs.index, tag: cs[0] });
    }

    for (let i = 0; i < cardStarts.length; i++) {
      const tag = cardStarts[i].tag;
      const cidMatch = tag.match(/data-course-id=["'](\d+)["']/i);
      if (!cidMatch) continue;
      const id = cidMatch[1];

      const endBound =
        i + 1 < cardStarts.length
          ? cardStarts[i + 1].index
          : Math.min(text.length, cardStarts[i].index + 80000);
      const block = text.slice(cardStarts[i].index, endBound);

      const hrefMatch = block.match(/href=["']([^"']*\/course\/view\.php\?id=\d+[^"']*)["']/i);
      const viewurl = hrefMatch
        ? decodeHtmlEntities(hrefMatch[1])
        : `${LMS_BASE_URL}/course/view.php?id=${encodeURIComponent(id)}`;

      // Name: inside Tên khóa học ... <span class="text-truncate">...</span>
      let fullname = "";
      const nameMatch = block.match(
        /Tên khóa học[\s\S]*?<span[^>]+class=["'][^"']*\btext-truncate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
      );
      if (nameMatch) {
        fullname = stripHtmlTags(nameMatch[1]);
      } else {
        const altNameMatch = block.match(
          /<a[^>]+class=["'][^"']*\bcoursename\b[^"']*["'][^>]*>[\s\S]*?<span[^>]+class=["'][^"']*\btext-truncate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
        );
        if (altNameMatch) fullname = stripHtmlTags(altNameMatch[1]);
      }

      // Category: inside Danh mục các khóa học ... <span class="text-truncate">...</span>
      let coursecategory = "";
      const catMatch = block.match(
        /Danh mục các khóa học[\s\S]*?<span[^>]+class=["'][^"']*\btext-truncate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
      );
      if (catMatch) {
        coursecategory = stripHtmlTags(catMatch[1]);
      }

      const existing = courseMap.get(id);
      const maLHP = extractMaLhp(fullname) || (existing ? existing.maLHP : "");
      const tagInfo =
        parseMoodleSemesterTag(coursecategory) ||
        parseMoodleSemesterTag(fullname) ||
        (existing ? existing.semesterTag : null);

      courseMap.set(id, {
        id,
        fullname: fullname || (existing ? existing.fullname : `Course #${id}`),
        shortname: existing ? existing.shortname : fullname,
        rawLabel: existing ? existing.rawLabel : fullname,
        maLHP,
        coursecategory: coursecategory || (existing ? existing.coursecategory : ""),
        semesterTag: tagInfo,
        viewurl,
        source: existing ? "merged" : "dashboard_card",
      });
    }

    // 3. Parse upcoming events from .block_calendar_upcoming and .block_calendar_month
    const eventMap = new Map();

    // 3a. .block_calendar_upcoming [data-region="event-item"]
    const upcomingSectionMatch = text.match(
      /<section[^>]+class=["'][^"']*\bblock_calendar_upcoming\b[^"']*["'][^>]*>([\s\S]*?)<\/section>/i,
    );
    if (upcomingSectionMatch && upcomingSectionMatch[1]) {
      const upHtml = upcomingSectionMatch[1];
      const itemRegex =
        /<div[^>]+data-region=["']event-item["'][^>]*>([\s\S]*?)(?=<div[^>]+data-region=["']event-item["']|<\/div>\s*<\/div>\s*<div class=["']footer|$)/gi;
      let im;
      while ((im = itemRegex.exec(upHtml)) !== null) {
        const block = im[1];
        const linkMatch = block.match(
          /<a[^>]+data-type=["']event["'][^>]*>([\s\S]*?)<\/a>/i,
        );
        const anchorTag = block.match(/<a[^>]+data-type=["']event["'][^>]*>/i)?.[0] || "";
        const idMatch =
          anchorTag.match(/data-event-id=["'](\d+)["']/i) ||
          block.match(/data-event-id=["'](\d+)["']/i);
        const hrefMatch = anchorTag.match(/href=["']([^"']+)["']/i);
        const href = hrefMatch ? decodeHtmlEntities(hrefMatch[1]) : "";
        const timeMatch =
          href.match(/[?&]time=(\d+)/i) ||
          block.match(/calendar\/view\.php\?[^"']*time=(\d+)/i);
        const courseMatch = href.match(/[?&]course=(\d+)/i);
        const name = linkMatch ? stripHtmlTags(linkMatch[1]) : "";
        const eventId = idMatch ? idMatch[1] : `${name}::${timeMatch ? timeMatch[1] : ""}`;
        if (!name) continue;

        const modMatch = href.match(/\/mod\/([a-z0-9_]+)\//i);
        eventMap.set(String(eventId), {
          id: idMatch ? idMatch[1] : eventId,
          name,
          url: href,
          courseId: courseMatch ? courseMatch[1] : null,
          dueAtSec: timeMatch ? parseInt(timeMatch[1], 10) : 0,
          modulename: modMatch ? modMatch[1] : "",
          eventtype: "upcoming",
          actionable: true,
          source: "block_calendar_upcoming",
        });
      }
    }

    // 3b. .block_calendar_month td[data-day-timestamp] [data-region="event-item"]
    const monthSectionMatch = text.match(
      /<section[^>]+class=["'][^"']*\bblock_calendar_month\b[^"']*["'][^>]*>([\s\S]*?)<\/section>/i,
    );
    if (monthSectionMatch && monthSectionMatch[1]) {
      const monthHtml = monthSectionMatch[1];
      const tdRegex =
        /<td[^>]+data-day-timestamp=["'](\d+)["'][^>]*>([\s\S]*?)<\/td>/gi;
      let td;
      while ((td = tdRegex.exec(monthHtml)) !== null) {
        const dayTimestamp = parseInt(td[1], 10);
        const tdHtml = td[2];
        const liRegex = /<li([^>]*data-region=["']event-item["'][^>]*)>([\s\S]*?)<\/li>/gi;
        let li;
        while ((li = liRegex.exec(tdHtml)) !== null) {
          const liAttrs = li[1];
          const liBody = li[2];

          const compMatch = liAttrs.match(/data-event-component=["']([^"']+)["']/i);
          const typeMatch = liAttrs.match(/data-event-eventtype=["']([^"']+)["']/i);

          const aMatch = liBody.match(/<a([^>]+data-action=["']view-event["'][^>]*)>([\s\S]*?)<\/a>/i);
          if (!aMatch) continue;
          const aAttrs = aMatch[1];
          const aBody = aMatch[2];

          const idMatch = aAttrs.match(/data-event-id=["'](\d+)["']/i);
          const hrefMatch = aAttrs.match(/href=["']([^"']+)["']/i);
          const titleMatch = aAttrs.match(/title=["']([^"']+)["']/i);
          const spanMatch = aBody.match(
            /<span[^>]+class=["'][^"']*\beventname\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
          );

          const name = spanMatch
            ? stripHtmlTags(spanMatch[1])
            : titleMatch
              ? decodeHtmlEntities(titleMatch[1]).trim()
              : stripHtmlTags(aBody);
          if (!name) continue;

          const href = hrefMatch ? decodeHtmlEntities(hrefMatch[1]) : "";
          const timeMatch = href.match(/[?&]time=(\d+)/i);
          const courseMatch = href.match(/[?&]course=(\d+)/i);
          const eventId = idMatch ? String(idMatch[1]) : `${name}::${dayTimestamp}`;

          let modulename = "";
          if (compMatch && compMatch[1]) {
            modulename = compMatch[1].replace(/^mod_/i, "").trim();
          } else {
            const modHref = href.match(/\/mod\/([a-z0-9_]+)\//i);
            if (modHref) modulename = modHref[1];
          }

          const existing = eventMap.get(eventId);
          if (existing) {
            // Enrich existing upcoming event with modulename/eventtype/url if helpful
            if (!existing.modulename && modulename) existing.modulename = modulename;
            if (typeMatch && typeMatch[1] && existing.eventtype === "upcoming") {
              existing.eventtype = typeMatch[1];
            }
            if ((!existing.url || existing.url.includes("/calendar/view.php")) && href) {
              existing.url = href;
            }
          } else {
            eventMap.set(eventId, {
              id: idMatch ? idMatch[1] : eventId,
              name,
              url: href,
              courseId: courseMatch ? courseMatch[1] : null,
              dueAtSec: timeMatch ? parseInt(timeMatch[1], 10) : dayTimestamp,
              modulename,
              eventtype: typeMatch ? typeMatch[1] : "calendar",
              actionable: true,
              source: "block_calendar_month",
            });
          }
        }
      }
    }

    return {
      sesskey,
      userId,
      studentName,
      courses: Array.from(courseMap.values()),
      upcomingEvents: Array.from(eventMap.values()),
    };
  }

  /**
   * Normalize and deduplicate courses from Moodle AJAX + HTML fallback,
   * assigning Year-First semester labels and flagging the latest semester as current.
   * @param {Array} ajaxCourses
   * @param {Array} fallbackCourses
   * @param {Date|number} now
   * @returns {Array}
   */
  function normalizeMoodleCourses(ajaxCourses = [], fallbackCourses = [], now = new Date()) {
    const _now = now; // kept for signature compatibility
    void _now;

    const byId = new Map();

    // Seed with fallback courses first
    for (const fc of Array.isArray(fallbackCourses) ? fallbackCourses : []) {
      if (!fc || fc.id === undefined || fc.id === null) continue;
      const id = String(fc.id);
      byId.set(id, {
        id,
        fullname: stripHtmlTags(fc.fullname || fc.rawLabel || ""),
        shortname: stripHtmlTags(fc.shortname || fc.rawLabel || ""),
        rawLabel: stripHtmlTags(fc.rawLabel || fc.fullname || ""),
        maLHP: fc.maLHP || extractMaLhp(fc.fullname || fc.shortname || fc.rawLabel || ""),
        category: stripHtmlTags(fc.coursecategory || fc.category || ""),
        viewurl: fc.viewurl || `${LMS_BASE_URL}/course/view.php?id=${encodeURIComponent(id)}`,
        isfavourite: Boolean(fc.isfavourite),
        progress: typeof fc.progress === "number" ? fc.progress : null,
        startdate: Number(fc.startdate || 0),
        enddate: Number(fc.enddate || 0),
        semesterTag: fc.semesterTag || null,
      });
    }

    // Merge / override with AJAX courses
    for (const ac of Array.isArray(ajaxCourses) ? ajaxCourses : []) {
      if (!ac || ac.id === undefined || ac.id === null) continue;
      const id = String(ac.id);
      const prev = byId.get(id);
      const fullname = stripHtmlTags(ac.fullname || "") || prev?.fullname || `Course #${id}`;
      const shortname = stripHtmlTags(ac.shortname || "") || prev?.shortname || fullname;
      const category = stripHtmlTags(ac.coursecategory || ac.category || "") || prev?.category || "";
      const maLHP =
        extractMaLhp(fullname) ||
        extractMaLhp(shortname) ||
        prev?.maLHP ||
        "";

      byId.set(id, {
        id,
        fullname,
        shortname,
        rawLabel: prev?.rawLabel || shortname || fullname,
        maLHP,
        category,
        viewurl:
          ac.viewurl ||
          prev?.viewurl ||
          `${LMS_BASE_URL}/course/view.php?id=${encodeURIComponent(id)}`,
        isfavourite: typeof ac.isfavourite === "boolean" ? ac.isfavourite : Boolean(prev?.isfavourite),
        progress: typeof ac.progress === "number" ? ac.progress : prev?.progress ?? null,
        startdate: Number(ac.startdate || prev?.startdate || 0),
        enddate: Number(ac.enddate || prev?.enddate || 0),
        semesterTag: prev?.semesterTag || null,
      });
    }

    const items = Array.from(byId.values()).map((c) => {
      const tag =
        parseMoodleSemesterTag(c.category) ||
        parseMoodleSemesterTag(c.shortname) ||
        parseMoodleSemesterTag(c.fullname) ||
        parseMoodleSemesterTag(c.rawLabel) ||
        c.semesterTag ||
        null;

      return {
        id: c.id,
        fullname: c.fullname,
        displayName: extractCourseTitleFromName(c.fullname) || c.fullname,
        shortname: c.shortname,
        maLHP: c.maLHP,
        category: c.category,
        viewurl: c.viewurl,
        isfavourite: c.isfavourite,
        progress: c.progress,
        startdate: c.startdate,
        enddate: c.enddate,
        yearStart: tag ? tag.yearStart : null,
        yearEnd: tag ? tag.yearEnd : null,
        term: tag ? tag.term : null,
        semesterKey: tag ? tag.semesterKey : "other",
        semesterLabel: tag ? tag.displayLabel : "Khác",
        isCurrentSemester: false,
      };
    });

    // Pick highest (yearStart, term) across courses (prefer entries with term > 0)
    let bestYear = -1;
    let bestTerm = -1;
    for (const c of items) {
      if (typeof c.yearStart === "number" && typeof c.term === "number" && c.term > 0) {
        if (c.yearStart > bestYear || (c.yearStart === bestYear && c.term > bestTerm)) {
          bestYear = c.yearStart;
          bestTerm = c.term;
        }
      }
    }
    if (bestYear < 0) {
      for (const c of items) {
        if (typeof c.yearStart === "number" && c.yearStart > bestYear) {
          bestYear = c.yearStart;
          bestTerm = c.term || 0;
        }
      }
    }

    for (const c of items) {
      if (bestYear > 0 && c.yearStart === bestYear && (c.term || 0) === bestTerm) {
        c.isCurrentSemester = true;
      }
    }

    items.sort((a, b) => {
      if (a.isCurrentSemester !== b.isCurrentSemester) {
        return a.isCurrentSemester ? -1 : 1;
      }
      const ay = a.yearStart || 0;
      const by = b.yearStart || 0;
      if (ay !== by) return by - ay;
      const at = a.term || 0;
      const bt = b.term || 0;
      if (at !== bt) return bt - at;
      return a.fullname.localeCompare(b.fullname, "vi");
    });

    return items;
  }

  /**
   * Normalize, classify urgency, and sort deadlines from Moodle AJAX + HTML fallback.
   * @param {Array} ajaxEvents
   * @param {Array} fallbackEvents
   * @param {number} nowSec
   * @returns {Array}
   */
  function normalizeMoodleDeadlines(
    ajaxEvents = [],
    fallbackEvents = [],
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const refNow = Number.isFinite(Number(nowSec))
      ? Number(nowSec)
      : Math.floor(Date.now() / 1000);

    const byKey = new Map();

    function upsert(ev, isAjax) {
      if (!ev) return;
      const name = stripHtmlTags(ev.name || ev.activityname || "");
      if (!name) return;
      const dueAtSec = Number(ev.timesort || ev.timestart || ev.dueAtSec || 0);
      const id = ev.id !== undefined && ev.id !== null ? String(ev.id) : `${name}::${dueAtSec}`;
      if (!isAjax && byKey.has(id)) return;

      const overdueFlag = Boolean(ev.overdue) || (dueAtSec > 0 && dueAtSec < refNow);
      const diffSec = dueAtSec - refNow;

      let urgency = "upcoming";
      if (overdueFlag) {
        urgency = "overdue";
      } else if (dueAtSec > 0 && diffSec <= 24 * 3600) {
        urgency = "urgent24h";
      } else if (dueAtSec > 0 && diffSec <= 72 * 3600) {
        urgency = "soon72h";
      }

      const actionObj = ev.action && typeof ev.action === "object" ? ev.action : null;
      const actionable =
        actionObj && typeof actionObj.actionable === "boolean"
          ? actionObj.actionable
          : typeof ev.actionable === "boolean"
            ? ev.actionable
            : true;

      const courseObj = ev.course && typeof ev.course === "object" ? ev.course : null;
      const courseId = courseObj?.id !== undefined ? String(courseObj.id) : ev.courseId ? String(ev.courseId) : null;
      const courseName = stripHtmlTags(
        courseObj?.fullname || courseObj?.shortname || ev.courseName || "",
      );

      const url = decodeHtmlEntities(
        String((actionObj && actionObj.url) || ev.url || ""),
      ).trim();

      byKey.set(id, {
        id,
        name,
        courseId,
        courseName,
        modulename: String(ev.modulename || "").trim(),
        eventtype: String(ev.eventtype || "").trim(),
        dueAtSec,
        overdue: overdueFlag,
        urgency,
        url,
        actionName: stripHtmlTags((actionObj && actionObj.name) || ev.actionName || ""),
        actionable,
      });
    }

    for (const fe of Array.isArray(fallbackEvents) ? fallbackEvents : []) {
      upsert(fe, false);
    }
    for (const ae of Array.isArray(ajaxEvents) ? ajaxEvents : []) {
      upsert(ae, true);
    }

    const list = Array.from(byKey.values());
    list.sort((a, b) => {
      const ta = a.dueAtSec > 0 ? a.dueAtSec : Number.MAX_SAFE_INTEGER;
      const tb = b.dueAtSec > 0 ? b.dueAtSec : Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.name.localeCompare(b.name, "vi");
    });
    return list;
  }

  /**
   * Resolve LMS credentials from sync settings.
   * lmsUseSvCreds defaults to true (reusing sv.iuh.edu.vn iuhUser/iuhPass).
   * @param {object} settings
   * @returns {{ useSvCreds: boolean, username: string, password: string }}
   */
  function resolveLmsCredentials(settings) {
    const s = settings && typeof settings === "object" ? settings : {};
    const useSv = s.lmsUseSvCreds !== false;
    if (useSv) {
      return {
        useSvCreds: true,
        username: String(s.iuhUser || s.lmsUser || "").trim(),
        password: String(s.iuhPass || s.lmsPass || ""),
      };
    }
    return {
      useSvCreds: false,
      username: String(s.lmsUser || "").trim(),
      password: String(s.lmsPass || ""),
    };
  }

  /**
   * Strict gating predicate for LMS auto-login.
   * Returns true ONLY when explicitly enabled, on a login page, below retry cap (< 2),
   * and credentials are non-empty.
   * @param {object} settings
   * @param {object} context
   * @returns {boolean}
   */
  function shouldAutoLoginLms(settings, context) {
    const s = settings && typeof settings === "object" ? settings : {};
    const ctx = context && typeof context === "object" ? context : {};
    if (s.lmsAutoLoginEnabled !== true) return false;
    if (ctx.isLoginPage !== true) return false;
    if (Number(ctx.retryCount || 0) >= 2) return false;
    const creds = resolveLmsCredentials(s);
    return creds.username.length > 0 && creds.password.length > 0;
  }

  return {
    LMS_BASE_URL,
    decodeHtmlEntities,
    stripHtmlTags,
    extractMoodleSesskey,
    isMoodleLoginPage,
    isMoodleAjaxAuthError,
    parseMoodleSemesterTag,
    parseMoodleDashboardHtml,
    normalizeMoodleCourses,
    normalizeMoodleDeadlines,
    resolveLmsCredentials,
    shouldAutoLoginLms,
  };
});
