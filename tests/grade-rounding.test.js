"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT_DIR = path.join(__dirname, "..");

function loadGradeMathContext() {
  const noop = () => {};
  const sandbox = {
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Date,
    JSON,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: () => 0,
    clearTimeout: noop,
    window: {},
    document: {
      addEventListener: noop,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: { setAttribute: noop, getAttribute: () => "" },
    },
    localStorage: {
      getItem: () => null,
      setItem: noop,
      removeItem: noop,
    },
    chrome: {
      storage: {
        local: { get: noop, set: noop },
        onChanged: { addListener: noop },
      },
      runtime: {
        onMessage: { addListener: noop },
        sendMessage: noop,
      },
      tabs: { getCurrent: noop, getZoom: noop, setZoom: noop },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const scraperSrc = fs.readFileSync(
    path.join(ROOT_DIR, "src/dashboard/grade-scraper.js"),
    "utf8",
  );
  const portalSrc = fs.readFileSync(
    path.join(ROOT_DIR, "src/dashboard/portal.js"),
    "utf8",
  );
  vm.runInContext(scraperSrc, sandbox, { filename: "grade-scraper.js" });
  vm.runInContext(portalSrc, sandbox, { filename: "portal.js" });
  return sandbox;
}

const ctx = loadGradeMathContext();

test("lamTronDiemIUH handles floating-point boundaries at 0.25 and 0.75", () => {
  const avg = (1.1 + 5.6 + 7.6 + 0.7) / 4; // 3.7499999999999996 in IEEE-754
  assert.strictEqual(ctx.lamTronDiemIUH(avg), 4.0);
  assert.strictEqual(ctx.lamTronDiemIUH(3.75), 4.0);
  assert.strictEqual(ctx.lamTronDiemIUH(3.74), 3.5);
  assert.strictEqual(ctx.lamTronDiemIUH(3.25), 3.5);
  assert.strictEqual(ctx.lamTronDiemIUH(3.2499999999999996), 3.5);
  assert.strictEqual(ctx.lamTronDiemIUH(3.24), 3.0);
  assert.strictEqual(ctx.lamTronDiemIUH(3.9999999999999996), 4.0);
  assert.strictEqual(ctx.lamTronDiemIUH(null), null);
});

test("roundHalfUp1 and tinhDiemTongKet round .x5 half-up instead of toFixed(1)", () => {
  assert.strictEqual(ctx.roundHalfUp1(8.85), 8.9);
  assert.strictEqual(ctx.roundHalfUp1(4.95), 5.0);
  assert.strictEqual(ctx.roundHalfUp1(3.95), 4.0);
  assert.strictEqual(ctx.roundHalfUp1(3.94), 3.9);

  // Theory course: CK 3.0, GK 9.5, TK 3.0 => 1.5 + 2.85 + 0.6 = 4.95 => 5.0
  const d1 = ctx.tinhDiemTongKet({
    tkVals: [3.0],
    thVals: [],
    diemGK: 9.5,
    diemThi: 3.0,
    soTC: 3,
    isTotNghiep: false,
    isThucHanhThuan: false,
    isTichHop: false,
  });
  assert.strictEqual(d1, 5.0);

  // Theory course: CK 3.1, GK 5.0, TK 4.5 => 1.55 + 1.5 + 0.9 = 3.95 => 4.0 (D, Đạt)
  const d2 = ctx.tinhDiemTongKet({
    tkVals: [4.5],
    thVals: [],
    diemGK: 5.0,
    diemThi: 3.1,
    soTC: 3,
    isTotNghiep: false,
    isThucHanhThuan: false,
    isTichHop: false,
  });
  assert.strictEqual(d2, 4.0);
  assert.strictEqual(ctx.quyDoiHeChuVaHe4(d2).chu, "D");
  assert.strictEqual(ctx.quyDoiHeChuVaHe4(d2).isDat, true);

  // Theory course: 8.85 => 8.9 (CK 9.3, GK 8.0, TK 9.0 => 4.65 + 2.4 + 1.8 = 8.85)
  const d3 = ctx.tinhDiemTongKet({
    tkVals: [9.0],
    thVals: [],
    diemGK: 8.0,
    diemThi: 9.3,
    soTC: 3,
    isTotNghiep: false,
    isThucHanhThuan: false,
    isTichHop: false,
  });
  assert.strictEqual(d3, 8.9);

  // Integrated course: (diemLT * 3 + diemTH * 1) / 4 ending in .x5
  // diemLT = lamTronDiemIUH(0.5*8.0 + 0.3*8.0 + 0.2*8.0) = 8.0; TH = 7.0 => (24 + 7)/4 = 7.75 => 7.8
  const dInt = ctx.tinhDiemTongKet({
    tkVals: [8.0],
    thVals: [7.0],
    diemGK: 8.0,
    diemThi: 8.0,
    soTC: 4,
    isTotNghiep: false,
    isThucHanhThuan: false,
    isTichHop: true,
  });
  assert.strictEqual(dInt, 7.8);
});

test("computeCumulativeAggregates excludes failed (F / isDat=false) courses from ĐTBCTL", () => {
  const history = {
    MH001: { he10: 8.0, he4: 3.5, soTC: 3, isExcluded: false, isDat: true, tenHP: "Môn A" },
    MH002: { he10: 7.0, he4: 3.0, soTC: 3, isExcluded: false, isDat: true, tenHP: "Môn B" },
    MH003: { he10: 2.5, he4: 0.0, soTC: 4, isExcluded: false, isDat: false, tenHP: "Môn rớt F" },
    MH004: { he10: 8.5, he4: 3.8, soTC: 2, isExcluded: true, isDat: true, tenHP: "Giáo dục thể chất" },
    MH005: { he10: 2.0, he4: 0.0, soTC: 2, isExcluded: true, isDat: false, tenHP: "Tiếng Anh rớt" },
  };

  const res = ctx.computeCumulativeAggregates(history);
  // Passed GPA credits: MH001 (3) + MH002 (3) = 6 (MH003 failed is excluded; MH004 excluded from GPA)
  assert.strictEqual(res.cumTC, 6);
  assert.strictEqual(res.cumSum10, 8.0 * 3 + 7.0 * 3);
  assert.strictEqual(res.cumSum4, 3.5 * 3 + 3.0 * 3);
  // Total passed credits (including GDTC): 3 + 3 + 2 = 8
  assert.strictEqual(res.cumTCDat, 8);
});
