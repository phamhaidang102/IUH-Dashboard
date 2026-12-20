// dashboard/portal.js
"use strict";

let globalDashboardData = null;
let progressState = { current: 0, total: 130 };
let isSyncing = false;
let _portalCtkData = null;
let _lastGradeCalcState = null;

// — Hex defaults cho bảng màu mới (tự do, không giới hạn bởi 11 màu cũ)
const GOOGLE_COLORS = {
  "ly-thuyet": "#616161",
  "thuc-hanh": "#33b679",
  "truc-tuyen": "#039be5",
  thi: "#f6bf26",
  "tam-ngung": "#d50000",
};

const GC_PRESETS_PORTAL = [
  "#d50000",
  "#e67c73",
  "#f4511e",
  "#ef6c00",
  "#f6bf26",
  "#e4c441",
  "#33b679",
  "#0b8043",
  "#7cb342",
  "#039be5",
  "#3f51b5",
  "#7986cb",
  "#8e24aa",
  "#616161",
  "#795548",
  "#a79b8e",
  "#ad1457",
  "#f48fb1",
  "#9c27b0",
  "#00acc1",
  "#558b2f",
  "#f57f17",
];

const TIET_TIME = {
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
  17: "21:30",
  18: "22:20",
};

function $(id) {
  return document.getElementById(id);
}

function formatDiem(value, digits = 2) {
  return value !== null && value !== undefined && !isNaN(value)
    ? Number(value).toFixed(digits)
    : "-";
}

function scoreClassName(value) {
  if (value === "" || value === null || value === undefined) return "";
  const num = typeof value === "number" ? value : parseFloat(value);
  if (isNaN(num)) return "";
  return num <= 5 ? "score-low" : "score-normal";
}

function setScoreColorClass(el, value) {
  if (!el) return;
  el.classList.remove("score-low", "score-normal");
  const cls = scoreClassName(value);
  if (cls) el.classList.add(cls);
}

function setGradeLetterClass(el, chu) {
  if (!el) return;
  el.classList.remove("grade-a", "grade-b", "grade-c", "grade-d", "grade-f");
  switch (chu) {
    case "A+":
    case "A":
      el.classList.add("grade-a");
      break;
    case "B+":
    case "B":
      el.classList.add("grade-b");
      break;
    case "C+":
    case "C":
      el.classList.add("grade-c");
      break;
    case "D+":
    case "D":
      el.classList.add("grade-d");
      break;
    default:
      el.classList.add("grade-f");
      break;
  }
}

function roundGPA(sumDiem, tongTC) {
  if (!tongTC) return "0.00";
  return (Math.round((sumDiem / tongTC) * 100) / 100).toFixed(2);
}

function getXepLoaiHocLuc(gpa4) {
  if (gpa4 >= 3.6) return "Xuất sắc";
  if (gpa4 >= 3.2) return "Giỏi";
  if (gpa4 >= 2.5) return "Khá";
  if (gpa4 >= 2.0) return "Trung bình";
  if (gpa4 >= 1.0) return "Yếu";
  return "Kém";
}

function quyDoiHeChuVaHe4(diem10, isTotNghiep = false) {
  if (diem10 === null || diem10 === undefined || isNaN(diem10)) {
    return { chu: "", he4: null, xepLoai: "", isDat: false };
  }

  if (isTotNghiep && diem10 < 5.0)
    return { chu: "F", he4: 0.0, xepLoai: "Chưa đạt", isDat: false };
  if (diem10 >= 9.0)
    return { chu: "A+", he4: 4.0, xepLoai: "Xuất sắc", isDat: true };
  if (diem10 >= 8.5)
    return { chu: "A", he4: 3.8, xepLoai: "Giỏi", isDat: true };
  if (diem10 >= 8.0)
    return { chu: "B+", he4: 3.5, xepLoai: "Khá", isDat: true };
  if (diem10 >= 7.0) return { chu: "B", he4: 3.0, xepLoai: "Khá", isDat: true };
  if (diem10 >= 6.5)
    return { chu: "C+", he4: 2.5, xepLoai: "Trung bình", isDat: true };
  if (diem10 >= 5.5)
    return { chu: "C", he4: 2.0, xepLoai: "Trung bình", isDat: true };
  if (diem10 >= 5.0)
    return { chu: "D+", he4: 1.5, xepLoai: "Trung bình yếu", isDat: true };
  if (diem10 >= 4.0)
    return { chu: "D", he4: 1.0, xepLoai: "Trung bình yếu", isDat: true };
  return { chu: "F", he4: 0.0, xepLoai: "Kém", isDat: false };
}

function roundHalfUp1(val) {
  if (val === null || isNaN(val)) return null;
  return Math.floor(val * 10 + 0.5 + 1e-9) / 10;
}

function tinhDiemTongKet({
  tkVals,
  thVals,
  diemGK,
  diemThi,
  soTC,
  isTotNghiep,
  isThucHanhThuan,
  isTichHop,
}) {
  const diemTK_TongKet =
    tkVals.length > 0
      ? lamTronDiemIUH(tkVals.reduce((a, b) => a + b, 0) / tkVals.length)
      : null;
  const diemTH_TongKet =
    thVals.length > 0
      ? lamTronDiemIUH(thVals.reduce((a, b) => a + b, 0) / thVals.length)
      : null;

  if (isTotNghiep) {
    return diemThi !== null ? diemThi : null;
  }

  if (isThucHanhThuan) {
    // Ràng buộc: môn thực hành thuần mà TH < 3 → tính bằng 0 (rớt)
    if (diemTH_TongKet !== null && diemTH_TongKet < 3.0) return 0.0;
    return diemTH_TongKet;
  }

  if (isTichHop) {
    const diemLT =
      diemThi !== null && diemThi < 3.0
        ? diemThi
        : lamTronDiemIUH(
            0.5 * (diemThi || 0) +
              0.3 * (diemGK || 0) +
              0.2 * (diemTK_TongKet || 0),
          );

    if (
      (diemTH_TongKet !== null && diemTH_TongKet < 3.0) ||
      diemLT === 0 ||
      diemTH_TongKet === 0
    ) {
      return 0.0;
    }
    if (diemTH_TongKet !== null && diemThi !== null) {
      const j_lt = soTC > 1 ? soTC - 1 : 1;
      const j_th = 1;
      return roundHalfUp1((diemLT * j_lt + diemTH_TongKet * j_th) / soTC);
    }
    return null;
  }

  if (diemThi !== null && diemThi < 3.0) return diemThi;
  if (diemThi !== null && diemGK !== null && diemTK_TongKet !== null) {
    return roundHalfUp1(0.5 * diemThi + 0.3 * diemGK + 0.2 * diemTK_TongKet);
  }

  return null;
}

function resetProgressText() {
  const val = $("val-tin-chi");
  const lbl = $("lbl-tin-chi");
  if (!val || !lbl) return;
  val.innerText = `${progressState.current}/${progressState.total}`;
  val.style.color = "#f8fafc";
  lbl.innerText = "Tín chỉ";
}

function updateProgressDisplay() {
  const circleCurrent = $("svg-circle-current");
  if (!circleCurrent) return;
  const percent = progressState.total
    ? Math.min(progressState.current / progressState.total, 1)
    : 0;
  circleCurrent.style.strokeDashoffset =
    2 * Math.PI * 35 - percent * (2 * Math.PI * 35);
  resetProgressText();
}

function renderProgressChart(creditInfo) {
  progressState.current = creditInfo ? creditInfo.current : 0;
  progressState.total = creditInfo ? creditInfo.total : 130;

  const circleTotal = $("svg-circle-total");
  const circleCurrent = $("svg-circle-current");
  if (!circleTotal || !circleCurrent) return;

  const C_OUTER = 2 * Math.PI * 50;
  const C_INNER = 2 * Math.PI * 35;

  circleTotal.style.strokeDasharray = C_OUTER;
  circleTotal.style.strokeDashoffset = 0;
  circleCurrent.style.strokeDasharray = C_INNER;
  circleCurrent.style.strokeDashoffset = C_INNER;

  updateProgressDisplay();

  circleTotal.onmouseenter = () => {
    const val = $("val-tin-chi");
    const lbl = $("lbl-tin-chi");
    if (!val || !lbl) return;
    val.innerText = progressState.total;
    val.style.color = "#00a8ff";
    lbl.innerText = "Tổng TC";
  };

  circleCurrent.onmouseenter = () => {
    const val = $("val-tin-chi");
    const lbl = $("lbl-tin-chi");
    if (!val || !lbl) return;
    const percent = progressState.total
      ? Math.min(progressState.current / progressState.total, 1)
      : 0;
    val.innerText = `${(percent * 100).toFixed(1)}%`;
    val.style.color = "#32cd32";
    lbl.innerText = "Hoàn thành";
  };

  circleTotal.onmouseleave = resetProgressText;
  circleCurrent.onmouseleave = resetProgressText;
}

function buildScoreInputCell(value, extraClass) {
  const v = value !== null && value !== undefined ? value : "";
  const classes = ["edit-input", extraClass, scoreClassName(v)]
    .filter(Boolean)
    .join(" ");
  return `<td class="text-center" style="padding: 4px;">
        <input type="number" min="0" max="10" step="0.1" class="${classes}" value="${v}" data-ori-val="${v}">
    </td>`;
}

function buildSubjectRow(sub, semIndex) {
  const tr = document.createElement("tr");
  tr.className = sub.isInProgress ? "subject-row in-progress-row" : "subject-row";
  tr.dataset.semIdx = semIndex;
  tr.dataset.mahp = sub.maHP;
  tr.dataset.tenhp = sub.tenHP || "";
  tr.dataset.tc = sub.soTC;
  tr.dataset.excluded = sub.isExcludedFromGPA;
  tr.dataset.istichhop = sub.isTichHop;
  tr.dataset.isthuchanhthuan = sub.isThucHanhThuan;
  tr.dataset.istotnghiep = sub.isTotNghiep;
  if (sub.isInProgress) {
    tr.dataset.inprogress = "true";
  }

  const tkHtml = Array.from({ length: 6 }, (_, i) =>
    buildScoreInputCell(
      sub.tk && sub.tk[i] !== undefined ? sub.tk[i] : null,
      "tk-input",
    ),
  ).join("");
  const thHtml = Array.from({ length: 4 }, (_, i) =>
    buildScoreInputCell(
      sub.th && sub.th[i] !== undefined ? sub.th[i] : null,
      "th-input",
    ),
  ).join("");

  const isPendingNoScore =
    Boolean(sub.isInProgress) &&
    (sub.diem10 === null || sub.diem10 === undefined || isNaN(sub.diem10));
  const inProgressBadgeHtml = sub.isInProgress
    ? ' <span class="badge-in-progress" title="Môn đang học từ Lớp học phần — nhập điểm vào các ô để mô phỏng GPA">Đang học</span>'
    : "";
  const datCellHtml = isPendingNoScore
    ? '<span class="cell-pending-dash" title="Chưa có điểm — nhập điểm để mô phỏng">—</span>'
    : sub.isDat
      ? '<span style="color: var(--success);">✅</span>'
      : '<span style="color: var(--danger);">❌</span>';

  tr.innerHTML = `
        <td>${escapeGradHtml(sub.maHP)}</td>
        <td class="font-medium">${escapeGradHtml(sub.tenHP)}${inProgressBadgeHtml}${sub.isExcludedFromGPA ? '<br><span style="font-size: 10px; color: var(--text-muted);">(Không tính GPA)</span>' : ""}</td>
        <td class="text-center font-bold">${sub.soTC}</td>
        ${tkHtml}
        ${thHtml}
        ${buildScoreInputCell(sub.diemGK, "gk-input")}
        ${buildScoreInputCell(sub.diemThi, "ck-input")}
        <td class="text-center font-bold cell-he10">${formatDiem(sub.diem10)}</td>
        <td class="text-center font-bold cell-he4">${formatDiem(sub.diem4)}</td>
        <td class="text-center font-bold cell-chu">${escapeGradHtml(sub.diemChu || "-")}</td>
        <td class="text-center font-medium cell-xl">${escapeGradHtml(sub.xepLoai || "-")}</td>
        <td class="text-center cell-dat">${datCellHtml}</td>
    `;

  setScoreColorClass(tr.querySelector(".cell-he10"), sub.diem10);
  setScoreColorClass(tr.querySelector(".cell-he4"), sub.diem10);
  setGradeLetterClass(tr.querySelector(".cell-chu"), sub.diemChu);

  tr.querySelectorAll(".edit-input").forEach((inp) => {
    inp.addEventListener("keydown", (e) => {
      if (e.key === "-" || e.key === "+" || e.key === "e" || e.key === "E") {
        e.preventDefault();
      }
    });
    inp.addEventListener("paste", (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData("text") || "";
      if (/[-+eE]/.test(text) || parseFloat(text) < 0) {
        e.preventDefault();
      }
    });
    inp.addEventListener("input", () => {
      if (inp.value.includes("-")) {
        inp.value = inp.value.replace(/-/g, "");
      }
      const parsed = parseFloat(inp.value);
      if (!isNaN(parsed) && parsed < 0) {
        inp.value = "0";
      }
      simulateRowCalculation(tr);
    });
  });

  return tr;
}

let _renderedSemesters = [];
let _pendingEnrolledCourses = [];

function parseSemesterYearTermKey(label) {
  const s = String(label || "").trim();
  const yr = s.match(/(\d{4})[\s\-–_]+(\d{4})/);
  const hk = s.match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
  if (!yr || !hk) return "";
  return `${yr[1]}-${yr[2]}|${hk[1]}`;
}

function mergeEnrolledPendingCourses(semesters, enrolledCurrent) {
  const merged = (semesters || []).map((sem) => ({
    ...sem,
    subjects: Array.isArray(sem.subjects) ? [...sem.subjects] : [],
  }));
  const pendingCourses = [];

  const courses = Array.isArray(enrolledCurrent?.courses)
    ? enrolledCurrent.courses
    : [];
  if (courses.length === 0) {
    return { semesters: merged, pendingCourses };
  }

  const targetKey = parseSemesterYearTermKey(enrolledCurrent.dotLabel);
  let targetSem = targetKey
    ? merged.find(
        (s) =>
          !String(s.semesterName || "").startsWith("📌") &&
          parseSemesterYearTermKey(s.semesterName) === targetKey,
      )
    : null;

  if (!targetSem && enrolledCurrent.dotLabel) {
    targetSem = {
      semesterName: formatSemesterDisplayName(enrolledCurrent.dotLabel),
      subjects: [],
      summary: {},
    };
    merged.push(targetSem);
  }

  if (!targetSem) {
    return { semesters: merged, pendingCourses };
  }

  const existingCodes = new Set();
  const existingPrefix10 = new Set();
  const existingNames = new Set();

  targetSem.subjects.forEach((sub) => {
    const code = String(sub.maHP || "").trim();
    if (code) {
      existingCodes.add(code);
      if (code.length >= 10) existingPrefix10.add(code.slice(0, 10));
    }
    const norm = normalizeSubjectNameSimple(sub.tenHP || "");
    if (norm) existingNames.add(norm);
  });

  courses.forEach((c) => {
    const maLHP = String(c.maLHP || "").trim();
    const prefix10 = maLHP.length >= 10 ? maLHP.slice(0, 10) : "";
    const normName = normalizeSubjectNameSimple(c.tenHP || "");

    const alreadyInTable =
      (maLHP && existingCodes.has(maLHP)) ||
      (prefix10 && existingPrefix10.has(prefix10)) ||
      (normName && existingNames.has(normName));

    if (alreadyInTable) return;

    const pendingSub = {
      maHP: maLHP || "Đang học",
      tenHP: c.tenHP,
      soTC: Number.isFinite(c.soTC) ? c.soTC : 0,
      isExcludedFromGPA: Boolean(c.isExcludedFromGPA),
      isTotNghiep: Boolean(c.isTotNghiep),
      isTichHop: false,
      isThucHanhThuan: false,
      tk: [null, null, null, null, null, null],
      th: [null, null, null, null],
      diemGK: null,
      diemThi: null,
      diem10: null,
      diem4: null,
      diemChu: "",
      xepLoai: "Đang học",
      isDat: false,
      isInProgress: true,
    };

    targetSem.subjects.push(pendingSub);
    pendingCourses.push(pendingSub);

    if (maLHP) {
      existingCodes.add(maLHP);
      if (prefix10) existingPrefix10.add(prefix10);
    }
    if (normName) existingNames.add(normName);
  });

  return { semesters: merged, pendingCourses };
}

function renderSemesters(semesters) {
  const tbody = $("grade-table-body");
  if (!tbody) return;

  semesters.forEach((sem, semIndex) => {
    if (!sem.subjects || !sem.subjects.length) return;

    const rawSemName = String(sem.semesterName || "");
    const displaySemName = rawSemName.startsWith("📌")
      ? rawSemName
      : formatSemesterDisplayName(rawSemName);
    const header = document.createElement("tr");
    header.innerHTML = `<td colspan="20" style="background: rgba(59, 130, 246, 0.1); color: var(--primary); font-weight: bold;">📚 ${escapeGradHtml(displaySemName)}</td>`;
    tbody.appendChild(header);

    sem.subjects.forEach((sub) =>
      tbody.appendChild(buildSubjectRow(sub, semIndex)),
    );

    const summary = document.createElement("tr");
    summary.innerHTML = `
            <td colspan="20" style="background-color: rgba(255,255,255,0.02); padding: 16px 24px; border-bottom: 2px solid var(--border-color);">
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 13.5px; color: var(--text-muted);">
                    <div><span style="color: var(--text-main);">TB Học kỳ (Hệ 10):</span> <strong class="text-orange" id="sem-gpa10-${semIndex}">--</strong></div>
                    <div><span style="color: var(--text-main);">TB Học kỳ (Hệ 4):</span> <strong class="text-orange" id="sem-gpa4-${semIndex}">--</strong></div>
                    <div><span style="color: var(--text-main);">TB Tích lũy (Hệ 10):</span> <strong class="text-orange" id="cum-gpa10-${semIndex}">--</strong></div>
                    <div><span style="color: var(--text-main);">TB Tích lũy (Hệ 4):</span> <strong class="text-orange" id="cum-gpa4-${semIndex}">--</strong></div>
                </div>
            </td>`;
    tbody.appendChild(summary);
  });
}

function renderDashboard(data) {
  const tbody = $("grade-table-body");
  if (!tbody || !data) return;
  tbody.innerHTML = "";
  renderProgressChart(data.creditInfo);
  const merged = mergeEnrolledPendingCourses(
    data.semesters || [],
    data.enrolledCurrent,
  );
  _renderedSemesters = merged.semesters;
  _pendingEnrolledCourses = merged.pendingCourses;
  renderSemesters(_renderedSemesters);
  recalculateOverallGPA();
}

/**
 * Liên thông từ tab Lịch học dự kiến sang Bảng điểm:
 * Tạo/cập nhật Học kỳ giả lập trong Bảng điểm để người dùng nhập thử điểm mục tiêu và tính trước GPA Tích lũy.
 */
