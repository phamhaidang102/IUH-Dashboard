"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.join(__dirname, "..");

const {
  classifyCampus,
  detectCampusTransfers,
  buildTimetableExportLayout,
  formatYearFirstSubtitle,
} = require("../src/shared/campus-timetable.js");

const lmsParser = require("../src/shared/lms-parser.js");
const drlParser = require("../src/shared/drl-parser.js");
const notifyDiff = require("../src/shared/notify-diff.js");
const smartNotifier = require("../src/background/smart-notifier.js");

// ============================================================================
// R2: Campus Classifier, Transfer Probes & Year-First PNG Subtitle Regression
// ============================================================================

test("R2 challenger: classifyCampus handles tricky Vietnamese IUH room strings", () => {
  const expected = [
    ["X10.01", 1, "CS1"],
    ["A7.01", 1, "CS1"],
    ["H2.02", 1, "CS1"],
    ["T1.01", 1, "CS1"],
    ["V3.01", 1, "CS1"],
    ["B1.02", 1, "CS1"],
    ["C2.01", 1, "CS1"],
    ["D1.01", 1, "CS1"],
    ["E4.01", 1, "CS1"],
    ["F2.01", 1, "CS1"],
    ["CS1 - E4", 1, "CS1"],
    ["Phòng máy X101", 1, "CS1"],
    ["Phòng máy M1", 3, "CS3"],
    ["Phòng máy", 0, "UNKNOWN"],
    ["Phòng học", 0, "UNKNOWN"],
    ["QP01", 2, "CS2"],
    ["Phòng QP2", 2, "CS2"],
    ["Cơ sở 2 - QP", 2, "CS2"],
    ["M2.01", 3, "CS3"],
    ["N3.02", 3, "CS3"],
    ["CS3 - N1", 3, "CS3"],
    ["Nhà thiếu nhi Gò Vấp", 4, "CS4"],
    ["Sân tập GDTC", 4, "CS4"],
    ["12 Nguyễn Văn Bảo, Gò Vấp", 1, "CS1"],
    ["Online", 0, "NONE"],
    ["Zoom", 0, "NONE"],
    ["", 0, "NONE"],
  ];

  for (const [room, campus, code] of expected) {
    const res = classifyCampus(room);
    assert.equal(res.campus, campus, `Room "${room}" expected campus ${campus}, got ${res.campus}`);
    assert.equal(res.code, code, `Room "${room}" expected code ${code}, got ${res.code}`);
  }
});

test("R2 challenger: detectCampusTransfers handles multi-day, overlapping-period, disjoint-date, superseded, and intervening-disjoint-week", () => {
  const overlap = detectCampusTransfers([
    { col: 2, start: 1, end: 4, tenMon: "Mon A", phong: "X10.01" },
    { col: 2, start: 3, end: 6, tenMon: "Mon B", phong: "N2.01" },
  ]);
  assert.equal(overlap.hasWarning, true);
  assert.equal(overlap.transfers.length, 1);
  assert.equal(overlap.transfers[0].periodGap, -2);
  assert.equal(overlap.transfers[0].gapLabel, "Trùng tiết khác cơ sở");
  assert.equal(overlap.transfers[0].isOverlap, true);

  const intervening = detectCampusTransfers([
    { col: 5, start: 1, end: 3, tenMon: "Mon A", phong: "X10.01", startDate: 1000, endDate: 5000 },
    { col: 5, start: 4, end: 5, tenMon: "Mon B", phong: "QP01", startDate: 6000, endDate: 7000 },
    { col: 5, start: 6, end: 8, tenMon: "Mon C", phong: "N3.01", startDate: 1000, endDate: 5000 },
  ]);
  assert.equal(intervening.hasWarning, true);
  assert.equal(intervening.transfers.length, 1);
  assert.equal(intervening.transfers[0].fromCampus.code, "CS1");
  assert.equal(intervening.transfers[0].toCampus.code, "CS3");
  assert.equal(intervening.transfers[0].periodGap, 2);

  const noWarn = detectCampusTransfers([
    { col: 3, start: 1, end: 3, tenMon: "Mon A", phong: "X10.01", isSupersededBySwap: true },
    { col: 3, start: 4, end: 6, tenMon: "Mon B", phong: "N2.01" },
    { col: 4, start: 1, end: 3, tenMon: "Mon C", phong: "A7.01", startDate: 1000, endDate: 2000 },
    { col: 4, start: 4, end: 6, tenMon: "Mon D", phong: "M2.01", startDate: 3000, endDate: 4000 },
  ]);
  assert.equal(noWarn.hasWarning, false);
});

