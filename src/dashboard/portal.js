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
  tr.className = "subject-row";
  tr.dataset.semIdx = semIndex;
  tr.dataset.mahp = sub.maHP;
  tr.dataset.tenhp = sub.tenHP || "";
  tr.dataset.tc = sub.soTC;
  tr.dataset.excluded = sub.isExcludedFromGPA;
  tr.dataset.istichhop = sub.isTichHop;
  tr.dataset.isthuchanhthuan = sub.isThucHanhThuan;
  tr.dataset.istotnghiep = sub.isTotNghiep;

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

  tr.innerHTML = `
        <td>${sub.maHP}</td>
        <td class="font-medium">${sub.tenHP}${sub.isExcludedFromGPA ? '<br><span style="font-size: 10px; color: var(--text-muted);">(Không tính GPA)</span>' : ""}</td>
        <td class="text-center font-bold">${sub.soTC}</td>
        ${tkHtml}
        ${thHtml}
        ${buildScoreInputCell(sub.diemGK, "gk-input")}
        ${buildScoreInputCell(sub.diemThi, "ck-input")}
        <td class="text-center font-bold cell-he10">${formatDiem(sub.diem10)}</td>
        <td class="text-center font-bold cell-he4">${formatDiem(sub.diem4)}</td>
        <td class="text-center font-bold cell-chu">${sub.diemChu || "-"}</td>
        <td class="text-center font-medium cell-xl">${sub.xepLoai || "-"}</td>
        <td class="text-center cell-dat">${sub.isDat ? '<span style="color: var(--success);">✅</span>' : '<span style="color: var(--danger);">❌</span>'}</td>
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

function renderSemesters(semesters) {
  const tbody = $("grade-table-body");
  if (!tbody) return;

  semesters.forEach((sem, semIndex) => {
    if (!sem.subjects || !sem.subjects.length) return;

    const header = document.createElement("tr");
    header.innerHTML = `<td colspan="20" style="background: rgba(59, 130, 246, 0.1); color: var(--primary); font-weight: bold;">📚 ${sem.semesterName}</td>`;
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
  renderSemesters(data.semesters || []);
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

  if (he10Cell) he10Cell.innerText = formatDiem(diem10);
  if (he4Cell) he4Cell.innerText = formatDiem(quyDoi.he4);
  if (chuCell) chuCell.innerText = quyDoi.chu || "-";
  if (xlCell) xlCell.innerText = quyDoi.xepLoai || "-";
  if (datCell) {
    datCell.innerHTML = quyDoi.isDat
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
  let totalTCDatOverall = 0;
  const numSemesters = (globalDashboardData.semesters || []).length;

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
  };
  renderGraduationTargets(finalCumTC, finalCumSum4, globalHistory);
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
    { key: "xs", name: "Xuất sắc", minGpa: 3.6, cssClass: "tier-xs" },
    { key: "gioi", name: "Giỏi", minGpa: 3.2, cssClass: "tier-gioi" },
    { key: "kha", name: "Khá", minGpa: 2.5, cssClass: "tier-kha" },
    { key: "tb", name: "Trung bình", minGpa: 2.0, cssClass: "tier-tb" },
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

    // 1. Có thể kéo GPA chạm mốc T bằng điểm A (3.8) trong số tín chỉ còn lại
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

    // 2. Cần điểm A+ (4.0) trong số tín chỉ còn lại để chạm mốc T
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

  // Ẩn các mốc GPA hiện tại đã đạt
  const rows = allRows.filter((r) => !r.achieved);

  return { remInfo, currentGpa4, totalGpaTC, rows, allRows };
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
      badgeEl.textContent = `Ước lượng: Còn ${calc.remInfo.remTC} TC`;
    }
  }
  if (syncBtn) {
    syncBtn.style.display = calc.remInfo.hasCtk ? "none" : "inline-flex";
  }

  if (calc.rows.length === 0) {
    container.innerHTML = `
      <div class="grad-tier-row tier-xs grad-tier-celebrate">
        <div class="grad-tier-badge">
          <span class="grad-tier-name">🏆 Xuất sắc</span>
          <span class="grad-tier-min">GPA ${escapeGradHtml(calc.currentGpa4.toFixed(2))}</span>
        </div>
        <div class="grad-tier-detail">
          <span class="tier-ok">Bạn đã đạt mức xếp loại cao nhất!</span>
        </div>
      </div>
    `;
    return;
  }

  container.innerHTML = calc.rows
    .map((r) => {
      const primaryClass = r.status === "improve" ? "tier-warn" : "";
      return `
        <div class="grad-tier-row ${r.cssClass}">
          <div class="grad-tier-badge">
            <span class="grad-tier-name">${escapeGradHtml(r.name)}</span>
            <span class="grad-tier-min">GPA ≥ ${r.minGpa.toFixed(2)}</span>
          </div>
          <div class="grad-tier-detail">
            <span class="${primaryClass}">${escapeGradHtml(r.primary)}</span>
          </div>
        </div>
      `;
    })
    .join("");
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

function loadSettingsToForm() {
  const txtWebApp = $("setting-webapp-url");
  const txtUser = $("setting-user");
  const txtPass = $("setting-pass");
  const chkAutoFill = $("setting-auto-fill");
  const chkAutoLogin = $("setting-auto-login");

  chrome.storage.sync.get(
    [
      "webAppUrl",
      "iuhUser",
      "iuhPass",
      "autoFillInfo",
      "autoClickLogin",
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

  const dataToSave = {
    webAppUrl: txtWebApp.value.trim(),
    iuhUser: txtUser.value.trim(),
    iuhPass: txtPass.value,
    autoFillInfo: chkAutoFill.checked,
    autoClickLogin: chkAutoLogin.checked,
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
  ];
  const getCurrentContentNav = () =>
    ["nav-grades", "nav-export", "nav-settings", "nav-ctk", "nav-lhp"]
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
      ["nav-grades", "nav-export", "nav-settings", "nav-ctk", "nav-lhp"]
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

  const tabGrades = $("tab-content-grades");
  const tabExport = $("tab-content-export");
  const tabSettings = $("tab-content-settings");
  const tabCtk = $("tab-content-ctk");
  const tabLhp = $("tab-content-lhp");

  const btnTogglePassword = $("btn-toggle-password");
  const txtPass = $("setting-pass");

  const iconEyeVisible = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
  const iconEyeHidden = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

  initPortalColorPickers();

  const ALL_NAVS = [navGrades, navSchedule, navSurvey, navExport, navSettings, navCtk, navLhp];
  const ALL_TABS = [tabGrades, tabExport, tabSettings, tabCtk, tabLhp];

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

    switchActiveNav(`nav-${tabName}`);

    if (tabName === "grades") {
      if (tabGrades) tabGrades.style.display = "block";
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
  });

  const btnSyncCtkFromGrades = $("btn-sync-ctk-from-grades");
  if (btnSyncCtkFromGrades) {
    btnSyncCtkFromGrades.addEventListener("click", async () => {
      if (typeof fetchChuongTrinhKhung !== "function") return;
      btnSyncCtkFromGrades.disabled = true;
      const oldText = btnSyncCtkFromGrades.textContent;
      btnSyncCtkFromGrades.textContent = "⏳ Đang tải...";
      try {
        const data = await fetchChuongTrinhKhung();
        if (data) {
          _portalCtkData = data;
          if (typeof buildCtkIndex === "function") buildCtkIndex(data);
          chrome.storage.local.set({ iuh_ctk_data: data });
          if (globalDashboardData) recalculateOverallGPA();
        } else {
          alert("Vui lòng mở và đăng nhập trang dkhp.iuh.edu.vn trước, sau đó bấm 'Tải CTK' lại.");
        }
      } finally {
        btnSyncCtkFromGrades.disabled = false;
        btnSyncCtkFromGrades.textContent = oldText;
      }
    });
  }

  const btnSyncGrades = $("btn-sync-grades");
  if (btnSyncGrades) {
    btnSyncGrades.addEventListener("click", triggerSync);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.getCurrent) {
    chrome.tabs.getCurrent((tab) => {
      if (tab && tab.id) {
        chrome.tabs.getZoom(tab.id, (currentZoom) => {
          if (Math.abs((currentZoom || 1) - 0.75) > 0.01) {
            chrome.tabs.setZoom(tab.id, 0.75);
          }
        });
      }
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