window.pushPlannedCoursesToGradeSimulator = function (
  dotId,
  dotText,
  plannedList = [],
  regRows = []
) {
  if (!globalDashboardData) {
    globalDashboardData = {
      creditInfo: { current: 0, total: 150 },
      semesters: [],
    };
  }
  if (!Array.isArray(globalDashboardData.semesters)) {
    globalDashboardData.semesters = [];
  }

  const simSemesterName = `📌 Dự kiến — ${dotText}`;
  const subjects = [];
  const seenCodes = new Set();

  const addSubject = (code, name, soTC, isTichHop, isThucHanhThuan) => {
    const cleanCode = String(code || "").trim();
    if (!cleanCode || seenCodes.has(cleanCode)) return;
    seenCodes.add(cleanCode);

    const nameNorm = (name || "").toLowerCase();
    const isExcluded =
      nameNorm.includes("giáo dục thể chất") ||
      nameNorm.includes("giáo dục quốc phòng") ||
      nameNorm.includes("tiếng anh") ||
      nameNorm.includes("anh văn");

    subjects.push({
      maHP: cleanCode,
      tenHP: `${name || "(Môn dự kiến)"} [Mô phỏng]`,
      soTC: parseInt(soTC || 0, 10) || 2,
      tk: [8.0, 8.0, null, null, null, null],
      th: isTichHop || isThucHanhThuan ? [8.0, null, null, null] : [],
      diemGK: 8.0,
      diemThi: 8.0,
      diem10: 8.0,
      diem4: 3.5,
      diemChu: "B+",
      xepLoai: "Khá",
      isDat: true,
      isExcludedFromGPA: isExcluded,
      isTichHop: Boolean(isTichHop),
      isThucHanhThuan: Boolean(isThucHanhThuan),
      isTotNghiep: false,
    });
  };

  // 1. Ưu tiên các môn Đã ĐK chính thức (regRows) trước
  const regSubjectKeys = new Set();
  regRows.forEach((r) => {
    const code = String(r.MaLopHocPhan || r.MaLHP || "").trim();
    const maMH = String(r.MaMonHoc || "").trim();
    const maHP10 = String(
      r.MaHocPhan || (code.length >= 10 ? code.substring(0, 10) : "")
    ).trim();
    if (code) regSubjectKeys.add(code);
    if (maMH) regSubjectKeys.add(maMH);
    if (maHP10) regSubjectKeys.add(maHP10);
    if (code.length >= 10) regSubjectKeys.add(code.substring(0, 10));
    if (code.length >= 10) regSubjectKeys.add(code.substring(4, 10));
    const soTC = parseInt(r.SoTinChi || r.SoTC || r.DVHT || 0, 10) || 0;
    const hasTH = r.MaNhomThucHanh != null && Number(r.MaNhomThucHanh) > 0;
    addSubject(
      maHP10 || code || maMH,
      r.TenMonHoc,
      soTC,
      hasTH && soTC > 1,
      hasTH && soTC === 1
    );
  });

  // 2. Thêm các môn Dự kiến (plannedList) CHƯA có trong danh sách chính thức
  plannedList.forEach((p) => {
    const pCode = String(p.maLHP || p.maHocPhan || p.maMonHoc || "").trim();
    const pMaMH = String(p.maMonHoc || "").trim();
    const pMaHP = String(p.maHocPhan || "").trim();
    if (
      (pCode && regSubjectKeys.has(pCode)) ||
      (pMaMH && regSubjectKeys.has(pMaMH)) ||
      (pMaHP && regSubjectKeys.has(pMaHP))
    ) {
      return; // Bỏ qua môn đã có trong danh sách chính thức để tránh nhân đôi tín chỉ
    }
    const pSimCode =
      pMaHP || (pCode.length >= 10 ? pCode.substring(0, 10) : pCode || pMaMH);
    const tcLT = Number(p.tcLT ?? p.soTC ?? 0);
    const tcTH = Number(p.tcTH ?? 0);
    addSubject(
      pSimCode,
      p.tenMonHoc,
      p.soTC,
      tcLT > 0 && tcTH > 0,
      tcLT === 0 && tcTH > 0
    );
  });

  // Thay thế học kỳ mô phỏng cũ của cùng đợt (nếu có) hoặc thêm vào cuối bảng điểm
  const existingIdx = globalDashboardData.semesters.findIndex(
    (s) => s.semesterName === simSemesterName
  );
  if (existingIdx >= 0) {
    globalDashboardData.semesters[existingIdx].subjects = subjects;
  } else {
    globalDashboardData.semesters.push({
      semesterName: simSemesterName,
      subjects,
    });
  }

  renderDashboard(globalDashboardData);
  // Kích hoạt tính lại điểm tổng kết cho các dòng mô phỏng
  document.querySelectorAll("tr.subject-row").forEach((tr) => {
    if (tr.innerText.includes("[Mô phỏng]")) {
      simulateRowCalculation(tr);
    }
  });

  // Chuyển sang tab Kết quả học tập và cuộn xuống cuối bảng điểm
  const navGrades = document.getElementById("nav-grades");
  if (navGrades) navGrades.click();
  setTimeout(() => {
    const tbody = $("grade-table-body");
    if (tbody && tbody.lastElementChild) {
      tbody.lastElementChild.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, 150);
};

function simulateRowCalculation(tr) {
  const readInputs = (selector) =>
    Array.from(tr.querySelectorAll(selector))
      .map((inp) => parseFloat(inp.value))
      .filter((v) => !isNaN(v));

  const gkInput = tr.querySelector(".gk-input");
  const ckInput = tr.querySelector(".ck-input");

  const diemGK =
    gkInput && !isNaN(parseFloat(gkInput.value))
      ? parseFloat(gkInput.value)
      : null;
  const diemThi =
    ckInput && !isNaN(parseFloat(ckInput.value))
      ? parseFloat(ckInput.value)
      : null;

  const diem10 = tinhDiemTongKet({
    tkVals: readInputs(".tk-input"),
    thVals: readInputs(".th-input"),
    diemGK,
    diemThi,
    soTC: parseInt(tr.dataset.tc, 10),
    isTotNghiep: tr.dataset.istotnghiep === "true",
    isThucHanhThuan: tr.dataset.isthuchanhthuan === "true",
    isTichHop: tr.dataset.istichhop === "true",
  });

  const quyDoi =
    diem10 !== null
      ? quyDoiHeChuVaHe4(diem10, tr.dataset.istotnghiep === "true")
      : { chu: "", he4: null, xepLoai: "", isDat: false };

  let isRowModified = false;
  tr.querySelectorAll(".edit-input").forEach((inp) => {
    if (inp.value !== inp.getAttribute("data-ori-val")) {
      isRowModified = true;
    }
    setScoreColorClass(inp, inp.value);
  });

  if (isRowModified) tr.classList.add("modified-row");
  else tr.classList.remove("modified-row");

  const he10Cell = tr.querySelector(".cell-he10");
  const he4Cell = tr.querySelector(".cell-he4");
  const chuCell = tr.querySelector(".cell-chu");
  const xlCell = tr.querySelector(".cell-xl");
  const datCell = tr.querySelector(".cell-dat");

  const isPendingNoScore =
    diem10 === null && tr.dataset.inprogress === "true";

  if (he10Cell) he10Cell.innerText = formatDiem(diem10);
  if (he4Cell) he4Cell.innerText = formatDiem(quyDoi.he4);
  if (chuCell) chuCell.innerText = quyDoi.chu || "-";
  if (xlCell) {
    xlCell.innerText = isPendingNoScore ? "Đang học" : quyDoi.xepLoai || "-";
  }
  if (datCell) {
    datCell.innerHTML = isPendingNoScore
      ? '<span class="cell-pending-dash" title="Chưa có điểm — nhập điểm để mô phỏng">—</span>'
      : quyDoi.isDat
        ? '<span style="color: var(--success); font-size: 16px;">✅</span>'
        : '<span style="color: var(--danger); font-size: 16px;">❌</span>';
  }

  setScoreColorClass(he10Cell, diem10);
  setScoreColorClass(he4Cell, diem10);
  setGradeLetterClass(chuCell, quyDoi.chu);

  recalculateOverallGPA();
}

function computeSemesterAggregates(semIndex, globalHistory) {
  const semRows = document.querySelectorAll(
    `tr.subject-row[data-sem-idx="${semIndex}"]`,
  );
  let semTC = 0;
  let semSum10 = 0;
  let semSum4 = 0;

  semRows.forEach((tr) => {
    const maHP = tr.dataset.mahp;
    const tenHP = tr.dataset.tenhp || "";
    const isExcluded = tr.dataset.excluded === "true";
    const soTC = parseInt(tr.dataset.tc, 10);
    const he10 = parseFloat(tr.querySelector(".cell-he10")?.innerText);
    const he4 = parseFloat(tr.querySelector(".cell-he4")?.innerText);
    const isDat = tr.querySelector(".cell-dat")?.innerHTML.includes("✅");

    if (isNaN(he10) || isNaN(he4)) return;

    if (!isExcluded) {
      semTC += soTC;
      semSum10 += he10 * soTC;
      semSum4 += he4 * soTC;
    }

    if (!globalHistory[maHP] || he10 > globalHistory[maHP].he10) {
      globalHistory[maHP] = { he10, he4, soTC, isExcluded, isDat, tenHP };
    }
  });

  return { semTC, semSum10, semSum4 };
}

function computeCumulativeAggregates(globalHistory) {
  let cumTC = 0;
  let cumSum10 = 0;
  let cumSum4 = 0;
  let cumTCDat = 0;

  Object.values(globalHistory).forEach((sub) => {
    if (sub.isDat) {
      cumTCDat += sub.soTC;
      if (!sub.isExcluded) {
        cumTC += sub.soTC;
        cumSum10 += sub.he10 * sub.soTC;
        cumSum4 += sub.he4 * sub.soTC;
      }
    }
  });

  return { cumTC, cumSum10, cumSum4, cumTCDat };
}

function updateSemesterSummaryUI(semIndex, sGpa10, sGpa4, cGpa10, cGpa4) {
  const elSemGpa10 = $(`sem-gpa10-${semIndex}`);
  const elSemGpa4 = $(`sem-gpa4-${semIndex}`);
  const elSemXl = $(`sem-xl-${semIndex}`);
  const elCumGpa10 = $(`cum-gpa10-${semIndex}`);
  const elCumGpa4 = $(`cum-gpa4-${semIndex}`);
  const elCumXl = $(`cum-xl-${semIndex}`);

  if (elSemGpa10) elSemGpa10.innerText = sGpa10;
  if (elSemGpa4) elSemGpa4.innerText = sGpa4;
  if (elSemXl) elSemXl.innerText = getXepLoaiHocLuc(parseFloat(sGpa4));

  if (elCumGpa10) elCumGpa10.innerText = cGpa10;
  if (elCumGpa4) elCumGpa4.innerText = cGpa4;
  if (elCumXl) elCumXl.innerText = getXepLoaiHocLuc(parseFloat(cGpa4));
}

function recalculateOverallGPA() {
  if (!globalDashboardData) return;

  const globalHistory = {};
  const semesterHistory = [];
  let totalTCDatOverall = 0;
  const semList =
    _renderedSemesters.length > 0
      ? _renderedSemesters
      : globalDashboardData.semesters || [];
  const numSemesters = semList.length;

  for (let i = 0; i < numSemesters; i++) {
    const semRows = document.querySelectorAll(
      `tr.subject-row[data-sem-idx="${i}"]`,
    );
    if (semRows.length === 0) continue;

    const { semTC, semSum10, semSum4 } = computeSemesterAggregates(
      i,
      globalHistory,
    );
    const sGpa10 = roundGPA(semSum10, semTC);
    const sGpa4 = roundGPA(semSum4, semTC);

    const { cumTC, cumSum10, cumSum4, cumTCDat } =
      computeCumulativeAggregates(globalHistory);
    const cGpa10 = roundGPA(cumSum10, cumTC);
    const cGpa4 = roundGPA(cumSum4, cumTC);

    updateSemesterSummaryUI(i, sGpa10, sGpa4, cGpa10, cGpa4);
    totalTCDatOverall = cumTCDat;

    const semObj = semList[i];
    semesterHistory.push({
      semIdx: i,
      semesterName: semObj?.semesterName || `Học kỳ ${i + 1}`,
      semTC,
      semSum10,
      semSum4,
      sGpa10: semTC > 0 ? parseFloat(sGpa10) : null,
      sGpa4: semTC > 0 ? parseFloat(sGpa4) : null,
      cumTC,
      cumSum10,
      cumSum4,
      cumTCDat,
      cGpa10: cumTC > 0 ? parseFloat(cGpa10) : null,
      cGpa4: cumTC > 0 ? parseFloat(cGpa4) : null,
      hasGrades: semTC > 0,
    });
  }

  const {
    cumTC: finalCumTC,
    cumSum10: finalCumSum10,
    cumSum4: finalCumSum4,
  } = computeCumulativeAggregates(globalHistory);

  progressState.current = totalTCDatOverall;
  updateProgressDisplay();

  const valGpa10 = $("val-gpa-10");
  const valGpa4 = $("val-gpa-4");
  if (valGpa10) valGpa10.innerText = roundGPA(finalCumSum10, finalCumTC);
  if (valGpa4) valGpa4.innerText = roundGPA(finalCumSum4, finalCumTC);

  _lastGradeCalcState = {
    cumTC: finalCumTC,
    cumSum10: finalCumSum10,
    cumSum4: finalCumSum4,
    globalHistory,
    semesterHistory,
  };
  renderGraduationTargets(finalCumTC, finalCumSum4, globalHistory);
  if (typeof refreshActiveGradeSubViews === "function") {
    refreshActiveGradeSubViews();
  }
}

// =============================================================================
// MỤC TIÊU XẾP LOẠI TỐT NGHIỆP (KẾT HỢP KẾT QUẢ HỌC TẬP & CHƯƠNG TRÌNH KHUNG)
// =============================================================================

function normalizeSubjectNameSimple(str) {
  if (!str) return "";
  return String(str)
    .replace(/\[mô phỏng\]/gi, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function escapeGradHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isCtkCourseExcludedFromGpa(hp) {
  if (!hp) return false;
  if (hp.KhongTinhDiemTBC === true) return true;
  const name = String(hp.TenMonHoc || "");
  return /quốc phòng|thể chất|(?:tiếng anh|anh văn)(?!\s*chuyên ngành)/i.test(name);
}

function buildGradeHistoryLookup(globalHistory) {
  const byCode = {};
  const bySuffix6 = {};
  const byName = {};
  Object.entries(globalHistory || {}).forEach(([code, entry]) => {
    const clean = String(code || "").trim();
    if (clean) {
      byCode[clean] = { code: clean, entry };
      if (clean.length >= 6) {
        const s6 = clean.slice(-6);
        if (!bySuffix6[s6]) bySuffix6[s6] = { code: clean, entry };
      }
    }
    const nKey = normalizeSubjectNameSimple(entry?.tenHP || "");
    if (nKey && !byName[nKey]) byName[nKey] = { code: clean, entry };
  });
  return { byCode, bySuffix6, byName };
}

function findHistoryEntryForCtkCourse(hp, lookup) {
  if (!hp || !lookup) return null;
  const maHP = String(hp.MaHocPhan || "").trim();
  const maMH = String(hp.MaMonHoc || "").trim();
  if (maHP && lookup.byCode[maHP]) return lookup.byCode[maHP];
  if (maMH && lookup.byCode[maMH]) return lookup.byCode[maMH];
  if (maMH && maMH.length >= 5 && lookup.bySuffix6[maMH]) {
    return lookup.bySuffix6[maMH];
  }
  const nKey = normalizeSubjectNameSimple(hp.TenMonHoc || "");
  if (nKey && lookup.byName[nKey]) return lookup.byName[nKey];
  return null;
}

/**
 * Tính danh sách các học phần tính GPA còn lại dựa trên Chương trình khung (CTK)
 * và tách các môn bị rớt trong globalHistory ra để không bị tính trùng tổng tín chỉ.
 */
function computeRemainingCtkGpaCourses(
  globalHistory,
  ctkData,
  fallbackTotalCredits = 130,
  progressCurrent = 0,
) {
  let rawCumTC = 0;
  let rawCumSum4 = 0;
  let failedTC = 0;
  let failedSum4 = 0;
  const retakeCourses = [];

  Object.entries(globalHistory || {}).forEach(([code, sub]) => {
    if (!sub || sub.isExcluded) return;
    const tc = Number(sub.soTC || 0);
    const he4 = Number(sub.he4 || 0);
    rawCumTC += tc;
    rawCumSum4 += he4 * tc;
    if (!sub.isDat && tc > 0) {
      failedTC += tc;
      failedSum4 += he4 * tc;
      retakeCourses.push({
        maMH: code,
        tenMonHoc: sub.tenHP || code,
        tc,
        isRetake: true,
      });
    }
  });

  const effectiveCumTC = Math.max(0, rawCumTC - failedTC);
  const effectiveCumSum4 = Math.max(0, rawCumSum4 - failedSum4);

  if (ctkData && Array.isArray(ctkData.ChuongTrinhHocKy) && ctkData.ChuongTrinhHocKy.length > 0) {
    const lookup = buildGradeHistoryLookup(globalHistory);
    const remainingCourses = [...retakeCourses];
    const seenCtkKeys = new Set();

    ctkData.ChuongTrinhHocKy.forEach((hocKy) => {
      const bbList = hocKy.HocPhanBatBuoc || [];
      const tcList = hocKy.HocPhanTuChon || [];
      const hkTc = Number(hocKy.SoTinChiHocKy || 0);

      let sumBbAllTC = 0;
      let sumBbGpaTC = 0;

      bbList.forEach((hp) => {
        const tc = parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0;
        const excluded = isCtkCourseExcludedFromGpa(hp);
        sumBbAllTC += tc;
        if (!excluded) sumBbGpaTC += tc;

        if (excluded || tc <= 0) return;
        const histMatch = findHistoryEntryForCtkCourse(hp, lookup);
        if (hp.IsDat || histMatch) return; // Đã đạt hoặc đã có trong globalHistory (kể cả môn rớt đã nằm trong retakeCourses)

        const uKey = String(hp.MaHocPhan || hp.MaMonHoc || hp.TenMonHoc || "").trim();
        if (uKey && seenCtkKeys.has(uKey)) return;
        if (uKey) seenCtkKeys.add(uKey);

        remainingCourses.push({
          maMH: hp.MaMonHoc || hp.MaHocPhan || "",
          tenMonHoc: hp.TenMonHoc || "",
          tc,
          hocKy: hocKy.HocKy || "?",
          isRetake: false,
          isTuChon: false,
        });
      });

      if (tcList.length > 0 && hkTc > 0) {
        const baseBbTC = hkTc >= sumBbAllTC ? sumBbAllTC : sumBbGpaTC;
        const reqTuChonTC = Math.max(0, hkTc - baseBbTC);

        let coveredTuChonTC = 0;
        const candidateElectives = [];

        tcList.forEach((hp) => {
          const tc = parseInt(hp.DVHT || hp.SoTinChi || 0, 10) || 0;
          const excluded = isCtkCourseExcludedFromGpa(hp);
          const histMatch = findHistoryEntryForCtkCourse(hp, lookup);
          if (hp.IsDat || histMatch) {
            coveredTuChonTC += tc;
          } else if (!excluded && tc > 0) {
            candidateElectives.push({ hp, tc });
          }
        });

        let missingTuChonTC = Math.max(0, reqTuChonTC - coveredTuChonTC);
        while (missingTuChonTC > 0 && candidateElectives.length > 0) {
          let pickIdx = candidateElectives.findIndex((c) => c.tc === missingTuChonTC);
          if (pickIdx < 0) pickIdx = 0;
          const picked = candidateElectives.splice(pickIdx, 1)[0];
          const uKey = String(
            picked.hp.MaHocPhan || picked.hp.MaMonHoc || picked.hp.TenMonHoc || "",
          ).trim();
          if (!uKey || !seenCtkKeys.has(uKey)) {
            if (uKey) seenCtkKeys.add(uKey);
            remainingCourses.push({
              maMH: picked.hp.MaMonHoc || picked.hp.MaHocPhan || "",
              tenMonHoc: picked.hp.TenMonHoc || "",
              tc: picked.tc,
              hocKy: hocKy.HocKy || "?",
              isRetake: false,
              isTuChon: true,
            });
          }
          missingTuChonTC -= picked.tc;
        }
      }
    });

    const remTC = remainingCourses.reduce((sum, c) => sum + c.tc, 0);
    return {
      hasCtk: true,
      remainingCourses,
      remTC,
      effectiveCumTC,
      effectiveCumSum4,
      rawCumTC,
      rawCumSum4,
    };
  }

  // Fallback ước lượng khi chưa tải Chương trình khung
  const estRemNewTC = Math.max(
    0,
    (Number(fallbackTotalCredits) || 130) - Math.max(Number(progressCurrent) || 0, rawCumTC),
  );
  const splitEst = splitCredits3And2(estRemNewTC);
  const syntheticCourses = [...retakeCourses];
  for (let i = 0; i < (splitEst.counts[3] || 0); i++) {
    syntheticCourses.push({ tc: 3, isSynthetic: true });
  }
  for (let i = 0; i < (splitEst.counts[2] || 0); i++) {
    syntheticCourses.push({ tc: 2, isSynthetic: true });
  }
  for (let i = 0; i < (splitEst.counts[1] || 0); i++) {
    syntheticCourses.push({ tc: 1, isSynthetic: true });
  }
  const remTC = syntheticCourses.reduce((sum, c) => sum + c.tc, 0);
  return {
    hasCtk: false,
    remainingCourses: syntheticCourses,
    remTC,
    effectiveCumTC,
    effectiveCumSum4,
    rawCumTC,
    rawCumSum4,
  };
}

/**
 * Tách nhanh targetTC thành tổ hợp x môn 3 TC, y môn 2 TC khớp chính xác 100% số tín chỉ.
 */
function splitCredits3And2(targetTC) {
  const t = Math.max(0, Math.round(Number(targetTC) || 0));
  if (t === 0) return { text: "", actualTC: 0, counts: {} };
  if (t === 1) return { text: "1 môn 1 TC", actualTC: 1, counts: { 1: 1 } };

  let x = Math.floor(t / 3);
  while (x >= 0 && (t - 3 * x) % 2 !== 0) {
    x--;
  }
  const y = (t - 3 * x) / 2;
  const counts = {};
  if (x > 0) counts[3] = x;
  if (y > 0) counts[2] = y;

  const parts = [];
  if (x > 0) parts.push(`${x} môn 3 TC`);
  if (y > 0) parts.push(`${y} môn 2 TC`);
  return { text: parts.join(", "), actualTC: t, counts };
}

/**
 * Quy đổi targetTC thành tổ hợp (x môn 3 TC, y môn 2 TC, ...) dựa trên các môn thực tế còn lại trong CTK.
 */
function decomposeCreditsToCourseBreakdown(targetTC, courses) {
  const list = Array.isArray(courses) ? courses.filter((c) => Number(c.tc || 0) > 0) : [];
  if (targetTC <= 0 || list.length === 0) return { text: "", actualTC: 0, counts: {} };

  const formatCounts = (countsObj) =>
    Object.keys(countsObj)
      .map((k) => Number(k))
      .sort((a, b) => b - a)
      .filter((tc) => countsObj[tc] > 0)
      .map((tc) => `${countsObj[tc]} môn ${tc} TC`)
      .join(", ");

  const totalAvailTC = list.reduce((s, c) => s + Number(c.tc || 0), 0);
  if (targetTC >= totalAvailTC) {
    const allCounts = {};
    list.forEach((c) => {
      const tc = Number(c.tc);
      allCounts[tc] = (allCounts[tc] || 0) + 1;
    });
    return { text: formatCounts(allCounts), actualTC: totalAvailTC, counts: allCounts };
  }

  // Nếu là danh sách ước lượng (chưa tải CTK), tách trực tiếp 3 TC và 2 TC khớp chính xác targetTC
  if (list.every((c) => c.isSynthetic)) {
    return splitCredits3And2(targetTC);
  }

  // Ưu tiên chọn môn 3TC, 2TC, 4TC, 1TC để tổ hợp dễ đọc
  const prefOrder = { 3: 0, 2: 1, 4: 2, 1: 3 };
  const sorted = [...list].sort((a, b) => {
    const pa = prefOrder[a.tc] ?? 4;
    const pb = prefOrder[b.tc] ?? 4;
    return pa !== pb ? pa - pb : a.tc - b.tc;
  });

  // Bounded subset-sum DP tìm tổng >= targetTC có overshoot nhỏ nhất, ưu tiên môn 3TC & 2TC
  const maxSum = totalAvailTC;
  const dp = new Array(maxSum + 1).fill(null);
  dp[0] = { penalty: 0, count: 0, used: {} };

  for (const item of sorted) {
    const tc = Number(item.tc);
    const itemPenalty = tc === 3 || tc === 2 ? 0 : 1;
    for (let s = maxSum - tc; s >= 0; s--) {
      if (!dp[s]) continue;
      const ns = s + tc;
      const candPenalty = dp[s].penalty + itemPenalty;
      const candCount = dp[s].count + 1;
      const cur = dp[ns];
      if (
        !cur ||
        candPenalty < cur.penalty ||
        (candPenalty === cur.penalty && candCount < cur.count)
      ) {
        const nextUsed = { ...dp[s].used };
        nextUsed[tc] = (nextUsed[tc] || 0) + 1;
        dp[ns] = { penalty: candPenalty, count: candCount, used: nextUsed };
      }
    }
  }

  // Nếu trong CTK có tổ hợp khớp đúng targetTC thì dùng ngay, nếu không thì phân tách chuẩn 3 TC / 2 TC khớp đúng targetTC
  if (dp[targetTC]) {
    return {
      text: formatCounts(dp[targetTC].used),
      actualTC: targetTC,
      counts: dp[targetTC].used,
    };
  }

  return splitCredits3And2(targetTC);
}

function findImprovementCoursesForDeficit(deficitPoints, globalHistory, targetGrade4 = 4.0) {
  const candidates = Object.entries(globalHistory || {})
    .filter(([, sub]) => sub && !sub.isExcluded && sub.soTC > 0 && sub.he4 < targetGrade4 - 1e-6)
    .map(([code, sub]) => ({
      code,
      tenMonHoc: sub.tenHP || code,
      tc: Number(sub.soTC),
      he4: Number(sub.he4),
      gainPerTc: targetGrade4 - Number(sub.he4),
      totalGain: (targetGrade4 - Number(sub.he4)) * Number(sub.soTC),
    }))
    .sort((a, b) => a.he4 - b.he4 || b.tc - a.tc);

  let gained = 0;
  let impTC = 0;
  const picked = [];
  for (const c of candidates) {
    if (gained >= deficitPoints - 1e-9) break;
    gained += c.totalGain;
    impTC += c.tc;
    picked.push(c);
  }
  const breakdown = decomposeCreditsToCourseBreakdown(impTC, picked);
  return {
    impTC,
    breakdownText: breakdown.text,
    possible: gained >= deficitPoints - 1e-9,
  };
}

function mapGpa4ToMinLetter(avg4) {
  if (avg4 > 3.8 + 1e-6) return "A+";
  if (avg4 > 3.5 + 1e-6) return "A";
  if (avg4 > 3.0 + 1e-6) return "B+";
  if (avg4 > 2.5 + 1e-6) return "B";
  if (avg4 > 2.0 + 1e-6) return "C+";
  if (avg4 > 1.5 + 1e-6) return "C";
  if (avg4 > 1.0 + 1e-6) return "D+";
  return "D";
}

function buildMaintainTierRow(tier, remInfo, totalGpaTC, globalHistory) {
  const M = tier.minGpa;
  const remTC = remInfo.remTC;
  const remCourseCount = remInfo.remainingCourses?.length || 0;
  const countText = remCourseCount > 0 ? ` (${remCourseCount} môn)` : "";

  if (remTC <= 0) {
    return {
      ...tier,
      role: "lower",
      roleLabel: "Duy trì",
      achieved: true,
      status: "maintain-safe",
      cssClass: `${tier.cssClass} tier-maintain`,
      primary: `🛡️ Đã đủ tín chỉ CTK — giữ vững loại ${tier.name}`,
      tooltip: `Đã hoàn thành toàn bộ tín chỉ trong CTK, giữ vững xếp loại ${tier.name}.`,
      creditsNote: `Giữ vững ${tier.name}`,
      coursesNote: "—",
      sub: "",
    };
  }

  const reqAvg = (M * totalGpaTC - remInfo.effectiveCumSum4) / remTC;
  const remBreakdown = decomposeCreditsToCourseBreakdown(remTC, remInfo.remainingCourses);
  const tooltipDetail = remBreakdown.text
    ? `Chi tiết CTK còn lại: ${remBreakdown.text} — để không rớt xuống ${tier.lowerTierName}`
    : `Để không rớt xuống ${tier.lowerTierName}`;

  if (reqAvg <= 1.0 + 1e-9) {
    return {
      ...tier,
      role: "lower",
      roleLabel: "Duy trì",
      achieved: true,
      status: "maintain-safe",
      cssClass: `${tier.cssClass} tier-maintain`,
      primary: `🛡️ An toàn — chỉ cần qua môn (≥ D) cho ${remTC} TC còn lại${countText}`,
      tooltip: tooltipDetail,
      creditsNote: `Qua môn ≥ D (${remTC} TC)`,
      coursesNote: remBreakdown.text || `${remTC} TC`,
      sub: "",
    };
  }

  if (reqAvg <= 4.0 + 1e-9) {
    const letter = mapGpa4ToMinLetter(reqAvg);
    return {
      ...tier,
      role: "lower",
      roleLabel: "Duy trì",
      achieved: true,
      status: "maintain",
      cssClass: `${tier.cssClass} tier-maintain`,
      primary: `🛡️ Duy trì TB ≥ ${reqAvg.toFixed(2)}/4 (~${letter}) cho ${remTC} TC còn lại${countText}`,
      tooltip: tooltipDetail,
      creditsNote: `TB ≥ ${reqAvg.toFixed(2)} (~${letter}) / ${remTC} TC`,
      coursesNote: remBreakdown.text || `${remTC} TC`,
      sub: "",
    };
  }

  const deficitM = M * totalGpaTC - (remInfo.effectiveCumSum4 + 4.0 * remTC);
  const impM = findImprovementCoursesForDeficit(deficitM, globalHistory, 4.0);
  const impNote = impM.breakdownText || `${impM.impTC} TC`;
  return {
    ...tier,
    role: "lower",
    roleLabel: "Duy trì",
    achieved: false,
    status: "improve",
    cssClass: `${tier.cssClass} tier-maintain`,
    primary: `⚠️ Cần ${remTC} TC đạt A+ & cải thiện ${impM.impTC} TC để giữ ${tier.name}`,
    tooltip: `Cần cải thiện: ${impNote} — để không rớt xuống ${tier.lowerTierName}`,
    creditsNote: `${remTC} TC A+ & cải thiện ${impM.impTC} TC`,
    coursesNote: `Cải thiện: ${impNote}`,
    sub: "",
  };
}

function computeGraduationTargetRows(
  cumTC,
  cumSum4,
  globalHistory,
  ctkData,
  fallbackTotalCredits = 130,
  progressCurrent = 0,
) {
  const remInfo = computeRemainingCtkGpaCourses(
    globalHistory,
    ctkData,
    fallbackTotalCredits,
    progressCurrent,
  );
  const totalGpaTC = remInfo.effectiveCumTC + remInfo.remTC;
  const currentGpa4 = cumTC > 0 ? cumSum4 / cumTC : 0;

  const TIERS = [
    { key: "xs", name: "Xuất sắc", minGpa: 3.6, cssClass: "tier-xs", lowerTierName: "Giỏi" },
    { key: "gioi", name: "Giỏi", minGpa: 3.2, cssClass: "tier-gioi", lowerTierName: "Khá" },
    { key: "kha", name: "Khá", minGpa: 2.5, cssClass: "tier-kha", lowerTierName: "Trung bình" },
    { key: "tb", name: "Trung bình", minGpa: 2.0, cssClass: "tier-tb", lowerTierName: "Yếu" },
  ];

  const allRows = TIERS.map((tier) => {
    if (totalGpaTC <= 0) {
      return {
        ...tier,
        achieved: false,
        status: "empty",
        primary: "Chưa có dữ liệu tín chỉ",
        creditsNote: "Chưa có dữ liệu",
        coursesNote: "—",
        sub: "",
      };
    }

    if (currentGpa4 >= tier.minGpa - 1e-9) {
      return {
        ...tier,
        achieved: true,
        status: "achieved",
        primary: `✅ Đã đạt (GPA ${currentGpa4.toFixed(2)})`,
        creditsNote: "Đã đạt",
        coursesNote: "—",
        sub: "",
      };
    }

    if (cumTC === 0) {
      return {
        ...tier,
        achieved: false,
        status: "target",
        primary: `Cần đạt điểm TB từ ${tier.minGpa.toFixed(2)} trở lên`,
        creditsNote: `TB ≥ ${tier.minGpa.toFixed(2)}`,
        coursesNote: "—",
        sub: "",
      };
    }

    const T = tier.minGpa;
    const maxGpaAtA = (remInfo.effectiveCumSum4 + 3.8 * remInfo.remTC) / totalGpaTC;
    const maxGpaAtAPlus = (remInfo.effectiveCumSum4 + 4.0 * remInfo.remTC) / totalGpaTC;

    // 1. Có thể kéo GPA chạm mốc T bằng điểm A (3.8) trong số tín chỉ còn lại của CTK
    if (remInfo.remTC > 0 && maxGpaAtA >= T - 1e-9) {
      const rawK = Math.ceil((T * cumTC - cumSum4) / (3.8 - T) - 1e-9);
      const k = Math.min(remInfo.remTC, Math.max(1, rawK));
      const breakdown = decomposeCreditsToCourseBreakdown(k, remInfo.remainingCourses);
      return {
        ...tier,
        achieved: false,
        status: "target",
        primary: `Cần ${k} tín chỉ đạt A ➜ ${breakdown.text}`,
        creditsNote: `${k} TC đạt A (3.8)`,
        coursesNote: breakdown.text || "—",
        sub: "",
      };
    }

    // 2. Cần điểm A+ (4.0) trong số tín chỉ còn lại của CTK để chạm mốc T
    if (remInfo.remTC > 0 && maxGpaAtAPlus >= T - 1e-9) {
      const rawK4 = Math.ceil((T * cumTC - cumSum4) / (4.0 - T) - 1e-9);
      const k4 = Math.min(remInfo.remTC, Math.max(1, rawK4));
      const breakdown4 = decomposeCreditsToCourseBreakdown(k4, remInfo.remainingCourses);
      return {
        ...tier,
        achieved: false,
        status: "target",
        primary: `Cần ${k4} tín chỉ đạt A+ ➜ ${breakdown4.text}`,
        creditsNote: `${k4} TC đạt A+ (4.0)`,
        coursesNote: breakdown4.text || "—",
        sub: "",
      };
    }

    // 3. Kể cả học hết môn còn lại đạt A+ vẫn chưa đủ -> cần học cải thiện thêm môn điểm thấp
    const deficit = T * totalGpaTC - (remInfo.effectiveCumSum4 + 4.0 * remInfo.remTC);
    const imp = findImprovementCoursesForDeficit(deficit, globalHistory, 4.0);
    const impNote = imp.breakdownText || `${imp.impTC} TC`;
    return {
      ...tier,
      achieved: false,
      status: "improve",
      primary:
        remInfo.remTC > 0
          ? `⚠️ Cần ${remInfo.remTC} TC còn lại đạt A+ & cải thiện ${imp.impTC} TC (${impNote})`
          : `⚠️ Cần học cải thiện ${imp.impTC} TC lên A+ (${impNote})`,
      creditsNote:
        remInfo.remTC > 0
          ? `${remInfo.remTC} TC còn lại đạt A+ & cải thiện ${imp.impTC} TC`
          : `Cải thiện ${imp.impTC} TC lên A+`,
      coursesNote: `Cải thiện: ${impNote}`,
      sub: "",
    };
  });

  // Xác định hạng hiện tại và chỉ lấy tối đa 2 mốc: Mốc trên (lên hạng) & Mốc dưới (duy trì hạng hiện tại)
  const curIdx = TIERS.findIndex((t) => currentGpa4 >= t.minGpa - 1e-9);
  const currentTier = curIdx >= 0 ? TIERS[curIdx] : { key: "yeu", name: "Yếu", minGpa: 0 };

  let upperRow = null;
  let lowerRow = null;

  if (!remInfo.hasCtk) {
    return {
      remInfo,
      currentGpa4,
      totalGpaTC,
      requiresCtk: true,
      currentTier,
      upperRow: null,
      lowerRow: null,
      rows: [],
      allRows,
    };
  }

  if (curIdx === -1) {
    // Đang dưới 2.00 (Yếu): không có mốc duy trì thấp hơn -> hiển thị 2 mốc kế tiếp (Trung bình & Khá)
    upperRow = { ...allRows[3], role: "upper", roleLabel: "Mốc trên" };
    lowerRow = { ...allRows[2], role: "upper", roleLabel: "Kế tiếp" };
  } else if (curIdx === 0) {
    // Đang Xuất sắc (>= 3.60): dòng trên chúc mừng, dòng dưới duy trì không rớt xuống Giỏi
    upperRow = {
      ...TIERS[0],
      role: "upper",
      roleLabel: "Đã đạt",
      achieved: true,
      status: "achieved",
      cssClass: "tier-xs grad-tier-celebrate",
      primary: `🏆 Bạn đang ở mức xếp loại cao nhất (GPA ${currentGpa4.toFixed(2)})!`,
      creditsNote: "Đã đạt",
      coursesNote: "—",
      sub: "",
    };
    lowerRow = buildMaintainTierRow(TIERS[0], remInfo, totalGpaTC, globalHistory);
  } else {
    // Đang ở Giỏi / Khá / Trung bình: dòng trên = mốc cao hơn kế tiếp, dòng dưới = duy trì mốc hiện tại
    upperRow = { ...allRows[curIdx - 1], role: "upper", roleLabel: "Mốc trên" };
    lowerRow = buildMaintainTierRow(TIERS[curIdx], remInfo, totalGpaTC, globalHistory);
  }

  const rows = [upperRow, lowerRow].filter(Boolean);

  return {
    remInfo,
    currentGpa4,
    totalGpaTC,
    requiresCtk: false,
    currentTier,
    upperRow,
    lowerRow,
    rows,
    allRows,
  };
}

async function triggerSyncCtkFromGrades(triggerBtn) {
  if (typeof fetchChuongTrinhKhung !== "function") return;
  const btn = triggerBtn || $("btn-sync-ctk-from-grades");
  if (btn) btn.disabled = true;
  const oldText = btn ? btn.textContent : "";
  if (btn) btn.textContent = "⏳ Đang tải CTK...";
  try {
    const data = await fetchChuongTrinhKhung();
    if (data) {
      _portalCtkData = data;
      if (typeof buildCtkIndex === "function") buildCtkIndex(data);
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        chrome.storage.local.set({ iuh_ctk_data: data });
      }
      if (globalDashboardData) recalculateOverallGPA();
    } else {
      alert(
        "Vui lòng mở và đăng nhập trang dkhp.iuh.edu.vn trước, sau đó bấm 'Tải CTK ngay' lại.",
      );
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }
}

function renderGraduationTargets(cumTC, cumSum4, globalHistory) {
  const container = $("graduation-target-body");
  const badgeEl = $("grad-target-source-badge");
  const syncBtn = $("btn-sync-ctk-from-grades");
  if (!container) return;

  const ctkSource =
    _portalCtkData || (typeof _ctkCache !== "undefined" ? _ctkCache : null);

  const calc = computeGraduationTargetRows(
    cumTC,
    cumSum4,
    globalHistory,
    ctkSource,
    progressState.total || 130,
    progressState.current || 0,
  );

  if (badgeEl) {
    if (calc.remInfo.hasCtk) {
      badgeEl.classList.add("is-ctk");
      badgeEl.textContent = `CTK: Còn ${calc.remInfo.remTC} TC (${calc.remInfo.remainingCourses.length} môn)`;
    } else {
      badgeEl.classList.remove("is-ctk");
      badgeEl.textContent = "Chưa có CTK";
    }
  }
  const enrolledBadgeEl = $("grad-enrolled-badge");
  if (enrolledBadgeEl) {
    if (_pendingEnrolledCourses.length > 0) {
      const pendingTC = _pendingEnrolledCourses.reduce(
        (acc, c) => acc + (Number(c.soTC) || 0),
        0,
      );
      enrolledBadgeEl.style.display = "inline-flex";
      enrolledBadgeEl.textContent = `📖 Đang học ${_pendingEnrolledCourses.length} môn (${pendingTC} TC)`;
      const lines = _pendingEnrolledCourses.map(
        (c) => `• ${c.tenHP} (${c.soTC} TC)`,
      );
      enrolledBadgeEl.title = `Các môn đang học chưa có điểm (có thể nhập điểm mô phỏng trực tiếp ở bảng bên dưới):\n${lines.join("\n")}`;
    } else {
      enrolledBadgeEl.style.display = "none";
      enrolledBadgeEl.textContent = "";
      enrolledBadgeEl.title = "";
    }
  }
  if (syncBtn) {
    syncBtn.style.display = "none";
  }

  if (calc.requiresCtk) {
    container.innerHTML = `
      <div class="grad-ctk-required-box">
        <div class="grad-ctk-required-text">
          <strong>Cần dữ liệu Chương trình khung (CTK)</strong>
          <span>Hệ thống chỉ tính mục tiêu lên hạng &amp; duy trì dựa trên chính xác các môn, số tín chỉ còn lại trong CTK của bạn.</span>
        </div>
        <button type="button" id="btn-sync-ctk-inline" class="btn-primary grad-ctk-inline-btn">
          🔄 Tải CTK ngay
        </button>
      </div>
    `;
    const inlineBtn = $("btn-sync-ctk-inline");
    if (inlineBtn) {
      inlineBtn.addEventListener("click", () => triggerSyncCtkFromGrades(inlineBtn));
    }
    return;
  }

  container.innerHTML = calc.rows
    .map((r) => {
      const primaryClass =
        r.status === "improve"
          ? "tier-warn"
          : r.status === "achieved" || r.status === "maintain-safe"
            ? "tier-ok"
            : "";
      const roleTag = r.roleLabel
        ? `<span class="grad-role-pill ${r.role === "lower" ? "is-lower" : "is-upper"}">${escapeGradHtml(r.roleLabel)}</span>`
        : "";
      const titleAttr = r.tooltip ? ` title="${escapeGradHtml(r.tooltip)}"` : "";
      return `
        <div class="grad-tier-row ${r.cssClass}">
          <div class="grad-tier-badge">
            <div class="grad-tier-title-line">
              <span class="grad-tier-name">${escapeGradHtml(r.name)}</span>
              ${roleTag}
            </div>
            <span class="grad-tier-min">GPA ≥ ${r.minGpa.toFixed(2)}</span>
          </div>
          <div class="grad-tier-detail"${titleAttr}>
            <span class="${primaryClass}">${escapeGradHtml(r.primary)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

// =============================================================================
// SUB-VIEW 1: ĐỀ XUẤT HỌC CẢI THIỆN MÔN HỌC
// =============================================================================
const _improveState = {
  targetTier: null,
  targetGrade4: 3.8,
  gradeFilter: "all",
  search: "",
  selectedCodes: new Set(),
  customTargets: {},
  bound: false,
};

function getGradeLetterFromHe4(he4) {
  const v = Number(he4);
  if (v >= 4.0 - 1e-6) return "A+";
  if (v >= 3.8 - 1e-6) return "A";
  if (v >= 3.5 - 1e-6) return "B+";
  if (v >= 3.0 - 1e-6) return "B";
  if (v >= 2.5 - 1e-6) return "C+";
  if (v >= 2.0 - 1e-6) return "C";
  if (v >= 1.5 - 1e-6) return "D+";
  if (v >= 1.0 - 1e-6) return "D";
  return "F";
}

function getGradeBucket(he4) {
  const v = Number(he4);
  if (v < 1.0 - 1e-6) return "F";
  if (v < 2.0 - 1e-6) return "D";
  if (v < 3.0 - 1e-6) return "C";
  if (v < 3.8 - 1e-6) return "B";
  return "A";
}

function getImproveCandidates(globalHistory, defaultTarget4) {
  const list = [];
  Object.entries(globalHistory || {}).forEach(([code, sub]) => {
    if (!sub || sub.isExcluded || !sub.soTC || sub.soTC <= 0) return;
    const he4 = Number(sub.he4);
    const he10 = Number(sub.he10);
    if (isNaN(he4)) return;
    if (he4 >= 4.0 - 1e-6) return;
    const simTarget = _improveState.customTargets[code] ?? defaultTarget4;
    const effectiveTarget = Math.max(simTarget, he4);
    const gainPoints = Math.max(0, (effectiveTarget - he4) * Number(sub.soTC));
    list.push({
      code,
      tenHP: sub.tenHP || code,
      soTC: Number(sub.soTC),
      he10: isNaN(he10) ? 0 : he10,
      he4,
      letter: getGradeLetterFromHe4(he4),
      bucket: getGradeBucket(he4),
      simTarget,
      gainPoints,
    });
  });
  return list.sort(
    (a, b) => b.gainPoints - a.gainPoints || a.he4 - b.he4 || b.soTC - a.soTC,
  );
}

function computeOptimalImproveSelection(candidates, state, targetTier, targetGrade4) {
  const ctkSource =
    _portalCtkData || (typeof _ctkCache !== "undefined" ? _ctkCache : null);
  const remInfo = computeRemainingCtkGpaCourses(
    state.globalHistory,
    ctkSource,
    progressState.total || 130,
    progressState.current || 0,
  );
  const totalGpaTC = remInfo.effectiveCumTC + remInfo.remTC;
  // Tính mức thiếu hụt chất lượng khi giả định các môn còn lại đạt targetGrade4
  const projectedWithRem =
    remInfo.effectiveCumSum4 + targetGrade4 * remInfo.remTC;
  const neededPoints = Math.max(0, targetTier * totalGpaTC - projectedWithRem);

  const optimalCodes = new Set();
  const eligible = candidates.filter((c) => targetGrade4 > c.he4 + 1e-6);

  if (neededPoints > 1e-6) {
    let gained = 0;
    for (const c of eligible) {
      if (gained >= neededPoints - 1e-9) break;
      optimalCodes.add(c.code);
      gained += (targetGrade4 - c.he4) * c.soTC;
    }
    return {
      remInfo,
      totalGpaTC,
      neededPoints,
      optimalCodes,
      strictlyRequired: true,
      canReachWithOptimal: gained >= neededPoints - 1e-9,
    };
  }

  // Nếu học tốt các môn còn lại đã đủ, vẫn gợi ý top 3 môn điểm thấp tăng GPA mạnh nhất
  eligible.slice(0, 3).forEach((c) => optimalCodes.add(c.code));
  return {
    remInfo,
    totalGpaTC,
    neededPoints: 0,
    optimalCodes,
    strictlyRequired: false,
    canReachWithOptimal: true,
  };
}

function openImproveView() {
  const st = _lastGradeCalcState;
  const curGpa4 = st && st.cumTC > 0 ? st.cumSum4 / st.cumTC : 0;

  // Mặc định chọn mục tiêu là hạng cao hơn kế tiếp
  if (_improveState.targetTier === null) {
    if (curGpa4 < 2.0) _improveState.targetTier = 2.0;
    else if (curGpa4 < 2.5) _improveState.targetTier = 2.5;
    else if (curGpa4 < 3.2) _improveState.targetTier = 3.2;
    else _improveState.targetTier = 3.6;
  }

  const tierSelect = $("imp-target-tier");
  if (tierSelect) tierSelect.value = String(_improveState.targetTier);
  const gradeSelect = $("imp-target-grade");
  if (gradeSelect) gradeSelect.value = String(_improveState.targetGrade4);

  renderImproveView();
}

function renderImproveView() {
  const tbody = $("improve-table-body");
  const banner = $("improve-recommendation-banner");
  if (!tbody) return;

  const st = _lastGradeCalcState;
  if (!st || !st.globalHistory || st.cumTC <= 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center font-medium">Chưa có dữ liệu bảng điểm để phân tích cải thiện.</td></tr>`;
    if (banner) banner.innerHTML = "";
    return;
  }

  const curGpa4 = st.cumSum4 / st.cumTC;
  const targetTier = Number(_improveState.targetTier || 3.2);
  const targetGrade4 = Number(_improveState.targetGrade4 || 3.8);
  const allCandidates = getImproveCandidates(st.globalHistory, targetGrade4);
  const opt = computeOptimalImproveSelection(
    allCandidates,
    st,
    targetTier,
    targetGrade4,
  );

  // Tính mô phỏng theo các môn người dùng đang tick chọn
  let extraPoints = 0;
  let selectedCount = 0;
  let selectedTC = 0;
  allCandidates.forEach((c) => {
    if (_improveState.selectedCodes.has(c.code)) {
      const simGrade = Math.max(c.he4, _improveState.customTargets[c.code] ?? targetGrade4);
      extraPoints += (simGrade - c.he4) * c.soTC;
      selectedCount++;
      selectedTC += c.soTC;
    }
  });

  const simGpa4 = (st.cumSum4 + extraPoints) / st.cumTC;
  const deltaGpa4 = simGpa4 - curGpa4;

  // Cập nhật KPI strip
  const elCur = $("imp-kpi-cur-gpa");
  const elCurRank = $("imp-kpi-cur-rank");
  const elSim = $("imp-kpi-sim-gpa");
  const elDelta = $("imp-kpi-sim-delta");
  const elSel = $("imp-kpi-selected-count");
  const elRem = $("imp-kpi-ctk-rem");
  const elTargetSt = $("imp-kpi-target-status");
  const elTargetDt = $("imp-kpi-target-detail");

  if (elCur) elCur.textContent = curGpa4.toFixed(2);
  if (elCurRank) elCurRank.textContent = `Xếp loại hiện tại: ${getXepLoaiHocLuc(curGpa4)}`;
  if (elSim) elSim.textContent = simGpa4.toFixed(2);
  if (elDelta) {
    elDelta.textContent =
      selectedCount > 0
        ? `+${deltaGpa4.toFixed(3)} điểm (${getXepLoaiHocLuc(simGpa4)})`
        : "Tick chọn môn bên dưới để mô phỏng";
  }
  if (elSel) elSel.textContent = `${selectedCount} môn (${selectedTC} TC)`;
  if (elRem) {
    elRem.textContent = opt.remInfo.hasCtk
      ? `CTK còn ${opt.remInfo.remTC} TC (${opt.remInfo.remainingCourses.length} môn)`
      : "Chưa tải CTK (nên tải CTK để chính xác nhất)";
  }

  const tierName = getXepLoaiHocLuc(targetTier);
  const projectedFinalGpa =
    opt.totalGpaTC > 0
      ? (opt.remInfo.effectiveCumSum4 + extraPoints + targetGrade4 * opt.remInfo.remTC) /
        opt.totalGpaTC
      : simGpa4;

  if (elTargetSt && elTargetDt) {
    if (simGpa4 >= targetTier - 1e-9) {
      elTargetSt.textContent = `✅ Đạt ${tierName}`;
      elTargetSt.className = "improve-kpi-val text-green";
      elTargetDt.textContent = `GPA mô phỏng hiện tại đã vượt mốc ≥ ${targetTier.toFixed(2)}`;
    } else if (projectedFinalGpa >= targetTier - 1e-9) {
      elTargetSt.textContent = `✅ Khả thi (${projectedFinalGpa.toFixed(2)})`;
      elTargetSt.className = "improve-kpi-val text-green";
      elTargetDt.textContent = `Với ${selectedTC} TC cải thiện + ${opt.remInfo.remTC} TC còn lại đạt ${getGradeLetterFromHe4(targetGrade4)}`;
    } else {
      const remainGap = targetTier * opt.totalGpaTC - (opt.remInfo.effectiveCumSum4 + extraPoints + targetGrade4 * opt.remInfo.remTC);
      elTargetSt.textContent = `⚠️ Còn thiếu điểm`;
      elTargetSt.className = "improve-kpi-val text-orange";
      elTargetDt.textContent = `Cần thêm ~${remainGap.toFixed(1)} điểm tín chỉ (chọn thêm môn cải thiện hoặc nâng lên A+)`;
    }
  }

  // Banner đề xuất
  if (banner) {
    const optList = allCandidates.filter((c) => opt.optimalCodes.has(c.code));
    const optTC = optList.reduce((s, c) => s + c.soTC, 0);
    if (opt.strictlyRequired) {
      banner.innerHTML = opt.canReachWithOptimal
        ? `<strong>💡 Đề xuất tối ưu cho mốc ${escapeGradHtml(tierName)} (≥ ${targetTier.toFixed(2)}):</strong> Ngay cả khi ${opt.remInfo.remTC} TC còn lại đạt <b>${getGradeLetterFromHe4(targetGrade4)}</b>, bạn nên học cải thiện ít nhất <b>${optList.length} môn (${optTC} TC)</b> được đánh dấu <b>⭐ Ưu tiên</b> bên dưới.`
        : `<strong>⚠️ Cảnh báo:</strong> Ở mức giả định <b>${getGradeLetterFromHe4(targetGrade4)}</b>, ngay cả khi cải thiện toàn bộ môn hiện có vẫn chưa đủ chạm mốc <b>${escapeGradHtml(tierName)}</b>. Hãy thử đổi điểm cải thiện giả định lên <b>A+ (4.0)</b>.`;
    } else {
      banner.innerHTML = `<strong>✅ Tin vui:</strong> Với ${opt.remInfo.remTC} TC còn lại trong ${opt.remInfo.hasCtk ? "CTK" : "lộ trình"}, bạn vẫn có thể chạm mốc <b>${escapeGradHtml(tierName)}</b> mà chưa bắt buộc học cải thiện. Tuy nhiên nếu muốn nâng GPA nhanh hơn, bạn có thể cân nhắc <b>${optList.length} môn (${optTC} TC)</b> điểm thấp nhất được đánh dấu <b>💡 Gợi ý</b>.`;
    }
  }

  // Lọc danh sách hiển thị
  const q = (_improveState.search || "").trim().toLowerCase();
  const filtered = allCandidates.filter((c) => {
    if (_improveState.gradeFilter !== "all" && c.bucket !== _improveState.gradeFilter) {
      return false;
    }
    if (q) {
      const hay = `${c.code} ${c.tenHP}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center font-medium">Không tìm thấy môn học nào phù hợp bộ lọc.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((c) => {
      const checked = _improveState.selectedCodes.has(c.code);
      const simVal = _improveState.customTargets[c.code] ?? targetGrade4;
      const gainGpa = Math.max(0, (simVal - c.he4) * c.soTC) / st.cumTC;
      const isOpt = opt.optimalCodes.has(c.code);
      const badgeHtml = isOpt
        ? `<span class="imp-priority-badge ${opt.strictlyRequired ? "is-must" : "is-suggest"}">${opt.strictlyRequired ? "⭐ Ưu tiên" : "💡 Gợi ý"}</span>`
        : `<span class="text-muted" style="font-size: 12px;">Tùy chọn</span>`;

      return `
        <tr class="${checked ? "imp-row-selected" : ""}">
          <td class="text-center">
            <input type="checkbox" class="imp-course-chk" data-code="${escapeGradHtml(c.code)}" ${checked ? "checked" : ""} aria-label="Chọn cải thiện ${escapeGradHtml(c.tenHP)}" />
          </td>
          <td class="font-medium">${escapeGradHtml(c.code)}</td>
          <td>${escapeGradHtml(c.tenHP)}</td>
          <td class="text-center font-bold">${c.soTC}</td>
          <td class="text-center">
            <span class="imp-grade-pill">${escapeGradHtml(c.letter)} (${c.he4.toFixed(1)})</span>
            <div style="font-size: 11px; color: var(--text-muted);">Hệ 10: ${c.he10.toFixed(1)}</div>
          </td>
          <td class="text-center">
            <select class="imp-row-target-select" data-code="${escapeGradHtml(c.code)}" aria-label="Chọn điểm giả định cho ${escapeGradHtml(c.tenHP)}">
              <option value="4.0" ${Math.abs(simVal - 4.0) < 0.01 ? "selected" : ""}>A+ (4.0)</option>
              <option value="3.8" ${Math.abs(simVal - 3.8) < 0.01 ? "selected" : ""}>A (3.8)</option>
              <option value="3.5" ${Math.abs(simVal - 3.5) < 0.01 ? "selected" : ""}>B+ (3.5)</option>
              <option value="3.0" ${Math.abs(simVal - 3.0) < 0.01 ? "selected" : ""}>B (3.0)</option>
            </select>
          </td>
          <td class="text-center font-bold ${gainGpa > 0 ? "text-green" : "text-muted"}">
            ${gainGpa > 0 ? `+${gainGpa.toFixed(3)}` : "0.000"}
          </td>
          <td class="text-center">${badgeHtml}</td>
        </tr>
      `;
    })
    .join("");
}

function initImproveViewControls() {
  if (_improveState.bound) return;
  _improveState.bound = true;

  const tierSel = $("imp-target-tier");
  const gradeSel = $("imp-target-grade");
  const filterSel = $("imp-filter-grade");
  const searchInp = $("imp-search-input");
  const btnAuto = $("btn-improve-auto-pick");
  const btnClear = $("btn-improve-clear-pick");
  const tbody = $("improve-table-body");

  if (tierSel) {
    tierSel.addEventListener("change", () => {
      _improveState.targetTier = parseFloat(tierSel.value) || 3.2;
      renderImproveView();
    });
  }
  if (gradeSel) {
    gradeSel.addEventListener("change", () => {
      _improveState.targetGrade4 = parseFloat(gradeSel.value) || 3.8;
      _improveState.customTargets = {};
      renderImproveView();
    });
  }
  if (filterSel) {
    filterSel.addEventListener("change", () => {
      _improveState.gradeFilter = filterSel.value || "all";
      renderImproveView();
    });
  }
  if (searchInp) {
    searchInp.addEventListener("input", () => {
      _improveState.search = searchInp.value || "";
      renderImproveView();
    });
  }
  if (btnAuto) {
    btnAuto.addEventListener("click", () => {
      const st = _lastGradeCalcState;
      if (!st || !st.globalHistory) return;
      const targetTier = Number(_improveState.targetTier || 3.2);
      const targetGrade4 = Number(_improveState.targetGrade4 || 3.8);
      const cands = getImproveCandidates(st.globalHistory, targetGrade4);
      const opt = computeOptimalImproveSelection(cands, st, targetTier, targetGrade4);
      _improveState.selectedCodes = new Set(opt.optimalCodes);
      renderImproveView();
    });
  }
  if (btnClear) {
    btnClear.addEventListener("click", () => {
      _improveState.selectedCodes.clear();
      _improveState.customTargets = {};
      renderImproveView();
    });
  }
  if (tbody) {
    tbody.addEventListener("change", (e) => {
      const chk = e.target.closest(".imp-course-chk");
      if (chk) {
        const code = chk.dataset.code;
        if (chk.checked) _improveState.selectedCodes.add(code);
        else _improveState.selectedCodes.delete(code);
        renderImproveView();
        return;
      }
      const sel = e.target.closest(".imp-row-target-select");
      if (sel) {
        const code = sel.dataset.code;
        _improveState.customTargets[code] = parseFloat(sel.value) || _improveState.targetGrade4;
        _improveState.selectedCodes.add(code);
        renderImproveView();
      }
    });
  }
}

// =============================================================================
// SUB-VIEW 2: BIỂU ĐỒ BIẾN ĐỘNG GPA QUA CÁC HỌC KỲ / NĂM HỌC
// =============================================================================
const _gpaChartState = {
  scale: "4", // "4" | "10"
  group: "semester", // "semester" | "year"
  subtab: "trend", // "trend" | "class-avg"
  selectedDotId: "",
  classAvgCache: {},
  cacheLoaded: false,
  bound: false,
};

function parseAcademicYearFromSemesterName(name) {
  const m = String(name || "").match(/(\d{4})[\s\-–_]+(\d{4})/);
  return m ? `${m[1]} - ${m[2]}` : String(name || "Khác");
}

function formatSemesterDisplayName(name) {
  const s = String(name || "").trim();
  const hk = s.match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
  const yr = s.match(/(\d{4})[\s\-–_]+(\d{4})/);
  if (yr && hk) {
    return `${yr[1]} - ${yr[2]} · Kỳ ${hk[1]}`;
  }
  if (yr) {
    const rest = s
      .replace(/\(\s*\d{4}[\s\-–_]+\d{4}\s*\)/g, "")
      .replace(/\d{4}[\s\-–_]+\d{4}/g, "")
      .replace(/^[\s\-–_·]+|[\s\-–_·]+$/g, "")
      .trim();
    return rest ? `${yr[1]} - ${yr[2]} · ${rest}` : `${yr[1]} - ${yr[2]}`;
  }
  if (hk) {
    return `Kỳ ${hk[1]}`;
  }
  return s;
}

function makeShortSemesterLabel(name) {
  const s = String(name || "").trim();
  const hk = s.match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
  const yr = s.match(/(\d{4})[\s\-–_]+(\d{4})/);
  if (yr && hk) {
    return `${yr[1].slice(2)}-${yr[2].slice(2)} · K${hk[1]}`;
  }
  if (yr) {
    return `${yr[1]}-${yr[2]}`;
  }
  return s.length > 16 ? `${s.slice(0, 15)}…` : s;
}

function computeGpaTrendSeries(groupMode = "semester") {
  const hist = (_lastGradeCalcState?.semesterHistory || []).filter(
    (s) => s.hasGrades && s.semTC > 0,
  );
  if (hist.length === 0) return [];

  if (groupMode === "semester") {
    return hist.map((s) => ({
      rawLabel: s.semesterName,
      label: formatSemesterDisplayName(s.semesterName),
      shortLabel: makeShortSemesterLabel(s.semesterName),
      semTC: s.semTC,
      termGpa10: s.sGpa10,
      termGpa4: s.sGpa4,
      cumGpa10: s.cGpa10,
      cumGpa4: s.cGpa4,
      termRank: getXepLoaiHocLuc(s.sGpa4 ?? 0),
      cumRank: getXepLoaiHocLuc(s.cGpa4 ?? 0),
    }));
  }

  // Gom nhóm theo Năm học (giữ nguyên thứ tự thời gian)
  const yearOrder = [];
  const yearMap = {};
  hist.forEach((s) => {
    const yr = parseAcademicYearFromSemesterName(s.semesterName);
    if (!yearMap[yr]) {
      yearOrder.push(yr);
      yearMap[yr] = {
        year: yr,
        semTC: 0,
        semSum10: 0,
        semSum4: 0,
        lastCum10: s.cGpa10,
        lastCum4: s.cGpa4,
      };
    }
    const bucket = yearMap[yr];
    bucket.semTC += s.semTC;
    bucket.semSum10 += s.semSum10;
    bucket.semSum4 += s.semSum4;
    bucket.lastCum10 = s.cGpa10;
    bucket.lastCum4 = s.cGpa4;
  });

  return yearOrder.map((yr) => {
    const b = yearMap[yr];
    const t10 = b.semTC > 0 ? parseFloat(roundGPA(b.semSum10, b.semTC)) : 0;
    const t4 = b.semTC > 0 ? parseFloat(roundGPA(b.semSum4, b.semTC)) : 0;
    return {
      label: `Năm học ${yr}`,
      shortLabel: yr,
      semTC: b.semTC,
      termGpa10: t10,
      termGpa4: t4,
      cumGpa10: b.lastCum10,
      cumGpa4: b.lastCum4,
      termRank: getXepLoaiHocLuc(t4),
      cumRank: getXepLoaiHocLuc(b.lastCum4 ?? 0),
    };
  });
}

function renderGpaChartView() {
  const wrap = $("gpa-chart-svg-wrap");
  const tbody = $("gpa-chart-table-body");
  const titleEl = $("gpa-chart-title");
  const legendTermEl = $("gpa-legend-term-label");
  const periodColEl = $("gpa-table-period-col");
  const termGroupColEl = $("gpa-table-term-group-col");
  const tooltipEl = $("gpa-chart-tooltip");
  if (!wrap || !tbody) return;

  if (tooltipEl) tooltipEl.style.display = "none";

  // Đồng bộ trạng thái nút segmented control
  document.querySelectorAll("[data-gpa-scale]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.gpaScale === _gpaChartState.scale);
  });
  document.querySelectorAll("[data-gpa-group]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.gpaGroup === _gpaChartState.group);
  });

  const isScale4 = _gpaChartState.scale === "4";
  const isYear = _gpaChartState.group === "year";
  if (titleEl) {
    titleEl.textContent = `Biến động GPA (${isScale4 ? "Hệ 4" : "Hệ 10"}) theo ${isYear ? "Năm học" : "Học kỳ"}`;
  }
  if (legendTermEl) {
    legendTermEl.textContent = isYear ? "GPA Năm học" : "GPA Học kỳ";
  }
  if (periodColEl) {
    periodColEl.textContent = isYear ? "Năm học" : "Học kỳ";
  }
  if (termGroupColEl) {
    termGroupColEl.textContent = isYear ? "Điểm Năm học" : "Điểm Học kỳ";
  }

  const series = computeGpaTrendSeries(_gpaChartState.group);
  if (series.length === 0) {
    wrap.innerHTML = `<div class="grad-target-empty">Chưa có học kỳ nào có điểm tổng kết để vẽ biểu đồ.</div>`;
    tbody.innerHTML = `<tr><td colspan="9" class="text-center font-medium">Chưa có dữ liệu điểm tổng kết.</td></tr>`;
    return;
  }

  // Vẽ SVG Line Chart (tỉ lệ ngang gọn để không chiếm quá nhiều chiều cao màn hình)
  const W = 1120;
  const H = 260;
  const padL = 52;
  const padR = 32;
  const padT = 24;
  const padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = isScale4 ? 4.0 : 10.0;
  const gridTicks = isScale4 ? [0, 1.0, 2.0, 2.5, 3.2, 3.6, 4.0] : [0, 4.0, 5.5, 7.0, 8.5, 10.0];

  const xAt = (idx) =>
    series.length === 1 ? padL + plotW / 2 : padL + (idx / (series.length - 1)) * plotW;
  const yAt = (val) => padT + plotH - (Math.max(0, Math.min(maxVal, val)) / maxVal) * plotH;

  const termVals = series.map((d) => (isScale4 ? d.termGpa4 : d.termGpa10));
  const cumVals = series.map((d) => (isScale4 ? d.cumGpa4 : d.cumGpa10));

  const gridLinesSvg = gridTicks
    .map((tick) => {
      const y = yAt(tick);
      const isHighlight = isScale4 ? tick === 3.2 || tick === 3.6 || tick === 2.5 : tick === 7.0 || tick === 8.5;
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
          class="gpa-grid-line ${isHighlight ? "is-ref" : ""}" />
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="gpa-axis-label">${tick.toFixed(1)}</text>
      `;
    })
    .join("");

  const termPts = termVals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
  const cumPts = cumVals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");

  const cumAreaPts =
    series.length > 1
      ? `${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${cumPts} ${xAt(series.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`
      : "";

  const pointsAndLabelsSvg = series
    .map((d, i) => {
      const cx = xAt(i);
      const ty = yAt(termVals[i]);
      const cy = yAt(cumVals[i]);
      const tooClose = Math.abs(ty - cy) < 18;
      const tLabelY = tooClose ? (ty <= cy ? ty - 11 : ty + 16) : ty - 10;
      const cLabelY = tooClose ? (cy < ty ? cy - 11 : cy + 16) : cy + 16;

      return `
        <g class="gpa-point-group" data-idx="${i}">
          <line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + plotH}" class="gpa-hover-guide" />
          <circle cx="${cx.toFixed(1)}" cy="${ty.toFixed(1)}" r="5" class="gpa-dot-term" />
          <text x="${cx.toFixed(1)}" y="${tLabelY.toFixed(1)}" text-anchor="middle" class="gpa-val-label is-term">${termVals[i].toFixed(2)}</text>
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" class="gpa-dot-cum" />
          <text x="${cx.toFixed(1)}" y="${cLabelY.toFixed(1)}" text-anchor="middle" class="gpa-val-label is-cum">${cumVals[i].toFixed(2)}</text>
          <text x="${cx.toFixed(1)}" y="${H - 18}" text-anchor="middle" class="gpa-x-label">${escapeGradHtml(d.shortLabel)}</text>
          <rect x="${(cx - Math.max(24, plotW / Math.max(2, series.length * 2))).toFixed(1)}" y="${padT}" width="${(Math.max(48, plotW / Math.max(1, series.length))).toFixed(1)}" height="${plotH + 26}" fill="transparent" class="gpa-hit-area" data-idx="${i}" />
        </g>
      `;
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="gpa-line-svg" role="img" aria-label="Biểu đồ biến động GPA">
      <defs>
        <linearGradient id="gpaCumGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.22" />
          <stop offset="100%" stop-color="#f59e0b" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      ${gridLinesSvg}
      ${cumAreaPts ? `<polygon points="${cumAreaPts}" fill="url(#gpaCumGrad)" />` : ""}
      ${series.length > 1 ? `<polyline points="${termPts}" fill="none" class="gpa-line-term" />` : ""}
      ${series.length > 1 ? `<polyline points="${cumPts}" fill="none" class="gpa-line-cum" />` : ""}
      ${pointsAndLabelsSvg}
    </svg>
  `;

  // Gắn sự kiện hover tooltip
  if (tooltipEl) {
    wrap.querySelectorAll(".gpa-hit-area").forEach((hit) => {
      hit.addEventListener("mouseenter", () => {
        const idx = parseInt(hit.dataset.idx, 10);
        const item = series[idx];
        if (!item) return;
        const termValStr = isScale4 ? item.termGpa4.toFixed(2) : item.termGpa10.toFixed(2);
        const cumValStr = isScale4 ? item.cumGpa4.toFixed(2) : item.cumGpa10.toFixed(2);
        tooltipEl.innerHTML = `
          <div class="gpa-tt-title">${escapeGradHtml(item.label)}</div>
          <div class="gpa-tt-row"><span class="legend-swatch legend-term"></span> ${isYear ? "GPA Năm" : "GPA Kỳ"}: <strong>${termValStr}</strong> (${escapeGradHtml(item.termRank)})</div>
          <div class="gpa-tt-row"><span class="legend-swatch legend-cum"></span> Tích lũy: <strong>${cumValStr}</strong> (${escapeGradHtml(item.cumRank)})</div>
          <div class="gpa-tt-sub">Số tín chỉ tính GPA: ${item.semTC} TC</div>
        `;
        tooltipEl.style.display = "block";
      });
      hit.addEventListener("mousemove", (ev) => {
        const card = wrap.closest(".gpa-chart-card");
        if (!card) return;
        const rect = card.getBoundingClientRect();
        let left = ev.clientX - rect.left + 14;
        let top = ev.clientY - rect.top - 12;
        if (left + 230 > rect.width) left = ev.clientX - rect.left - 235;
        if (top < 8) top = 8;
        tooltipEl.style.left = `${Math.max(8, left)}px`;
        tooltipEl.style.top = `${top}px`;
      });
      hit.addEventListener("mouseleave", () => {
        tooltipEl.style.display = "none";
      });
    });
  }

  // Bảng thống kê bên dưới biểu đồ
  if (!isYear) {
    // Chia theo từng Năm học -> các Học kỳ bên dưới để dễ theo dõi
    const yearOrder = [];
    const yearGroups = {};
    const histMap = {};
    (_lastGradeCalcState?.semesterHistory || []).forEach((s) => {
      if (s.hasGrades && s.semTC > 0) histMap[s.semesterName] = s;
    });

    series.forEach((d) => {
      const yr = parseAcademicYearFromSemesterName(d.rawLabel || d.label);
      if (!yearGroups[yr]) {
        yearOrder.push(yr);
        yearGroups[yr] = {
          year: yr,
          items: [],
          totalTC: 0,
          sum10: 0,
          sum4: 0,
        };
      }
      const g = yearGroups[yr];
      g.items.push(d);
      const raw = histMap[d.rawLabel || d.label];
      g.totalTC += d.semTC;
      g.sum10 += raw ? raw.semSum10 : d.termGpa10 * d.semTC;
      g.sum4 += raw ? raw.semSum4 : d.termGpa4 * d.semTC;
    });

    let rowNum = 0;
    tbody.innerHTML = yearOrder
      .map((yr) => {
        const g = yearGroups[yr];
        const y10 = g.totalTC > 0 ? roundGPA(g.sum10, g.totalTC) : "0.00";
        const y4 = g.totalTC > 0 ? roundGPA(g.sum4, g.totalTC) : "0.00";
        const yRank = getXepLoaiHocLuc(parseFloat(y4));

        const headerRow = `
          <tr class="gpa-year-group-row">
            <td colspan="9">
              <div class="gpa-year-group-inner">
                <span class="gpa-year-group-title">📅 Năm học ${escapeGradHtml(yr)}</span>
                <span class="gpa-year-group-meta">
                  <span>${g.items.length} học kỳ · ${g.totalTC} TC</span>
                  <span>TB Năm: <strong>${y10}</strong> (Hệ 10) · <strong class="text-blue">${y4}</strong> (Hệ 4) — ${escapeGradHtml(yRank)}</span>
                </span>
              </div>
            </td>
          </tr>`;

        const childRows = g.items
          .map((d) => {
            rowNum += 1;
            const hkMatch = String(d.rawLabel || d.label).match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
            const termLabel = hkMatch ? `Kỳ ${hkMatch[1]}` : d.label;
            return `
              <tr class="gpa-sem-child-row">
                <td class="text-center">${rowNum}</td>
                <td class="font-medium"><span class="gpa-sem-child-label">${escapeGradHtml(termLabel)}</span></td>
                <td class="text-center">${d.semTC}</td>
                <td class="text-center font-bold gpa-cell-term gpa-col-term-start">${d.termGpa10.toFixed(2)}</td>
                <td class="text-center font-bold text-blue gpa-cell-term">${d.termGpa4.toFixed(2)}</td>
                <td class="text-center gpa-cell-term">${escapeGradHtml(d.termRank)}</td>
                <td class="text-center font-bold gpa-cell-cum gpa-col-cum-start">${d.cumGpa10.toFixed(2)}</td>
                <td class="text-center font-bold text-orange gpa-cell-cum">${d.cumGpa4.toFixed(2)}</td>
                <td class="text-center font-medium gpa-cell-cum">${escapeGradHtml(d.cumRank)}</td>
              </tr>`;
          })
          .join("");

        return headerRow + childRows;
      })
      .join("");
  } else {
    tbody.innerHTML = series
      .map(
        (d, idx) => `
        <tr>
          <td class="text-center">${idx + 1}</td>
          <td class="font-medium">${escapeGradHtml(d.label)}</td>
          <td class="text-center">${d.semTC}</td>
          <td class="text-center font-bold gpa-cell-term gpa-col-term-start">${d.termGpa10.toFixed(2)}</td>
          <td class="text-center font-bold text-blue gpa-cell-term">${d.termGpa4.toFixed(2)}</td>
          <td class="text-center gpa-cell-term">${escapeGradHtml(d.termRank)}</td>
          <td class="text-center font-bold gpa-cell-cum gpa-col-cum-start">${d.cumGpa10.toFixed(2)}</td>
          <td class="text-center font-bold text-orange gpa-cell-cum">${d.cumGpa4.toFixed(2)}</td>
          <td class="text-center font-medium gpa-cell-cum">${escapeGradHtml(d.cumRank)}</td>
        </tr>`,
      )
      .join("");
  }
}

function ensureClassAvgCacheLoaded() {
  if (_gpaChartState.cacheLoaded) return Promise.resolve();
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      _gpaChartState.cacheLoaded = true;
      resolve();
      return;
    }
    chrome.storage.local.get(["iuh_class_avg_cache"], (res) => {
      if (res && res.iuh_class_avg_cache && typeof res.iuh_class_avg_cache === "object") {
        _gpaChartState.classAvgCache = res.iuh_class_avg_cache;
      }
      _gpaChartState.cacheLoaded = true;
      resolve();
    });
  });
}

function saveClassAvgCache() {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    chrome.storage.local.set({ iuh_class_avg_cache: _gpaChartState.classAvgCache });
  }
}

function switchGpaSubtab(subtab) {
  const target = subtab === "class-avg" ? "class-avg" : "trend";
  _gpaChartState.subtab = target;

  document.querySelectorAll("[data-gpa-subtab]").forEach((btn) => {
    const isActive = btn.dataset.gpaSubtab === target;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  const panelTrend = $("gpa-panel-trend");
  const panelClassAvg = $("gpa-panel-class-avg");
  const trendControls = $("gpa-trend-controls");
  const classAvgControls = $("gpa-class-avg-controls");

  if (panelTrend) panelTrend.style.display = target === "trend" ? "block" : "none";
  if (panelClassAvg) panelClassAvg.style.display = target === "class-avg" ? "block" : "none";
  if (trendControls) trendControls.style.display = target === "trend" ? "flex" : "none";
  if (classAvgControls) classAvgControls.style.display = target === "class-avg" ? "flex" : "none";

  if (target === "trend") {
    renderGpaChartView();
  } else {
    loadAndRenderClassAvgView(false);
  }
}

function truncateChartSubject(str, maxLen = 22) {
  const s = String(str || "").trim();
  if (s.length <= maxLen) return [s];
  const words = s.split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxLen) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
      if (lines.length === 2) break;
    }
  }
  if (cur && lines.length < 2) lines.push(cur);
  else if (lines.length === 2 && words.join(" ").length > lines.join(" ").length) {
    lines[1] = lines[1].slice(0, Math.max(4, maxLen - 1)) + "…";
  }
  return lines;
}

function renderClassAvgChartAndTable(dotLabel, items) {
  const wrap = $("class-avg-svg-wrap");
  const tbody = $("class-avg-table-body");
  const titleEl = $("class-avg-chart-title");
  const tooltipEl = $("class-avg-tooltip");
  if (!wrap || !tbody) return;

  if (tooltipEl) tooltipEl.style.display = "none";
  if (titleEl) {
    titleEl.textContent = dotLabel
      ? `So sánh Điểm của bạn & Điểm TB lớp HP — ${dotLabel}`
      : "So sánh Điểm của bạn & Điểm TB lớp học phần";
  }

  if (!items || items.length === 0) {
    wrap.innerHTML = `<div class="grad-target-empty">Học kỳ này chưa có dữ liệu thống kê điểm lớp học phần trên cổng sinh viên.</div>`;
    tbody.innerHTML = `<tr><td colspan="6" class="text-center font-medium">Chưa có dữ liệu điểm lớp học phần cho học kỳ này.</td></tr>`;
    return;
  }

  const count = items.length;
  const W = Math.max(1060, count * 130 + 100);
  const H = 265;
  const padL = 48;
  const padR = 32;
  const padT = 26;
  const padB = 56;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slotW = plotW / count;
  const barW = Math.min(68, Math.max(28, slotW * 0.48));
  const yAt = (val) => padT + plotH - (Math.max(0, Math.min(10, val)) / 10) * plotH;
  const xCenter = (i) => padL + slotW * i + slotW / 2;

  const gridTicks = [0, 2, 4, 5, 6, 8, 10];
  const gridSvg = gridTicks
    .map((t) => {
      const y = yAt(t);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
          class="gpa-grid-line ${t === 5 || t === 8 ? "is-ref" : ""}" />
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="gpa-axis-label">${t}</text>
      `;
    })
    .join("");

  // Đường nối Điểm TB lớp học phần
  const avgCoords = items
    .map((it, i) => (it.classAvg !== null ? `${xCenter(i).toFixed(1)},${yAt(it.classAvg).toFixed(1)}` : null))
    .filter(Boolean);

  const columnsAndDotsSvg = items
    .map((it, i) => {
      const cx = xCenter(i);
      const bx = cx - barW / 2;
      const myVal = it.myScore;
      const hasBar = myVal !== null && !it.isHide;
      const barTop = hasBar ? yAt(myVal) : yAt(0);
      const barH = hasBar ? Math.max(2, padT + plotH - barTop) : 0;

      const barEl = it.isHide
        ? `<rect x="${bx.toFixed(1)}" y="${(padT + plotH - 36).toFixed(1)}" width="${barW.toFixed(1)}" height="36" rx="6" class="ca-bar-hidden" />
           <text x="${cx.toFixed(1)}" y="${(padT + plotH - 14).toFixed(1)}" text-anchor="middle" class="ca-bar-label">🔒</text>`
        : hasBar
          ? `<rect x="${bx.toFixed(1)}" y="${barTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="6" class="ca-bar" />
             <text x="${cx.toFixed(1)}" y="${(barTop - 7).toFixed(1)}" text-anchor="middle" class="ca-bar-label">${myVal.toFixed(1)}</text>`
          : "";

      const avgDotEl =
        it.classAvg !== null
          ? `<circle cx="${cx.toFixed(1)}" cy="${yAt(it.classAvg).toFixed(1)}" r="5.5" class="ca-dot-avg" />`
          : "";

      const labelLines = truncateChartSubject(it.subject, count > 5 ? 16 : 22);
      const xLabelEl = labelLines
        .map(
          (line, li) =>
            `<text x="${cx.toFixed(1)}" y="${(H - 36 + li * 15).toFixed(1)}" text-anchor="middle" class="ca-x-label">${escapeGradHtml(line)}</text>`,
        )
        .join("");

      return `
        <g class="gpa-point-group" data-ca-idx="${i}">
          <rect x="${(padL + slotW * i).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" class="ca-slot-hover" />
          ${barEl}
          ${avgDotEl}
          ${xLabelEl}
          <rect x="${(padL + slotW * i).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH + 46}" fill="transparent" class="ca-hit-area" data-ca-idx="${i}" />
        </g>
      `;
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="gpa-line-svg" role="img" aria-label="Biểu đồ so sánh Điểm của bạn và Điểm TB lớp học phần">
      ${gridSvg}
      ${avgCoords.length > 1 ? `<polyline points="${avgCoords.join(" ")}" fill="none" class="ca-line-avg" />` : ""}
      ${columnsAndDotsSvg}
    </svg>
  `;

  if (tooltipEl) {
    wrap.querySelectorAll(".ca-hit-area").forEach((hit) => {
      hit.addEventListener("mouseenter", () => {
        const idx = parseInt(hit.dataset.caIdx, 10);
        const it = items[idx];
        if (!it) return;
        const myStr = it.isHide
          ? "🔒 Cần đánh giá môn học để xem"
          : it.myScore !== null
            ? `<strong>${it.myScore.toFixed(2)}</strong>`
            : "—";
        const avgStr = it.classAvg !== null ? `<strong>${it.classAvg.toFixed(2)}</strong>` : "—";
        let diffHtml = "";
        if (it.diff !== null) {
          const sign = it.diff > 0 ? "+" : "";
          const cls = it.diff > 0 ? "text-green" : it.diff < 0 ? "text-orange" : "text-muted";
          const note = it.diff > 0 ? "cao hơn TB lớp" : it.diff < 0 ? "thấp hơn TB lớp" : "bằng TB lớp";
          diffHtml = `<div class="gpa-tt-sub">Chênh lệch: <strong class="${cls}">${sign}${it.diff.toFixed(2)}</strong> (${note})</div>`;
        }
        tooltipEl.innerHTML = `
          <div class="gpa-tt-title">${escapeGradHtml(it.subject)}</div>
          <div class="gpa-tt-row"><span class="legend-swatch legend-bar-my"></span> Điểm của bạn: ${myStr}</div>
          <div class="gpa-tt-row"><span class="legend-swatch legend-line-avg"></span> Điểm TB lớp HP: ${avgStr}</div>
          ${diffHtml}
        `;
        tooltipEl.style.display = "block";
      });
      hit.addEventListener("mousemove", (ev) => {
        const card = wrap.closest(".gpa-chart-card");
        if (!card) return;
        const rect = card.getBoundingClientRect();
        let left = ev.clientX - rect.left + 14;
        let top = ev.clientY - rect.top - 12;
        if (left + 250 > rect.width) left = ev.clientX - rect.left - 255;
        if (top < 8) top = 8;
        tooltipEl.style.left = `${Math.max(8, left)}px`;
        tooltipEl.style.top = `${top}px`;
      });
      hit.addEventListener("mouseleave", () => {
        tooltipEl.style.display = "none";
      });
    });
  }

  tbody.innerHTML = items
    .map((it, idx) => {
      const myCell = it.isHide
        ? `<span class="text-orange" title="Vui lòng thực hiện đánh giá môn học trên sv.iuh.edu.vn để xem điểm">🔒 Đang ẩn</span>`
        : it.myScore !== null
          ? `<strong>${it.myScore.toFixed(2)}</strong>`
          : "—";
      const avgCell = it.classAvg !== null ? `<strong>${it.classAvg.toFixed(2)}</strong>` : "—";

      let diffCell = "—";
      let badgeCell = `<span class="ca-diff-badge ca-diff-zero">Chưa đủ dữ liệu</span>`;
      if (it.isHide) {
        badgeCell = `<span class="ca-diff-badge ca-diff-neg">Chưa đánh giá</span>`;
      } else if (it.diff !== null) {
        if (it.diff > 0) {
          diffCell = `<strong class="text-green">+${it.diff.toFixed(2)}</strong>`;
          badgeCell = `<span class="ca-diff-badge ca-diff-pos">▲ Cao hơn TB lớp</span>`;
        } else if (it.diff < 0) {
          diffCell = `<strong class="text-orange">${it.diff.toFixed(2)}</strong>`;
          badgeCell = `<span class="ca-diff-badge ca-diff-neg">▼ Thấp hơn TB lớp</span>`;
        } else {
          diffCell = `<strong>0.00</strong>`;
          badgeCell = `<span class="ca-diff-badge ca-diff-zero">= Bằng TB lớp</span>`;
        }
      }

      return `
        <tr>
          <td class="text-center">${idx + 1}</td>
          <td class="font-medium">${escapeGradHtml(it.subject)}</td>
          <td class="text-center">${myCell}</td>
          <td class="text-center text-orange">${avgCell}</td>
          <td class="text-center">${diffCell}</td>
          <td class="text-center">${badgeCell}</td>
        </tr>`;
    })
    .join("");
}

function filterPopulatedDotsForClassAvg(dotList) {
  const gradedLabels = new Set();

  (_lastGradeCalcState?.semesterHistory || []).forEach((s) => {
    if (s.hasGrades && s.semTC > 0) {
      gradedLabels.add(formatSemesterDisplayName(s.semesterName));
    }
  });

  if (gradedLabels.size === 0 && Array.isArray(globalDashboardData?.semesters)) {
    globalDashboardData.semesters.forEach((sem) => {
      const hasScore = (sem.subjects || []).some(
        (sub) => sub.diem10 !== null && sub.diem10 !== undefined && !isNaN(Number(sub.diem10)),
      );
      if (hasScore) {
        gradedLabels.add(formatSemesterDisplayName(sem.semesterName));
      }
    });
  }

  const isKnownEmpty = (id) => {
    const cached = _gpaChartState.classAvgCache[id];
    return Array.isArray(cached) && cached.length === 0;
  };

  if (gradedLabels.size > 0) {
    const matched = dotList.filter(
      (d) => gradedLabels.has(formatSemesterDisplayName(d.label)) && !isKnownEmpty(d.id),
    );
    if (matched.length > 0) return matched;
  }

  const nonEmpty = dotList.filter((d) => !isKnownEmpty(d.id));
  return nonEmpty.length > 0 ? nonEmpty : dotList;
}

function renderClassAvgDotPills(pillsEl, sortedDots, activeDotId) {
  if (!pillsEl) return;
  pillsEl.innerHTML = sortedDots
    .map((d) => {
      const isActive = d.id === activeDotId;
      const label = formatSemesterDisplayName(d.label);
      return `
        <button
          type="button"
          role="tab"
          aria-selected="${isActive ? "true" : "false"}"
          class="ca-dot-pill ${isActive ? "active" : ""}"
          data-dot-id="${escapeGradHtml(d.id)}"
        >
          ${escapeGradHtml(label)}
        </button>`;
    })
    .join("");
}

async function loadAndRenderClassAvgView(forceRefresh = false) {
  const pillsEl = $("class-avg-dot-pills");
  const wrap = $("class-avg-svg-wrap");
  const tbody = $("class-avg-table-body");
  const refreshBtn = $("btn-refresh-class-avg");
  if (!pillsEl || !wrap || !tbody) return;

  await ensureClassAvgCacheLoaded();

  let dotList = Array.isArray(globalDashboardData?.dotList)
    ? globalDashboardData.dotList
    : [];

  if (dotList.length === 0) {
    wrap.innerHTML = `<div class="grad-target-empty">⏳ Đang tải danh sách học kỳ từ sv.iuh.edu.vn...</div>`;
    if (typeof fetchDashboardDotList === "function") {
      const res = await fetchDashboardDotList();
      if (res.status === "REQUIRE_LOGIN") {
        pillsEl.innerHTML = "";
        wrap.innerHTML = `<div class="grad-target-empty">🔑 Phiên đăng nhập <b>sv.iuh.edu.vn</b> đã hết hạn. Vui lòng quay lại Bảng điểm và bấm <b>Làm mới dữ liệu gốc</b> để đăng nhập lại.</div>`;
        tbody.innerHTML = `<tr><td colspan="6" class="text-center font-medium text-orange">Cần đăng nhập lại sv.iuh.edu.vn</td></tr>`;
        return;
      }
      dotList = res.dotList || [];
      if (dotList.length > 0 && globalDashboardData) {
        globalDashboardData.dotList = dotList;
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.set({ iuh_grade_data: globalDashboardData });
        }
      }
    }
  }

  if (dotList.length === 0) {
    pillsEl.innerHTML = "";
    wrap.innerHTML = `<div class="grad-target-empty">Chưa lấy được danh sách học kỳ từ sv.iuh.edu.vn. Hãy bấm <b>Làm mới dữ liệu gốc</b> ở trang Bảng điểm rồi thử lại.</div>`;
    tbody.innerHTML = `<tr><td colspan="6" class="text-center font-medium">Chưa có dữ liệu.</td></tr>`;
    return;
  }

  // Chỉ giữ lại các học kỳ đã có dữ liệu (khớp bảng điểm & không rỗng) — mới nhất lên trước
  const populatedDots = filterPopulatedDotsForClassAvg(dotList);
  const sortedDots = [...populatedDots].reverse();

  if (
    !_gpaChartState.selectedDotId ||
    !sortedDots.some((d) => d.id === _gpaChartState.selectedDotId)
  ) {
    const def = populatedDots.find((d) => d.selected) || sortedDots[0];
    _gpaChartState.selectedDotId = def ? def.id : sortedDots[0].id;
  }

  const activeDotId = _gpaChartState.selectedDotId;
  renderClassAvgDotPills(pillsEl, sortedDots, activeDotId);

  const activeDot = sortedDots.find((d) => d.id === activeDotId);
  const dotLabel = activeDot ? formatSemesterDisplayName(activeDot.label) : `Đợt ${activeDotId}`;

  if (!forceRefresh && Array.isArray(_gpaChartState.classAvgCache[activeDotId]) && _gpaChartState.classAvgCache[activeDotId].length > 0) {
    renderClassAvgChartAndTable(dotLabel, _gpaChartState.classAvgCache[activeDotId]);
    return;
  }

  if (refreshBtn) refreshBtn.disabled = true;
  wrap.innerHTML = `<div class="grad-target-empty">⏳ Đang tải biểu đồ so sánh lớp học phần (${escapeGradHtml(dotLabel)})...</div>`;
  tbody.innerHTML = `<tr><td colspan="6" class="text-center font-medium">Đang tải dữ liệu...</td></tr>`;

  try {
    if (typeof fetchClassAvgChartByDot !== "function") return;
    const res = await fetchClassAvgChartByDot(activeDotId);
    if (res.status === "REQUIRE_LOGIN") {
      wrap.innerHTML = `<div class="grad-target-empty">🔑 Phiên đăng nhập <b>sv.iuh.edu.vn</b> đã hết hạn. Vui lòng quay lại Bảng điểm và bấm <b>Làm mới dữ liệu gốc</b> để khôi phục phiên.</div>`;
      tbody.innerHTML = `<tr><td colspan="6" class="text-center font-medium text-orange">Phiên đăng nhập hết hạn</td></tr>`;
      return;
    }
    if (res.status === "ERROR") {
      wrap.innerHTML = `<div class="grad-target-empty">⚠️ Không thể kết nối tới <b>sv.iuh.edu.vn</b>. Vui lòng kiểm tra mạng và bấm <b>🔄 Tải lại</b>.</div>`;
      tbody.innerHTML = `<tr><td colspan="6" class="text-center font-medium text-orange">Lỗi tải dữ liệu</td></tr>`;
      return;
    }
    const items = res.items || [];
    _gpaChartState.classAvgCache[activeDotId] = items;
    saveClassAvgCache();

    // Nếu học kỳ vừa tải thực tế không có dữ liệu trên cổng SV, ẩn pill rỗng và chuyển sang kỳ gần nhất khác
    if (items.length === 0) {
      const remaining = sortedDots.filter((d) => d.id !== activeDotId);
      if (remaining.length > 0) {
        _gpaChartState.selectedDotId = remaining[0].id;
        renderClassAvgDotPills(pillsEl, remaining, _gpaChartState.selectedDotId);
        loadAndRenderClassAvgView(false);
        return;
      }
    }

    renderClassAvgChartAndTable(dotLabel, items);
  } finally {
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

function initGpaChartControls() {
  if (_gpaChartState.bound) return;
  _gpaChartState.bound = true;

  document.querySelectorAll("[data-gpa-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchGpaSubtab(btn.dataset.gpaSubtab || "trend");
    });
  });

  document.querySelectorAll("[data-gpa-scale]").forEach((btn) => {
    btn.addEventListener("click", () => {
      _gpaChartState.scale = btn.dataset.gpaScale || "4";
      renderGpaChartView();
    });
  });

  document.querySelectorAll("[data-gpa-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      _gpaChartState.group = btn.dataset.gpaGroup || "semester";
      renderGpaChartView();
    });
  });

  const dotPills = $("class-avg-dot-pills");
  if (dotPills) {
    dotPills.addEventListener("click", (e) => {
      const btn = e.target.closest(".ca-dot-pill");
      if (!btn || !btn.dataset.dotId) return;
      if (_gpaChartState.selectedDotId === btn.dataset.dotId) return;
      _gpaChartState.selectedDotId = btn.dataset.dotId;
      loadAndRenderClassAvgView(false);
    });
  }

  const refreshBtn = $("btn-refresh-class-avg");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", () => {
      loadAndRenderClassAvgView(true);
    });
  }
}

function refreshActiveGradeSubViews() {
  const tabImprove = $("tab-content-improve");
  const tabGpaChart = $("tab-content-gpa-chart");
  if (tabImprove && tabImprove.style.display !== "none") {
    renderImproveView();
  }
  if (tabGpaChart && tabGpaChart.style.display !== "none") {
    if (_gpaChartState.subtab === "class-avg") {
      loadAndRenderClassAvgView(false);
    } else {
      renderGpaChartView();
    }
  }
}

window.computeRemainingCtkGpaCourses = computeRemainingCtkGpaCourses;
window.decomposeCreditsToCourseBreakdown = decomposeCreditsToCourseBreakdown;
window.computeGraduationTargetRows = computeGraduationTargetRows;
window.getLastGradeCalcState = () => _lastGradeCalcState;
window.getPortalCtkData = () =>
  _portalCtkData || (typeof _ctkCache !== "undefined" ? _ctkCache : null);
window.getGlobalDashboardData = () => globalDashboardData;

function triggerSync() {
  const btnSync = $("btn-sync-grades");
  const tbody = $("grade-table-body");

  if (!tbody) return;

  if (btnSync) {
    btnSync.innerHTML = `<span class="icon">⏳</span> Đang đồng bộ...`;
    btnSync.style.pointerEvents = "none";
  }

  tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium">Đang tải và phân tích dữ liệu từ trường...</td></tr>`;

  fetchAndProcessGrades()
    .then((data) => {
      if (btnSync) btnSync.style.pointerEvents = "auto";

      if (data === "REQUIRE_LOGIN" || data === "AUTH_REQUIRED") {
        tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium text-orange">Phiên đăng nhập hết hạn. Đang mở lại phiên ngầm...</td></tr>`;
        if (btnSync)
          btnSync.innerHTML = `<span class="icon">🔑</span> Đang khôi phục...`;

        chrome.runtime.sendMessage(
          { action: "renewSessionViaGhostTab" },
          (response) => {
            if (chrome.runtime.lastError) {
              tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium text-red">Lỗi kết nối nội bộ. Hãy tải lại trang Dashboard.</td></tr>`;
              if (btnSync)
                btnSync.innerHTML = `<span class="icon">❌</span> Thất bại`;
              return;
            }
            if (response && response.success) {
              triggerSync();
            } else {
              // [SỬA LỖI VÒNG LẶP] Xử lý khi đăng nhập ngầm thất bại
              tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium text-red">Đăng nhập tự động thất bại. Vui lòng kiểm tra lại tài khoản.</td></tr>`;
              if (btnSync) {
                btnSync.style.pointerEvents = "auto";
                btnSync.innerHTML = `<span class="icon">❌</span> Thất bại`;
              }
            }
          },
        );
        return;
      }

      if (!data) {
        tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium score-low">Lỗi kết nối. Vui lòng thử lại sau.</td></tr>`;
        if (btnSync)
          btnSync.innerHTML = `<span class="icon">❌</span> Lỗi mạng`;
        return;
      }

      globalDashboardData = data;
      renderDashboard(data);

      if (btnSync) {
        btnSync.innerHTML = `<span class="icon">✅</span> Đã cập nhật`;
        setTimeout(() => {
          btnSync.innerHTML = `<span class="icon">🔄</span> Làm mới dữ liệu gốc`;
        }, 3000);
      }
    })
    .catch(() => {
      tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium score-low">Có lỗi khi xử lý dữ liệu.</td></tr>`;
      if (btnSync) {
        btnSync.style.pointerEvents = "auto";
        btnSync.innerHTML = `<span class="icon">❌</span> Thất bại`;
      }
    });
}

// Helper: update a portal color picker trigger UI element
function updatePortalColorTrigger(id, hex) {
  const el = document.getElementById(id);
  if (!el) return;
  el.setAttribute("data-hex", hex);
  const swatch = el.querySelector(".portal-color-swatch");
  const display = el.querySelector(".portal-hex-display");
  if (swatch) swatch.style.background = hex;
  if (display) display.textContent = hex;
}

function syncLmsCredsInputsState() {
  const chkUseSv = $("setting-lms-use-sv-creds");
  const customWrap = $("setting-lms-custom-creds");
  const txtLmsUser = $("setting-lms-user");
  const txtLmsPass = $("setting-lms-pass");
  const useSv = chkUseSv ? chkUseSv.checked : true;
  if (customWrap) {
    customWrap.classList.toggle("is-disabled", useSv);
  }
  if (txtLmsUser) txtLmsUser.disabled = useSv;
  if (txtLmsPass) txtLmsPass.disabled = useSv;
}

function renderNotifyHistoryList(history) {
  const container = $("notify-history-list");
  if (!container) return;
  const items = Array.isArray(history) ? history : [];
  if (items.length === 0) {
    container.innerHTML = `<div class="notify-history-empty">Chưa có thông báo nào được ghi nhận.</div>`;
    return;
  }

  container.innerHTML = items
    .slice(0, 50)
    .map((item) => {
      const ts = item.createdAt
        ? new Date(item.createdAt).toLocaleString("vi-VN")
        : "";
      const title = escapeGradHtml(item.title || "Thông báo IUH");
      const message = escapeGradHtml(item.message || "");
      const safeUrl =
        item.url && /^https?:\/\//i.test(String(item.url))
          ? escapeGradHtml(item.url)
          : "";
      return `
        <div class="notify-history-item">
          <div class="notify-history-item-head">
            <strong class="notify-history-item-title">${title}</strong>
            <span class="notify-history-item-time">${escapeGradHtml(ts)}</span>
          </div>
          ${message ? `<div class="notify-history-item-msg">${message}</div>` : ""}
          ${
            safeUrl
              ? `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="notify-history-item-link">Mở trang liên quan ↗</a>`
              : ""
          }
        </div>
      `;
    })
    .join("");
}

function loadNotifyHistoryToSettings() {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  chrome.storage.local.get(["iuh_notify_history"], (res) => {
    renderNotifyHistoryList(res?.iuh_notify_history || []);
  });
}

function loadSettingsToForm() {
  const txtWebApp = $("setting-webapp-url");
  const txtUser = $("setting-user");
  const txtPass = $("setting-pass");
  const chkAutoFill = $("setting-auto-fill");
  const chkAutoLogin = $("setting-auto-login");
  const chkLmsAutoLogin = $("setting-lms-autologin");
  const chkLmsUseSv = $("setting-lms-use-sv-creds");
  const txtLmsUser = $("setting-lms-user");
  const txtLmsPass = $("setting-lms-pass");
  const chkNotifyEnabled = $("setting-notify-enabled");
  const selNotifyInterval = $("setting-notify-interval");
  const chkNotifyGrades = $("setting-notify-grades");
  const chkNotifyExams = $("setting-notify-exams");
  const chkNotifySchedule = $("setting-notify-schedule");
  const chkNotifyLms = $("setting-notify-lms");

  chrome.storage.sync.get(
    [
      "webAppUrl",
      "iuhUser",
      "iuhPass",
      "autoFillInfo",
      "autoClickLogin",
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
      "notifySettings",
      "customColors",
      "calendarColorDirect",
      "calendarColorOnline",
      "calendarColorPractice",
      "calendarColorPostponed",
      "calendarColorExam",
    ],
    (result) => {
      if (txtWebApp) txtWebApp.value = result.webAppUrl || "";
      if (txtUser) txtUser.value = result.iuhUser || "";
      if (txtPass) txtPass.value = result.iuhPass || "";
      if (chkAutoFill) chkAutoFill.checked = result.autoFillInfo !== false;
      if (chkAutoLogin) chkAutoLogin.checked = result.autoClickLogin !== false;

      if (chkLmsAutoLogin) {
        chkLmsAutoLogin.checked = result.lmsAutoLoginEnabled === true;
      }
      if (chkLmsUseSv) {
        chkLmsUseSv.checked = result.lmsUseSvCreds !== false;
      }
      if (txtLmsUser) txtLmsUser.value = result.lmsUser || "";
      if (txtLmsPass) txtLmsPass.value = result.lmsPass || "";
      syncLmsCredsInputsState();

      const ns = result.notifySettings && typeof result.notifySettings === "object"
        ? result.notifySettings
        : {};
      if (chkNotifyEnabled) {
        chkNotifyEnabled.checked =
          result.notifyEnabled !== undefined
            ? result.notifyEnabled !== false
            : ns.enabled !== false;
      }
      if (selNotifyInterval) {
        const iv = Number(
          result.notifyInterval !== undefined ? result.notifyInterval : ns.intervalMinutes,
        );
        const validIv = [15, 30, 60, 120].includes(iv) ? String(iv) : "30";
        selNotifyInterval.value = validIv;
      }
      if (chkNotifyGrades) {
        chkNotifyGrades.checked =
          result.notifyNewGrades !== undefined
            ? result.notifyNewGrades !== false
            : ns.notifyNewGrades !== false;
      }
      if (chkNotifyExams) {
        chkNotifyExams.checked =
          result.notifyNewExams !== undefined
            ? result.notifyNewExams !== false
            : ns.notifyNewExams !== false;
      }
      if (chkNotifySchedule) {
        chkNotifySchedule.checked =
          result.notifyScheduleChanges !== undefined
            ? result.notifyScheduleChanges !== false
            : ns.notifyScheduleChanges !== false;
      }
      if (chkNotifyLms) {
        chkNotifyLms.checked =
          result.notifyLmsDeadlines !== undefined
            ? result.notifyLmsDeadlines !== false
            : ns.notifyLmsDeadlines !== false;
      }

      loadNotifyHistoryToSettings();

      const isValidHex = (hex) => /^#[0-9a-fA-F]{6}$/.test(hex);
      const getHex = (val, altVal, fallback) =>
        val && isValidHex(val)
          ? val
          : altVal && isValidHex(altVal)
          ? altVal
          : fallback;

      const custom = result.customColors || {};
      const hexDirect = getHex(
        result.calendarColorDirect,
        custom["ly-thuyet"],
        GOOGLE_COLORS["ly-thuyet"],
      );
      const hexOnline = getHex(
        result.calendarColorOnline,
        custom["truc-tuyen"],
        GOOGLE_COLORS["truc-tuyen"],
      );
      const hexPractice = getHex(
        result.calendarColorPractice,
        custom["thuc-hanh"],
        GOOGLE_COLORS["thuc-hanh"],
      );
      const hexPostponed = getHex(
        result.calendarColorPostponed,
        custom["tam-ngung"],
        GOOGLE_COLORS["tam-ngung"],
      );
      const hexExam = getHex(
        result.calendarColorExam,
        custom["thi"],
        GOOGLE_COLORS["thi"],
      );

      updatePortalColorTrigger("setting-color-direct", hexDirect);
      updatePortalColorTrigger("setting-color-online", hexOnline);
      updatePortalColorTrigger("setting-color-practice", hexPractice);
      updatePortalColorTrigger("setting-color-postponed", hexPostponed);
      updatePortalColorTrigger("setting-color-exam", hexExam);
    },
  );
}

function saveSettingsFromForm() {
  const txtWebApp = $("setting-webapp-url");
  const txtUser = $("setting-user");
  const txtPass = $("setting-pass");
  const chkAutoFill = $("setting-auto-fill");
  const chkAutoLogin = $("setting-auto-login");
  const chkLmsAutoLogin = $("setting-lms-autologin");
  const chkLmsUseSv = $("setting-lms-use-sv-creds");
  const txtLmsUser = $("setting-lms-user");
  const txtLmsPass = $("setting-lms-pass");
  const chkNotifyEnabled = $("setting-notify-enabled");
  const selNotifyInterval = $("setting-notify-interval");
  const chkNotifyGrades = $("setting-notify-grades");
  const chkNotifyExams = $("setting-notify-exams");
  const chkNotifySchedule = $("setting-notify-schedule");
  const chkNotifyLms = $("setting-notify-lms");
  const btnSaveSettings = $("btn-save-settings");

  if (!txtWebApp || !txtUser || !txtPass || !chkAutoFill || !chkAutoLogin)
    return;

  const getColorHex = (id, fallback) => {
    const el = document.getElementById(id);
    const hex = el ? el.getAttribute("data-hex") : null;
    return hex && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : fallback;
  };

  const hexDirect = getColorHex("setting-color-direct", GOOGLE_COLORS["ly-thuyet"]);
  const hexOnline = getColorHex("setting-color-online", GOOGLE_COLORS["truc-tuyen"]);
  const hexPractice = getColorHex("setting-color-practice", GOOGLE_COLORS["thuc-hanh"]);
  const hexPostponed = getColorHex("setting-color-postponed", GOOGLE_COLORS["tam-ngung"]);
  const hexExam = getColorHex("setting-color-exam", GOOGLE_COLORS["thi"]);

  const notifyIntervalNum = Number(selNotifyInterval?.value || 30) || 30;
  const notifySettingsObj = {
    enabled: chkNotifyEnabled ? chkNotifyEnabled.checked : true,
    intervalMinutes: notifyIntervalNum,
    notifyNewGrades: chkNotifyGrades ? chkNotifyGrades.checked : true,
    notifyNewExams: chkNotifyExams ? chkNotifyExams.checked : true,
    notifyScheduleChanges: chkNotifySchedule ? chkNotifySchedule.checked : true,
    notifyLmsDeadlines: chkNotifyLms ? chkNotifyLms.checked : true,
    lmsRemindHours: [24, 3],
  };

  const dataToSave = {
    webAppUrl: txtWebApp.value.trim(),
    iuhUser: txtUser.value.trim(),
    iuhPass: txtPass.value,
    autoFillInfo: chkAutoFill.checked,
    autoClickLogin: chkAutoLogin.checked,
    lmsAutoLoginEnabled: chkLmsAutoLogin ? chkLmsAutoLogin.checked : false,
    lmsUseSvCreds: chkLmsUseSv ? chkLmsUseSv.checked : true,
    lmsUser: txtLmsUser ? txtLmsUser.value.trim() : "",
    lmsPass: txtLmsPass ? txtLmsPass.value : "",
    notifyEnabled: notifySettingsObj.enabled,
    notifyInterval: notifySettingsObj.intervalMinutes,
    notifyNewGrades: notifySettingsObj.notifyNewGrades,
    notifyNewExams: notifySettingsObj.notifyNewExams,
    notifyScheduleChanges: notifySettingsObj.notifyScheduleChanges,
    notifyLmsDeadlines: notifySettingsObj.notifyLmsDeadlines,
    notifySettings: notifySettingsObj,
    calendarColorDirect: hexDirect,
    calendarColorOnline: hexOnline,
    calendarColorPractice: hexPractice,
    calendarColorPostponed: hexPostponed,
    calendarColorExam: hexExam,
    customColors: {
      "ly-thuyet": hexDirect,
      "thuc-hanh": hexPractice,
      "truc-tuyen": hexOnline,
      thi: hexExam,
      "tam-ngung": hexPostponed,
    },
  };

  chrome.storage.sync.set(dataToSave, () => {
    try {
      chrome.runtime.sendMessage(
        { action: "updateNotifySettings", settings: notifySettingsObj },
        () => {
          const ignoreErr = chrome.runtime.lastError;
        },
      );
    } catch (_) {}

    if (btnSaveSettings) {
      const oldText = btnSaveSettings.innerText;
      btnSaveSettings.innerText = "✅ Đã cấu hình hệ thống thành công!";
      btnSaveSettings.style.background = "var(--success)";
      setTimeout(() => {
        btnSaveSettings.innerText = oldText || "💾 Lưu cấu hình hệ thống";
        btnSaveSettings.style.background = "var(--primary)";
      }, 2000);
    }
  });
}

function initSurveyWidget() {
  const navSurvey = $("nav-survey");
  if (!navSurvey) return;

  let surveyProgressContainer = $("survey-progress-container");
  if (!surveyProgressContainer) {
    surveyProgressContainer = document.createElement("div");
    surveyProgressContainer.id = "survey-progress-container";
    surveyProgressContainer.style.display = "none";
    surveyProgressContainer.style.marginTop = "8px";
    surveyProgressContainer.style.padding = "12px";
    surveyProgressContainer.style.background = "rgba(40, 167, 69, 0.1)";
    surveyProgressContainer.style.border = "1px solid #28a745";
    surveyProgressContainer.style.borderRadius = "8px";
    surveyProgressContainer.style.fontSize = "12px";
    surveyProgressContainer.style.color = "var(--text-main)";
    surveyProgressContainer.innerHTML = `
            <div style="font-weight: bold; color: #28a745; margin-bottom: 6px;">🔄 Tiến trình Khảo sát:</div>
            <div id="survey-progress-text" style="margin-bottom: 6px;">Đang quét dữ liệu...</div>
            <div style="background: var(--bg-dark); border-radius: 4px; height: 10px; width: 100%; overflow: hidden;">
                <div id="survey-progress-bar" style="background: var(--warning); width: 100%; height: 100%; transition: width 0.3s;"></div>
            </div>
        `;
    navSurvey.parentNode.insertBefore(
      surveyProgressContainer,
      navSurvey.nextSibling,
    );
  }

  const ALL_SIDEBAR_NAV_IDS = [
    "nav-grades",
    "nav-schedule",
    "nav-survey",
    "nav-export",
    "nav-settings",
    "nav-ctk",
    "nav-lhp",
    "nav-lms",
    "nav-drl",
  ];
  const getCurrentContentNav = () =>
    ["nav-grades", "nav-export", "nav-settings", "nav-ctk", "nav-lhp", "nav-lms", "nav-drl"]
      .map((id) => $(id))
      .find((el) => el && el.classList.contains("active")) || $("nav-grades");
  const setExclusiveNavActive = (targetEl) => {
    ALL_SIDEBAR_NAV_IDS.forEach((id) => {
      const el = $(id);
      if (el) el.classList.remove("active");
    });
    if (targetEl) targetEl.classList.add("active");
  };

  navSurvey.addEventListener("click", (e) => {
    e.preventDefault();

    const prevContentNav = getCurrentContentNav();
    const navSurveyBtn = $("nav-survey");
    setExclusiveNavActive(navSurveyBtn);

    if (
      confirm(
        "Extension sẽ tự động chọn mức 'Bình thường' và điền form cho TẤT CẢ các phiếu khảo sát chưa làm. Bạn có muốn tiếp tục?",
      )
    ) {
      chrome.storage.local.remove("iuh_survey_status", () => {
        chrome.storage.local.set(
          {
            iuh_auto_survey_running: true,
            iuh_survey_current_index: 0,
            iuh_survey_urls: [],
          },
          () => {
            chrome.runtime.sendMessage({ action: "triggerAutoSurvey" });
          },
        );
      });
    } else {
      setExclusiveNavActive(prevContentNav);
    }
  });

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== "local") return;
    if (
      !(
        changes.iuh_survey_current_index ||
        changes.iuh_survey_urls ||
        changes.iuh_survey_status ||
        changes.iuh_auto_survey_running
      )
    )
      return;

    chrome.storage.local.get(
      [
        "iuh_auto_survey_running",
        "iuh_survey_current_index",
        "iuh_survey_urls",
        "iuh_survey_status",
      ],
      (data) => {
        const isRunning = data.iuh_auto_survey_running;
        const current = data.iuh_survey_current_index || 0;
        const urls = data.iuh_survey_urls || [];
        const total = urls.length;
        const status = data.iuh_survey_status;

        if (isRunning) {
          surveyProgressContainer.style.display = "block";
          if (total === 0) {
            $("survey-progress-text").innerText =
              "Đang tải danh sách khảo sát...";
            $("survey-progress-bar").style.width = "100%";
            $("survey-progress-bar").style.background = "var(--warning)";
          } else {
            const percent = Math.round((current / total) * 100);
            $("survey-progress-text").innerText =
              `Đang xử lý môn số ${current}/${total} (${percent}%)`;
            $("survey-progress-bar").style.width = `${percent}%`;
            $("survey-progress-bar").style.background = "#28a745";
          }
        } else {
          surveyProgressContainer.style.display = "none";
          if (status === "NO_SURVEYS") {
            alert(
              "🎉 Tuyệt vời! Bạn không còn phiếu khảo sát học phần nào cần làm.",
            );
            chrome.storage.local.remove("iuh_survey_status");
          } else if (status === "DONE") {
            alert("✅ Hoàn tất! Đã tự động điền xong toàn bộ phiếu khảo sát.");
            chrome.storage.local.remove("iuh_survey_status");
          }
        }
      },
    );
  });
}

function initScheduleModal() {
  const navSchedule = $("nav-schedule");
  const modalWeeks = $("modal-weeks-sync");
  const weeksInput = $("sync-weeks-input");
  const btnCloseWeeksModal = $("btn-close-weeks-modal");
  const btnSubmitWeeksModal = $("btn-submit-weeks-modal");

  if (
    !navSchedule ||
    !modalWeeks ||
    !weeksInput ||
    !btnCloseWeeksModal ||
    !btnSubmitWeeksModal
  )
    return;

  const ALL_SIDEBAR_NAV_IDS = [
    "nav-grades",
    "nav-schedule",
    "nav-survey",
    "nav-export",
    "nav-settings",
    "nav-ctk",
    "nav-lhp",
    "nav-lms",
    "nav-drl",
  ];
  let prevContentNavBeforeModal = null;
  const setExclusiveNavActive = (targetEl) => {
    ALL_SIDEBAR_NAV_IDS.forEach((id) => {
      const el = $(id);
      if (el) el.classList.remove("active");
    });
    if (targetEl) targetEl.classList.add("active");
  };

  navSchedule.addEventListener("click", (e) => {
    e.preventDefault();
    prevContentNavBeforeModal =
      ["nav-grades", "nav-export", "nav-settings", "nav-ctk", "nav-lhp", "nav-lms", "nav-drl"]
        .map((id) => $(id))
        .find((el) => el && el.classList.contains("active")) || $("nav-grades");
    setExclusiveNavActive(navSchedule);

    modalWeeks.style.display = "flex";
    weeksInput.value = "5";
    weeksInput.focus();
    weeksInput.select();
  });

  const closeWeeksModal = () => {
    modalWeeks.style.display = "none";
    if (navSchedule.classList.contains("active") && prevContentNavBeforeModal) {
      setExclusiveNavActive(prevContentNavBeforeModal);
    }
    navSchedule.focus();
  };

  btnCloseWeeksModal.addEventListener("click", closeWeeksModal);
  modalWeeks.addEventListener("click", (e) => {
    if (e.target === modalWeeks) closeWeeksModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalWeeks.style.display === "flex") {
      closeWeeksModal();
    }
  });

  let isExecutingSync = false;
  function executeScheduleSync() {
    if (isExecutingSync) return;
    isExecutingSync = true;

    const originalBtnText = btnSubmitWeeksModal.innerText;
    btnSubmitWeeksModal.innerText = "⏳ Đang khởi động...";
    btnSubmitWeeksModal.style.opacity = "0.7";

    const totalWeeks = parseInt(weeksInput.value, 10) || 5;

    chrome.storage.local.set(
      {
        iuh_sync_weeks_count: totalWeeks,
        iuh_auto_sync_active: true,
      },
      () => {
        chrome.runtime.sendMessage({ action: "triggerManualScheduleSync" });
        closeWeeksModal();

        setTimeout(() => {
          isExecutingSync = false;
          btnSubmitWeeksModal.innerText = originalBtnText;
          btnSubmitWeeksModal.style.opacity = "1";
        }, 2000);
      },
    );
  }

  btnSubmitWeeksModal.addEventListener("click", executeScheduleSync);
  weeksInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      executeScheduleSync();
    }
  });
}

// =============================================================================
// PORTAL COLOR PICKER — Shared floating picker for dashboard settings
// =============================================================================
function initPortalColorPickers() {
  const panel = document.getElementById("portal-color-panel");
  const presetGrid = document.getElementById("pc-preset-grid");
  const hexInput = document.getElementById("pc-hex-input");
  const hexPreview = document.getElementById("pc-hex-preview");
  const svCanvas = document.getElementById("pc-sv-canvas");
  const hueCanvas = document.getElementById("pc-hue-canvas");
  const svThumb = document.getElementById("pc-sv-thumb");
  const hueThumb = document.getElementById("pc-hue-thumb");
  const hsvArea = document.getElementById("pc-hsv-area");
  const toggleHsvBtn = document.getElementById("pc-toggle-hsv");
  if (!panel) return;

  const TRIGGER_IDS = [
    "setting-color-direct",
    "setting-color-online",
    "setting-color-practice",
    "setting-color-postponed",
    "setting-color-exam",
  ];

  let activeTriggerId = null;
  let pH = 0,
    pS = 1,
    pV = 1;
  let draggingSV = false,
    draggingHue = false,
    hsvVisible = false;

  // HSV helpers
  function hsvToHex(h, s, v) {
    const f = (n, k = (n + h / 60) % 6) =>
      v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    return (
      "#" +
      [Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255)]
        .map((x) => x.toString(16).padStart(2, "0"))
        .join("")
    );
  }
  function hexToHsv(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255,
      g = parseInt(hex.slice(3, 5), 16) / 255,
      b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b),
      d = max - min;
    let h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = Math.round(h * 60);
      if (h < 0) h += 360;
    }
    return { h, s: max === 0 ? 0 : d / max, v: max };
  }
  function isValidHex(hex) {
    return /^#[0-9a-fA-F]{6}$/.test(hex);
  }

  // Build preset dots
  GC_PRESETS_PORTAL.forEach((hexColor) => {
    const dot = document.createElement("div");
    dot.className = "pc-dot";
    dot.style.background = hexColor;
    dot.dataset.hex = hexColor;
    dot.title = hexColor;
    dot.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      applyColor(hexColor);
    });
    presetGrid.appendChild(dot);
  });

  function drawSV() {
    const ctx = svCanvas.getContext("2d");
    const W = svCanvas.width,
      H = svCanvas.height;
    const gh = ctx.createLinearGradient(0, 0, W, 0);
    gh.addColorStop(0, "white");
    gh.addColorStop(1, `hsl(${pH},100%,50%)`);
    ctx.fillStyle = gh;
    ctx.fillRect(0, 0, W, H);
    const gv = ctx.createLinearGradient(0, 0, 0, H);
    gv.addColorStop(0, "rgba(0,0,0,0)");
    gv.addColorStop(1, "black");
    ctx.fillStyle = gv;
    ctx.fillRect(0, 0, W, H);
  }
  function drawHue() {
    const ctx = hueCanvas.getContext("2d");
    const W = hueCanvas.width,
      H = hueCanvas.height;
    const g = ctx.createLinearGradient(0, 0, W, 0);
    for (let i = 0; i <= 360; i += 30)
      g.addColorStop(i / 360, `hsl(${i},100%,50%)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  function updateThumbs() {
    const W = svCanvas.offsetWidth || svCanvas.width,
      H = svCanvas.offsetHeight || svCanvas.height;
    svThumb.style.left = pS * W + "px";
    svThumb.style.top = (1 - pV) * H + "px";
    svThumb.style.background = hsvToHex(pH, pS, pV);
    hueThumb.style.left =
      (pH / 360) * (hueCanvas.offsetWidth || hueCanvas.width) + "px";
    hueThumb.style.background = `hsl(${pH},100%,50%)`;
  }
  function syncFromHSV() {
    const hex = hsvToHex(pH, pS, pV);
    hexInput.value = hex;
    hexPreview.style.background = hex;
    updateThumbs();
    updatePresetDots(hex);
  }
  function updatePresetDots(hex) {
    document
      .querySelectorAll(".pc-dot")
      .forEach((d) =>
        d.classList.toggle(
          "selected",
          d.dataset.hex.toLowerCase() === hex.toLowerCase(),
        ),
      );
  }
  function applyColor(hex) {
    if (!isValidHex(hex)) return;
    const hsv = hexToHsv(hex);
    pH = hsv.h;
    pS = hsv.s;
    pV = hsv.v;
    hexInput.value = hex;
    hexPreview.style.background = hex;
    updatePresetDots(hex);
    if (hsvVisible) {
      drawSV();
      updateThumbs();
    }
    if (activeTriggerId) updatePortalColorTrigger(activeTriggerId, hex);
  }

  function openPanel(triggerId) {
    activeTriggerId = triggerId;
    const trigger = document.getElementById(triggerId);
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const W = 280;
    let left = rect.left,
      top = rect.bottom + 6;
    if (left + W > window.innerWidth) left = window.innerWidth - W - 8;
    if (top + 440 > window.innerHeight) top = rect.top - 440 - 6;
    panel.style.left = left + "px";
    panel.style.top = top + "px";
    panel.classList.add("visible");
    const hex = trigger.getAttribute("data-hex") || GOOGLE_COLORS["ly-thuyet"];
    const hsv = hexToHsv(hex);
    pH = hsv.h;
    pS = hsv.s;
    pV = hsv.v;
    hexInput.value = hex;
    hexPreview.style.background = hex;
    updatePresetDots(hex);
    if (hsvVisible) {
      drawSV();
      drawHue();
      updateThumbs();
    }
  }
  function closePanel() {
    panel.classList.remove("visible");
    activeTriggerId = null;
  }

  toggleHsvBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    hsvVisible = !hsvVisible;
    hsvArea.style.display = hsvVisible ? "block" : "none";
    toggleHsvBtn.textContent = hsvVisible
      ? "\u25b2 \u1ea8n b\u1ea3ng m\u00e0u tu\u1ef3 ch\u1ec9nh"
      : "\u25bc M\u1edf b\u1ea3ng m\u00e0u tu\u1ef3 ch\u1ec9nh";
    if (hsvVisible) {
      drawSV();
      drawHue();
      updateThumbs();
    }
  });

  hexInput.addEventListener("input", () => {
    const h = hexInput.value.trim();
    const hex = h.startsWith("#") ? h : "#" + h;
    if (isValidHex(hex)) applyColor(hex);
    else hexPreview.style.background = "#333";
  });
  hexInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") closePanel();
  });

  svCanvas.addEventListener("mousedown", (e) => {
    draggingSV = true;
    handleSV(e);
  });
  hueCanvas.addEventListener("mousedown", (e) => {
    draggingHue = true;
    handleHue(e);
  });
  document.addEventListener("mousemove", (e) => {
    if (draggingSV) handleSV(e);
    if (draggingHue) handleHue(e);
  });
  document.addEventListener("mouseup", () => {
    draggingSV = false;
    draggingHue = false;
  });
  function handleSV(e) {
    const r = svCanvas.getBoundingClientRect();
    pS = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    pV = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    syncFromHSV();
    if (activeTriggerId)
      updatePortalColorTrigger(activeTriggerId, hsvToHex(pH, pS, pV));
  }
  function handleHue(e) {
    const r = hueCanvas.getBoundingClientRect();
    pH = Math.max(0, Math.min(360, ((e.clientX - r.left) / r.width) * 360));
    drawSV();
    syncFromHSV();
    if (activeTriggerId)
      updatePortalColorTrigger(activeTriggerId, hsvToHex(pH, pS, pV));
  }

  document.addEventListener("mousedown", (e) => {
    if (
      !panel.contains(e.target) &&
      !e.target.closest(".portal-color-trigger")
    ) {
      if (panel.classList.contains("visible")) closePanel();
    }
  });

  TRIGGER_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", () => openPanel(id));
  });
}

function initSettingsUI() {
  const navGrades = $("nav-grades");
  const navSchedule = $("nav-schedule");
  const navSurvey = $("nav-survey");
  const navExport = $("nav-export");
  const navSettings = $("nav-settings");
  const navCtk = $("nav-ctk");
  const navLhp = $("nav-lhp");
  const navLms = $("nav-lms");
  const navDrl = $("nav-drl");

  const tabGrades = $("tab-content-grades");
  const tabImprove = $("tab-content-improve");
  const tabGpaChart = $("tab-content-gpa-chart");
  const tabExport = $("tab-content-export");
  const tabSettings = $("tab-content-settings");
  const tabCtk = $("tab-content-ctk");
  const tabLhp = $("tab-content-lhp");
  const tabLms = $("tab-content-lms");
  const tabDrl = $("tab-content-drl");

  const btnTogglePassword = $("btn-toggle-password");
  const txtPass = $("setting-pass");

  const iconEyeVisible = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
  const iconEyeHidden = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

  initPortalColorPickers();
  initImproveViewControls();
  initGpaChartControls();

  const ALL_NAVS = [navGrades, navSchedule, navSurvey, navExport, navSettings, navCtk, navLhp, navLms, navDrl];
  const ALL_TABS = [tabGrades, tabImprove, tabGpaChart, tabExport, tabSettings, tabCtk, tabLhp, tabLms, tabDrl];

  function switchActiveNav(activeId) {
    ALL_NAVS.forEach((nav) => {
      if (nav) nav.classList.remove("active");
    });

    const activeEl = document.getElementById(activeId);
    if (activeEl) activeEl.classList.add("active");
  }

  function switchTab(tabName) {
    // Ẩn tất cả các tab đã biết trước
    ALL_TABS.forEach((tab) => {
      if (tab) tab.style.display = "none";
    });

    const navId =
      tabName === "improve" || tabName === "gpa-chart"
        ? "nav-grades"
        : `nav-${tabName}`;
    switchActiveNav(navId);

    if (tabName === "grades") {
      if (tabGrades) tabGrades.style.display = "flex";
    } else if (tabName === "improve") {
      if (tabImprove) tabImprove.style.display = "block";
      openImproveView();
    } else if (tabName === "gpa-chart") {
      if (tabGpaChart) tabGpaChart.style.display = "block";
      switchGpaSubtab(_gpaChartState.subtab || "trend");
    } else if (tabName === "export") {
      if (tabExport) tabExport.style.display = "block";
      if (typeof loadExportTab === "function") loadExportTab();
    } else if (tabName === "settings") {
      if (tabSettings) tabSettings.style.display = "block";
      loadSettingsToForm();
    } else if (tabName === "ctk") {
      if (tabCtk) tabCtk.style.display = "block";
      loadCtkTab();
    } else if (tabName === "lhp") {
      if (tabLhp) tabLhp.style.display = "block";
      loadLhpTab();
    } else if (tabName === "lms") {
      if (tabLms) tabLms.style.display = "block";
      if (typeof window.initLmsTab === "function") {
        window.initLmsTab();
      } else if (typeof window.loadLmsTab === "function") {
        window.loadLmsTab();
      }
    } else if (tabName === "drl") {
      if (tabDrl) tabDrl.style.display = "block";
      if (typeof window.loadDrlTab === "function") {
        window.loadDrlTab();
      } else if (typeof window.initDrlTab === "function") {
        window.initDrlTab();
      }
    }
  }

  if (btnTogglePassword && txtPass) {
    btnTogglePassword.innerHTML = iconEyeHidden;

    btnTogglePassword.addEventListener("click", () => {
      if (txtPass.type === "password") {
        txtPass.type = "text";
        btnTogglePassword.innerHTML = iconEyeVisible;
        btnTogglePassword.title = "Ẩn mật khẩu";
      } else {
        txtPass.type = "password";
        btnTogglePassword.innerHTML = iconEyeHidden;
        btnTogglePassword.title = "Hiện mật khẩu";
      }
    });

    btnTogglePassword.addEventListener("mouseenter", () => {
      btnTogglePassword.style.color = "#fff";
    });

    btnTogglePassword.addEventListener("mouseleave", () => {
      btnTogglePassword.style.color = "var(--text-muted)";
    });
  }

  if (navGrades) {
    navGrades.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("grades");
      // [SỬA ĐỂ ĐÚNG FLOW] Nếu chuyển sang tab Bảng điểm mà chưa có data thì tự gọi triggerSync()
      if (!globalDashboardData) {
        triggerSync();
      }
    });
  }

  if (navExport) {
    navExport.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("export");
    });
  }

  if (navSettings) {
    navSettings.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("settings");
    });
  }

  if (navCtk) {
    navCtk.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("ctk");
    });
  }

  if (navLhp) {
    navLhp.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("lhp");
    });
  }

  if (navLms) {
    navLms.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("lms");
    });
  }

  if (navDrl) {
    navDrl.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("drl");
    });
  }

  const chkLmsUseSv = $("setting-lms-use-sv-creds");
  if (chkLmsUseSv) {
    chkLmsUseSv.addEventListener("change", syncLmsCredsInputsState);
  }

  const btnTestSmartNotify = $("btn-test-smart-notify");
  const smartNotifyStatus = $("smart-notify-test-status");
  if (btnTestSmartNotify) {
    btnTestSmartNotify.addEventListener("click", () => {
      btnTestSmartNotify.disabled = true;
      if (smartNotifyStatus) {
        smartNotifyStatus.textContent = "⏳ Đang kiểm tra lần lượt Điểm, Lịch & LMS...";
      }
      chrome.runtime.sendMessage({ action: "runSmartNotifyCheckNow" }, (res) => {
        btnTestSmartNotify.disabled = false;
        if (chrome.runtime.lastError) {
          if (smartNotifyStatus) {
            smartNotifyStatus.textContent = "❌ Không thể kết nối background service worker.";
          }
          return;
        }
        if (res && res.ok) {
          const cnt = res.notifications?.length || 0;
          const sum = res.summary || {};
          if (smartNotifyStatus) {
            smartNotifyStatus.textContent = `✅ Đã kiểm tra xong (Điểm: ${sum.gradesStatus || "-"}, Lịch: ${sum.scheduleStatus || "-"}, LMS: ${sum.lmsStatus || "-"}) · ${cnt} thông báo mới.`;
          }
          loadNotifyHistoryToSettings();
        } else {
          if (smartNotifyStatus) {
            smartNotifyStatus.textContent = `⚠️ ${res?.error || "Không thể chạy kiểm tra ngay."}`;
          }
        }
      });
    });
  }

  const btnRefreshCtk = $("btn-refresh-ctk");
  if (btnRefreshCtk) {
    btnRefreshCtk.addEventListener("click", () => loadCtkTab(true));
  }

  const btnRefreshLhp = $("btn-refresh-lhp");
  if (btnRefreshLhp) {
    btnRefreshLhp.addEventListener("click", () => {
      const selectEl = $("lhp-semester-select");
      const currentDot = selectEl && selectEl.value ? selectEl.value : null;
      loadLhpTab(true, currentDot);
    });
  }

  if (navSurvey) {
    initSurveyWidget();
  }

  initScheduleModal();

  const btnSaveSettings = $("btn-save-settings");
  if (btnSaveSettings) {
    btnSaveSettings.addEventListener("click", saveSettingsFromForm);
  }

  chrome.storage.local.get(["iuh_grade_data", "iuh_ctk_data"], (result) => {
    if (result.iuh_ctk_data) {
      _portalCtkData = result.iuh_ctk_data;
    }
    if (result.iuh_grade_data) {
      globalDashboardData = result.iuh_grade_data;
      renderDashboard(globalDashboardData);
    } else {
      // [SỬA LỖI AUTO LOGIN] Tắt tự động gọi triggerSync() ở đây
      // Khi người dùng mở giao diện, nếu không có data thì yêu cầu bấm nút để đồng bộ
      const tbody = $("grade-table-body");
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="20" class="text-center font-medium text-orange">Chưa có dữ liệu bảng điểm. Vui lòng bấm "Làm mới dữ liệu gốc" để lấy điểm từ hệ thống.</td></tr>`;
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.iuh_ctk_data?.newValue) {
      _portalCtkData = changes.iuh_ctk_data.newValue;
      if (globalDashboardData) {
        recalculateOverallGPA();
      }
    }
    if (area === "local" && changes.iuh_notify_history?.newValue) {
      renderNotifyHistoryList(changes.iuh_notify_history.newValue);
    }
  });

  const btnSyncCtkFromGrades = $("btn-sync-ctk-from-grades");
  if (btnSyncCtkFromGrades) {
    btnSyncCtkFromGrades.addEventListener("click", () =>
      triggerSyncCtkFromGrades(btnSyncCtkFromGrades),
    );
  }

  const btnOpenImprove = $("btn-open-improve-view");
  if (btnOpenImprove) {
    btnOpenImprove.addEventListener("click", () => switchTab("improve"));
  }
  const btnBackFromImprove = $("btn-back-from-improve");
  if (btnBackFromImprove) {
    btnBackFromImprove.addEventListener("click", () => switchTab("grades"));
  }

  const btnOpenGpaChart10 = $("btn-open-gpa-chart-10");
  if (btnOpenGpaChart10) {
    btnOpenGpaChart10.addEventListener("click", () => {
      _gpaChartState.scale = "10";
      _gpaChartState.subtab = "trend";
      switchTab("gpa-chart");
    });
  }
  const btnOpenGpaChart4 = $("btn-open-gpa-chart-4");
  if (btnOpenGpaChart4) {
    btnOpenGpaChart4.addEventListener("click", () => {
      _gpaChartState.scale = "4";
      _gpaChartState.subtab = "trend";
      switchTab("gpa-chart");
    });
  }
  const btnBackFromGpaChart = $("btn-back-from-gpa-chart");
  if (btnBackFromGpaChart) {
    btnBackFromGpaChart.addEventListener("click", () => switchTab("grades"));
  }

  const btnSyncGrades = $("btn-sync-grades");
  if (btnSyncGrades) {
    btnSyncGrades.addEventListener("click", triggerSync);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.getCurrent) {
    chrome.tabs.getCurrent((tab) => {
      if (chrome.runtime?.lastError || !tab || !tab.id || !tab.url) return;
      chrome.tabs.getZoom(tab.id, (currentZoom) => {
        if (chrome.runtime?.lastError) return;
        if (Math.abs((currentZoom || 1) - 0.75) > 0.01) {
          chrome.tabs.setZoom(tab.id, 0.75, () => {
            void chrome.runtime?.lastError;
          });
        }
      });
    });
  }

  initSettingsUI();
  loadSettingsToForm();

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "sessionRenewedSuccessfully") {
      triggerSync();
    }
  });
});

