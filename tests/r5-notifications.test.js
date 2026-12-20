"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const notifyDiff = require(path.join(__dirname, "..", "src", "shared", "notify-diff.js"));
const smartNotifier = require(path.join(__dirname, "..", "src", "background", "smart-notifier.js"));

const {
  formatSemesterYearFirst,
  parseGradesSummaryFromHtml,
  parseScheduleSlotsFromHtml,
  extractScheduleAjaxMeta,
  diffGradesSnapshot,
  diffScheduleSnapshot,
  evaluateLmsDeadlineReminders,
} = notifyDiff;

const {
  SMART_NOTIFY_ALARM_NAME,
  STORAGE_KEYS,
  runSmartNotifyCheck,
  ensureSmartNotifyAlarm,
  handleNotificationClick,
} = smartNotifier;

// ============================================================================
// Fixtures
// ============================================================================

function makeGradesHtml({ diem10 = "8.5", diemThi = "8.0", diemChu = "A", tk1 = "9.0" } = {}) {
  return `
    <html>
      <body>
        <table id="xemDiem_aaa">
          <tbody>
            <tr><td class="row-head" colspan="20">HK1 (2026 - 2027)</td></tr>
            <tr>
              <td>1</td>
              <td>4203001076</td>
              <td>Lập trình Web</td>
              <td>3</td>
              <td title="DiemHeSo11">${tk1}</td>
              <td title="DiemHeSo12"></td>
              <td title="DiemHeSo13"></td>
              <td title="DiemHeSo14"></td>
              <td title="DiemHeSo15"></td>
              <td title="DiemHeSo16"></td>
              <td title="DiemThucHanh1">8.5</td>
              <td title="DiemThucHanh2"></td>
              <td title="DiemThucHanh3"></td>
              <td title="DiemThucHanh4"></td>
              <td title="DiemGiuaKy">8.0</td>
              <td title="DiemThi">${diemThi}</td>
              <td title="DiemTongKet">${diem10}</td>
              <td title="DiemTinChi">3.8</td>
              <td title="DiemChu">${diemChu}</td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  `;
}

function makeScheduleHtml({
  dateLabel = "21/12/2026",
  room = "X10.01",
  teacher = "Nguyễn Văn A",
  typeStyle = "",
  extraSlotsHtml = "",
  firstDateOffWeek = "21/12/2026",
  endpoint = "",
} = {}) {
  const endpointScript = endpoint
    ? `<input id="firstDateOffWeek" value="${firstDateOffWeek}" /><script>var url = "${endpoint}";</script>`
    : "";
  return `
    <html>
      <body>
        ${endpointScript}
        <table class="fl-table">
          <thead>
            <tr>
              <th>Ca học</th>
              <th>Thứ 2<br>${dateLabel}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Sáng</td>
              <td>
                <div class="content" style="${typeStyle}">
                  <p><a href="#">Lập trình Web</a></p>
                  <p>Tiết: 1 - 3</p>
                  <p>Phòng: ${room}</p>
                  <p>GV: ${teacher}</p>
                </div>
                ${extraSlotsHtml}
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  `;
}

// ============================================================================
// 1. formatSemesterYearFirst
// ============================================================================

test("formatSemesterYearFirst: converts all semester strings to YYYY - YYYY · Kỳ N", () => {
  assert.equal(formatSemesterYearFirst("HK1 (2024 - 2025)"), "2024 - 2025 · Kỳ 1");
  assert.equal(formatSemesterYearFirst("Học kỳ 2 năm 2025-2026"), "2025 - 2026 · Kỳ 2");
  assert.equal(formatSemesterYearFirst("HK1_2026_-_2027"), "2026 - 2027 · Kỳ 1");
  assert.equal(formatSemesterYearFirst("CNTT_HK1_26_27"), "2026 - 2027 · Kỳ 1");
  assert.equal(formatSemesterYearFirst("2025 - 2026 · Kỳ 1"), "2025 - 2026 · Kỳ 1");
});

// ============================================================================
// 2. Zero-DOMParser HTML Parsers (OK / REQUIRE_LOGIN / PARSE_UNAVAILABLE)
// ============================================================================

