"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  extractMoodleSesskey,
  isMoodleLoginPage,
  isMoodleAjaxAuthError,
  parseMoodleDashboardHtml,
  normalizeMoodleCourses,
  normalizeMoodleDeadlines,
  resolveLmsCredentials,
  shouldAutoLoginLms,
} = require(path.join(__dirname, "..", "src", "shared", "lms-parser.js"));

const LMS_DIR = path.join(__dirname, "..", ".ignored_files", "LMS");
const AUTOLOGIN_PATH = path.join(__dirname, "..", "src", "content", "lms_autologin.js");

function loadLmsSnapshot() {
  const nfdPath = path.join(LMS_DIR, "Ba\u0309ng \u0110i\u00ea\u0300u khi\u00ea\u0309n.html");
  if (fs.existsSync(nfdPath)) {
    return fs.readFileSync(nfdPath, "utf8");
  }
  const htmlFiles = fs.readdirSync(LMS_DIR).filter((f) => f.toLowerCase().endsWith(".html"));
  assert.ok(htmlFiles.length > 0, "Expected saved LMS HTML snapshot under .ignored_files/LMS");
  return fs.readFileSync(path.join(LMS_DIR, htmlFiles[0]), "utf8");
}

// ============================================================================
// 1. Real LMS Snapshot Parsing & Auth Helpers
// ============================================================================

test("LMS snapshot: extractMoodleSesskey & isMoodleLoginPage", () => {
  const html = loadLmsSnapshot();

  assert.equal(extractMoodleSesskey(html), "5MRn9DAtdr");
  assert.equal(isMoodleLoginPage(html, "https://lms.iuh.edu.vn/my/"), false);

  // Login page detection cases
  assert.equal(
    isMoodleLoginPage("<html><body>ok</body></html>", "https://lms.iuh.edu.vn/login/index.php"),
    true
  );
  assert.equal(
    isMoodleLoginPage('<form id="login"><input name="logintoken" value="abc"></form>', "https://lms.iuh.edu.vn/my/"),
    true
  );
  assert.equal(
    isMoodleLoginPage('<input id="username"><input id="password">', ""),
    true
  );
});

test("isMoodleAjaxAuthError: detects HTTP-200 Moodle error envelopes", () => {
  assert.equal(
    isMoodleAjaxAuthError([
      {
        error: true,
        exception: {
          errorcode: "servicerequireslogin",
          message: "Service requires login",
        },
      },
    ]),
    true
  );

  assert.equal(
    isMoodleAjaxAuthError([
      {
        error: true,
        exception: {
          errorcode: "invalidsesskey",
          message: "Invalid sesskey",
        },
      },
    ]),
    true
  );

  assert.equal(
    isMoodleAjaxAuthError({ errorcode: "servicerequireslogin" }),
    true
  );

  assert.equal(
    isMoodleAjaxAuthError([{ error: false, data: { courses: [], events: [] } }]),
    false
  );
});

test("LMS snapshot: parseMoodleDashboardHtml extracts courses & calendar events", () => {
  const html = loadLmsSnapshot();
  const parsed = parseMoodleDashboardHtml(html);

  assert.equal(parsed.sesskey, "5MRn9DAtdr");
  assert.ok(parsed.courses.length >= 1, "Expected courses from #calendar-course-filter-1 / .dashboard-card");
  assert.ok(parsed.upcomingEvents.length >= 1, "Expected upcoming events from calendar blocks");

  const hasCurrentCourse = parsed.courses.some(
    (c) =>
      c.semesterTag &&
      c.semesterTag.displayLabel === "2026 - 2027 · Kỳ 1"
  );
  assert.equal(hasCurrentCourse, true, "Expected at least one course tagged 2026 - 2027 · Kỳ 1");

  for (const ev of parsed.upcomingEvents) {
    assert.ok(ev.name && ev.name.length > 0);
    assert.ok(ev.dueAtSec > 0);
  }
});