// =========================================================================
// FLOATING "TO BOTTOM" BUTTON FOR GRADES TABLE
// =========================================================================
(function initGradesToBottomButton() {
  const btn = document.getElementById("btn-grades-to-bottom");
  const tabGrades = document.getElementById("tab-content-grades");
  const tableScroll = tabGrades ? tabGrades.querySelector(".table-scroll") : null;
  const tbody = document.getElementById("grade-table-body");
  const mainContent = document.querySelector(".main-content");
  if (!btn || !tabGrades || !tableScroll) return;

  function updateVisibility() {
    const isGradesVisible = tabGrades.style.display !== "none";
    if (!isGradesVisible) {
      btn.classList.add("is-hidden");
      return;
    }
    const distanceToBottom =
      tableScroll.scrollHeight - (tableScroll.scrollTop + tableScroll.clientHeight);
    const hasScrollableTable = tableScroll.scrollHeight > tableScroll.clientHeight + 80;
    btn.classList.toggle("is-hidden", !hasScrollableTable || distanceToBottom < 60);
  }

  btn.addEventListener("click", () => {
    tableScroll.scrollTo({
      top: tableScroll.scrollHeight,
      behavior: "smooth",
    });
    if (mainContent && mainContent.scrollHeight > mainContent.clientHeight) {
      mainContent.scrollTo({
        top: mainContent.scrollHeight,
        behavior: "smooth",
      });
    }
  });

  tableScroll.addEventListener("scroll", updateVisibility, { passive: true });
  window.addEventListener("resize", updateVisibility, { passive: true });

  const tabObserver = new MutationObserver(updateVisibility);
  tabObserver.observe(tabGrades, { attributes: true, attributeFilter: ["style"] });

  if (tbody) {
    const bodyObserver = new MutationObserver(() => {
      requestAnimationFrame(updateVisibility);
    });
    bodyObserver.observe(tbody, { childList: true, subtree: true });
  }

  updateVisibility();
})();

