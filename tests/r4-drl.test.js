"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  classifyDrlScore,
  formatDrlSemesterLabel,
  parseDrlPageHtml,
} = require(path.join(__dirname, "..", "src", "shared", "drl-parser.js"));

const DRL_SNAPSHOT_PATH = path.join(
  __dirname,
  "..",
  ".ignored_files",
  "Hệ thống điểm rèn luyện IUH",
  "Hệ thống điểm rèn luyện - IUH.html"
);

function loadDrlSnapshot() {
  assert.ok(fs.existsSync(DRL_SNAPSHOT_PATH), `Missing DRL snapshot at ${DRL_SNAPSHOT_PATH}`);
  return fs.readFileSync(DRL_SNAPSHOT_PATH, "utf8");
}

// ============================================================================
// 1. classifyDrlScore thresholds & boundary values
// ============================================================================

test("classifyDrlScore: threshold tiers and boundary values", () => {
  const cases = [
    [100, "Xuất sắc", "xuat-sac", null, 0],
    [90, "Xuất sắc", "xuat-sac", null, 0],
    [89, "Tốt", "tot", 90, 1],
    [80, "Tốt", "tot", 90, 10],
    [79, "Khá", "kha", 80, 1],
    [65, "Khá", "kha", 80, 15],
    [64, "Trung bình", "trung-binh", 65, 1],
    [50, "Trung bình", "trung-binh", 65, 15],
    [49, "Yếu", "yeu", 50, 1],
    [35, "Yếu", "yeu", 50, 15],
    [34, "Kém", "kem", 35, 1],
    [0, "Kém", "kem", 35, 35],
  ];

  for (const [score, label, tier, nextThreshold, pointsToNext] of cases) {
    const res = classifyDrlScore(score);
    assert.equal(res.label, label, `Score ${score} expected label ${label}, got ${res.label}`);
    assert.equal(res.tier, tier);
    assert.equal(res.nextThreshold, nextThreshold);
    assert.equal(res.pointsToNext, pointsToNext);
  }
});

test("formatDrlSemesterLabel: outputs Year-First YYYY - YYYY · Kỳ N", () => {
  assert.equal(formatDrlSemesterLabel("2", "2024-2025"), "2024 - 2025 · Kỳ 2");
  assert.equal(formatDrlSemesterLabel("1", "2026 - 2027"), "2026 - 2027 · Kỳ 1");
});

// ============================================================================
// 2. Real DRL HTML Snapshot Parsing
// ============================================================================

test("DRL snapshot: extracts profile, per-semester scores, participated & open activities, filterOptions", () => {
  const html = loadDrlSnapshot();
  const parsed = parseDrlPageHtml(html, "https://doantn.iuh.edu.vn/doanvien.html");

  assert.equal(parsed.status, "OK");

  // Profile
  assert.ok(parsed.profile);
  assert.equal(parsed.profile.mssv, "24635991");
  assert.equal(parsed.profile.avgScore, 88);
  assert.equal(parsed.profile.classification, "Tốt");

  // Per-semester scores (#tab4 finalized + #tab3 live term) in Year-First format
  assert.ok(parsed.semesterScores.length >= 5, "Expected #tab4 semesters plus #tab3 live term");
  const hasTab3Live = parsed.semesterScores.some((s) => s.source === "tab3_live");
  const tab4Count = parsed.semesterScores.filter((s) => s.source === "tab4").length;
  assert.equal(hasTab3Live, true);
  assert.equal(tab4Count, 4);

  for (const s of parsed.semesterScores) {
    assert.match(
      s.semesterLabel,
      /^\d{4}\s*-\s*\d{4}\s*·\s*Kỳ\s*\d+$/,
      `Expected Year-First semesterLabel, got "${s.semesterLabel}"`
    );
    assert.ok(s.classification && s.classification.label);
  }

  // Participated activities (#tab3) — 5.1.1 Đoàn phí -> 2 pts
  assert.ok(parsed.participatedActivities.length >= 1);
  const doanPhi = parsed.participatedActivities.find((a) => a.code === "5.1.1");
  assert.ok(doanPhi, "Expected 5.1.1 Đoàn phí activity in #tab3");
  assert.equal(doanPhi.points, 2);

  // Open registerable activities (#tab1 + #myModal_*)
  assert.ok(parsed.openActivities.length >= 1, "Expected open activities in #tab1");
  const withModalDetails = parsed.openActivities.some((a) => a.modalId && a.detailsText.length > 0);
  assert.equal(withModalDetails, true, "Expected modal details extracted from #myModal_*");
  for (const act of parsed.openActivities) {
    assert.match(act.semesterLabel, /^\d{4}\s*-\s*\d{4}\s*·\s*Kỳ\s*\d+$/);
  }

  // Filter options (#tab3 select[name="hocky"], select[name="namhoc"])
  assert.ok(parsed.filterOptions.hockyOptions.length >= 2);
  assert.ok(parsed.filterOptions.namhocOptions.length >= 1);
  assert.ok(parsed.filterOptions.selectedHocky.length > 0);
  assert.ok(parsed.filterOptions.selectedNamhoc.length > 0);
});

// ============================================================================
// 3. REQUIRE_LOGIN detection
// ============================================================================

test("DRL parser: returns REQUIRE_LOGIN on login URL or login HTML without .dv-profile", () => {
  const byUrl = parseDrlPageHtml(
    "<html><body><div class='dv-profile'></div></body></html>",
    "https://doantn.iuh.edu.vn/dang-nhap.html"
  );
  assert.equal(byUrl.status, "REQUIRE_LOGIN");

  const byMissingProfile = parseDrlPageHtml(
    '<html><body><form id="frmLogin"><input name="password" type="password"></form></body></html>',
    "https://doantn.iuh.edu.vn/doanvien.html"
  );
  assert.equal(byMissingProfile.status, "REQUIRE_LOGIN");
  assert.equal(byMissingProfile.profile, null);
  assert.deepEqual(byMissingProfile.semesterScores, []);
});