// ============================================================================
// 2. normalizeMoodleCourses & normalizeMoodleDeadlines
// ============================================================================

test("normalizeMoodleCourses: Year-First formatting and current-semester flagging", () => {
  const html = loadLmsSnapshot();
  const parsed = parseMoodleDashboardHtml(html);

  const mockAjaxCourses = [
    {
      id: 9001,
      fullname: "Tương tác người máy(420300107605)",
      shortname: "420300107605_HK1_2026_-_2027",
      coursecategory: "CNTT_HK1_26_27",
      viewurl: "https://lms.iuh.edu.vn/course/view.php?id=9001",
      progress: 50,
    },
    {
      id: 8001,
      fullname: "Cơ sở dữ liệu(420300012301)",
      shortname: "420300012301_HK2_2025_-_2026",
      coursecategory: "CNTT_HK2_25_26",
      viewurl: "https://lms.iuh.edu.vn/course/view.php?id=8001",
      progress: 100,
    },
  ];

  const normalized = normalizeMoodleCourses(mockAjaxCourses, parsed.courses);
  const currentCourse = normalized.find((c) => c.id === "9001");
  const olderCourse = normalized.find((c) => c.id === "8001");

  assert.ok(currentCourse);
  assert.equal(currentCourse.semesterLabel, "2026 - 2027 · Kỳ 1");
  assert.equal(currentCourse.isCurrentSemester, true);
  assert.equal(currentCourse.maLHP, "420300107605");

  assert.ok(olderCourse);
  assert.equal(olderCourse.semesterLabel, "2025 - 2026 · Kỳ 2");
  assert.equal(olderCourse.isCurrentSemester, false);

  // Ensure no user-visible semesterLabel starts with "HK"
  for (const c of normalized) {
    assert.ok(!/^HK\d/i.test(c.semesterLabel), `Semester label should be Year-First, got "${c.semesterLabel}"`);
  }
});

test("normalizeMoodleDeadlines: classifies overdue, urgent24h, soon72h, upcoming and sorts", () => {
  const nowSec = 1_760_000_000;
  const ajaxEvents = [
    {
      id: 104,
      name: "Future Report",
      timesort: nowSec + 5 * 86400,
      modulename: "assign",
      eventtype: "due",
      overdue: false,
      action: { name: "Add submission", url: "https://lms.iuh.edu.vn/mod/assign/view.php?id=4", actionable: true },
      course: { id: 9001, fullname: "Tương tác người máy" },
    },
    {
      id: 102,
      name: "Quiz Urgent",
      timesort: nowSec + 12 * 3600,
      modulename: "quiz",
      eventtype: "close",
      overdue: false,
      action: { name: "Attempt quiz", url: "https://lms.iuh.edu.vn/mod/quiz/view.php?id=2", actionable: true },
      course: { id: 9001, fullname: "Tương tác người máy" },
    },
    {
      id: 101,
      name: "Late Lab",
      timesort: nowSec - 3600,
      modulename: "assign",
      eventtype: "due",
      overdue: true,
      action: { name: "Submit", url: "https://lms.iuh.edu.vn/mod/assign/view.php?id=1", actionable: true },
      course: { id: 9001, fullname: "Tương tác người máy" },
    },
    {
      id: 103,
      name: "Soon Essay",
      timesort: nowSec + 48 * 3600,
      modulename: "assign",
      eventtype: "due",
      overdue: false,
      action: { name: "Submit", url: "https://lms.iuh.edu.vn/mod/assign/view.php?id=3", actionable: false },
      course: { id: 9001, fullname: "Tương tác người máy" },
    },
  ];

  const fallbackEvents = [
    {
      id: "102",
      name: "Quiz Urgent (fallback)",
      dueAtSec: nowSec + 12 * 3600,
      modulename: "quiz",
    },
  ];

  const deadlines = normalizeMoodleDeadlines(ajaxEvents, fallbackEvents, nowSec);
  assert.equal(deadlines.length, 4);
  assert.deepEqual(
    deadlines.map((d) => [d.id, d.urgency]),
    [
      ["101", "overdue"],
      ["102", "urgent24h"],
      ["103", "soon72h"],
      ["104", "upcoming"],
    ]
  );
  // AJAX overrides fallback with same id "102"
  assert.equal(deadlines[1].name, "Quiz Urgent");
  assert.equal(deadlines[2].actionable, false);
});