// =========================================================================
// BEGINNER GUIDE SPOTLIGHT ONBOARDING TOUR
// =========================================================================
(function initBeginnerGuide() {
  const STORAGE_KEY = "iuh_beginner_guide_done_v1";
  const root = document.getElementById("beginner-guide-root");
  const spotlight = document.getElementById("beginner-guide-spotlight");
  const arrow = document.getElementById("beginner-guide-arrow");
  const popup = document.getElementById("beginner-guide-popup");
  const badgeEl = document.getElementById("bg-guide-step-badge");
  const dotsEl = document.getElementById("bg-guide-dots");
  const titleEl = document.getElementById("bg-guide-title");
  const descEl = document.getElementById("bg-guide-desc");
  const btnSkip = document.getElementById("bg-guide-skip");
  const btnNext = document.getElementById("bg-guide-next");
  const btnOpenGuide = document.getElementById("btn-open-guide");

  if (!root || !spotlight || !arrow || !popup || !btnSkip || !btnNext) return;

  const STEPS = [
    {
      selector: "#btn-sync-grades",
      placement: "bottom",
      title: "Đồng bộ bảng điểm mới nhất",
      desc: "Bấm nút này bất cứ lúc nào để kéo toàn bộ điểm học tập mới nhất trực tiếp từ cổng sv.iuh.edu.vn.",
    },
    {
      selector: "#tab-content-grades .stats-grid",
      placement: "bottom",
      title: "Tổng quan tiến độ & Mục tiêu GPA",
      desc: "Theo dõi nhanh số tín chỉ đã tích lũy, GPA hệ 10 / hệ 4 và tự động tính lộ trình điểm để đạt hạng tốt nghiệp mong muốn.",
    },
    {
      selector: "#tab-content-grades .table-container",
      placement: "top",
      title: "Bảng điểm tương tác & Mô phỏng GPA",
      desc: "Bấm trực tiếp vào bất kỳ ô điểm nào để thử tính điểm giả lập. Dùng nút ↓ Cuối bảng ở góc dưới-phải để nhảy nhanh xuống học kỳ mới nhất.",
    },
    {
      selector: "#nav-schedule",
      placement: "right",
      title: "Lịch học & Đồng bộ Google Calendar",
      desc: "Xem thời khóa biểu theo tuần, đếm ngược buổi học sắp tới và đồng bộ lịch học thẳng sang Google Calendar của bạn.",
    },
    {
      selector: "#nav-ctk",
      placement: "right",
      title: "Chương trình khung (CTK)",
      desc: "Tra cứu toàn bộ môn học bắt buộc/tự chọn, môn tiên quyết và biết ngay môn nào đã đạt hoặc chưa học.",
    },
    {
      selector: "#nav-lhp",
      placement: "right",
      title: "Lịch học dự kiến (Smart ĐKHP)",
      desc: "Lập kế hoạch lớp học phần, ướm đổi lớp (swap_preview) kiểm tra trùng lịch và hỗ trợ đăng ký nhanh trước khi chốt trên cổng trường.",
    },
    {
      selector: "#nav-settings",
      placement: "right",
      title: "Cài đặt hệ thống",
      desc: "Bây giờ hãy mở tab Cài đặt hệ thống để xem nhanh cách cấu hình đăng nhập tự động và đặc biệt là Link Google Apps Script (GAS).",
    },
    {
      selector: "#setting-user",
      tabNavId: "nav-settings",
      tabPaneId: "tab-content-settings",
      placement: "bottom",
      title: "Tài khoản cổng SV & Tự động đăng nhập",
      desc: "Nhập MSSV và mật khẩu cổng sv.iuh.edu.vn (lưu cục bộ trên trình duyệt của bạn), bật Auto Fill / Auto Login để AI tự giải CAPTCHA và đăng nhập nhanh.",
    },
    {
      selector: "#gas-url-field-group",
      tabNavId: "nav-settings",
      tabPaneId: "tab-content-settings",
      placement: "bottom",
      title: "Link Google Apps Script (GAS) — Đồng bộ lịch",
      desc: "Dán link Web App (/exec) tại đây để đồng bộ lịch học sang Google Calendar. Nếu chưa có, bấm ngay nút \"📖 Hướng dẫn tạo link GAS\" ở góc phải ô này để copy sẵn mã và làm theo 5 bước cực nhanh!",
    },
    {
      selector: "#btn-save-settings",
      tabNavId: "nav-settings",
      tabPaneId: "tab-content-settings",
      placement: "top",
      title: "Lưu cấu hình & Xem lại hướng dẫn",
      desc: "Sau khi nhập xong thông tin hoặc đổi màu lịch học, nhớ bấm nút này để lưu. Bạn có thể bấm \"❓ Hướng dẫn\" ở cuối Sidebar để mở lại tour bất cứ lúc nào!",
    },
  ];

  let currentIndex = 0;
  let isActive = false;

  function markGuideDone() {
    try {
      if (window.chrome && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [STORAGE_KEY]: true });
      }
    } catch (_) {}
  }

  const appContainer = document.querySelector(".app-container");

  function closeGuide(persist = true) {
    isActive = false;
    root.classList.add("is-hidden");
    if (appContainer) appContainer.inert = false;
    if (persist) markGuideDone();
  }

  function renderDots() {
    if (!dotsEl) return;
    dotsEl.innerHTML = "";
    for (let i = 0; i < STEPS.length; i++) {
      const dot = document.createElement("span");
      dot.className = "bg-guide-dot" + (i === currentIndex ? " is-active" : "");
      dotsEl.appendChild(dot);
    }
  }

  function positionStep() {
    if (!isActive) return;
    const step = STEPS[currentIndex];
    const target = document.querySelector(step.selector);
    if (!target) {
      if (currentIndex < STEPS.length - 1) {
        currentIndex++;
        showStep(currentIndex);
      } else {
        closeGuide(true);
      }
      return;
    }

    const rect = target.getBoundingClientRect();
    const pad = 6;
    const spotTop = Math.max(4, rect.top - pad);
    const spotLeft = Math.max(4, rect.left - pad);
    const spotWidth = Math.min(window.innerWidth - spotLeft - 4, rect.width + pad * 2);
    const spotHeight = Math.min(window.innerHeight - spotTop - 4, rect.height + pad * 2);

    spotlight.style.top = `${spotTop}px`;
    spotlight.style.left = `${spotLeft}px`;
    spotlight.style.width = `${spotWidth}px`;
    spotlight.style.height = `${spotHeight}px`;

    const popupW = popup.offsetWidth || 340;
    const popupH = popup.offsetHeight || 190;
    const arrowGap = 62;
    const margin = 16;

    let placement = step.placement || "bottom";
    if (placement === "bottom" && spotTop + spotHeight + arrowGap + popupH > window.innerHeight - margin) {
      placement = "top";
    }
    if (placement === "top" && spotTop - arrowGap - popupH < margin) {
      placement = "bottom";
    }
    if (placement === "right" && spotLeft + spotWidth + arrowGap + popupW > window.innerWidth - margin) {
      placement = "bottom";
    }

    let popTop = 0;
    let popLeft = 0;
    let arrTop = 0;
    let arrLeft = 0;
    let arrDeg = 0;

    if (placement === "right") {
      popLeft = spotLeft + spotWidth + arrowGap;
      popTop = Math.min(
        window.innerHeight - popupH - margin,
        Math.max(margin, spotTop + spotHeight / 2 - popupH / 2),
      );
      arrLeft = spotLeft + spotWidth + 4;
      arrTop = spotTop + spotHeight / 2 - 16;
      arrDeg = 180; // Arrow points left toward sidebar item
    } else if (placement === "top") {
      popLeft = Math.min(
        window.innerWidth - popupW - margin,
        Math.max(margin, spotLeft + spotWidth / 2 - popupW / 2),
      );
      popTop = Math.max(margin, spotTop - arrowGap - popupH);
      arrLeft = Math.min(
        popLeft + popupW - 44,
        Math.max(popLeft + 16, spotLeft + spotWidth / 2 - 28),
      );
      arrTop = spotTop - 44;
      arrDeg = 90; // Arrow points down toward target
    } else {
      // bottom
      popLeft = Math.min(
        window.innerWidth - popupW - margin,
        Math.max(margin, spotLeft + spotWidth / 2 - popupW / 2),
      );
      popTop = Math.min(window.innerHeight - popupH - margin, spotTop + spotHeight + arrowGap);
      arrLeft = Math.min(
        popLeft + popupW - 44,
        Math.max(popLeft + 16, spotLeft + spotWidth / 2 - 28),
      );
      arrTop = spotTop + spotHeight + 12;
      arrDeg = -90; // Arrow points up toward target
      if (arrTop > window.innerHeight - 44) {
        // Tall target fills viewport: anchor arrow right above the clamped popup pointing up
        arrTop = Math.max(8, popTop - 44);
      }
    }

    arrTop = Math.min(window.innerHeight - 44, Math.max(8, arrTop));
    arrLeft = Math.min(window.innerWidth - 60, Math.max(8, arrLeft));

    popup.style.top = `${popTop}px`;
    popup.style.left = `${popLeft}px`;
    arrow.style.top = `${arrTop}px`;
    arrow.style.left = `${arrLeft}px`;
    arrow.style.transform = `rotate(${arrDeg}deg)`;
  }

  function showStep(idx) {
    currentIndex = idx;
    const step = STEPS[currentIndex];

    if (step.tabNavId && step.tabPaneId) {
      const pane = document.getElementById(step.tabPaneId);
      const nav = document.getElementById(step.tabNavId);
      if (nav && pane && pane.style.display === "none") {
        nav.click();
      }
    }

    badgeEl.textContent = `Bước ${currentIndex + 1} / ${STEPS.length}`;
    titleEl.textContent = step.title;
    descEl.textContent = step.desc;
    btnNext.textContent =
      currentIndex === STEPS.length - 1 ? "Bắt đầu dùng ✓" : "Tiếp theo →";
    renderDots();

    requestAnimationFrame(() => {
      const target = document.querySelector(step.selector);
      if (target) {
        target.scrollIntoView({ behavior: "instant", block: "center" });
      }
      requestAnimationFrame(() => {
        positionStep();
      });
    });
  }

  function startGuide() {
    const navGrades = document.getElementById("nav-grades");
    const tabGrades = document.getElementById("tab-content-grades");
    if (navGrades && tabGrades && tabGrades.style.display === "none") {
      navGrades.click();
    }
    isActive = true;
    root.classList.remove("is-hidden");
    if (appContainer) appContainer.inert = true;
    showStep(0);
    btnNext.focus();
  }

  btnNext.addEventListener("click", () => {
    if (currentIndex < STEPS.length - 1) {
      showStep(currentIndex + 1);
    } else {
      closeGuide(true);
    }
  });

  btnSkip.addEventListener("click", () => {
    closeGuide(true);
  });

  if (btnOpenGuide) {
    btnOpenGuide.addEventListener("click", (e) => {
      e.preventDefault();
      startGuide();
    });
  }

  document.addEventListener("keydown", (e) => {
    if (!isActive) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeGuide(true);
    } else if (e.key === "ArrowRight" || e.key === "Enter") {
      e.preventDefault();
      btnNext.click();
    }
  });

  window.addEventListener("resize", () => {
    if (isActive) positionStep();
  });

  window.startIuhBeginnerGuide = startGuide;

  // Auto-open on first visit only
  setTimeout(() => {
    try {
      if (window.chrome && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([STORAGE_KEY], (res) => {
          if (!res || !res[STORAGE_KEY]) {
            startGuide();
          }
        });
      }
    } catch (_) {}
  }, 450);
})();

