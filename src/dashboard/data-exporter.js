// dashboard/data-exporter.js
"use strict";

(function (global) {
  const EXPORT_TIET_TIME = {
    1: "06:30",
    2: "07:20",
    3: "08:10",
    4: "09:10",
    5: "10:00",
    6: "10:50",
    7: "12:30",
    8: "13:20",
    9: "14:10",
    10: "15:10",
    11: "16:00",
    12: "16:50",
    13: "18:00",
    14: "18:50",
    15: "19:50",
    16: "20:40",
  };

  let _exportState = {
    gradeData: null,
    ctkData: null,
    selectedDot: "64",
    lhpDataByDot: {},
    plannedByDot: {},
    classDetailCache: {},
    customRatesByDot: {},
    ltThOverrides: {},
  };

  let _previewMode = "excel"; // "excel" | "word"
  let _activePreviewSheetId = "overview";
  let _exportBound = false;

  function expEscapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function expNormalizeText(str) {
    if (typeof removeVietnameseTones === "function") {
      return removeVietnameseTones(String(str || ""));
    }
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .toLowerCase();
  }

  function expFormatScoresList(arr) {
    if (!Array.isArray(arr)) return "—";
    const valid = arr
      .filter((v) => v !== null && v !== undefined && v !== "" && !isNaN(Number(v)))
      .map((v) => Number(v).toFixed(1).replace(/\.0$/, ""));
    return valid.length > 0 ? valid.join(", ") : "—";
  }

  function expFormatScore(val, digits = 2) {
    if (val === null || val === undefined || val === "" || isNaN(Number(val))) return "—";
    return Number(val).toFixed(digits);
  }

  function expFormatMoney(val) {
    const n = Number(val || 0);
    return isNaN(n) ? "0 đ" : `${n.toLocaleString("vi-VN")} đ`;
  }

  function getDotLabel(idDot) {
    if (typeof getDotTextById === "function") {
      return getDotTextById(idDot);
    }
    return `Đợt ${idDot}`;
  }

  function getCourseLtThSafe(courseOrCode, fallbackTC, schedulesOrRow) {
    if (typeof getCourseLtThCredits === "function") {
      return getCourseLtThCredits(courseOrCode, fallbackTC, schedulesOrRow);
    }
    const total = parseInt(fallbackTC || 0, 10) || 0;
    return { tcLT: total, tcTH: 0, totalTC: total };
  }

  // ===========================================================================
  // PHÂN TÍCH ĐIỂM SỐ & LỊCH SỬ MÔN HỌC
  // ===========================================================================

  function analyzeGradeData(gradeData) {
    const semesters = Array.isArray(gradeData?.semesters) ? gradeData.semesters : [];
    const globalHistory = {};
    const semesterReports = [];

    let totalTCDatOverall = 0;

    semesters.forEach((sem) => {
      const subjects = Array.isArray(sem?.subjects) ? sem.subjects : [];
      if (subjects.length === 0) return;

      let semTC = 0;
      let semTotalTC = 0;
      let semPassedTC = 0;
      let semSum10 = 0;
      let semSum4 = 0;

      subjects.forEach((sub) => {
        const soTC = parseInt(sub.soTC || 0, 10) || 0;
        const he10 = sub.diem10 !== null && sub.diem10 !== undefined ? Number(sub.diem10) : null;
        const he4 = sub.diem4 !== null && sub.diem4 !== undefined ? Number(sub.diem4) : null;
        const isExcluded = Boolean(sub.isExcludedFromGPA);
        const isDat = Boolean(sub.isDat);

        semTotalTC += soTC;
        if (isDat) semPassedTC += soTC;

        if (he10 === null || isNaN(he10) || he4 === null || isNaN(he4)) return;

        if (!isExcluded) {
          semTC += soTC;
          semSum10 += he10 * soTC;
          semSum4 += he4 * soTC;
        }

        const key = String(sub.maHP || sub.tenHP || "").trim();
        if (key && (!globalHistory[key] || he10 > globalHistory[key].he10)) {
          globalHistory[key] = {
            he10,
            he4,
            soTC,
            isExcluded,
            isDat,
            tenHP: sub.tenHP || "",
          };
        }
      });

      let cumTC = 0;
      let cumSum10 = 0;
      let cumSum4 = 0;
      let cumTCDat = 0;

      Object.values(globalHistory).forEach((entry) => {
        if (entry.isDat) cumTCDat += entry.soTC;
        if (!entry.isExcluded) {
          cumTC += entry.soTC;
          cumSum10 += entry.he10 * entry.soTC;
          cumSum4 += entry.he4 * entry.soTC;
        }
      });

      const hasFinalGrades = semTC > 0;
      const sGpa10 = hasFinalGrades
        ? (Math.round((semSum10 / semTC) * 100) / 100).toFixed(2)
        : "—";
      const sGpa4 = hasFinalGrades
        ? (Math.round((semSum4 / semTC) * 100) / 100).toFixed(2)
        : "—";
      const sXl = hasFinalGrades
        ? typeof getXepLoaiHocLuc === "function"
          ? getXepLoaiHocLuc(parseFloat(sGpa4))
          : ""
        : "Chưa có điểm";

      const hasCumGrades = cumTC > 0;
      const cGpa10 = hasCumGrades
        ? (Math.round((cumSum10 / cumTC) * 100) / 100).toFixed(2)
        : "—";
      const cGpa4 = hasCumGrades
        ? (Math.round((cumSum4 / cumTC) * 100) / 100).toFixed(2)
        : "—";
      const cXl = hasCumGrades
        ? typeof getXepLoaiHocLuc === "function"
          ? getXepLoaiHocLuc(parseFloat(cGpa4))
          : ""
        : "—";
      totalTCDatOverall = cumTCDat;

      semesterReports.push({
        semesterName: sem.semesterName || "Học kỳ",
        subjects,
        totalSubjects: subjects.length,
        semTotalTC,
        semPassedTC,
        semGpaTC: semTC,
        hasFinalGrades,
        sGpa10,
        sGpa4,
        sXl,
        cGpa10,
        cGpa4,
        cXl,
      });
    });

    let finalCumTC = 0;
    let finalCumSum10 = 0;
    let finalCumSum4 = 0;
    let passedCount = 0;
    let failedCount = 0;

    Object.values(globalHistory).forEach((entry) => {
      if (entry.isDat) passedCount++;
      else failedCount++;
      if (!entry.isExcluded) {
        finalCumTC += entry.soTC;
        finalCumSum10 += entry.he10 * entry.soTC;
        finalCumSum4 += entry.he4 * entry.soTC;
      }
    });

    const overallGpa10 =
      finalCumTC > 0 ? (Math.round((finalCumSum10 / finalCumTC) * 100) / 100).toFixed(2) : "0.00";
    const overallGpa4 =
      finalCumTC > 0 ? (Math.round((finalCumSum4 / finalCumTC) * 100) / 100).toFixed(2) : "0.00";
    const overallRank =
      typeof getXepLoaiHocLuc === "function" ? getXepLoaiHocLuc(parseFloat(overallGpa4)) : "";

    const creditTotal = Number(gradeData?.creditInfo?.total || 130);
    const creditCurrent = totalTCDatOverall || Number(gradeData?.creditInfo?.current || 0);

    return {
      semesterReports,
      globalHistory,
      creditCurrent,
      creditTotal,
      finalCumTC,
      finalCumSum10,
      finalCumSum4,
      overallGpa10,
      overallGpa4,
      overallRank,
      totalUniqueCourses: Object.keys(globalHistory).length,
      passedCount,
      failedCount,
    };
  }

  // ===========================================================================
  // PHÂN TÍCH CTK & DANH SÁCH MÔN ĐỦ ĐIỀU KIỆN TIÊN QUYẾT
  // ===========================================================================

  function buildCtkExportData(ctkData, gradeAnalysis, selectedDot, regRows) {
    if (!ctkData || !Array.isArray(ctkData.ChuongTrinhHocKy)) {
      return {
        hasCtk: false,
        requiredTC: 0,
        doneCount: 0,
        totalCount: 0,
        rows: [],
        eligibleCourses: [],
      };
    }

    if (typeof buildCtkIndex === "function") {
      buildCtkIndex(ctkData);
    }

    const courseMap = {};
    const reverseDepMap = {};
    const allCourses = [];

    const extractCodes = (raw) => {
      if (typeof extractCourseCodes === "function") return extractCourseCodes(raw);
      if (!raw) return [];
      const m = String(raw).match(/\d{4,}/g);
      return m ? Array.from(new Set(m)) : [];
    };

    const regKeys = new Set();
    const regNames = new Set();
    (regRows || []).forEach((r) => {
      const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
      const mh = String(r.MaMonHoc || "").trim();
      const ten = expNormalizeText(r.TenMonHoc || "").trim();
      if (lhp) regKeys.add(lhp);
      if (mh) regKeys.add(mh);
      if (lhp.length >= 10) {
        regKeys.add(lhp.substring(0, 10));
        regKeys.add(lhp.substring(4, 10));
      }
      if (ten) regNames.add(ten);
    });

    const passedHistoryCodes = new Set();
    const passedHistoryNames = new Set();
    const takenHistoryCodes = new Set();
    const takenHistoryNames = new Set();

    Object.entries(gradeAnalysis?.globalHistory || {}).forEach(([code, entry]) => {
      const c = String(code || "").trim();
      const n = expNormalizeText(entry?.tenHP || "").trim();
      if (c) {
        takenHistoryCodes.add(c);
        if (c.length >= 6) takenHistoryCodes.add(c.slice(-6));
      }
      if (n) takenHistoryNames.add(n);
      if (entry?.isDat) {
        if (c) {
          passedHistoryCodes.add(c);
          if (c.length >= 6) passedHistoryCodes.add(c.slice(-6));
        }
        if (n) passedHistoryNames.add(n);
      }
    });

    const isHpPassed = (hp) => {
      if (hp.IsDat) return true;
      const maMH = String(hp.MaMonHoc || "").trim();
      const maHP = String(hp.MaHocPhan || "").trim();
      const n = expNormalizeText(hp.TenMonHoc || "").trim();
      return (
        (maMH && passedHistoryCodes.has(maMH)) ||
        (maHP && passedHistoryCodes.has(maHP)) ||
        (n && passedHistoryNames.has(n))
      );
    };

    const isHpTakenOrStudying = (hp) => {
      if (hp.IsDat || hp.IDDangKyHocPhan > 0) return true;
      const maMH = String(hp.MaMonHoc || "").trim();
      const maHP = String(hp.MaHocPhan || "").trim();
      const n = expNormalizeText(hp.TenMonHoc || "").trim();
      return (
        (maMH && (takenHistoryCodes.has(maMH) || regKeys.has(maMH))) ||
        (maHP && (takenHistoryCodes.has(maHP) || regKeys.has(maHP))) ||
        (n && (takenHistoryNames.has(n) || regNames.has(n)))
      );
    };

    ctkData.ChuongTrinhHocKy.forEach((hk) => {
      const soHK = hk.HocKy || "?";
      const pushCourse = (hp, isBB) => {
        const enriched = { ...hp, _hocKy: soHK, _isBatBuoc: isBB };
        allCourses.push(enriched);
        if (hp.MaMonHoc) courseMap[String(hp.MaMonHoc).trim()] = enriched;
        if (hp.MaHocPhan) courseMap[String(hp.MaHocPhan).trim()] = enriched;
      };
      (hk.HocPhanBatBuoc || []).forEach((hp) => pushCourse(hp, true));
      (hk.HocPhanTuChon || []).forEach((hp) => pushCourse(hp, false));
    });

    allCourses.forEach((hp) => {
      const register = (reqCode, type) => {
        const key = String(reqCode).trim();
        if (!key) return;
        if (!reverseDepMap[key]) reverseDepMap[key] = [];
        const targetCode = String(hp.MaMonHoc || hp.MaHocPhan || "").trim();
        if (!reverseDepMap[key].some((d) => d.code === targetCode && d.type === type)) {
          reverseDepMap[key].push({
            code: targetCode,
            tenMH: hp.TenMonHoc || "",
            hocKy: hp._hocKy,
            type,
          });
        }
      };
      extractCodes(hp.HocPhanTruoc).forEach((c) => register(c, "a"));
      extractCodes(hp.HocPhanTienQuyet).forEach((c) => register(c, "b"));
      extractCodes(hp.HocPhanSongHanh).forEach((c) => register(c, "c"));
    });

    const getRevDeps = (hp) => {
      const res = [];
      const seen = new Set();
      [hp.MaMonHoc, hp.MaHocPhan].filter(Boolean).forEach((k) => {
        (reverseDepMap[String(k).trim()] || []).forEach((d) => {
          const id = `${d.code}_${d.type}`;
          if (!seen.has(id)) {
            seen.add(id);
            res.push(d);
          }
        });
      });
      return res;
    };

    const formatDepsText = (hp) => {
      const parts = [];
      const add = (raw, label) => {
        extractCodes(raw).forEach((code) => {
          const ref = courseMap[code];
          const refName = ref?.TenMonHoc ? ` - ${ref.TenMonHoc}` : "";
          parts.push(`• ${code}${refName} (${label})`);
        });
      };
      add(hp.HocPhanTienQuyet, "Tiên quyết");
      add(hp.HocPhanTruoc, "Học trước");
      add(hp.HocPhanSongHanh, "Song hành");
      return parts.length > 0 ? parts.join("\n") : "—";
    };

    const formatReverseDepsText = (hp) => {
      const deps = getRevDeps(hp);
      if (deps.length === 0) return "—";
      return deps
        .map((d) => `• ${d.code}${d.tenMH ? ` - ${d.tenMH}` : ""} (HK ${d.hocKy}, ${d.type})`)
        .join("\n");
    };

    let doneCount = 0;
    let totalCount = 0;
    let computedTotalTC = 0;
    const rows = [];
    const semesters = [];
    const eligibleCourses = [];
    const seenEligible = new Set();

    ctkData.ChuongTrinhHocKy.forEach((hk) => {
      const soHK = hk.HocKy || "?";
      const hkTc = Number(hk.SoTinChiHocKy || 0);
      let hkCoursesTc = 0;
      const semRows = [];

      const processList = (list, isBB) => {
        (list || []).forEach((hp) => {
          totalCount++;
          const tc = parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0;
          hkCoursesTc += tc;

          const passed = isHpPassed(hp);
          const maMH = String(hp.MaMonHoc || "").trim();
          const maHP = String(hp.MaHocPhan || "").trim();
          const nameNorm = expNormalizeText(hp.TenMonHoc || "").trim();
          const isStudying =
            !passed &&
            (hp.IDDangKyHocPhan > 0 ||
              (maMH && regKeys.has(maMH)) ||
              (maHP && regKeys.has(maHP)) ||
              (nameNorm && regNames.has(nameNorm)));

          if (passed) doneCount++;

          const split = getCourseLtThSafe(hp, tc, null);
          const statusText = passed ? "Đã đạt" : isStudying ? "Đang học" : "Chưa học";
          const revDeps = getRevDeps(hp);

          const rowObj = {
            hocKy: `HK ${soHK}`,
            hocKyNum: parseInt(soHK, 10) || 99,
            nhom: isBB ? "Bắt buộc" : "Tự chọn",
            isBatBuoc: isBB,
            maMH,
            tenMH: `${hp.TenMonHoc || ""}${hp.KhongTinhDiemTBC ? " (Không tính GPA)" : ""}`,
            maHP,
            soTC: tc,
            tcLT: split.tcLT,
            tcTH: split.tcTH,
            tcText: `${tc} (${split.tcLT}LT/${split.tcTH}TH)`,
            prereqText: formatDepsText(hp),
            reverseText: formatReverseDepsText(hp),
            statusText,
            passed,
            isStudying,
          };
          rows.push(rowObj);
          semRows.push(rowObj);

          // Kiểm tra môn chưa học có đủ điều kiện học ngay không
          if (!passed && !isStudying) {
            const uKey = maHP || maMH || nameNorm;
            if (!uKey || seenEligible.has(uKey)) return;

            const missingHard = [];
            const songHanhNotes = [];

            extractCodes(hp.HocPhanTienQuyet).forEach((code) => {
              const ref = courseMap[code];
              if (ref && !isHpPassed(ref)) {
                missingHard.push(`Tiên quyết (b): ${ref.TenMonHoc || code}`);
              }
            });
            extractCodes(hp.HocPhanTruoc).forEach((code) => {
              const ref = courseMap[code];
              if (ref && !isHpTakenOrStudying(ref)) {
                missingHard.push(`Học trước (a): ${ref.TenMonHoc || code}`);
              }
            });
            extractCodes(hp.HocPhanSongHanh).forEach((code) => {
              const ref = courseMap[code];
              if (ref && !isHpTakenOrStudying(ref)) {
                songHanhNotes.push(`${code} - ${ref.TenMonHoc || ""}`);
              }
            });

            if (missingHard.length === 0) {
              seenEligible.add(uKey);
              eligibleCourses.push({
                hocKy: `HK ${soHK}`,
                hocKyNum: parseInt(soHK, 10) || 99,
                maMH,
                tenMH: hp.TenMonHoc || "",
                maHP,
                soTC: tc,
                tcLT: split.tcLT,
                tcTH: split.tcTH,
                nhom: isBB ? "Bắt buộc" : "Tự chọn",
                isBatBuoc: isBB,
                unlockCount: revDeps.length,
                unlockText:
                  revDeps.length > 0
                    ? revDeps.map((d) => `• ${d.tenMH || d.code} (HK ${d.hocKy})`).join("\n")
                    : "—",
                note:
                  songHanhNotes.length > 0
                    ? `Cần ĐK song hành:\n${songHanhNotes.map((s) => `• ${s}`).join("\n")}`
                    : "Đủ điều kiện đăng ký ngay",
              });
            }
          }
        });
      };

      processList(hk.HocPhanBatBuoc, true);
      processList(hk.HocPhanTuChon, false);
      const effectiveHkTc = hkTc > 0 ? hkTc : hkCoursesTc;
      computedTotalTC += effectiveHkTc;
      if (semRows.length > 0) {
        semesters.push({
          hocKy: `Học kỳ ${soHK}`,
          soTcHK: effectiveHkTc,
          rows: semRows,
        });
      }
    });

    eligibleCourses.sort((a, b) => {
      if (a.isBatBuoc !== b.isBatBuoc) return a.isBatBuoc ? -1 : 1;
      if (b.unlockCount !== a.unlockCount) return b.unlockCount - a.unlockCount;
      return a.hocKyNum - b.hocKyNum;
    });

    return {
      hasCtk: true,
      requiredTC: Number(ctkData.TongSoTCYeuCau || 0) || computedTotalTC,
      doneCount,
      totalCount,
      rows,
      semesters,
      eligibleCourses,
    };
  }

  // ===========================================================================
  // PHÂN TÍCH LỊCH HỌC DỰ KIẾN (KHÔNG BAO GỒM CLIPBOARD)
  // ===========================================================================

  function buildLhpExportData(selectedDot) {
    const dotStr = String(selectedDot || "64");
    const bundled = _exportState.lhpDataByDot?.[dotStr] || { rows: [], schedules: [] };
    const regRows = Array.isArray(bundled.rows) ? bundled.rows : [];
    const rawSchedules = Array.isArray(bundled.schedules) ? bundled.schedules : [];

    let regSchedules =
      typeof sanitizeSchedulesAgainstRows === "function"
        ? sanitizeSchedulesAgainstRows(rawSchedules, regRows)
        : [...rawSchedules];

    // Khôi phục lịch từ cache chi tiết nếu regSchedules thiếu (đồng bộ logic với dkhp-api.js)
    regRows.forEach((r) => {
      const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
      const ten = r.TenMonHoc || "";
      const idEnc = r.IdLopHocPhanString || r.IDLopHocPhanEncrypted || "";
      const hasSched = regSchedules.some(
        (s) => (s.maLHP && s.maLHP === lhp) || (s.tenMon && s.tenMon === ten),
      );
      if (!hasSched && idEnc && _exportState.classDetailCache?.[idEnc]) {
        const detail = _exportState.classDetailCache[idEnc];
        if (Array.isArray(detail) && detail.length > 0 && typeof parseRawScheduleList === "function") {
          const parsed = parseRawScheduleList(detail, ten, "#3B82F6", r.MaNhomThucHanh, {
            statusType: "registered",
            maLHP: lhp,
            maMonHoc: lhp.length >= 10 ? lhp.substring(0, 10) : lhp,
          });
          regSchedules.push(...parsed);
        }
      }
    });

    const regKeys = new Set();
    const regNames = new Set();
    regRows.forEach((r) => {
      const lhp = String(r.MaLopHocPhan || r.MaLHP || "").trim();
      const mh = String(r.MaMonHoc || "").trim();
      const ten = expNormalizeText(r.TenMonHoc || "").trim();
      if (lhp) regKeys.add(lhp);
      if (mh) regKeys.add(mh);
      if (lhp.length >= 10) {
        regKeys.add(lhp.substring(0, 10));
        regKeys.add(lhp.substring(4, 10));
      }
      if (ten) regNames.add(ten);
    });

    const isAlreadyReg = (item) => {
      const lhp = String(item.maLHP || "").trim();
      const hp = String(item.maHocPhan || "").trim();
      const mh = String(item.maMonHoc || "").trim();
      const ten = expNormalizeText(item.tenMonHoc || "").trim();
      return (
        (lhp && regKeys.has(lhp)) ||
        (hp && regKeys.has(hp)) ||
        (mh && regKeys.has(mh)) ||
        (ten && regNames.has(ten))
      );
    };

    // CHỈ LẤY CÁC MÔN DỰ KIẾN ĐÃ CÓ LỊCH / XẾP LỚP TRÊN TKB (LOẠI BỎ CLIPBOARD CHƯA XẾP LỊCH)
    const rawPlanned = Array.isArray(_exportState.plannedByDot?.[dotStr])
      ? _exportState.plannedByDot[dotStr]
      : [];
    const scheduledPlanned = rawPlanned.filter(
      (item) =>
        item &&
        Array.isArray(item.schedules) &&
        item.schedules.length > 0 &&
        !isAlreadyReg(item),
    );

    const combinedSchedules = [];
    const seenKeys = new Set();
    const pushDedup = (ev) => {
      const key = `${ev.statusType || "reg"}_${ev.tenMon || ""}_${ev.col}_${ev.start}_${ev.end}_${ev.isLT === false ? "TH" : "LT"}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      combinedSchedules.push(ev);
    };

    regSchedules.forEach((s) => pushDedup({ ...s, statusType: "registered" }));
    scheduledPlanned.forEach((item) => {
      (item.schedules || []).forEach((s) => {
        pushDedup({
          ...s,
          tenMon: item.tenMonHoc || s.tenMon,
          statusType: "planned",
          maMonHoc: item.maMonHoc,
          maHocPhan: item.maHocPhan,
          maLHP: item.maLHP,
        });
      });
    });

    const ratesInfo =
      typeof inferTuitionRatesForDot === "function"
        ? inferTuitionRatesForDot(dotStr)
        : { rateLT: 900000, rateTH: 1230000, sourceNote: "Ước tính" };

    let regTcLT = 0;
    let regTcTH = 0;
    let regFee = 0;
    let planTcLT = 0;
    let planTcTH = 0;
    let planFee = 0;

    const classRows = [];
    let stt = 1;

    regRows.forEach((r) => {
      const soTC = parseInt(r.SoTinChi || r.SoTC || r.DVHT || 0, 10) || 0;
      const split = getCourseLtThSafe(r, soTC, r);
      regTcLT += split.tcLT;
      regTcTH += split.tcTH;
      const fee =
        Number(r.HocPhi || 0) > 0
          ? Number(r.HocPhi)
          : split.tcLT * ratesInfo.rateLT + split.tcTH * ratesInfo.rateTH;
      regFee += fee;

      const maLHP = r.MaLopHocPhan || r.MaLHP || "";
      const rowScheds = combinedSchedules.filter(
        (s) =>
          s.statusType === "registered" &&
          ((s.maLHP && s.maLHP === maLHP) ||
            expNormalizeText(s.tenMon) === expNormalizeText(r.TenMonHoc || "")),
      );
      const schedSummary =
        rowScheds
          .map(
            (s) =>
              `Thứ ${s.col === 8 ? "CN" : s.col}: Tiết ${s.start}-${s.end} (${s.isLT === false ? "TH" : "LT"}${s.phong ? `, P.${s.phong}` : ""})`,
          )
          .join("\n") || "Chưa có chi tiết tiết học";

      classRows.push({
        stt: stt++,
        phanLoai: "Đã ĐK",
        maLHP,
        tenMon: r.TenMonHoc || "",
        lop: r.LopDuKien || r.LopHocDuKien || "—",
        lich: schedSummary,
        soTC,
        tcLT: split.tcLT,
        tcTH: split.tcTH,
        nhomTH: r.MaNhomThucHanh != null && Number(r.MaNhomThucHanh) > 0 ? `Tổ ${r.MaNhomThucHanh}` : "—",
        hocPhi: fee,
        trangThai: r.TrangThaiLopHocPhan || r.TrangThaiLHP || "Đã đăng ký",
        hasWarning: false,
      });
    });

    scheduledPlanned.forEach((item) => {
      const soTC = parseInt(item.soTC || 0, 10) || 0;
      const split = getCourseLtThSafe(item, soTC, item);
      planTcLT += split.tcLT;
      planTcTH += split.tcTH;
      const fee = split.tcLT * ratesInfo.rateLT + split.tcTH * ratesInfo.rateTH;
      planFee += fee;

      const schedSummary = (item.schedules || [])
        .map(
          (s) =>
            `Thứ ${s.col === 8 ? "CN" : s.col}: Tiết ${s.start}-${s.end} (${s.isLT === false ? "TH" : "LT"}${s.phong ? `, P.${s.phong}` : ""})`,
        )
        .join("\n");

      const warnings = [];
      if (typeof checkScheduleConflicts === "function") {
        const conflicts = checkScheduleConflicts(
          item.schedules || [],
          combinedSchedules,
          item.maMonHoc || item.maHocPhan,
        );
        if (conflicts.length > 0) {
          warnings.push(`Trùng lịch: ${conflicts[0].detail}`);
        }
      }
      if (typeof evaluateCoursePrerequisites === "function" && typeof _ctkCourseMap !== "undefined") {
        const hp =
          _ctkCourseMap[String(item.maMonHoc || "").trim()] ||
          _ctkCourseMap[String(item.maHocPhan || "").trim()] ||
          null;
        const evalRes = evaluateCoursePrerequisites(hp, dotStr);
        if (evalRes && !evalRes.ok) {
          warnings.push(evalRes.warnings.map((w) => w.label).join("; "));
        }
      }

      classRows.push({
        stt: stt++,
        phanLoai: "Dự kiến",
        maLHP: item.maLHP || item.maHocPhan || item.maMonHoc || "",
        tenMon: item.tenMonHoc || "",
        lop: item.lopDuKien || "Dự kiến",
        lich: schedSummary,
        soTC,
        tcLT: split.tcLT,
        tcTH: split.tcTH,
        nhomTH: item.nhomTH ? `Tổ ${item.nhomTH}` : "—",
        hocPhi: fee,
        trangThai: warnings.length > 0 ? warnings.map((w) => `⚠️ ${w}`).join("\n") : "Hợp lệ",
        hasWarning: warnings.length > 0,
      });
    });

    // Lưới TKB 15 tiết x 7 ngày (Thứ 2 .. Chủ nhật)
    const timetableRows = [];
    for (let t = 1; t <= 15; t++) {
      const startTime = EXPORT_TIET_TIME[t] || "";
      const endTime = EXPORT_TIET_TIME[t + 1] || "";
      const row = [`Tiết ${t}\n${startTime} - ${endTime}`];
      for (let col = 2; col <= 8; col++) {
        const matches = combinedSchedules.filter(
          (ev) => Number(ev.col) === col && t >= Number(ev.start) && t <= Number(ev.end),
        );
        if (matches.length === 0) {
          row.push("");
        } else {
          const isConflict = matches.length > 1;
          const parts = matches.map((ev) => {
            const tag = ev.statusType === "planned" ? "[Dự kiến]" : "[Đã ĐK]";
            const loai = ev.isLT === false ? `TH${ev.nhomTH ? ` Tổ ${ev.nhomTH}` : ""}` : "LT";
            const line1 = `${isConflict ? "⚠️ TRÙNG LỊCH\n" : ""}${tag} ${ev.tenMon}`;
            const line2 = `${loai} • Tiết ${ev.start}-${ev.end}${ev.phong ? ` • P.${ev.phong}` : ""}`;
            const line3 = ev.giangVien ? `GV: ${ev.giangVien}` : "";
            return [line1, line2, line3].filter(Boolean).join("\n");
          });
          row.push(parts.join("\n---\n"));
        }
      }
      timetableRows.push(row);
    }

    return {
      dotStr,
      dotText: getDotLabel(dotStr),
      regCount: regRows.length,
      plannedScheduledCount: scheduledPlanned.length,
      timetableRows,
      classRows,
      summary: {
        totalTC: regTcLT + regTcTH + planTcLT + planTcTH,
        totalLT: regTcLT + planTcLT,
        totalTH: regTcTH + planTcTH,
        regTC: regTcLT + regTcTH,
        planTC: planTcLT + planTcTH,
        regFee,
        planFee,
        totalFee: regFee + planFee,
        rateLT: ratesInfo.rateLT,
        rateTH: ratesInfo.rateTH,
      },
    };
  }

  // ===========================================================================
  // XÂY DỰNG MÔ HÌNH DỮ LIỆU THỐNG NHẤT CHO PREVIEW + EXCEL + WORD
  // ===========================================================================

  function buildExportModel(options = {}) {
    const includeGrades = options.includeGrades !== false;
    const includeCtk = options.includeCtk !== false;
    const includeLhp = options.includeLhp !== false;
    const selectedDot = String(options.selectedDot || _exportState.selectedDot || "64");

    const gradeData = _exportState.gradeData;
    const ctkData = _exportState.ctkData;
    const gradeAnalysis = analyzeGradeData(gradeData);

    const lhpBundled = _exportState.lhpDataByDot?.[selectedDot] || { rows: [] };
    const ctkAnalysis = buildCtkExportData(
      ctkData,
      gradeAnalysis,
      selectedDot,
      lhpBundled.rows || [],
    );
    const lhpAnalysis = buildLhpExportData(selectedDot);

    const sections = [];
    const nowStr = new Date().toLocaleString("vi-VN", { hour12: false });

    // 1. SHEET / MỤC 1: TỔNG QUAN & GỢI Ý MÔN ĐỦ ĐIỀU KIỆN
    if (includeGrades || includeCtk) {
      const overviewBlocks = [];

      if (includeGrades) {
        overviewBlocks.push({
          type: "kv",
          title: "1.1. Tóm tắt Kết quả học tập",
          rows: [
            ["Thời điểm xuất dữ liệu", nowStr],
            [
              "Tín chỉ đã đạt",
              gradeData ? `${gradeAnalysis.creditCurrent} TC` : "Chưa có dữ liệu",
            ],
            [
              "Tổng tín chỉ yêu cầu toàn khóa",
              gradeData ? `${gradeAnalysis.creditTotal} TC` : "—",
            ],
            [
              "Tín chỉ tính GPA",
              gradeData ? `${gradeAnalysis.finalCumTC} TC` : "—",
            ],
            [
              "GPA tích lũy (Hệ 10)",
              gradeData ? gradeAnalysis.overallGpa10 : "—",
            ],
            [
              "GPA tích lũy (Hệ 4)",
              gradeData ? gradeAnalysis.overallGpa4 : "—",
            ],
            [
              "Xếp loại học lực hiện tại",
              gradeData ? gradeAnalysis.overallRank : "—",
            ],
            [
              "Tổng số môn đã có điểm",
              gradeData ? `${gradeAnalysis.totalUniqueCourses} môn` : "—",
            ],
            [
              "Số môn đã đạt",
              gradeData ? `${gradeAnalysis.passedCount} môn` : "—",
            ],
            [
              "Số môn chưa đạt",
              gradeData ? `${gradeAnalysis.failedCount} môn` : "—",
            ],
          ],
        });

        if (gradeData && typeof computeGraduationTargetRows === "function") {
          const calc = computeGraduationTargetRows(
            gradeAnalysis.finalCumTC,
            gradeAnalysis.finalCumSum4,
            gradeAnalysis.globalHistory,
            ctkData,
            gradeAnalysis.creditTotal,
            gradeAnalysis.creditCurrent,
          );
          const targetRows = calc.allRows || calc.rows;
          overviewBlocks.push({
            type: "table",
            title: `1.2. Mục tiêu Xếp loại Tốt nghiệp (${
              calc.remInfo.hasCtk
                ? `Theo CTK: còn ${calc.remInfo.remTC} TC / ${calc.remInfo.remainingCourses.length} môn tính GPA`
                : `Ước lượng: còn ${calc.remInfo.remTC} TC`
            })`,
            columns: ["Xếp loại", "GPA tối thiểu", "Trạng thái", "Tín chỉ cần đạt", "Quy đổi số môn (CTK)"],
            rows: targetRows.map((r) => [
              r.name,
              `>= ${r.minGpa.toFixed(2)}`,
              r.achieved ? "Đã đạt" : "Chưa đạt",
              r.creditsNote || r.primary,
              r.coursesNote || "—",
            ]),
            rowStyles: targetRows.map((r) =>
              r.achieved || r.status === "achieved"
                ? "success"
                : r.status === "improve"
                ? "danger"
                : "normal",
            ),
          });
        }
      }

      if (includeCtk) {
        if (ctkAnalysis.hasCtk) {
          overviewBlocks.push({
            type: "table",
            title: `1.3. Gợi ý các môn CHƯA HỌC đã ĐỦ điều kiện tiên quyết (${ctkAnalysis.eligibleCourses.length} môn)`,
            columns: [
              "STT",
              "Học kỳ",
              "Mã MH",
              "Tên môn học",
              "Mã HP",
              "Tổng TC",
              "TC LT",
              "TC TH",
              "Nhóm",
              "Mở khóa cho môn sau",
              "Ghi chú điều kiện",
            ],
            rows:
              ctkAnalysis.eligibleCourses.length > 0
                ? ctkAnalysis.eligibleCourses.map((c, idx) => [
                    idx + 1,
                    c.hocKy,
                    c.maMH,
                    c.tenMH,
                    c.maHP,
                    c.soTC,
                    c.tcLT,
                    c.tcTH,
                    c.nhom,
                    c.unlockText,
                    c.note,
                  ])
                : [["—", "—", "—", "Không còn môn chưa học nào đủ điều kiện hoặc đã học hết CTK.", "—", "—", "—", "—", "—", "—", "—"]],
            rowStyles: ctkAnalysis.eligibleCourses.map((c) =>
              c.isBatBuoc ? "normal" : "muted",
            ),
          });
        } else {
          overviewBlocks.push({
            type: "kv",
            title: "1.3. Gợi ý môn học từ Chương trình khung",
            rows: [["Trạng thái", "Chưa có dữ liệu Chương trình khung. Hãy đăng nhập DKHP và bấm Đồng bộ."]],
          });
        }
      }

      sections.push({
        id: "overview",
        sheetName: "1. Tong quan & Goi y",
        title: "PHẦN 1: TỔNG QUAN HỌC TẬP & GỢI Ý ĐĂNG KÝ MÔN",
        blocks: overviewBlocks,
      });
    }

  function expFormatSemesterDisplayName(name) {
    const s = String(name || "").trim();
    const hk = s.match(/(?:HK|Học\s*kỳ)\s*(\d+)/i);
    const yr = s.match(/(\d{4})\s*[-–]\s*(\d{4})/);
    if (yr && hk) return `${yr[1]} - ${yr[2]} · Kỳ ${hk[1]}`;
    if (yr) {
      const rest = s
        .replace(/\(\s*\d{4}\s*[-–]\s*\d{4}\s*\)/g, "")
        .replace(/\d{4}\s*[-–]\s*\d{4}/g, "")
        .trim();
      return rest ? `${yr[1]} - ${yr[2]} · ${rest}` : `${yr[1]} - ${yr[2]}`;
    }
    if (hk) return `Kỳ ${hk[1]}`;
    return s;
  }

  function expShortSemesterLabel(name) {
    const s = String(name || "").trim();
    const hk = s.match(/(?:HK|Học\s*kỳ)\s*(\d+)/i);
    const yr = s.match(/(\d{4})\s*[-–]\s*(\d{4})/);
    if (yr && hk) return `${yr[1].slice(2)}-${yr[2].slice(2)} · K${hk[1]}`;
    if (yr) return `${yr[1]}-${yr[2]}`;
    return s.length > 16 ? `${s.slice(0, 15)}…` : s;
  }

  function buildYearlyGpaRows(semesterReports) {
    const valid = (semesterReports || []).filter(
      (s) => s.hasFinalGrades && s.semGpaTC > 0 && !isNaN(parseFloat(s.sGpa4)),
    );
    if (valid.length === 0) return [];

    const order = [];
    const map = {};
    valid.forEach((s) => {
      const m = String(s.semesterName || "").match(/(\d{4})\s*[-–]\s*(\d{4})/);
      const yearKey = m ? `${m[1]} - ${m[2]}` : s.semesterName || "Khác";
      if (!map[yearKey]) {
        order.push(yearKey);
        map[yearKey] = {
          year: yearKey,
          semCount: 0,
          totalTC: 0,
          passedTC: 0,
          gpaTC: 0,
          sum10: 0,
          sum4: 0,
          lastCum10: s.cGpa10,
          lastCum4: s.cGpa4,
          lastCumXl: s.cXl,
        };
      }
      const b = map[yearKey];
      b.semCount += 1;
      b.totalTC += Number(s.semTotalTC || 0);
      b.passedTC += Number(s.semPassedTC || 0);
      b.gpaTC += Number(s.semGpaTC || 0);
      b.sum10 += parseFloat(s.sGpa10) * Number(s.semGpaTC || 0);
      b.sum4 += parseFloat(s.sGpa4) * Number(s.semGpaTC || 0);
      b.lastCum10 = s.cGpa10;
      b.lastCum4 = s.cGpa4;
      b.lastCumXl = s.cXl;
    });

    return order.map((yr) => {
      const b = map[yr];
      const y10 = b.gpaTC > 0 ? (Math.round((b.sum10 / b.gpaTC) * 100) / 100).toFixed(2) : "—";
      const y4 = b.gpaTC > 0 ? (Math.round((b.sum4 / b.gpaTC) * 100) / 100).toFixed(2) : "—";
      const yXl =
        y4 !== "—" && typeof getXepLoaiHocLuc === "function"
          ? getXepLoaiHocLuc(parseFloat(y4))
          : "—";
      return {
        year: yr,
        semCount: b.semCount,
        totalTC: b.totalTC,
        passedTC: b.passedTC,
        gpaTC: b.gpaTC,
        yGpa10: y10,
        yGpa4: y4,
        yXl,
        cGpa10: b.lastCum10 || "—",
        cGpa4: b.lastCum4 || "—",
        cXl: b.lastCumXl || "—",
      };
    });
  }

  function renderGpaChartToPngDataUrl(semesterReports, scale = "4") {
    try {
      if (typeof document === "undefined") return "";
      const valid = (semesterReports || []).filter(
        (s) =>
          s.hasFinalGrades &&
          s.semGpaTC > 0 &&
          !isNaN(parseFloat(scale === "4" ? s.sGpa4 : s.sGpa10)) &&
          !isNaN(parseFloat(scale === "4" ? s.cGpa4 : s.cGpa10)),
      );
      if (valid.length === 0) return "";

      const is4 = scale === "4";
      const W = 760;
      const H = 290;
      const dpr = 2;
      const canvas = document.createElement("canvas");
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.scale(dpr, dpr);

      // Nền trắng sắc nét cho cả Word (.doc) & Preview
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, W - 1, H - 1);

      // Tiêu đề & chú thích
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 13px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(
        is4 ? "Biến động GPA (Hệ 4) qua các học kỳ" : "Biến động GPA (Hệ 10) qua các học kỳ",
        18,
        24,
      );

      // Legend bên phải
      ctx.font = "600 11px 'Segoe UI', Arial, sans-serif";
      ctx.fillStyle = "#2563eb";
      ctx.fillRect(W - 220, 14, 14, 3);
      ctx.fillStyle = "#334155";
      ctx.fillText("GPA Học kỳ", W - 200, 19);

      ctx.fillStyle = "#d97706";
      ctx.fillRect(W - 115, 14, 14, 3);
      ctx.fillStyle = "#334155";
      ctx.fillText("GPA Tích lũy", W - 95, 19);

      const padL = 46;
      const padR = 26;
      const padT = 42;
      const padB = 46;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const maxVal = is4 ? 4.0 : 10.0;
      const ticks = is4 ? [0, 1.0, 2.0, 2.5, 3.2, 3.6, 4.0] : [0, 4.0, 5.5, 7.0, 8.5, 10.0];

      const xAt = (idx) =>
        valid.length === 1 ? padL + plotW / 2 : padL + (idx / (valid.length - 1)) * plotW;
      const yAt = (val) => padT + plotH - (Math.max(0, Math.min(maxVal, val)) / maxVal) * plotH;

      // Đường lưới ngang & nhãn trục Y
      ctx.font = "11px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "right";
      ticks.forEach((t) => {
        const y = yAt(t);
        ctx.beginPath();
        ctx.strokeStyle = (is4 && (t === 3.2 || t === 3.6 || t === 2.5)) ? "#cbd5e1" : "#f1f5f9";
        ctx.lineWidth = 1;
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();

        ctx.fillStyle = "#64748b";
        ctx.fillText(t.toFixed(1), padL - 7, y + 4);
      });

      const termVals = valid.map((s) => parseFloat(is4 ? s.sGpa4 : s.sGpa10));
      const cumVals = valid.map((s) => parseFloat(is4 ? s.cGpa4 : s.cGpa10));

      // Đường GPA Học kỳ (Xanh dương)
      if (valid.length > 1) {
        ctx.beginPath();
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.4;
        termVals.forEach((v, i) => {
          const x = xAt(i);
          const y = yAt(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        // Đường GPA Tích lũy (Cam)
        ctx.beginPath();
        ctx.strokeStyle = "#d97706";
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        cumVals.forEach((v, i) => {
          const x = xAt(i);
          const y = yAt(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Chấm điểm + nhãn giá trị + nhãn trục X
      ctx.textAlign = "center";
      valid.forEach((s, i) => {
        const x = xAt(i);
        const ty = yAt(termVals[i]);
        const cy = yAt(cumVals[i]);

        // Dot Term
        ctx.beginPath();
        ctx.fillStyle = "#2563eb";
        ctx.arc(x, ty, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Dot Cum
        ctx.beginPath();
        ctx.fillStyle = "#d97706";
        ctx.arc(x, cy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Value labels (chống chồng chữ)
        const tooClose = Math.abs(ty - cy) < 16;
        const tLabelY = tooClose ? (ty <= cy ? ty - 9 : ty + 14) : ty - 9;
        const cLabelY = tooClose ? (cy < ty ? cy - 9 : cy + 14) : cy + 14;

        ctx.font = "bold 10.5px 'Segoe UI', Arial, sans-serif";
        ctx.fillStyle = "#1d4ed8";
        ctx.fillText(termVals[i].toFixed(2), x, tLabelY);

        ctx.fillStyle = "#b45309";
        ctx.fillText(cumVals[i].toFixed(2), x, cLabelY);

        // X-axis label
        ctx.font = "10px 'Segoe UI', Arial, sans-serif";
        ctx.fillStyle = "#475569";
        ctx.fillText(expShortSemesterLabel(s.semesterName), x, H - 16);
      });

      return canvas.toDataURL("image/png");
    } catch (err) {
      return "";
    }
  }

    // 2. SHEET / MỤC 2: KẾT QUẢ HỌC TẬP CHI TIẾT (TÁCH RIÊNG BẢNG TỔNG KẾT & TỪNG HỌC KỲ)
    if (includeGrades) {
      const gradeBlocks = [];

      if (gradeAnalysis.semesterReports.length > 0) {
        const chartImg4 = renderGpaChartToPngDataUrl(gradeAnalysis.semesterReports, "4");
        const chartImg10 = renderGpaChartToPngDataUrl(gradeAnalysis.semesterReports, "10");
        const chartItems = [];
        if (chartImg4) {
          chartItems.push({
            caption: "Biểu đồ GPA Hệ 4 (Học kỳ & Tích lũy)",
            dataUrl: chartImg4,
          });
        }
        if (chartImg10) {
          chartItems.push({
            caption: "Biểu đồ GPA Hệ 10 (Học kỳ & Tích lũy)",
            dataUrl: chartImg10,
          });
        }
        if (chartItems.length > 0) {
          gradeBlocks.push({
            type: "chart",
            title: "2.0. Biểu đồ biến động GPA qua các học kỳ",
            charts: chartItems,
          });
        }

        gradeBlocks.push({
          type: "table",
          title: "2.1. Tổng kết Điểm trung bình theo từng Học kỳ",
          columns: [
            "STT",
            "Học kỳ",
            "Số môn",
            "TC đăng ký",
            "TC đạt",
            "TB HK (Hệ 10)",
            "TB HK (Hệ 4)",
            "Xếp loại HK",
            "TB Tích lũy (Hệ 10)",
            "TB Tích lũy (Hệ 4)",
            "Xếp loại Tích lũy",
          ],
          rows: gradeAnalysis.semesterReports.map((sem, idx) => [
            idx + 1,
            expFormatSemesterDisplayName(sem.semesterName),
            sem.totalSubjects,
            sem.semTotalTC,
            sem.semPassedTC,
            sem.sGpa10,
            sem.sGpa4,
            sem.sXl || "—",
            sem.cGpa10,
            sem.cGpa4,
            sem.cXl || "—",
          ]),
          rowStyles: gradeAnalysis.semesterReports.map((sem) =>
            sem.hasFinalGrades ? "normal" : "info",
          ),
        });

        const yearlyRows = buildYearlyGpaRows(gradeAnalysis.semesterReports);
        if (yearlyRows.length > 0) {
          gradeBlocks.push({
            type: "table",
            title: "2.2. Tổng kết Biến động GPA theo từng Năm học",
            columns: [
              "STT",
              "Năm học",
              "Số HK",
              "TC đăng ký",
              "TC đạt",
              "TB Năm (Hệ 10)",
              "TB Năm (Hệ 4)",
              "Xếp loại Năm",
              "Tích lũy cuối năm (Hệ 10)",
              "Tích lũy cuối năm (Hệ 4)",
              "Xếp loại Tích lũy",
            ],
            rows: yearlyRows.map((yr, idx) => [
              idx + 1,
              yr.year,
              yr.semCount,
              yr.totalTC,
              yr.passedTC,
              yr.yGpa10,
              yr.yGpa4,
              yr.yXl,
              yr.cGpa10,
              yr.cGpa4,
              yr.cXl,
            ]),
            rowStyles: yearlyRows.map(() => "normal"),
          });
        }

        gradeAnalysis.semesterReports.forEach((sem, semIdx) => {
          const semRows = [];
          const semRowStyles = [];

          sem.subjects.forEach((sub, subIdx) => {
            const hasScore = sub.diem10 !== null && sub.diem10 !== undefined && !isNaN(Number(sub.diem10));
            let statusLabel = "Đang học / Chưa có điểm";
            let rowStyle = "info";
            if (sub.isDat) {
              statusLabel = sub.isExcludedFromGPA ? "Đạt (Không tính GPA)" : "Đạt";
              rowStyle = "success";
            } else if (hasScore) {
              statusLabel = "Chưa đạt";
              rowStyle = "danger";
            }

            semRows.push([
              subIdx + 1,
              sub.maHP || "",
              sub.tenHP || "",
              sub.soTC ?? "",
              expFormatScoresList(sub.tk),
              expFormatScoresList(sub.th),
              expFormatScore(sub.diemGK, 1),
              expFormatScore(sub.diemThi, 1),
              expFormatScore(sub.diem10, 2),
              expFormatScore(sub.diem4, 2),
              sub.diemChu || "—",
              sub.xepLoai || "—",
              statusLabel,
            ]);
            semRowStyles.push(rowStyle);
          });

          const displaySemName = expFormatSemesterDisplayName(sem.semesterName);
          const footerText = sem.hasFinalGrades
            ? `Tổng kết ${displaySemName}: Đạt ${sem.semPassedTC}/${sem.semTotalTC} TC  •  TB Học kỳ: ${sem.sGpa10} (Hệ 10) / ${sem.sGpa4} (Hệ 4 — ${sem.sXl})  •  TB Tích lũy: ${sem.cGpa10} (Hệ 10) / ${sem.cGpa4} (Hệ 4 — ${sem.cXl})`
            : `Tổng kết ${displaySemName}: ${sem.totalSubjects} môn (${sem.semTotalTC} TC) — Chưa có điểm tổng kết  •  TB Tích lũy hiện tại: ${sem.cGpa10} (Hệ 10) / ${sem.cGpa4} (Hệ 4 — ${sem.cXl})`;

          gradeBlocks.push({
            type: "table",
            title: `2.${semIdx + 1}. ${displaySemName} (${sem.totalSubjects} môn — ${sem.semTotalTC} TC)`,
            columns: [
              "STT",
              "Mã HP",
              "Tên môn học",
              "Số TC",
              "Thường kỳ",
              "Thực hành",
              "GK",
              "CK",
              "Hệ 10",
              "Hệ 4",
              "Chữ",
              "Xếp loại",
              "Kết quả",
            ],
            rows: semRows,
            rowStyles: semRowStyles,
            footerText,
          });
        });
      } else {
        gradeBlocks.push({
          type: "kv",
          title: "Bảng điểm sinh viên",
          rows: [["Trạng thái", "Chưa có dữ liệu bảng điểm."]],
        });
      }

      sections.push({
        id: "grades",
        sheetName: "2. Ket qua hoc tap",
        title: "PHẦN 2: KẾT QUẢ HỌC TẬP CHI TIẾT TỪNG HỌC KỲ",
        blocks: gradeBlocks,
      });
    }

    // 3. SHEET / MỤC 3: CHƯƠNG TRÌNH KHUNG (TÁCH RIÊNG TỪNG HỌC KỲ)
    if (includeCtk) {
      const ctkBlocks = [];
      if (ctkAnalysis.hasCtk && ctkAnalysis.semesters.length > 0) {
        ctkBlocks.push({
          type: "kv",
          title: "3.0. Tóm tắt Chương trình khung",
          rows: [
            ["Tổng số tín chỉ yêu cầu", `${ctkAnalysis.requiredTC} TC`],
            ["Số môn đã hoàn thành", `${ctkAnalysis.doneCount} / ${ctkAnalysis.totalCount} môn`],
          ],
        });

        ctkAnalysis.semesters.forEach((sem, idx) => {
          ctkBlocks.push({
            type: "table",
            title: `3.${idx + 1}. ${sem.hocKy} (Tổng: ${sem.soTcHK} TC — ${sem.rows.length} môn)`,
            columns: [
              "STT",
              "Nhóm",
              "Mã MH",
              "Tên môn học",
              "Mã HP",
              "Tổng TC",
              "TC LT",
              "TC TH",
              "Điều kiện cần học (a/b/c)",
              "Mở khóa cho môn sau",
              "Trạng thái",
            ],
            rows: sem.rows.map((r, rIdx) => [
              rIdx + 1,
              r.nhom,
              r.maMH,
              r.tenMH,
              r.maHP,
              r.soTC,
              r.tcLT,
              r.tcTH,
              r.prereqText,
              r.reverseText,
              r.statusText,
            ]),
            rowStyles: sem.rows.map((r) =>
              r.passed ? "success" : r.isStudying ? "info" : "normal",
            ),
          });
        });
      } else {
        ctkBlocks.push({
          type: "kv",
          title: "Chương trình khung",
          rows: [["Trạng thái", "Chưa có dữ liệu Chương trình khung."]],
        });
      }

      sections.push({
        id: "ctk",
        sheetName: "3. Chuong trinh khung",
        title: "PHẦN 3: CHƯƠNG TRÌNH KHUNG ĐÀO TẠO",
        blocks: ctkBlocks,
      });
    }

    // 4. SHEET / MỤC 4: LỊCH HỌC DỰ KIẾN (TÁCH RÕ TỪNG CHỈ SỐ, KHÔNG CÓ CLIPBOARD)
    if (includeLhp) {
      const lhpBlocks = [
        {
          type: "kv",
          title: `4.1. Tổng hợp Tín chỉ & Học phí — ${lhpAnalysis.dotText}`,
          rows: [
            ["Đợt đăng ký / Học kỳ", lhpAnalysis.dotText],
            ["Số lớp đã đăng ký chính thức", `${lhpAnalysis.regCount} lớp (${lhpAnalysis.summary.regTC} TC)`],
            ["Số lớp dự kiến đã xếp lịch", `${lhpAnalysis.plannedScheduledCount} lớp (${lhpAnalysis.summary.planTC} TC)`],
            ["Tổng số tín chỉ trên lịch", `${lhpAnalysis.summary.totalTC} TC`],
            ["Tổng tín chỉ Lý thuyết", `${lhpAnalysis.summary.totalLT} TC`],
            ["Tổng tín chỉ Thực hành", `${lhpAnalysis.summary.totalTH} TC`],
            ["Học phí đã đăng ký", expFormatMoney(lhpAnalysis.summary.regFee)],
            ["Học phí dự kiến xếp thêm", expFormatMoney(lhpAnalysis.summary.planFee)],
            ["Tổng học phí ước tính", expFormatMoney(lhpAnalysis.summary.totalFee)],
          ],
        },
        {
          type: "table",
          title: "4.2. Thời khóa biểu tuần (Ô trống = Chưa có tiết học)",
          columns: [
            "Tiết / Giờ",
            "Thứ 2",
            "Thứ 3",
            "Thứ 4",
            "Thứ 5",
            "Thứ 6",
            "Thứ 7",
            "Chủ nhật",
          ],
          rows: lhpAnalysis.timetableRows,
          rowStyles: lhpAnalysis.timetableRows.map(() => "normal"),
        },
        {
          type: "table",
          title: "4.3. Danh sách Lớp học phần (Chính thức & Dự kiến đã xếp lịch)",
          columns: [
            "STT",
            "Phân loại",
            "Mã LHP",
            "Tên môn học",
            "Lớp dự kiến",
            "Lịch học chi tiết",
            "Tổng TC",
            "TC LT",
            "TC TH",
            "Nhóm TH",
            "Học phí (VNĐ)",
            "Trạng thái / Cảnh báo",
          ],
          rows:
            lhpAnalysis.classRows.length > 0
              ? lhpAnalysis.classRows.map((c) => [
                  c.stt,
                  c.phanLoai,
                  c.maLHP,
                  c.tenMon,
                  c.lop,
                  c.lich,
                  c.soTC,
                  c.tcLT,
                  c.tcTH,
                  c.nhomTH,
                  expFormatMoney(c.hocPhi),
                  c.trangThai,
                ])
              : [["—", "—", "—", "Chưa có lớp Đã ĐK hoặc lớp Dự kiến nào được xếp trên lịch.", "—", "—", "—", "—", "—", "—", "—", "—"]],
          rowStyles:
            lhpAnalysis.classRows.length > 0
              ? lhpAnalysis.classRows.map((c) =>
                  c.hasWarning ? "danger" : c.phanLoai === "Đã ĐK" ? "info" : "success",
                )
              : ["normal"],
        },
      ];

      sections.push({
        id: "lhp",
        sheetName: "4. Lich hoc du kien",
        title: `PHẦN 4: LỊCH HỌC DỰ KIẾN (${lhpAnalysis.dotText})`,
        blocks: lhpBlocks,
      });
    }

    return {
      generatedAt: nowStr,
      selectedDot,
      dotText: lhpAnalysis.dotText,
      sections,
      gradeAnalysis,
      ctkAnalysis,
      lhpAnalysis,
    };
  }

  // ===========================================================================
  // BỘ TẠO FILE EXCEL (.XLSX) CHUẨN OPENXML + ZIP (KHÔNG PHỤ THUỘC THƯ VIỆN)
  // ===========================================================================

  function escapeXml(str) {
    return String(str ?? "")
      // Loại bỏ ký tự điều khiển không hợp lệ trong XML 1.0
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function colIndexToLetter(colIdx) {
    let n = colIdx + 1;
    let s = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function sanitizeSheetName(name, usedSet) {
    let clean = String(name || "Sheet")
      .replace(/[\[\]\:\*\?\/\\]/g, " ")
      .trim()
      .slice(0, 31);
    if (!clean) clean = "Sheet";
    let candidate = clean;
    let idx = 2;
    while (usedSet.has(candidate)) {
      const suffix = ` (${idx++})`;
      candidate = clean.slice(0, 31 - suffix.length) + suffix;
    }
    usedSet.add(candidate);
    return candidate;
  }

  const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function createZipUint8Array(entries) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    entries.forEach((entry) => {
      const nameBytes = encoder.encode(entry.name);
      const dataBytes =
        entry.data instanceof Uint8Array ? entry.data : encoder.encode(String(entry.data));
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      // Local File Header (30 bytes)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true); // STORE
      lv.setUint16(10, 0x0000, true);
      lv.setUint16(12, 0x5421, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, dataBytes);

      // Central Directory Header (46 bytes)
      const cdHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cdHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0x0000, true);
      cv.setUint16(14, 0x5421, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cdHeader.set(nameBytes, 46);

      centralParts.push(cdHeader);
      offset += localHeader.length + dataBytes.length;
    });

    const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + cdSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    localParts.forEach((p) => {
      out.set(p, pos);
      pos += p.length;
    });
    centralParts.forEach((p) => {
      out.set(p, pos);
      pos += p.length;
    });
    out.set(eocd, pos);
    return out;
  }

  function buildStylesXml() {
    // Style indices:
    // 0: Normal body (wrap, border)
    // 1: Banner title (bold 13, white on #1E3A8A)
    // 2: Table header (bold 11, white on #2563EB, center)
    // 3: Block subtitle (bold 11, #1E3A8A on #DBEAFE)
    // 4: Success row (#DCFCE7 / #166534)
    // 5: Danger/Warning row (#FEE2E2 / #991B1B)
    // 6: Summary row (bold, #F1F5F9)
    // 7: Info row (#E0F2FE / #075985)
    // 8: Muted row (#F8FAFC / #475569)
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="7">
    <font><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font>
    <font><sz val="11"/><color rgb="FF166534"/><name val="Calibri"/></font>
    <font><sz val="11"/><color rgb="FF991B1B"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="9">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF2563EB"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE0F2FE"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="5" fillId="6" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="6" fillId="7" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="8" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="7" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
  }

  function mapRowStyleToXf(styleName) {
    switch (styleName) {
      case "success":
        return 4;
      case "danger":
        return 5;
      case "summary":
        return 6;
      case "info":
        return 7;
      case "muted":
        return 8;
      default:
        return 0;
    }
  }

  function buildWorksheetXml(section) {
    const pendingRows = [];
    const merges = [];
    const colMaxLen = {};

    const maxCols = Math.max(
      2,
      ...section.blocks.map((b) => (b.type === "table" ? b.columns.length : 2)),
    );

    const pushRow = (values, styleIdx, mergeAll = false) => {
      const rNum = pendingRows.length + 1;
      if (!mergeAll) {
        values.forEach((val, cIdx) => {
          const strVal = val === null || val === undefined ? "" : String(val);
          const longestLine = strVal
            .split("\n")
            .reduce((m, line) => Math.max(m, line.length), 0);
          colMaxLen[cIdx] = Math.max(colMaxLen[cIdx] || 6, Math.min(44, longestLine));
        });
      } else if (maxCols > 1) {
        merges.push(`A${rNum}:${colIndexToLetter(maxCols - 1)}${rNum}`);
      }
      pendingRows.push({ rNum, values, styleIdx, mergeAll, blank: false });
    };

    const pushBlankRow = () => {
      pendingRows.push({ rNum: pendingRows.length + 1, blank: true });
    };

    pushRow([section.title], 1, true);
    pushBlankRow();

    section.blocks.forEach((block) => {
      if (block.type === "chart") return;
      pushRow([block.title], 3, true);
      if (block.type === "kv") {
        pushRow(["Hạng mục", "Giá trị / Chi tiết"], 2, false);
        block.rows.forEach((r) => pushRow(r, 0, false));
      } else if (block.type === "table") {
        pushRow(block.columns, 2, false);
        block.rows.forEach((r, idx) => {
          const xf = mapRowStyleToXf(block.rowStyles?.[idx]);
          pushRow(r, xf, false);
        });
        if (block.footerText) {
          pushRow([block.footerText], 6, true);
        }
      }
      pushBlankRow();
    });

    const colWidths = Array.from({ length: maxCols }, (_, i) =>
      Math.max(9, Math.min(46, (colMaxLen[i] || 12) + 3)),
    );
    const totalColsWidth = colWidths.reduce((s, w) => s + w, 0);

    const colsXml = colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join("");

    const sheetRowsXml = pendingRows
      .map((rowMeta) => {
        if (rowMeta.blank) {
          return `<row r="${rowMeta.rNum}" ht="12" customHeight="1"/>`;
        }
        const { rNum, values, styleIdx, mergeAll } = rowMeta;
        let maxLines = 1;

        const cells = values.map((val, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${rNum}`;
          const strVal = val === null || val === undefined ? "" : String(val);
          const availW = mergeAll
            ? Math.max(30, totalColsWidth - 4)
            : Math.max(7, colWidths[cIdx] - 2);
          const lineCount = strVal
            .split("\n")
            .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / availW)), 0);
          if (lineCount > maxLines) maxLines = lineCount;

          if (typeof val === "number" && Number.isFinite(val)) {
            return `<c r="${ref}" s="${styleIdx}"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${escapeXml(strVal)}</t></is></c>`;
        });

        if (mergeAll && maxCols > 1) {
          for (let cIdx = values.length; cIdx < maxCols; cIdx++) {
            const ref = `${colIndexToLetter(cIdx)}${rNum}`;
            cells.push(`<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t></t></is></c>`);
          }
        }

        const rowHeight = Math.max(mergeAll ? 24 : 20, maxLines * 15 + 7);
        return `<row r="${rNum}" ht="${rowHeight}" customHeight="1">${cells.join("")}</row>`;
      })
      .join("");

    const mergesXml =
      merges.length > 0
        ? `<mergeCells count="${merges.length}">${merges
            .map((m) => `<mergeCell ref="${m}"/>`)
            .join("")}</mergeCells>`
        : "";

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${sheetRowsXml}</sheetData>
  ${mergesXml}