// ============================================================================
// 3. Auto-Login Predicates + src/content/lms_autologin.js DOM/Chrome Simulation
// ============================================================================

test("resolveLmsCredentials & shouldAutoLoginLms: strict gating rules", () => {
  // Default OFF even with valid credentials
  assert.equal(
    shouldAutoLoginLms(
      { iuhUser: "24635991", iuhPass: "secret" },
      { isLoginPage: true, retryCount: 0 }
    ),
    false
  );
  assert.equal(
    shouldAutoLoginLms(
      { lmsAutoLoginEnabled: false, iuhUser: "24635991", iuhPass: "secret" },
      { isLoginPage: true, retryCount: 0 }
    ),
    false
  );

  // lmsUseSvCreds precedence (default true -> prefers iuhUser/iuhPass; false -> uses lmsUser/lmsPass)
  const svCreds = resolveLmsCredentials({
    iuhUser: "sv_user",
    iuhPass: "sv_pass",
    lmsUser: "lms_user",
    lmsPass: "lms_pass",
  });
  assert.deepEqual(svCreds, { useSvCreds: true, username: "sv_user", password: "sv_pass" });

  const customCreds = resolveLmsCredentials({
    lmsUseSvCreds: false,
    iuhUser: "sv_user",
    iuhPass: "sv_pass",
    lmsUser: "lms_user",
    lmsPass: "lms_pass",
  });
  assert.deepEqual(customCreds, { useSvCreds: false, username: "lms_user", password: "lms_pass" });

  // Enabled + valid credentials + retryCount < 2 -> true
  assert.equal(
    shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "secret" },
      { isLoginPage: true, retryCount: 0 }
    ),
    true
  );
  assert.equal(
    shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "secret" },
      { isLoginPage: true, retryCount: 1 }
    ),
    true
  );

  // Retry limit reached (>= 2) -> false
  assert.equal(
    shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "secret" },
      { isLoginPage: true, retryCount: 2 }
    ),
    false
  );

  // Missing password or not on login page -> false
  assert.equal(
    shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "" },
      { isLoginPage: true, retryCount: 0 }
    ),
    false
  );
  assert.equal(
    shouldAutoLoginLms(
      { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "secret" },
      { isLoginPage: false, retryCount: 0 }
    ),
    false
  );
});