// =========================================================================
// GAS SETUP GUIDE MODAL & 1-CLICK CODE COPY
// =========================================================================
(function initGasGuideModal() {
  const modal = document.getElementById("gas-guide-modal");
  const btnOpen = document.getElementById("btn-open-gas-guide");
  const btnClose = document.getElementById("btn-close-gas-guide");
  const btnCloseFooter = document.getElementById("btn-close-gas-guide-footer");
  const btnCopy = document.getElementById("btn-copy-gas-code");
  const codePre = document.getElementById("gas-code-preview");

  if (!modal || !btnOpen) return;

  const GAS_SCRIPT_SOURCE = [
    'function doPost(e) {',
    '  if (!e || !e.postData) return ContentService.createTextOutput("No data");',
    '',
    '  try {',
    '    const data = JSON.parse(e.postData.contents);',
    '',
    '    if (!data.weekStart || !data.weekEnd) {',
    '      return ContentService.createTextOutput("ERROR: Missing range.");',
    '    }',
    '',
    '    const cal = CalendarApp.getDefaultCalendar();',
    '    const calendarId = cal.getId();',
    '',
    '    const deleteStart = new Date(data.weekStart + "T00:00:00+07:00");',
    '    const deleteEnd = new Date(data.weekEnd + "T23:59:59+07:00");',
    '',
    '    // 1. XOA SU KIEN CU DE TRANH TRUNG LAP',
    '    const oldEvents = cal.getEvents(deleteStart, deleteEnd);',
    '    const eventsToDelete = oldEvents.filter(ev =>',
    '      ev.getTitle().startsWith("[IUH]") || ev.getDescription().includes("IUH Calendar Sync")',
    '    );',
    '    eventsToDelete.forEach(ev => ev.deleteEvent());',
    '',
    '    // 2. TAO NHAN MAU (LABELS) CHO LICH DE HO TRO HEX TU DO',
    '    const events = data.events || [];',
    '    const uniqueColors = [...new Set(events.map(e => e.calendarColorHex))].filter(Boolean);',
    '    const hexToLabelId = {};',
    '',
    '    if (uniqueColors.length > 0) {',
    '      try {',
    '        const scriptProps = PropertiesService.getScriptProperties();',
    '        const cachedMap = JSON.parse(scriptProps.getProperty("IUH_HEX_LABEL_MAP") || "{}");',
    '        const calData = Calendar.Calendars.get(calendarId);',
    '        const labelProps = calData.labelProperties || {};',
    '        const existingLabels = labelProps.eventLabels || [];',
    '        const newLabels = [...existingLabels];',
    '        let labelsAdded = false;',
    '',
    '        existingLabels.forEach(l => {',
    '          const key = (l.backgroundColor || "").toLowerCase();',
    '          if (key) hexToLabelId[key] = l.id;',
    '        });',
    '',
    '        uniqueColors.forEach(hex => {',
    '          const key = hex.toLowerCase();',
    '          if (hexToLabelId[key]) return;',
    '          const id = cachedMap[key] || Utilities.getUuid();',
    '          newLabels.push({ id: id, backgroundColor: hex, name: "IUH Color " + hex });',
    '          hexToLabelId[key] = id;',
    '          cachedMap[key] = id;',
    '          labelsAdded = true;',
    '        });',
    '',
    '        if (labelsAdded) {',
    '          Calendar.Calendars.patch({ labelProperties: { eventLabels: newLabels } }, calendarId);',
    '          scriptProps.setProperty("IUH_HEX_LABEL_MAP", JSON.stringify(cachedMap));',
    '          Utilities.sleep(500);',
    '        }',
    '      } catch (labelErr) {',
    '        console.error("Loi tao label mau: " + labelErr.message);',
    '      }',
    '    }',
    '',
    '    // 3. THEM SU KIEN MOI',
    '    events.forEach(ev => {',
    '      try {',
    '        let description = "GV: " + ev.teacher;',
    '        if (ev.group) description += "\\nNHOM THI: " + ev.group;',
    '        if (ev.note) description += "\\n\\nGHI CHU / CODE:\\n" + ev.note;',
    '        description += "\\n\\n---\\nIUH Calendar Sync";',
    '',
    '        const newEvent = cal.createEvent(',
    '          ev.subject,',
    '          new Date(ev.start),',
    '          new Date(ev.end),',
    '          { location: ev.room, description: description }',
    '        );',
    '',
    '        if (ev.calendarColorHex) {',
    '          const labelId = hexToLabelId[ev.calendarColorHex.toLowerCase()];',
    '          if (labelId) {',
    '            try {',
    '              const eventId = newEvent.getId().replace("@google.com", "");',
    '              Calendar.Events.patch({ eventLabelId: labelId }, calendarId, eventId, { eventLabelVersion: 1 });',
    '            } catch (colorErr) {',
    '              console.error("Khong the set mau cho: " + ev.subject + " | " + colorErr.message);',
    '            }',
    '          }',
    '        }',
    '      } catch (innerErr) {',
    '        console.error("Loi tao event: " + ev.subject, innerErr);',
    '      }',
    '    });',
    '',
    '    return ContentService.createTextOutput("SYNC SUCCESS.\\nDeleted: " + eventsToDelete.length + "\\nAdded: " + events.length);',
    '  } catch (err) {',
    '    return ContentService.createTextOutput("CRITICAL ERROR: " + err.toString());',
    '  }',
    '}',
  ].join('\n');

  if (codePre) {
    codePre.textContent = GAS_SCRIPT_SOURCE;
  }

  // Fallback when Invoker Commands (command/commandfor) are not natively supported
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    btnOpen.addEventListener("click", () => {
      if (!modal.open) modal.showModal();
    });
    if (btnClose) btnClose.addEventListener("click", () => modal.close());
    if (btnCloseFooter) btnCloseFooter.addEventListener("click", () => modal.close());
  }

  // Fallback light-dismiss when <dialog closedby="any"> is not natively supported
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const isOutside = (e) => {
      const r = modal.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    modal.addEventListener("pointerdown", (e) => {
      pressedOutside = isOutside(e);
    });
    modal.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e)) modal.close();
    });
  }

  if (btnCopy) {
    btnCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(GAS_SCRIPT_SOURCE);
      } catch (_) {
        const ta = document.createElement("textarea");
        ta.value = GAS_SCRIPT_SOURCE;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      const orig = btnCopy.textContent;
      btnCopy.textContent = "✅ Đã copy mã GAS!";
      setTimeout(() => {
        btnCopy.textContent = orig;
      }, 2000);
    });
  }
})();