test("parseGradesSummaryFromHtml & parseScheduleSlotsFromHtml: tri-state without DOMParser", () => {
  assert.equal(typeof globalThis.DOMParser, "undefined", "Node test must run without DOMParser");

  // Grades OK
  const gradesOk = parseGradesSummaryFromHtml(makeGradesHtml());
  assert.equal(gradesOk.status, "OK");
  assert.equal(gradesOk.semesters.length, 1);
  assert.equal(gradesOk.semesters[0].semesterLabel, "2026 - 2027 · Kỳ 1");
  assert.equal(gradesOk.semesters[0].subjects[0].maHP, "4203001076");
  assert.equal(gradesOk.semesters[0].subjects[0].diem10, 8.5);
  assert.equal(gradesOk.semesters[0].subjects[0].diemChu, "A");

  // Grades REQUIRE_LOGIN
  assert.equal(
    parseGradesSummaryFromHtml('<form id="frmLogin"><input id="UserName"></form>', "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html").status,
    "REQUIRE_LOGIN"
  );
  assert.equal(
    parseGradesSummaryFromHtml("<html></html>", "https://sv.iuh.edu.vn/sinh-vien/dang-nhap.html").status,
    "REQUIRE_LOGIN"
  );

  // Grades PARSE_UNAVAILABLE
  assert.equal(
    parseGradesSummaryFromHtml("<html><body><div>Authenticated shell without table</div></body></html>", "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html").status,
    "PARSE_UNAVAILABLE"
  );

  // Schedule OK (including exam slot + online slot + meta)
  const examSlotHtml = `
    <div class="content" data-bg="208412">
      <p><a href="#">Cơ sở dữ liệu</a></p>
      <p>Tiết: 7 - 9</p>
      <p>Phòng: H2.01</p>
      <p><span lang="lichtheotuan-nhom">Nhóm:</span> 01</p>
    </div>
  `;
  const schedHtml = makeScheduleHtml({
    extraSlotsHtml: examSlotHtml,
    endpoint: "/SinhVien/GetDanhSachLichTheoTuan",
  });
  const schedOk = parseScheduleSlotsFromHtml(schedHtml);
  assert.equal(schedOk.status, "OK");
  assert.equal(schedOk.slots.length, 2);
  assert.equal(schedOk.slots[0].date, "2026-12-21");
  assert.equal(schedOk.slots[0].type, "ly-thuyet");
  assert.equal(schedOk.slots[1].type, "thi");
  assert.equal(schedOk.slots[1].group, "01");

  const meta = extractScheduleAjaxMeta(schedHtml);
  assert.equal(meta.firstDateOffWeek, "21/12/2026");
  assert.equal(meta.endpoint, "/SinhVien/GetDanhSachLichTheoTuan");

  // Schedule REQUIRE_LOGIN & PARSE_UNAVAILABLE
  assert.equal(
    parseScheduleSlotsFromHtml("<html></html>", "https://sv.iuh.edu.vn/dang-nhap.html").status,
    "REQUIRE_LOGIN"
  );
  assert.equal(
    parseScheduleSlotsFromHtml("<html><body>No fl-table</body></html>", "https://sv.iuh.edu.vn/lich-theo-tuan.html").status,
    "PARSE_UNAVAILABLE"
  );
});

// ============================================================================
// 3. diffGradesSnapshot & diffScheduleSnapshot (two-pass 1-to-1 pairing)
// ============================================================================

test("diffGradesSnapshot: baseline seed -> 0 alerts, unchanged -> 0 alerts, updated score -> Year-First alert", () => {
  const s1 = parseGradesSummaryFromHtml(makeGradesHtml({ diem10: "", diemThi: "", diemChu: "", tk1: "8.0" })).semesters;
  const seed = diffGradesSnapshot(null, s1);
  assert.equal(seed.isBaselineSeed, true);
  assert.equal(seed.notifications.length, 0);

  const unchanged = diffGradesSnapshot(seed.nextSnapshot, s1);
  assert.equal(unchanged.isBaselineSeed, false);
  assert.equal(unchanged.notifications.length, 0);

  const s2 = parseGradesSummaryFromHtml(makeGradesHtml({ diem10: "9.0", diemThi: "9.5", diemChu: "A+", tk1: "8.0" })).semesters;
  const changed = diffGradesSnapshot(seed.nextSnapshot, s2);
  assert.equal(changed.notifications.length, 1);
  assert.equal(changed.notifications[0].category, "new_grade");
  assert.match(changed.notifications[0].message, /2026 - 2027 · Kỳ 1/);
  assert.match(changed.notifications[0].message, /9/);
});

