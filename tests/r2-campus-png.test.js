"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const {
  IUH_CAMPUSES,
  classifyCampus,
  detectCampusTransfers,
  buildTimetableExportLayout,
} = require(path.join(__dirname, "..", "src", "shared", "campus-timetable.js"));

const {
  exportTimetablePng,
} = require(path.join(__dirname, "..", "src", "dashboard", "timetable-png.js"));

// ============================================================================
// 1. classifyCampus — all 4 IUH 2025 campuses + false-positive traps
// ============================================================================

test("classifyCampus: Campus 1 buildings (A,B,C,D,E,F,H,T,V,X) and keywords", () => {
  const campus1Cases = [
    ["A7", "Building A"],
    ["B1.02", "Building B"],
    ["C201", "Building C"],
    ["D3.04", "Building D"],
    ["E4.01", "Building E"],
    ["F102", "Building F"],
    ["H2.01", "Building H"],
    ["T1.05", "Building T"],
    ["V201", "Building V"],
    ["X10.01", "Building X"],
    ["CS1 - E4", "CS1 prefix"],
    ["Phòng máy X101", "Phòng máy prefix"],
    ["12 Nguyễn Văn Bảo", "Nguyễn Văn Bảo address"],
    ["Hội trường E4", "Hội trường E4"],
  ];

  for (const [room, label] of campus1Cases) {
    const res = classifyCampus(room);
    assert.equal(res.campus, 1, `Expected Campus 1 for ${label} (${room}), got ${res.campus}`);
    assert.equal(res.code, "CS1");
  }
});

test("classifyCampus: Campus 2 (QP rooms, GDQP courses, Phạm Văn Chiêu)", () => {
  assert.equal(classifyCampus("QP01").campus, 2);
  assert.equal(classifyCampus("Bãi tập QP2").campus, 2);
  assert.equal(classifyCampus("Phòng học A", { tenMon: "Giáo dục quốc phòng" }).campus, 2);
  assert.equal(classifyCampus("Sân tập", { tenMon: "GDQP - AN" }).campus, 2);
  assert.equal(classifyCampus("20 Đường số 53, Phạm Văn Chiêu").campus, 2);
  assert.equal(classifyCampus("CS2 - P.03").campus, 2);
});

test("classifyCampus: Campus 3 (M, N buildings and Nguyễn Văn Dung)", () => {
  const campus3Cases = ["N2.03", "M1.01", "CS3 - M1", "M", "N101", "10 Nguyễn Văn Dung"];
  for (const room of campus3Cases) {
    const res = classifyCampus(room);
    assert.equal(res.campus, 3, `Expected Campus 3 for "${room}", got ${res.campus}`);
    assert.equal(res.code, "CS3");
  }
});

test("classifyCampus: Campus 4 (GDTC, Nhà thiếu nhi Gò Vấp, 27 Đường số 9, Sân tập)", () => {
  assert.equal(classifyCampus("Nhà thiếu nhi Gò Vấp").campus, 4);
  assert.equal(classifyCampus("27 Đường số 9").campus, 4);
  assert.equal(classifyCampus("Sân tập").campus, 4);
  assert.equal(classifyCampus("Sân bóng", { tenMon: "Giáo dục thể chất 1" }).campus, 4);
  assert.equal(classifyCampus("P.01", { tenMon: "GDTC - Bơi lội" }).campus, 4);
  assert.equal(classifyCampus("CS4 - Sân 2").campus, 4);
});

test("classifyCampus: Non-physical and false-positive traps return campus 0", () => {
  const traps = [
    "",
    "   ",
    "Online",
    "Zoom",
    "MS Teams",
    "Google Meet",
    "Chưa rõ",
    "Phòng",
    "Học",
    "Văn",
    "Phòng máy",
    "Gò Vấp",
    "Quận Gò Vấp",
    "Tự học",
    "E-learning",
  ];

  for (const trap of traps) {
    const res = classifyCampus(trap);
    assert.equal(res.campus, 0, `Expected campus 0 for trap "${trap}", got ${res.campus} (${res.code})`);
  }

  assert.equal(IUH_CAMPUSES[1].code, "CS1");
  assert.equal(IUH_CAMPUSES[4].code, "CS4");
});

// ============================================================================
// 2. detectCampusTransfers — all 6 cross-campus pairs, backward scan, gaps, exclusions
// ============================================================================