test("R2 regression: formatYearFirstSubtitle and buildTimetableExportLayout enforce Year-First on underscore-separated semesters (HK1_2026_-_2027)", () => {
  assert.equal(formatYearFirstSubtitle("HK1_2026_-_2027"), "2026 - 2027 · Kỳ 1");
  const layout = buildTimetableExportLayout([], { subtitle: "HK1_2026_-_2027" });
  assert.equal(layout.subtitle, "2026 - 2027 · Kỳ 1");
  assert.equal(/^HK/i.test(layout.subtitle), false);
});

// ============================================================================
// R3: LMS Snapshot & Edge Case Regression Probes
// ============================================================================

test("R3 challenger: parses all saved LMS HTML snapshots & handles entities, duplicates, missing sesskey, HTTP-200 errors, and retry boundary", () => {
  const lmsDir = path.join(ROOT_DIR, ".ignored_files", "LMS");
  const htmlFiles = fs.readdirSync(lmsDir).filter((f) => /\.html?$/i.test(f));
  assert.ok(htmlFiles.length >= 1);

  for (const file of htmlFiles) {
    const html = fs.readFileSync(path.join(lmsDir, file), "utf8");
    assert.equal(lmsParser.isMoodleLoginPage(html, "https://lms.iuh.edu.vn/my/"), false);
    const parsed = lmsParser.parseMoodleDashboardHtml(html);
    assert.ok(parsed.sesskey, `Missing sesskey in ${file}`);
    assert.ok(parsed.courses.length > 0, `Expected courses in ${file}`);
    const normalized = lmsParser.normalizeMoodleCourses([], parsed.courses);
    assert.ok(normalized.some((c) => c.isCurrentSemester), `Expected current semester in ${file}`);
    for (const c of normalized) {
      assert.equal(/^HK/i.test(c.semesterLabel), false, `Year-First violated: ${c.semesterLabel}`);
    }
  }

  // HTML entities & duplicate course merge (AJAX overrides fallback)
  const deduped = lmsParser.normalizeMoodleCourses(
    [
      {
        id: 101,
        fullname: "Lập trình &amp; Thiết kế Web &#039;2026&#039;",
        shortname: "LTW_HK1_2026_-_2027",
        coursecategory: "CNTT_HK1_26_27",
      },
    ],
    [
      {
        id: 101,
        fullname: "Fallback Duplicate",
        rawLabel: "420300107605_HK1_2026_-_2027",
        maLHP: "420300107605",
      },
    ],
  );
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].fullname, "Lập trình & Thiết kế Web '2026'");
  assert.equal(deduped[0].maLHP, "420300107605");

  // Missing sesskey & HTTP-200 Moodle exception payloads
  assert.equal(lmsParser.extractMoodleSesskey("<html><body>empty</body></html>"), null);
  assert.equal(
    lmsParser.isMoodleAjaxAuthError([{ error: true, exception: { errorcode: "servicerequireslogin" } }]),
    true,
  );
  assert.equal(
    lmsParser.isMoodleAjaxAuthError([{ error: false, exception: { errorcode: "invalidsesskey" } }]),
    true,
  );

  // Auto-login default OFF & retryCount boundary (1 allowed, 2 blocked)
  assert.equal(
    lmsParser.shouldAutoLoginLms({ iuhUser: "24635991", iuhPass: "pw" }, { isLoginPage: true, retryCount: 0 }),
    false,
  );
  assert.equal(
    lmsParser.shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "pw" },
      { isLoginPage: true, retryCount: 1 },
    ),
    true,
  );
  assert.equal(
    lmsParser.shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "pw" },
      { isLoginPage: true, retryCount: 2 },
    ),
    false,
  );
});