test("diffScheduleSnapshot: two-pass 1-to-1 pairing (same-day LT+TH, time shift, room/teacher/type, new exam)", () => {
  const prevSlots = [
    {
      date: "2026-12-21",
      startTiet: 1,
      endTiet: 3,
      subject: "Mạng máy tính",
      room: "X10.01",
      teacher: "GV A",
      type: "ly-thuyet",
    },
    {
      date: "2026-12-21",
      startTiet: 7,
      endTiet: 9,
      subject: "Mạng máy tính",
      room: "H3.01",
      teacher: "GV B",
      type: "thuc-hanh",
    },
  ];

  // Baseline seed -> 0 alerts
  const seed = diffScheduleSnapshot(null, prevSlots);
  assert.equal(seed.isBaselineSeed, true);
  assert.equal(seed.notifications.length, 0);

  // Unchanged -> 0 alerts
  assert.equal(diffScheduleSnapshot(prevSlots, prevSlots).notifications.length, 0);

  // LT shifts time (1-3 -> 4-6) & switches to online + room change; TH stays exact 7-9 untouched!
  // Plus a brand-new exam slot (type === "thi").
  const nextSlots = [
    {
      date: "2026-12-21",
      startTiet: 7,
      endTiet: 9,
      subject: "Mạng máy tính",
      room: "H3.01",
      teacher: "GV B",
      type: "thuc-hanh",
    },
    {
      date: "2026-12-21",
      startTiet: 4,
      endTiet: 6,
      subject: "Mạng máy tính",
      room: "Zoom 01",
      teacher: "GV C",
      type: "truc-tuyen",
    },
    {
      date: "2026-12-25",
      startTiet: 1,
      endTiet: 2,
      subject: "Mạng máy tính",
      room: "A7",
      teacher: "",
      type: "thi",
      group: "02",
    },
  ];

  const diff = diffScheduleSnapshot(prevSlots, nextSlots);
  assert.equal(diff.notifications.length, 2);

  const changeAlert = diff.notifications.find((n) => n.category === "schedule_change");
  assert.ok(changeAlert);
  assert.equal(changeAlert.changes.some((c) => c.includes("X10.01 → Zoom 01")), true);
  assert.equal(changeAlert.changes.some((c) => c.includes("GV A → GV C")), true);
  assert.equal(changeAlert.changes.some((c) => c.includes("Lý thuyết → Trực tuyến")), true);
  assert.equal(changeAlert.changes.some((c) => c.includes("1-3 → 4-6")), true);

  const examAlert = diff.notifications.find((n) => n.category === "new_exam");
  assert.ok(examAlert);
  assert.match(examAlert.message, /Phòng A7/);
  assert.match(examAlert.message, /Nhóm 02/);
});

// ============================================================================
// 4. evaluateLmsDeadlineReminders
// ============================================================================

test("evaluateLmsDeadlineReminders: skips non-actionable, prunes stale >7d keys, deduplicates", () => {
  const nowSec = 1_760_000_000;
  const staleDue = nowSec - 8 * 86400; // older than 7 days -> should be pruned
  const recentDue = nowSec - 2 * 86400; // within 7 days -> retained

  const sentMap = {
    [`old_ev:24h:${staleDue}`]: staleDue - 3600,
    [`recent_ev:3h:${recentDue}`]: recentDue - 3600,
  };

  const events = [
    {
      id: 1,
      name: "Non-actionable quiz",
      dueAtSec: nowSec + 2 * 3600,
      action: { actionable: false },
    },
    {
      id: 2,
      name: "Direct non-actionable",
      dueAtSec: nowSec + 5 * 3600,
      actionable: false,
    },
    {
      id: 3,
      name: "Already overdue",
      dueAtSec: nowSec - 100,
      actionable: true,
    },
    {
      id: 4,
      name: "Too far (>24h)",
      dueAtSec: nowSec + 30 * 3600,
      actionable: true,
    },
    {
      id: 5,
      name: "Quiz due in 2h",
      dueAtSec: nowSec + 2 * 3600,
      courseName: "Tương tác người máy",
      url: "https://lms.iuh.edu.vn/mod/quiz/view.php?id=5",
      action: { actionable: true, url: "https://lms.iuh.edu.vn/mod/quiz/view.php?id=5" },
    },
    {
      id: 6,
      name: "Assign due in 10h",
      dueAtSec: nowSec + 10 * 3600,
      courseName: "Lập trình Web",
      actionable: true,
    },
  ];

  const first = evaluateLmsDeadlineReminders(events, sentMap, nowSec, [24, 3]);
  assert.equal(first.notifications.length, 2);
  assert.equal(first.notifications[0].eventId, "5");
  assert.equal(first.notifications[0].bucketHours, 3);
  assert.equal(first.notifications[1].eventId, "6");
  assert.equal(first.notifications[1].bucketHours, 24);

  // Stale key pruned, recent key retained, new dedup keys recorded
  assert.equal(`old_ev:24h:${staleDue}` in first.nextSentKeys, false);
  assert.equal(`recent_ev:3h:${recentDue}` in first.nextSentKeys, true);
  assert.ok(first.nextSentKeys[`5:3h:${nowSec + 2 * 3600}`]);
  assert.ok(first.nextSentKeys[`6:24h:${nowSec + 10 * 3600}`]);

  // Repeat call with updated sentKeys -> 0 notifications
  const second = evaluateLmsDeadlineReminders(events, first.nextSentKeys, nowSec, [24, 3]);
  assert.equal(second.notifications.length, 0);
});