test("detectCampusTransfers: triggers for all 6 cross-campus pairs (1↔2, 1↔3, 1↔4, 2↔3, 2↔4, 3↔4)", () => {
  const campusRoom = {
    1: "X10.01",
    2: "QP01",
    3: "N2.03",
    4: "Nhà thiếu nhi Gò Vấp",
  };

  const pairs = [
    [1, 2],
    [1, 3],
    [1, 4],
    [2, 3],
    [2, 4],
    [3, 4],
  ];

  for (const [cA, cB] of pairs) {
    // Forward direction cA -> cB
    const resFwd = detectCampusTransfers([
      { col: 2, start: 1, end: 3, tenMon: "Môn A", phong: campusRoom[cA] },
      { col: 2, start: 4, end: 6, tenMon: "Môn B", phong: campusRoom[cB] },
    ]);
    assert.equal(resFwd.hasWarning, true, `Expected warning for pair ${cA} -> ${cB}`);
    assert.equal(resFwd.transfers.length, 1);
    assert.equal(resFwd.transfers[0].fromCampus.campus, cA);
    assert.equal(resFwd.transfers[0].toCampus.campus, cB);

    // Reverse direction cB -> cA
    const resRev = detectCampusTransfers([
      { col: 3, start: 1, end: 3, tenMon: "Môn B", phong: campusRoom[cB] },
      { col: 3, start: 4, end: 6, tenMon: "Môn A", phong: campusRoom[cA] },
    ]);
    assert.equal(resRev.hasWarning, true, `Expected warning for pair ${cB} -> ${cA}`);
    assert.equal(resRev.transfers[0].fromCampus.campus, cB);
    assert.equal(resRev.transfers[0].toCampus.campus, cA);
  }
});

test("detectCampusTransfers: backward scan skips intervening disjoint-week block", () => {
  // Block A: CS1 weeks 1-5 (T1-3)
  // Block B: CS3 weeks 6-10 (T4-6)  <- disjoint from both A and C!
  // Block C: CS3 weeks 1-5 (T7-9)   <- overlaps A (1-5), MUST detect A -> C
  const wks1to5Start = Date.UTC(2026, 0, 5);
  const wks1to5End = Date.UTC(2026, 1, 8);
  const wks6to10Start = Date.UTC(2026, 1, 9);
  const wks6to10End = Date.UTC(2026, 2, 15);

  const report = detectCampusTransfers([
    {
      col: 4,
      start: 1,
      end: 3,
      tenMon: "Môn A",
      phong: "E4.01",
      startDate: wks1to5Start,
      endDate: wks1to5End,
    },
    {
      col: 4,
      start: 4,
      end: 6,
      tenMon: "Môn B",
      phong: "N2.03",
      startDate: wks6to10Start,
      endDate: wks6to10End,
    },
    {
      col: 4,
      start: 7,
      end: 9,
      tenMon: "Môn C",
      phong: "M1.01",
      startDate: wks1to5Start,
      endDate: wks1to5End,
    },
  ]);

  assert.equal(report.hasWarning, true);
  assert.equal(report.transfers.length, 1);
  assert.equal(report.transfers[0].fromBlock.tenMon, "Môn A");
  assert.equal(report.transfers[0].toBlock.tenMon, "Môn C");
  assert.equal(report.transfers[0].fromCampus.campus, 1);
  assert.equal(report.transfers[0].toCampus.campus, 3);
  assert.equal(report.transfers[0].periodGap, 3);
});

test("detectCampusTransfers: gap labels for overlap (periodGap < 0), 0-gap, 1-gap, >1-gap", () => {
  const overlap = detectCampusTransfers([
    { col: 2, start: 1, end: 4, tenMon: "Môn 1", phong: "X10.01" },
    { col: 2, start: 3, end: 5, tenMon: "Môn 2", phong: "N2.03" },
  ]);
  assert.equal(overlap.transfers[0].periodGap, -2);
  assert.equal(overlap.transfers[0].isOverlap, true);
  assert.equal(overlap.transfers[0].gapLabel, "Trùng tiết khác cơ sở");

  const gap0 = detectCampusTransfers([
    { col: 2, start: 1, end: 3, tenMon: "Môn 1", phong: "X10.01" },
    { col: 2, start: 4, end: 6, tenMon: "Môn 2", phong: "N2.03" },
  ]);
  assert.equal(gap0.transfers[0].periodGap, 0);
  assert.equal(gap0.transfers[0].isTight, true);
  assert.match(gap0.transfers[0].gapLabel, /^Chuyển gấp/);

  const gap1 = detectCampusTransfers([
    { col: 2, start: 1, end: 3, tenMon: "Môn 1", phong: "X10.01" },
    { col: 2, start: 5, end: 7, tenMon: "Môn 2", phong: "N2.03" },
  ]);
  assert.equal(gap1.transfers[0].periodGap, 1);
  assert.equal(gap1.transfers[0].isTight, true);
  assert.match(gap1.transfers[0].gapLabel, /^Chuyển gấp/);

  const gap3 = detectCampusTransfers([
    { col: 2, start: 1, end: 3, tenMon: "Môn 1", phong: "X10.01" },
    { col: 2, start: 7, end: 9, tenMon: "Môn 2", phong: "N2.03" },
  ]);
  assert.equal(gap3.transfers[0].periodGap, 3);
  assert.equal(gap3.transfers[0].isTight, false);
  assert.equal(gap3.transfers[0].gapLabel, "Cách 3 tiết");
});