// ============================================================================
// R4: DRL Snapshot & Boundary Regression Probes
// ============================================================================

test("R4 challenger: parses all DRL HTML files and enforces boundaries, dedup, and Year-First labels", () => {
  const drlMain = fs.readFileSync(
    path.join(ROOT_DIR, ".ignored_files", "Hệ thống điểm rèn luyện IUH", "Hệ thống điểm rèn luyện - IUH.html"),
    "utf8",
  );
  const parsedMain = drlParser.parseDrlPageHtml(drlMain, "https://doantn.iuh.edu.vn/doanvien.html");
  assert.equal(parsedMain.status, "OK");
  assert.ok(parsedMain.semesterScores.length >= 4);
  for (const s of parsedMain.semesterScores) {
    assert.equal(/^HK/i.test(s.semesterLabel), false, `Year-First violated: ${s.semesterLabel}`);
  }

  const likeBox = fs.readFileSync(
    path.join(
      ROOT_DIR,
      ".ignored_files",
      "Hệ thống điểm rèn luyện IUH",
      "Hệ thống điểm rèn luyện - IUH_files",
      "like_box.html",
    ),
    "utf8",
  );
  assert.equal(drlParser.parseDrlPageHtml(likeBox).status, "REQUIRE_LOGIN");

  const expectedBoundaries = [
    [0, "Kém", 35],
    [34, "Kém", 1],
    [35, "Yếu", 15],
    [49, "Yếu", 1],
    [50, "Trung bình", 15],
    [64, "Trung bình", 1],
    [65, "Khá", 15],
    [79, "Khá", 1],
    [80, "Tốt", 10],
    [89, "Tốt", 1],
    [90, "Xuất sắc", 0],
    [100, "Xuất sắc", 0],
  ];
  for (const [score, label, pointsToNext] of expectedBoundaries) {
    const cls = drlParser.classifyDrlScore(score);
    assert.equal(cls.label, label, `Score ${score} expected ${label}`);
    assert.equal(cls.pointsToNext, pointsToNext, `Score ${score} pointsToNext`);
  }

  for (const bad of ["", null, undefined, "abc"]) {
    const cls = drlParser.classifyDrlScore(bad);
    assert.equal(cls.score, null);
    assert.equal(cls.label, "Chưa xếp loại");
  }

  // Duplicate semester between #tab4 and #tab3_live must not duplicate
  const dupHtml = `
    <div class="dv-profile"><div class="dv-name">Test</div><div class="dv-sub">MSSV: <b>123</b></div></div>
    <div id="tab3"><table class="tblThamgiaHoatdong"><tbody>
      <tr><td>5.1.1</td><td>&lt;img src=x onerror=alert(1)&gt; Hội thảo</td><td>1/2025 - 2026</td><td>5</td><td>OK</td></tr>
      <tr><td colspan="3">Học kỳ 1 năm 2025 - 2026: (Tốt)</td><td>85</td></tr>
    </tbody></table></div>
    <div id="tab4"><table><tbody>
      <tr><td>1</td><td>1</td><td>2025 - 2026</td><td>88</td><td>Tốt</td></tr>
    </tbody></table></div>`;
  const dupRes = drlParser.parseDrlPageHtml(dupHtml);
  assert.equal(dupRes.semesterScores.length, 1);
  assert.equal(dupRes.semesterScores[0].score, 88);
  assert.equal(dupRes.participatedActivities[0].title, "<img src=x onerror=alert(1)> Hội thảo");
});

