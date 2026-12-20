"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT_DIR = path.join(__dirname, "..");
const SRC_DIR = path.join(ROOT_DIR, "src");

function walkFiles(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

// ============================================================================
// 1. manifest.json & src/background/rules.json Validation
// ============================================================================

test("manifest.json: valid MV3 permissions, host_permissions, content_scripts, and declared file paths", () => {
  const manifestPath = path.join(ROOT_DIR, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background?.service_worker, "src/background/background.js");
  assert.ok(fs.existsSync(path.join(ROOT_DIR, manifest.background.service_worker)));

  for (const perm of [
    "storage",
    "alarms",
    "tabs",
    "declarativeNetRequest",
    "offscreen",
    "notifications",
  ]) {
    assert.ok(manifest.permissions.includes(perm), `Missing MV3 permission: ${perm}`);
  }

  for (const host of [
    "*://sv.iuh.edu.vn/*",
    "*://dkhp.iuh.edu.vn/*",
    "https://lms.iuh.edu.vn/*",
    "https://doantn.iuh.edu.vn/*",
  ]) {
    assert.ok(manifest.host_permissions.includes(host), `Missing host_permission: ${host}`);
  }

  const lmsScript = manifest.content_scripts.find(
    (cs) => Array.isArray(cs.matches) && cs.matches.includes("https://lms.iuh.edu.vn/*")
  );
  assert.ok(lmsScript, "Missing LMS content_scripts entry");
  assert.ok(lmsScript.js.includes("src/content/lms_autologin.js"));

  // Every JS path declared in manifest.json content_scripts must exist
  for (const cs of manifest.content_scripts) {
    for (const relJs of cs.js || []) {
      assert.ok(fs.existsSync(path.join(ROOT_DIR, relJs)), `Missing manifest content script: ${relJs}`);
    }
  }
});

test("src/background/rules.json: valid JSON with DNR rules 1-4 (including LMS & DRL)", () => {
  const rulesPath = path.join(SRC_DIR, "background", "rules.json");
  const rules = JSON.parse(fs.readFileSync(rulesPath, "utf8"));

  assert.ok(Array.isArray(rules));
  const ids = rules.map((r) => r.id);
  for (const id of [1, 2, 3, 4]) {
    assert.ok(ids.includes(id), `Missing DNR rule id ${id}`);
  }

  const lmsRule = rules.find((r) => r.id === 3);
  assert.equal(lmsRule.condition.urlFilter, "||lms.iuh.edu.vn/");
  assert.equal(lmsRule.action.type, "modifyHeaders");

  const drlRule = rules.find((r) => r.id === 4);
  assert.equal(drlRule.condition.urlFilter, "||doantn.iuh.edu.vn/");
  assert.equal(drlRule.action.type, "modifyHeaders");
});

// ============================================================================
// 2. MV3 CSP & XSS Static Audit across HTML & JS
// ============================================================================

test("MV3 CSP compliance: zero inline <script>, zero inline on*= handlers, zero javascript:, zero eval/new Function", () => {
  const htmlFiles = walkFiles(SRC_DIR, [".html"]);
  const jsFiles = walkFiles(SRC_DIR, [".js"]);

  assert.ok(htmlFiles.length >= 3);
  assert.ok(jsFiles.length >= 10);

  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT_DIR, file);

    // Inline <script> without src attribute
    const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
    for (const tag of scriptTags) {
      assert.match(tag, /\bsrc\s*=/i, `Inline <script> without src in ${rel}: ${tag}`);
    }

    // Inline on*= event handler attributes
    assert.equal(
      /<[^>]*\bon[a-z]+\s*=/i.test(html),
      false,
      `Inline on*= attribute found in ${rel}`
    );

    // javascript: URLs
    assert.equal(
      /\b(?:href|src|action)\s*=\s*["']\s*javascript:/i.test(html),
      false,
      `javascript: URL found in ${rel}`
    );
  }

  for (const file of jsFiles) {
    const code = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT_DIR, file);

    assert.equal(/\beval\s*\(/.test(code), false, `eval() found in ${rel}`);
    assert.equal(/\bnew\s+Function\s*\(/.test(code), false, `new Function() found in ${rel}`);
    assert.equal(/\bjavascript:\s*void|\bhref=["']javascript:/i.test(code), false, `javascript: URL found in ${rel}`);
    assert.equal(
      /<[a-z][^>]*\bon(?:click|change|submit|input|load|error)\s*=/i.test(code),
      false,
      `Inline HTML on*= handler found in ${rel}`
    );
  }
});

// ============================================================================
// 3. Portal & Options Wiring Verification
// ============================================================================

test("portal.html & options.html: script load order, nav/tabs, and R3/R5 Settings IDs", () => {
  const portalHtml = fs.readFileSync(path.join(SRC_DIR, "dashboard", "portal.html"), "utf8");
  const optionsHtml = fs.readFileSync(path.join(SRC_DIR, "options", "options.html"), "utf8");

  // Script load order: campus-timetable.js and timetable-png.js MUST precede dkhp-api.js
  const idxCampus = portalHtml.indexOf('src="../shared/campus-timetable.js"');
  const idxPng = portalHtml.indexOf('src="timetable-png.js"');
  const idxDkhp = portalHtml.indexOf('src="dkhp-api.js"');
  assert.ok(idxCampus > 0 && idxPng > 0 && idxDkhp > 0);
  assert.ok(idxCampus < idxDkhp, "campus-timetable.js must load before dkhp-api.js");
  assert.ok(idxPng < idxDkhp, "timetable-png.js must load before dkhp-api.js");

  for (const scriptSrc of [
    'src="../shared/lms-parser.js"',
    'src="../shared/drl-parser.js"',
    'src="../shared/notify-diff.js"',
    'src="lms-client.js"',
    'src="drl-client.js"',
  ]) {
    assert.ok(portalHtml.includes(scriptSrc), `portal.html missing ${scriptSrc}`);
  }

  for (const portalId of [
    "nav-lms",
    "nav-drl",
    "tab-content-lms",
    "tab-content-drl",
    "setting-lms-autologin",
    "setting-lms-use-sv-creds",
    "setting-lms-user",
    "setting-lms-pass",
    "setting-notify-enabled",
    "setting-notify-interval",
    "setting-notify-grades",
    "setting-notify-exams",
    "setting-notify-schedule",
    "setting-notify-lms",
    "btn-test-smart-notify",
  ]) {
    assert.ok(
      new RegExp(`\\bid=["']${portalId}["']`).test(portalHtml),
      `portal.html missing #${portalId}`
    );
  }

  for (const optionId of [
    "lmsAutoLoginEnabled",
    "lmsUseSvCreds",
    "lmsUser",
    "lmsPass",
    "notifyEnabled",
    "notifyInterval",
    "notifyNewGrades",
    "notifyNewExams",
    "notifyScheduleChanges",
    "notifyLmsDeadlines",
  ]) {
    assert.ok(
      new RegExp(`\\bid=["']${optionId}["']`).test(optionsHtml),
      `options.html missing #${optionId}`
    );
  }
});

// ============================================================================
// 4. Repository Boundaries & Git Hygiene
// ============================================================================

test("Repository boundaries: AGENTS.md & HANDOFF.md uncommitted, zero AI Trainning references", () => {
  const tracked = execFileSync("git", ["ls-files", "AGENTS.md", "HANDOFF.md"], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  }).trim();
  assert.equal(tracked, "", "AGENTS.md and HANDOFF.md must remain untracked/uncommitted");

  const staged = execFileSync("git", ["diff", "--cached", "--name-only"], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  }).trim();
  assert.equal(staged.includes("AGENTS.md"), false);
  assert.equal(staged.includes("HANDOFF.md"), false);

  const filesToScan = [
    path.join(ROOT_DIR, "manifest.json"),
    ...walkFiles(SRC_DIR, [".js", ".html"]),
  ];
  for (const file of filesToScan) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT_DIR, file);
    assert.equal(
      /AI\s*Trainning|getImageCapcha/i.test(content),
      false,
      `Forbidden path reference found in ${rel}`
    );
  }
});