// ============================================================================
// 5. Full Simulation: smart-notifier.js + background.js
// ============================================================================

function createMockChrome() {
  const localStore = {};
  const syncStore = {
    uiTheme: "dark",
    notifyEnabled: true,
    notifyInterval: 30,
    notifyNewGrades: true,
    notifyNewExams: true,
    notifyScheduleChanges: true,
    notifyLmsDeadlines: true,
  };
  const createdNotifications = [];
  const clearedNotifications = [];
  const createdTabs = [];
  const alarmsMap = new Map();

  const makeArea = (backing) => ({
    get(keys, cb) {
      const result = {};
      if (Array.isArray(keys)) {
        for (const k of keys) {
          if (k in backing) result[k] = backing[k];
        }
      } else if (typeof keys === "string") {
        if (keys in backing) result[keys] = backing[keys];
      } else if (keys && typeof keys === "object") {
        for (const k of Object.keys(keys)) {
          result[k] = k in backing ? backing[k] : keys[k];
        }
      }
      if (typeof cb === "function") cb(result);
      return Promise.resolve(result);
    },
    set(obj, cb) {
      Object.assign(backing, obj);
      if (typeof cb === "function") cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete backing[k];
      if (typeof cb === "function") cb();
      return Promise.resolve();
    },
  });

  return {
    localStore,
    syncStore,
    createdNotifications,
    clearedNotifications,
    createdTabs,
    alarmsMap,
    chrome: {
      runtime: {
        lastError: null,
        getURL(p) {
          return `chrome-extension://mock-id/${p}`;
        },
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener() {}, removeListener() {} },
      },
      storage: {
        local: makeArea(localStore),
        sync: makeArea(syncStore),
        onChanged: { addListener() {} },
      },
      alarms: {
        get(name, cb) {
          const val = alarmsMap.get(name) || null;
          if (typeof cb === "function") cb(val);
          return Promise.resolve(val);
        },
        create(name, info) {
          alarmsMap.set(name, { name, ...info });
          return Promise.resolve();
        },
        clear(name, cb) {
          alarmsMap.delete(name);
          if (typeof cb === "function") cb();
          return Promise.resolve();
        },
        onAlarm: { addListener() {} },
      },
      notifications: {
        create(id, opts, cb) {
          createdNotifications.push({ id, ...opts });
          if (typeof cb === "function") cb(id);
          return Promise.resolve(id);
        },
        clear(id, cb) {
          clearedNotifications.push(id);
          if (typeof cb === "function") cb(true);
          return Promise.resolve(true);
        },
        onClicked: { addListener() {} },
      },
      tabs: {
        create(opts, cb) {
          createdTabs.push(opts);
          if (typeof cb === "function") cb({ id: createdTabs.length });
        },
        query(_q, cb) {
          if (typeof cb === "function") cb([]);
        },
        remove(_id, cb) {
          if (typeof cb === "function") cb();
        },
      },
      action: {
        setIcon() {
          return Promise.resolve();
        },
        onClicked: { addListener() {} },
      },
      declarativeNetRequest: {
        updateDynamicRules() {
          return Promise.resolve();
        },
      },
      offscreen: {
        hasDocument: () => Promise.resolve(false),
        createDocument: () => Promise.resolve(),
        closeDocument: () => Promise.resolve(),
      },
    },
  };
}