test("detectCampusTransfers: does NOT trigger for same-campus, online, disjoint weeks, or superseded swap blocks", () => {
  const sameCampus = detectCampusTransfers([
    { col: 2, start: 1, end: 3, tenMon: "A", phong: "X10.01" },
    { col: 2, start: 4, end: 6, tenMon: "B", phong: "H2.01" },
    { col: 3, start: 1, end: 3, tenMon: "C", phong: "M1.01" },
    { col: 3, start: 4, end: 6, tenMon: "D", phong: "N2.03" },
    { col: 4, start: 1, end: 3, tenMon: "E", phong: "QP01" },
    { col: 4, start: 4, end: 6, tenMon: "F", phong: "Phạm Văn Chiêu" },
    { col: 5, start: 1, end: 3, tenMon: "G", phong: "Nhà thiếu nhi Gò Vấp" },
    { col: 5, start: 4, end: 6, tenMon: "H", phong: "27 Đường số 9" },
  ]);
  assert.equal(sameCampus.hasWarning, false);
  assert.equal(sameCampus.transfers.length, 0);

  const onlineMix = detectCampusTransfers([
    { col: 2, start: 1, end: 3, tenMon: "Online class", phong: "Zoom" },
    { col: 2, start: 4, end: 6, tenMon: "Offline class", phong: "N2.03" },
    { col: 2, start: 7, end: 9, tenMon: "Unknown", phong: "Chưa rõ" },
  ]);
  assert.equal(onlineMix.hasWarning, false);

  const disjointWeeks = detectCampusTransfers([
    {
      col: 2,
      start: 1,
      end: 3,
      tenMon: "A",
      phong: "X10.01",
      startDate: Date.UTC(2026, 0, 5),
      endDate: Date.UTC(2026, 0, 30),
    },
    {
      col: 2,
      start: 4,
      end: 6,
      tenMon: "B",
      phong: "N2.03",
      startDate: Date.UTC(2026, 2, 1),
      endDate: Date.UTC(2026, 3, 1),
    },
  ]);
  assert.equal(disjointWeeks.hasWarning, false);

  const superseded = detectCampusTransfers([
    {
      col: 2,
      start: 1,
      end: 3,
      tenMon: "Old Class",
      phong: "X10.01",
      isSupersededBySwap: true,
    },
    {
      col: 2,
      start: 4,
      end: 6,
      tenMon: "Kept Class",
      phong: "N2.03",
    },
  ]);
  assert.equal(superseded.hasWarning, false);
});

// ============================================================================
// 3. buildTimetableExportLayout & exportTimetablePng
// ============================================================================

test("buildTimetableExportLayout: enforces Year-First subtitle, geometry, and transfer badges", () => {
  const schedules = [
    {
      col: 2,
      start: 1,
      end: 3,
      tenMon: "Lập trình Web",
      phong: "X10.01",
      maLHP: "420300107601",
      statusType: "registered",
      isLT: true,
    },
    {
      col: 2,
      start: 4,
      end: 6,
      tenMon: "Mạng máy tính",
      phong: "N2.03",
      maLHP: "420300207702",
      statusType: "planned",
      isLT: false,
    },
  ];

  const layout = buildTimetableExportLayout(schedules, {
    subtitle: "HK1 (2026 - 2027)",
    theme: "light",
  });

  assert.equal(layout.width, 1440);
  assert.equal(layout.height, 960);
  assert.equal(layout.subtitle, "2026 - 2027 · Kỳ 1");
  assert.equal(layout.palette.theme, "light");
  assert.equal(layout.days.length, 7);
  assert.equal(layout.periods.length, 15);
  assert.equal(layout.blocks.length, 2);
  assert.equal(layout.transferReport.hasWarning, true);
  assert.equal(layout.blocks[0].isTransferInvolved, true);
  assert.equal(layout.blocks[1].isTransferInvolved, true);
  assert.equal(layout.blocks[0].transferBadgeText, "🏃 Chạy cơ sở");
  assert.equal(layout.footer.hasWarning, true);
});