function runAutoLoginScript({ settings, hostname = "lms.iuh.edu.vn", pathname = "/login/index.php", initialRetries = null, hasForm = true }) {
  const src = fs.readFileSync(AUTOLOGIN_PATH, "utf8");

  const sessionStore = new Map();
  if (initialRetries !== null && initialRetries !== undefined) {
    sessionStore.set("iuh_lms_login_retries", String(initialRetries));
  }

  let submitClicked = false;
  let formSubmitted = false;
  const userEvents = [];
  const passEvents = [];

  const userField = hasForm
    ? {
        value: "",
        dispatchEvent(ev) {
          userEvents.push(ev.type);
        },
      }
    : null;
  const passField = hasForm
    ? {
        value: "",
        dispatchEvent(ev) {
          passEvents.push(ev.type);
        },
      }
    : null;
  const loginForm = hasForm
    ? {
        requestSubmit() {
          formSubmitted = true;
        },
        submit() {
          formSubmitted = true;
        },
      }
    : null;
  const loginBtn = hasForm
    ? {
        click() {
          submitClicked = true;
        },
      }
    : null;
  const hiddenToken = { name: "logintoken", value: "keep-token-123" };

  const sandbox = {
    Event: class MockEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    window: {
      location: { hostname, pathname },
    },
    document: {
      readyState: "complete",
      addEventListener() {},
      querySelector(sel) {
        if (sel === "form#login") return loginForm;
        if (sel === "input#username") return userField;
        if (sel === "input#password") return passField;
        if (sel === "#loginbtn") return loginBtn;
        return null;
      },
    },
    sessionStorage: {
      getItem(k) {
        return sessionStore.has(k) ? sessionStore.get(k) : null;
      },
      setItem(k, v) {
        sessionStore.set(k, String(v));
      },
      removeItem(k) {
        sessionStore.delete(k);
      },
    },
    chrome: {
      storage: {
        sync: {
          get(_keys, cb) {
            cb(settings);
          },
        },
      },
    },
  };

  vm.runInNewContext(src, sandbox, { filename: "lms_autologin.js" });

  return {
    userValue: userField ? userField.value : null,
    passValue: passField ? passField.value : null,
    userEvents,
    passEvents,
    submitClicked,
    formSubmitted,
    hiddenTokenValue: hiddenToken.value,
    retriesAfter: sessionStore.get("iuh_lms_login_retries") ?? null,
  };
}

test("lms_autologin.js: stays passive when disabled, submits when enabled, enforces retry cap & clears on auth page", () => {
  // 1. Disabled by default -> passive
  const disabledRes = runAutoLoginScript({
    settings: { lmsAutoLoginEnabled: false, iuhUser: "24635991", iuhPass: "pw123" },
  });
  assert.equal(disabledRes.userValue, "");
  assert.equal(disabledRes.passValue, "");
  assert.equal(disabledRes.submitClicked, false);
  assert.equal(disabledRes.formSubmitted, false);

  // 2. Enabled -> fills & submits, increments retry counter, preserves hidden logintoken
  const enabledRes = runAutoLoginScript({
    settings: {
      lmsAutoLoginEnabled: true,
      lmsUseSvCreds: false,
      lmsUser: "lms_custom",
      lmsPass: "lms_pw",
      iuhUser: "sv_user",
      iuhPass: "sv_pw",
    },
    initialRetries: "0",
  });
  assert.equal(enabledRes.userValue, "lms_custom");
  assert.equal(enabledRes.passValue, "lms_pw");
  assert.deepEqual(enabledRes.userEvents, ["input", "change"]);
  assert.deepEqual(enabledRes.passEvents, ["input", "change"]);
  assert.equal(enabledRes.submitClicked, true);
  assert.equal(enabledRes.retriesAfter, "1");
  assert.equal(enabledRes.hiddenTokenValue, "keep-token-123");

  // 3. Retry cap reached (retries === 2) -> stops submitting
  const cappedRes = runAutoLoginScript({
    settings: { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "pw123" },
    initialRetries: "2",
  });
  assert.equal(cappedRes.userValue, "");
  assert.equal(cappedRes.submitClicked, false);
  assert.equal(cappedRes.retriesAfter, "2");

  // 4. Authenticated /my/ page clears retry counter
  const authPageRes = runAutoLoginScript({
    settings: { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "pw123" },
    pathname: "/my/",
    initialRetries: "1",
    hasForm: false,
  });
  assert.equal(authPageRes.retriesAfter, null);

  // 5. External SSO host -> bails safely without touching anything
  const ssoRes = runAutoLoginScript({
    settings: { lmsAutoLoginEnabled: true, iuhUser: "24635991", iuhPass: "pw123" },
    hostname: "sso.example.com",
    initialRetries: "0",
  });
  assert.equal(ssoRes.submitClicked, false);
  assert.equal(ssoRes.retriesAfter, "0");
});