test("smart-notifier.js full simulation: baseline seed, unchanged=0, auth/parse error preserves baseline, changes fire once", async () => {
  const env = createMockChrome();
  const baseNowMs = 1_760_000_000_000;
  const baseNowSec = Math.floor(baseNowMs / 1000);

  let mode = "baseline";
  const fetchCalls = [];

  const stubFetch = async (url, opts) => {
    fetchCalls.push({ url, credentials: opts.credentials, cache: opts.cache, hasSignal: Boolean(opts.signal) });

    if (url.includes("ket-qua-hoc-tap.html")) {
      if (mode === "degraded") {
        return { ok: true, url, text: async () => "<html><body>Empty CSR shell</body></html>" };
      }
      const html =
        mode === "changed"
          ? makeGradesHtml({ diem10: "9.2", diemThi: "9.5", diemChu: "A+" })
          : makeGradesHtml({ diem10: "", diemThi: "", diemChu: "" });
      return { ok: true, url, text: async () => html };
    }

    if (url.includes("lich-theo-tuan.html")) {
      if (mode === "degraded") {
        return { ok: true, url: "https://sv.iuh.edu.vn/dang-nhap.html", text: async () => "<form id='frmLogin'></form>" };
      }
      const extraExam =
        mode === "changed"
          ? `<div class="content" data-bg="208412"><p><a href="#">Lập trình Web</a></p><p>Tiết: 7 - 9</p><p>Phòng: A7</p><p>Nhóm: 01</p></div>`
          : "";
      const html =
        mode === "changed"
          ? makeScheduleHtml({ room: "H2.02", teacher: "TS. Trần B", extraSlotsHtml: extraExam })
          : makeScheduleHtml({ room: "X10.01", teacher: "Nguyễn Văn A" });
      return { ok: true, url, text: async () => html };
    }

    if (url.includes("lms.iuh.edu.vn/my/")) {
      return {
        ok: true,
        url,
        text: async () => `<script>M.cfg = {"sesskey":"5MRn9DAtdr"};</script>`,
      };
    }

    if (url.includes("lib/ajax/service.php")) {
      if (mode === "degraded") {
        // HTTP 200 error envelope from Moodle
        return {
          ok: true,
          url,
          json: async () => [
            { error: true, exception: { errorcode: "servicerequireslogin", message: "Login required" } },
          ],
        };
      }
      const dueAt = mode === "changed" ? baseNowSec + 5 * 3600 : baseNowSec + 10 * 86400; // far away in baseline
      return {
        ok: true,
        url,
        json: async () => [
          {
            error: false,
            data: {
              events: [
                {
                  id: 777,
                  name: "Nộp đồ án Web",
                  timesort: dueAt,
                  action: { actionable: true, url: "https://lms.iuh.edu.vn/mod/assign/view.php?id=77" },
                  course: { id: 9001, fullname: "Lập trình Web" },
                },
              ],
            },
          },
        ],
      };
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  // Run 1: Baseline seed -> 0 notifications
  const run1 = await runSmartNotifyCheck({
    chrome: env.chrome,
    fetch: stubFetch,
    delayMs: 0,
    nowMs: baseNowMs,
  });
  assert.equal(run1.skipped, false);
  assert.equal(run1.notifications.length, 0);
  assert.equal(env.createdNotifications.length, 0);
  assert.ok(env.localStore[STORAGE_KEYS.BASELINE_GRADES]);
  assert.ok(env.localStore[STORAGE_KEYS.BASELINE_SCHEDULE]);

  // Verify fetch security contract (credentials: include, cache: no-store, AbortSignal)
  assert.ok(fetchCalls.length >= 4);
  for (const c of fetchCalls) {
    assert.equal(c.credentials, "include");
    assert.equal(c.cache, "no-store");
    assert.equal(c.hasSignal, true);
  }

  // Run 2: Unchanged -> 0 notifications
  const run2 = await runSmartNotifyCheck({
    chrome: env.chrome,
    fetch: stubFetch,
    delayMs: 0,
    nowMs: baseNowMs + 60_000,
  });
  assert.equal(run2.notifications.length, 0);
  assert.equal(env.createdNotifications.length, 0);

  // Snapshot baselines before degraded run
  const savedGradesBefore = JSON.stringify(env.localStore[STORAGE_KEYS.BASELINE_GRADES]);
  const savedScheduleBefore = JSON.stringify(env.localStore[STORAGE_KEYS.BASELINE_SCHEDULE]);

  // Run 3: PARSE_UNAVAILABLE + REQUIRE_LOGIN + HTTP-200 servicerequireslogin -> 0 alerts & baselines preserved
  mode = "degraded";
  const run3 = await runSmartNotifyCheck({
    chrome: env.chrome,
    fetch: stubFetch,
    delayMs: 0,
    nowMs: baseNowMs + 120_000,
  });
  assert.equal(run3.summary.gradesStatus, "PARSE_UNAVAILABLE");
  assert.equal(run3.summary.scheduleStatus, "REQUIRE_LOGIN");
  assert.equal(run3.summary.lmsStatus, "REQUIRE_LOGIN");
  assert.equal(run3.notifications.length, 0);
  assert.equal(JSON.stringify(env.localStore[STORAGE_KEYS.BASELINE_GRADES]), savedGradesBefore);
  assert.equal(JSON.stringify(env.localStore[STORAGE_KEYS.BASELINE_SCHEDULE]), savedScheduleBefore);

  // Run 4: Changed grade + new exam + room/lecturer change + LMS deadline within 24h -> 4 notifications
  mode = "changed";
  const run4 = await runSmartNotifyCheck({
    chrome: env.chrome,
    fetch: stubFetch,
    delayMs: 0,
    nowMs: baseNowMs + 180_000,
  });
  assert.equal(run4.notifications.length, 4);
  assert.equal(env.createdNotifications.length, 4);

  const categories = run4.notifications.map((n) => n.category).sort();
  assert.deepEqual(categories, ["lms_deadline", "new_exam", "new_grade", "schedule_change"]);
  assert.equal(env.localStore[STORAGE_KEYS.HISTORY].length, 4);

  // Notification click opens target tab & clears notification
  const lmsNotif = run4.notifications.find((n) => n.category === "lms_deadline");
  const clickedUrl = await handleNotificationClick(lmsNotif.notifId, { chrome: env.chrome });
  assert.equal(clickedUrl, "https://lms.iuh.edu.vn/mod/assign/view.php?id=77");
  assert.equal(env.createdTabs[0].url, "https://lms.iuh.edu.vn/mod/assign/view.php?id=77");
  assert.ok(env.clearedNotifications.includes(lmsNotif.notifId));

  // Run 5: Repeat with exact same changed data -> 0 notifications
  const run5 = await runSmartNotifyCheck({
    chrome: env.chrome,
    fetch: stubFetch,
    delayMs: 0,
    nowMs: baseNowMs + 240_000,
  });
  assert.equal(run5.notifications.length, 0);
  assert.equal(env.createdNotifications.length, 4);

  // Alarm registration & disable check
  const alarmOn = await ensureSmartNotifyAlarm({ chrome: env.chrome });
  assert.equal(alarmOn.active, true);
  assert.ok(env.alarmsMap.has(SMART_NOTIFY_ALARM_NAME));

  env.syncStore.notifyEnabled = false;
  const alarmOff = await ensureSmartNotifyAlarm({ chrome: env.chrome });
  assert.equal(alarmOff.active, false);
  assert.equal(env.alarmsMap.has(SMART_NOTIFY_ALARM_NAME), false);
});

test("background.js: registers top-level chrome.alarms.onAlarm & chrome.notifications.onClicked synchronously", () => {
  const bgPath = path.join(__dirname, "..", "src", "background", "background.js");
  const bgSrc = fs.readFileSync(bgPath, "utf8");
  const env = createMockChrome();

  let alarmListeners = 0;
  let notifClickListeners = 0;
  env.chrome.alarms.onAlarm = {
    addListener(fn) {
      if (typeof fn === "function") alarmListeners++;
    },
  };
  env.chrome.notifications.onClicked = {
    addListener(fn) {
      if (typeof fn === "function") notifClickListeners++;
    },
  };

  const sandbox = {
    chrome: env.chrome,
    console,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    importScripts(...scripts) {
      for (const rel of scripts) {
        const resolved = path.resolve(path.dirname(bgPath), rel);
        const modSrc = fs.readFileSync(resolved, "utf8");
        vm.runInContext(modSrc, ctx, { filename: resolved });
      }
    },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(bgSrc, ctx, { filename: bgPath });

  assert.equal(alarmListeners, 1, "chrome.alarms.onAlarm must be registered synchronously at top-level");
  assert.equal(notifClickListeners, 1, "chrome.notifications.onClicked must be registered synchronously at top-level");
});