test("exportTimetablePng: renders Canvas 2D and produces valid PNG blob & filename", async () => {
  const drawCalls = [];
  const fakeCtx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "middle",
    save() {
      drawCalls.push({ op: "save" });
    },
    restore() {
      drawCalls.push({ op: "restore" });
    },
    scale(x, y) {
      drawCalls.push({ op: "scale", x, y });
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    roundRect() {},
    rect() {},
    clip() {},
    setLineDash() {},
    fill() {
      drawCalls.push({ op: "fill" });
    },
    stroke() {
      drawCalls.push({ op: "stroke" });
    },
    fillRect(x, y, w, h) {
      drawCalls.push({ op: "fillRect", x, y, w, h });
    },
    strokeRect(x, y, w, h) {
      drawCalls.push({ op: "strokeRect", x, y, w, h });
    },
    fillText(text, x, y) {
      drawCalls.push({ op: "fillText", text, x, y });
    },
    measureText(text) {
      return { width: String(text || "").length * 6.5 };
    },
  };

  // Minimal valid 1x1 PNG bytes so Blob verification checks real PNG magic header
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]);

  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext(kind) {
      return kind === "2d" ? fakeCtx : null;
    },
    toBlob(cb, mimeType) {
      assert.equal(mimeType, "image/png");
      cb(new Blob([pngBytes], { type: "image/png" }));
    },
  };

  const downloads = [];
  const origDocument = globalThis.document;
  const origUrlCreate = URL.createObjectURL;
  const origUrlRevoke = URL.revokeObjectURL;

  try {
    URL.createObjectURL = () => "blob:mock-png-url";
    URL.revokeObjectURL = () => {};
    globalThis.document = {
      body: {
        appendChild() {},
        removeChild() {},
      },
      createElement(tag) {
        if (tag === "a") {
          const anchor = {
            href: "",
            download: "",
            style: {},
            parentNode: null,
            click() {
              downloads.push({ href: anchor.href, download: anchor.download });
            },
          };
          return anchor;
        }
        return {};
      },
    };

    const result = await exportTimetablePng(
      [
        {
          col: 2,
          start: 1,
          end: 3,
          tenMon: "Cấu trúc dữ liệu",
          phong: "X10.01",
          maLHP: "420300107601",
          statusType: "registered",
          isLT: true,
        },
        {
          col: 2,
          start: 4,
          end: 6,
          tenMon: "Tiếng Anh 2",
          phong: "N2.03",
          maLHP: "420300207702",
          statusType: "registered",
          isLT: true,
        },
      ],
      {
        canvas: fakeCanvas,
        subtitle: "HK1 (2026 - 2027)",
        dotId: "2026_1",
        dateStr: "2026-12-20",
        theme: "dark",
      }
    );

    assert.equal(fakeCanvas.width, 2880);
    assert.equal(fakeCanvas.height, 1920);
    assert.equal(result.width, 1440);
    assert.equal(result.height, 960);
    assert.equal(result.filename, "TKB_IUH_2026_1_2026-12-20.png");
    assert.equal(result.layout.subtitle, "2026 - 2027 · Kỳ 1");

    assert.ok(result.blob instanceof Blob);
    assert.equal(result.blob.type, "image/png");
    assert.ok(result.blob.size > 0);

    const buf = new Uint8Array(await result.blob.arrayBuffer());
    assert.deepEqual(Array.from(buf.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const renderedTexts = drawCalls.filter((c) => c.op === "fillText").map((c) => c.text);
    assert.ok(renderedTexts.includes("2026 - 2027 · Kỳ 1"));
    assert.ok(renderedTexts.includes("Cấu trúc dữ liệu"));
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].download, "TKB_IUH_2026_1_2026-12-20.png");
  } finally {
    globalThis.document = origDocument;
    URL.createObjectURL = origUrlCreate;
    URL.revokeObjectURL = origUrlRevoke;
  }
});