// ============================================================================
// R5: Notification Boundary, Malformed/Truncated HTML & Baseline Integrity
// ============================================================================

test("R5 challenger: CSR/login detection, 2 LT+TH same-day pairing, and LMS reminder boundaries", () => {
  assert.equal(notifyDiff.parseGradesSummaryFromHtml('<div id="app"></div>').status, "PARSE_UNAVAILABLE");
  assert.equal(notifyDiff.parseGradesSummaryFromHtml('<form id="frmLogin"></form>').status, "REQUIRE_LOGIN");
  assert.equal(notifyDiff.parseScheduleSlotsFromHtml('<div id="app"></div>').status, "PARSE_UNAVAILABLE");
  assert.equal(notifyDiff.parseScheduleSlotsFromHtml('<input id="UserName">').status, "REQUIRE_LOGIN");

  const nowSec = 1700000000;
  const evalRes = notifyDiff.evaluateLmsDeadlineReminders(
    [
      { id: "eq", name: "Equal Now", dueAtSec: nowSec, actionable: true },
      { id: "h3", name: "Exact 3h", dueAtSec: nowSec + 3 * 3600, actionable: true },
      { id: "h24", name: "Exact 24h", dueAtSec: nowSec + 24 * 3600, actionable: true },
      { id: "over", name: "24h + 1s", dueAtSec: nowSec + 24 * 3600 + 1, actionable: true },
    ],
    {
      [`stale:24h:${nowSec - 7 * 86400 - 1}`]: nowSec - 8 * 86400,
      [`keep:24h:${nowSec - 7 * 86400}`]: nowSec - 7 * 86400,
    },
    nowSec,
  );
  assert.deepEqual(
    evalRes.notifications.map((n) => [n.eventId, n.bucketHours]),
    [
      ["h3", 3],
      ["h24", 24],
    ],
  );
  assert.equal(Object.keys(evalRes.nextSentKeys).some((k) => k.startsWith("stale:")), false);
  assert.equal(Object.keys(evalRes.nextSentKeys).some((k) => k.startsWith("keep:")), true);
});

test("R5 regression: truncated/unclosed grades table must return PARSE_UNAVAILABLE and NOT wipe iuh_notify_baseline_grades", async () => {
  const truncatedHtml = `<html><body><table id="xemDiem_aaa"><tbody><tr><td>Broken truncated`;
  const parsed = notifyDiff.parseGradesSummaryFromHtml(
    truncatedHtml,
    "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html",
  );
  assert.equal(parsed.status, "PARSE_UNAVAILABLE");

  const existingBaseline = [
    {
      semesterName: "HK1 (2025 - 2026)",
      subjects: [{ maHP: "4203001", tenHP: "Môn đã có", diem10: 8.5, diemChu: "A", tk: [], th: [] }],
    },
  ];
  const localStore = {
    [smartNotifier.STORAGE_KEYS.BASELINE_GRADES]: existingBaseline,
  };

  const mockChrome = {
    storage: {
      sync: {
        get: (_k, cb) =>
          cb({
            notifyEnabled: true,
            notifyNewGrades: true,
            notifyNewExams: false,
            notifyScheduleChanges: false,
            notifyLmsDeadlines: false,
          }),
      },
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) {
            if (k in localStore) out[k] = localStore[k];
          }
          cb(out);
        },
        set: (obj, cb) => {
          Object.assign(localStore, obj);
          if (cb) cb();
        },
      },
    },
    notifications: { create: (_id, _opts, cb) => cb && cb(_id) },
    runtime: { getURL: (p) => `chrome-extension://test/${p}` },
  };

  await smartNotifier.runSmartNotifyCheck({
    chrome: mockChrome,
    fetch: async () => ({
      ok: true,
      url: "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html",
      text: async () => truncatedHtml,
    }),
    delayMs: 0,
  });

  assert.deepEqual(localStore[smartNotifier.STORAGE_KEYS.BASELINE_GRADES], existingBaseline);
});