</worksheet>`;
  }

  function generateXlsxUint8Array(model) {
    const sections =
      model?.sections && model.sections.length > 0
        ? model.sections
        : [{ id: "empty", sheetName: "Empty", title: "Không có dữ liệu được chọn", blocks: [] }];

    const usedNames = new Set();
    const sheetMeta = sections.map((sec, idx) => ({
      section: sec,
      rId: `rId${idx + 1}`,
      sheetId: idx + 1,
      name: sanitizeSheetName(sec.sheetName || `Sheet${idx + 1}`, usedNames),
      path: `xl/worksheets/sheet${idx + 1}.xml`,
    }));

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetMeta
    .map(
      (s) =>
        `<Override PartName="/${s.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("")}
</Types>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheetMeta
      .map(
        (s) =>
          `<sheet name="${escapeXml(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`,
      )
      .join("")}
  </sheets>
</workbook>`;

    const stylesRId = `rId${sheetMeta.length + 1}`;
    const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheetMeta
    .map(
      (s) =>
        `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.sheetId}.xml"/>`,
    )
    .join("")}
  <Relationship Id="${stylesRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    const entries = [
      { name: "[Content_Types].xml", data: contentTypesXml },
      { name: "_rels/.rels", data: rootRelsXml },
      { name: "xl/workbook.xml", data: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", data: workbookRelsXml },
      { name: "xl/styles.xml", data: buildStylesXml() },
      ...sheetMeta.map((s) => ({
        name: s.path,
        data: buildWorksheetXml(s.section),
      })),
    ];

    return createZipUint8Array(entries);
  }

  function generateXlsxBlob(model) {
    const bytes = generateXlsxUint8Array(model);
    return new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  }

  // ===========================================================================
  // BỘ TẠO FILE WORD (.DOC) CHUẨN MICROSOFT WORD
  // ===========================================================================

  function buildWordBodyHtml(model) {
    const sections = model?.sections || [];
    if (sections.length === 0) {
      return `<p style="color:#64748b;">Chưa có dữ liệu nào được chọn để xuất.</p>`;
    }

    const rowBgMap = {
      success: "#ecfdf5",
      danger: "#fef2f2",
      summary: "#f1f5f9",
      info: "#eff6ff",
      muted: "#f8fafc",
      normal: "#ffffff",
    };

    return sections
      .map((sec, sIdx) => {
        const blocksHtml = sec.blocks
          .map((block) => {
            if (block.type === "chart") {
              const imgsHtml = (block.charts || [])
                .map(
                  (ch) => `
                  <div class="exp-chart-figure" style="margin:8px 0 14px; text-align:center;">
                    <img src="${ch.dataUrl}" alt="${expEscapeHtml(ch.caption)}" style="max-width:100%; height:auto; border:1px solid #cbd5e1; border-radius:6px;" />
                    <div style="font-size:11px; color:#475569; margin-top:4px; font-style:italic;">${expEscapeHtml(ch.caption)}</div>
                  </div>`,
                )
                .join("");
              return `
                <h3 style="margin:14px 0 6px; font-size:13px; color:#1e40af;">${expEscapeHtml(block.title)}</h3>
                <div class="exp-chart-grid">${imgsHtml}</div>`;
            }

            if (block.type === "kv") {
              const trs = block.rows
                .map(
                  (r) => `
                  <tr>
                    <td style="width:32%; font-weight:700; background:#f8fafc; color:#1e293b;">${expEscapeHtml(r[0])}</td>
                    <td style="color:#0f172a;">${expEscapeHtml(r[1])}</td>
                  </tr>`,
                )
                .join("");
              return `
                <h3 style="margin:14px 0 6px; font-size:13px; color:#1e40af;">${expEscapeHtml(block.title)}</h3>
                <table class="exp-doc-table">
                  <tbody>${trs}</tbody>
                </table>`;
            }

            const ths = block.columns
              .map((col) => `<th>${expEscapeHtml(col)}</th>`)
              .join("");
            const trs = block.rows
              .map((r, rIdx) => {
                const st = block.rowStyles?.[rIdx] || "normal";
                const bg = rowBgMap[st] || "#ffffff";
                const fw = st === "summary" ? "font-weight:700;" : "";
                const tds = r
                  .map(
                    (cell) =>
                      `<td style="background:${bg};${fw}">${expEscapeHtml(cell).replace(/\n/g, "<br/>")}</td>`,
                  )
                  .join("");
                return `<tr>${tds}</tr>`;
              })
              .join("");

            const footerRowHtml = block.footerText
              ? `<tr><td colspan="${block.columns.length}" class="exp-table-footer-cell" style="background:#eff6ff;color:#1e3a8a;font-weight:700;padding:8px 10px;border-top:2px solid #2563eb;">${expEscapeHtml(block.footerText)}</td></tr>`
              : "";

            return `
              <h3 style="margin:14px 0 6px; font-size:13px; color:#1e40af;">${expEscapeHtml(block.title)}</h3>
              <table class="exp-doc-table">
                <thead><tr>${ths}</tr></thead>
                <tbody>${trs}${footerRowHtml}</tbody>
              </table>`;
          })
          .join("");

        return `
          <section class="exp-doc-section" style="${sIdx > 0 ? "page-break-before: always;" : ""}">
            <h2 style="margin:0 0 10px; padding:8px 12px; background:#1e3a8a; color:#ffffff; font-size:15px; border-radius:4px;">
              ${expEscapeHtml(sec.title)}
            </h2>
            ${blocksHtml}
          </section>`;
      })
      .join("");
  }

  function generateWordDocHtml(model) {
    const bodyHtml = buildWordBodyHtml(model);
    return `\uFEFF<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>Báo cáo Học tập IUH Dashboard</title>
  <!--[if gte mso 9]>
  <xml>
    <w:WordDocument>
      <w:View>Print</w:View>
      <w:Zoom>100</w:Zoom>
    </w:WordDocument>
  </xml>
  <![endif]-->
  <style>
    @page { size: A4 landscape; margin: 1.2cm; }
    body {
      font-family: "Segoe UI", Arial, sans-serif;
      font-size: 11pt;
      color: #0f172a;
      background: #ffffff;
      line-height: 1.4;
    }
    .exp-doc-header {
      border-bottom: 2px solid #2563eb;
      padding-bottom: 8px;
      margin-bottom: 16px;
    }
    .exp-doc-header h1 {
      margin: 0 0 4px;
      font-size: 18pt;
      color: #1e3a8a;
    }
    .exp-doc-meta {
      font-size: 9.5pt;
      color: #475569;
    }
    .exp-doc-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 12px;
      font-size: 9.5pt;
    }
    .exp-doc-table th {
      background: #2563eb;
      color: #ffffff;
      border: 1px solid #cbd5e1;
      padding: 6px 8px;
      text-align: left;
      font-weight: 700;
    }
    .exp-doc-table td {
      border: 1px solid #cbd5e1;
      padding: 5px 8px;
      vertical-align: top;
      color: #0f172a;
    }
  </style>
</head>
<body>
  <div class="exp-doc-header">
    <h1>HỒ SƠ DỮ LIỆU HỌC TẬP SINH VIÊN IUH</h1>
    <div class="exp-doc-meta">
      Xuất từ IUH Alternative Dashboard • Thời gian: ${expEscapeHtml(model.generatedAt)} • Đợt LHP: ${expEscapeHtml(model.dotText)}
    </div>
  </div>
  ${bodyHtml}
</body>
</html>`;
  }

  function generateWordDocBlob(model) {
    const html = generateWordDocHtml(model);
    return new Blob([html], { type: "application/msword;charset=utf-8" });
  }

  function triggerFileDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
  }

  // ===========================================================================
  // GIAO DIỆN PREVIEW & ĐIỀU KHIỂN TAB XUẤT DỮ LIỆU
  // ===========================================================================

  function getSelectedExportOptions() {
    const chkGrades = document.getElementById("exp-chk-grades");
    const chkCtk = document.getElementById("exp-chk-ctk");
    const chkLhp = document.getElementById("exp-chk-lhp");
    const dotSelect = document.getElementById("exp-dot-select");
    return {
      includeGrades: chkGrades ? chkGrades.checked : true,
      includeCtk: chkCtk ? chkCtk.checked : true,
      includeLhp: chkLhp ? chkLhp.checked : true,
      selectedDot: dotSelect && dotSelect.value ? dotSelect.value : _exportState.selectedDot || "64",
    };
  }

  function updateExportStatusBadges(model) {
    const statusEl = document.getElementById("exp-data-status-bar");
    if (!statusEl) return;

    const gOk = Boolean(_exportState.gradeData?.semesters?.length);
    const cOk = Boolean(_exportState.ctkData?.ChuongTrinhHocKy?.length);
    const lhpCount =
      (model.lhpAnalysis?.regCount || 0) + (model.lhpAnalysis?.plannedScheduledCount || 0);

    const makeBadge = (ok, label, detail) => `
      <span class="exp-status-pill ${ok ? "ok" : "warn"}">
        ${ok ? "✅" : "⚠️"} <b>${expEscapeHtml(label)}:</b> ${expEscapeHtml(detail)}
      </span>`;

    statusEl.innerHTML = [
      makeBadge(
        gOk,
        "Kết quả học tập",
        gOk
          ? `${model.gradeAnalysis.totalUniqueCourses} môn (${model.gradeAnalysis.creditCurrent}/${model.gradeAnalysis.creditTotal} TC)`
          : "Chưa có dữ liệu",
      ),
      makeBadge(
        cOk,
        "Chương trình khung",
        cOk ? `${model.ctkAnalysis.doneCount}/${model.ctkAnalysis.totalCount} môn` : "Chưa có dữ liệu",
      ),
      makeBadge(
        lhpCount > 0,
        `Lịch học dự kiến (${model.dotText})`,
        lhpCount > 0
          ? `${model.lhpAnalysis.regCount} ĐK + ${model.lhpAnalysis.plannedScheduledCount} dự kiến`
          : "Chưa có lớp trên lịch",
      ),
    ].join("");
  }

  function renderExcelPreviewHtml(model) {
    const sections = model.sections || [];
    if (sections.length === 0) {
      return `<div class="exp-preview-empty">Vui lòng tích chọn ít nhất 1 phần dữ liệu ở trên để xem trước và xuất file.</div>`;
    }

    if (!sections.some((s) => s.id === _activePreviewSheetId)) {
      _activePreviewSheetId = sections[0].id;
    }

    const tabsHtml = sections
      .map(
        (s) => `
        <button
          type="button"
          class="exp-sheet-tab ${s.id === _activePreviewSheetId ? "active" : ""}"
          data-sheet-id="${expEscapeHtml(s.id)}"
        >
          📑 ${expEscapeHtml(s.sheetName)}
        </button>`,
      )
      .join("");

    const activeSection = sections.find((s) => s.id === _activePreviewSheetId) || sections[0];
    const blocksHtml = activeSection.blocks
      .map((block) => {
        if (block.type === "chart") {
          const imgsHtml = (block.charts || [])
            .map(
              (ch) => `
              <figure class="exp-chart-figure">
                <img src="${ch.dataUrl}" alt="${expEscapeHtml(ch.caption)}" class="exp-chart-img" />
                <figcaption>${expEscapeHtml(ch.caption)}</figcaption>
              </figure>`,
            )
            .join("");
          return `
            <div class="exp-sheet-block-title">${expEscapeHtml(block.title)}</div>
            <div class="exp-chart-grid">${imgsHtml}</div>`;
        }

        if (block.type === "kv") {
          const rowsHtml = block.rows
            .map(
              (r) => `
              <tr>
                <td class="exp-cell-key">${expEscapeHtml(r[0])}</td>
                <td>${expEscapeHtml(r[1])}</td>
              </tr>`,
            )
            .join("");
          return `
            <div class="exp-sheet-block-title">${expEscapeHtml(block.title)}</div>
            <div class="table-scroll">
              <table class="exp-excel-table">
                <thead><tr><th>Hạng mục</th><th>Giá trị / Chi tiết</th></tr></thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>`;
        }

        const ths = block.columns.map((c) => `<th>${expEscapeHtml(c)}</th>`).join("");
        const rowsHtml = block.rows
          .map((r, rIdx) => {
            const st = block.rowStyles?.[rIdx] || "normal";
            const tds = r
              .map((cell) => `<td>${expEscapeHtml(cell).replace(/\n/g, "<br/>")}</td>`)
              .join("");
            return `<tr class="exp-row-${expEscapeHtml(st)}">${tds}</tr>`;
          })
          .join("");

        const footerRowHtml = block.footerText
          ? `<tr><td colspan="${block.columns.length}" class="exp-table-footer-cell">${expEscapeHtml(block.footerText)}</td></tr>`
          : "";

        return `
          <div class="exp-sheet-block-title">${expEscapeHtml(block.title)}</div>
          <div class="table-scroll">
            <table class="exp-excel-table">
              <thead><tr>${ths}</tr></thead>
              <tbody>${rowsHtml}${footerRowHtml}</tbody>
            </table>
          </div>`;
      })
      .join("");

    return `
      <div class="exp-sheet-tabs-bar">${tabsHtml}</div>
      <div class="exp-sheet-banner">${expEscapeHtml(activeSection.title)}</div>
      ${blocksHtml}
    `;
  }

  function renderExportPreview() {
    const container = document.getElementById("export-preview-body");
    if (!container) return;

    const opts = getSelectedExportOptions();
    const model = buildExportModel(opts);
    updateExportStatusBadges(model);

    if (_previewMode === "word") {
      container.innerHTML = `
        <div class="exp-word-paper">
          <div class="exp-doc-header">
            <h1>HỒ SƠ DỮ LIỆU HỌC TẬP SINH VIÊN IUH</h1>
            <div class="exp-doc-meta">
              Thời gian: ${expEscapeHtml(model.generatedAt)} &bull; Đợt LHP: ${expEscapeHtml(model.dotText)}
            </div>
          </div>
          ${buildWordBodyHtml(model)}
        </div>`;
    } else {
      container.innerHTML = renderExcelPreviewHtml(model);
      container.querySelectorAll(".exp-sheet-tab").forEach((btn) => {
        btn.addEventListener("click", () => {
          _activePreviewSheetId = btn.getAttribute("data-sheet-id") || "overview";
          renderExportPreview();
        });
      });
    }
  }

  function populateExportDotSelect(selectedDot) {
    const dotSelect = document.getElementById("exp-dot-select");
    if (!dotSelect) return;
    const dots =
      typeof getDanhSachDotDangKy === "function"
        ? getDanhSachDotDangKy()
        : [{ value: String(selectedDot || "64"), text: `Đợt ${selectedDot || "64"}` }];

    dotSelect.innerHTML = dots
      .map(
        (d) =>
          `<option value="${expEscapeHtml(d.value)}" ${String(d.value) === String(selectedDot) ? "selected" : ""}>${expEscapeHtml(d.text)}</option>`,
      )
      .join("");
  }

  async function loadExportStateFromStorage() {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    const stored = await new Promise((resolve) =>
      chrome.storage.local.get(
        [
          "iuh_grade_data",
          "iuh_ctk_data",
          "iuh_lhp_selected_dot",
          "iuh_lhp_data_by_dot",
          "iuh_lhp_data",
          "iuh_lhp_planned_by_dot",
          "iuh_lhp_class_detail_cache",
          "iuh_lhp_custom_rates_by_dot",
          "iuh_lhp_lt_th_overrides",
        ],
        resolve,
      ),
    );

    _exportState.gradeData = stored.iuh_grade_data || global.getGlobalDashboardData?.() || null;
    _exportState.ctkData = stored.iuh_ctk_data || global.getPortalCtkData?.() || null;
    _exportState.lhpDataByDot = stored.iuh_lhp_data_by_dot || {};
    _exportState.plannedByDot = stored.iuh_lhp_planned_by_dot || {};
    _exportState.classDetailCache = stored.iuh_lhp_class_detail_cache || {};
    _exportState.customRatesByDot = stored.iuh_lhp_custom_rates_by_dot || {};
    _exportState.ltThOverrides = stored.iuh_lhp_lt_th_overrides || {};

    if (
      stored.iuh_lhp_selected_dot &&
      typeof getDanhSachDotDangKy === "function" &&
      getDanhSachDotDangKy().some((d) => String(d.value) === String(stored.iuh_lhp_selected_dot))
    ) {
      _exportState.selectedDot = String(stored.iuh_lhp_selected_dot);
    } else if (Object.keys(_exportState.lhpDataByDot).length > 0) {
      _exportState.selectedDot = Object.keys(_exportState.lhpDataByDot)[0];
    }

    if (
      Array.isArray(stored.iuh_lhp_data) &&
      stored.iuh_lhp_data.length > 0 &&
      !_exportState.lhpDataByDot[_exportState.selectedDot]
    ) {
      _exportState.lhpDataByDot[_exportState.selectedDot] = {
        rows: stored.iuh_lhp_data,
        schedules: [],
      };
    }

    populateExportDotSelect(_exportState.selectedDot);
    syncDkhpCachesFromExportState();
  }

  function syncDkhpCachesFromExportState() {
    try {
      if (typeof _ctkCache !== "undefined" && !_ctkCache && _exportState.ctkData) {
        _ctkCache = _exportState.ctkData;
        if (typeof buildCtkIndex === "function") buildCtkIndex(_ctkCache);
      }
      if (typeof _lhpDataByDotCache !== "undefined") {
        _lhpDataByDotCache = { ..._exportState.lhpDataByDot, ..._lhpDataByDotCache };
      }
      if (typeof _lhpCustomRatesByDot !== "undefined") {
        _lhpCustomRatesByDot = { ..._exportState.customRatesByDot, ..._lhpCustomRatesByDot };
      }
      if (typeof _lhpLtThSplitOverrides !== "undefined") {
        _lhpLtThSplitOverrides = { ..._exportState.ltThOverrides, ..._lhpLtThSplitOverrides };
      }
    } catch (_) {}
  }

  async function syncAllDataForExport() {
    const btn = document.getElementById("btn-export-refresh-all");
    const feedback = document.getElementById("exp-sync-feedback");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="icon">⏳</span> Đang đồng bộ...`;
    }
    if (feedback) {
      feedback.style.display = "block";
      feedback.textContent = "⏳ Đang đồng bộ Bảng điểm, Chương trình khung và Lịch học dự kiến...";
    }

    const opts = getSelectedExportOptions();
    const notes = [];

    try {
      if (typeof fetchAndProcessGrades === "function") {
        const gRes = await fetchAndProcessGrades();
        if (gRes && typeof gRes === "object") {
          _exportState.gradeData = gRes;
          notes.push("Bảng điểm: Đã cập nhật mới");
        } else {
          notes.push("Bảng điểm: Dùng dữ liệu đã lưu (cần đăng nhập sv.iuh.edu.vn để cập nhật mới)");
        }
      }

      if (typeof fetchChuongTrinhKhung === "function") {
        const cRes = await fetchChuongTrinhKhung();
        if (cRes) {
          _exportState.ctkData = cRes;
          if (typeof chrome !== "undefined" && chrome.storage?.local) {
            chrome.storage.local.set({ iuh_ctk_data: cRes });
          }
          notes.push("CTK: Đã cập nhật mới");
        } else {
          notes.push("CTK: Dùng dữ liệu đã lưu (cần đăng nhập dkhp.iuh.edu.vn để cập nhật mới)");
        }
      }

      if (typeof fetchFullLhpDataForDot === "function") {
        const lRes = await fetchFullLhpDataForDot(opts.selectedDot, null, true);
        if (lRes && Array.isArray(lRes.rows)) {
          _exportState.lhpDataByDot[opts.selectedDot] = lRes;
          if (typeof chrome !== "undefined" && chrome.storage?.local) {
            chrome.storage.local.set({
              iuh_lhp_data_by_dot: _exportState.lhpDataByDot,
              iuh_lhp_data: lRes.rows,
            });
          }
          notes.push(`LHP (${getDotLabel(opts.selectedDot)}): Đã cập nhật ${lRes.rows.length} môn`);
        } else {
          notes.push(`LHP (${getDotLabel(opts.selectedDot)}): Dùng dữ liệu đã lưu`);
        }
      }

      await loadExportStateFromStorage();
      renderExportPreview();
      if (feedback) {
        feedback.textContent = `✅ Hoàn tất: ${notes.join(" • ")}`;
      }
    } catch (err) {
      console.error("[Export] Lỗi đồng bộ:", err);
      if (feedback) {
        feedback.textContent = "⚠️ Có lỗi trong lúc đồng bộ. Đang hiển thị dữ liệu đã lưu gần nhất.";
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `<span class="icon">🔄</span> Đồng bộ dữ liệu mới nhất`;
      }
    }
  }

  function bindExportTabEvents() {
    if (_exportBound) return;
    _exportBound = true;

    ["exp-chk-grades", "exp-chk-ctk", "exp-chk-lhp"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", renderExportPreview);
    });

    const dotSelect = document.getElementById("exp-dot-select");
    if (dotSelect) {
      dotSelect.addEventListener("change", () => {
        _exportState.selectedDot = dotSelect.value;
        renderExportPreview();
      });
    }

    document.querySelectorAll(".exp-preview-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".exp-preview-mode-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        _previewMode = btn.getAttribute("data-mode") || "excel";
        renderExportPreview();
      });
    });

    const btnRefresh = document.getElementById("btn-export-refresh-all");
    if (btnRefresh) {
      btnRefresh.addEventListener("click", syncAllDataForExport);
    }

    const buildFilename = (ext) => {
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
        d.getDate(),
      ).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(
        2,
        "0",
      )}`;
      return `IUH_DuLieuHocTap_${stamp}.${ext}`;
    };

    const btnXlsx = document.getElementById("btn-export-xlsx");
    if (btnXlsx) {
      btnXlsx.addEventListener("click", () => {
        const opts = getSelectedExportOptions();
        const model = buildExportModel(opts);
        if (model.sections.length === 0) {
          alert("Vui lòng tích chọn ít nhất 1 mục dữ liệu để xuất file Excel.");
          return;
        }
        const blob = generateXlsxBlob(model);
        triggerFileDownload(blob, buildFilename("xlsx"));
      });
    }

    const btnDoc = document.getElementById("btn-export-doc");
    if (btnDoc) {
      btnDoc.addEventListener("click", () => {
        const opts = getSelectedExportOptions();
        const model = buildExportModel(opts);
        if (model.sections.length === 0) {
          alert("Vui lòng tích chọn ít nhất 1 mục dữ liệu để xuất file Word.");
          return;
        }
        const blob = generateWordDocBlob(model);
        triggerFileDownload(blob, buildFilename("doc"));
      });
    }
  }

  async function loadExportTab() {
    bindExportTabEvents();
    await loadExportStateFromStorage();
    renderExportPreview();
  }

  global.loadExportTab = loadExportTab;
  global.IUHExporter = {
    analyzeGradeData,
    buildCtkExportData,
    buildLhpExportData,
    buildExportModel,
    generateXlsxUint8Array,
    generateXlsxBlob,
    generateWordDocHtml,
    generateWordDocBlob,
    setExportStateForTest: (state) => {
      _exportState = { ..._exportState, ...state };
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
