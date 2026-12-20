// dashboard/grade-scraper.js

function lamTronDiemIUH(diem) {
  if (diem === null || isNaN(diem)) return null;
  const adjusted = diem + 1e-9;
  const phanNguyen = Math.floor(adjusted);
  const phanLe = adjusted - phanNguyen;
  if (phanLe < 0.25) return phanNguyen + 0.0;
  if (phanLe < 0.75) return phanNguyen + 0.5;
  return phanNguyen + 1.0;
}

async function fetchHtmlWithTimeout(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, url: res.url || "", text };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAndProcessGrades() {
  try {
    // Gọi tuần tự để tránh khóa ASP.NET SessionState và phát hiện sớm phiên hết hạn
    const resGrades = await fetchHtmlWithTimeout(
      "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html",
      15000,
    );
    const htmlGrades = resGrades.text || "";

    if (
      resGrades.status === 401 ||
      resGrades.url.toLowerCase().includes("dang-nhap") ||
      resGrades.url.toLowerCase().includes("login") ||
      htmlGrades.includes('id="frmLogin"') ||
      htmlGrades.includes('id="UserName"') ||
      htmlGrades.includes("dang-nhap")
    ) {
      console.warn("[IUH Scraper] Phiên đăng nhập hết hạn!");
      return "REQUIRE_LOGIN";
    }
    if (!resGrades.ok) {
      console.warn("[IUH Scraper] Máy chủ trả về HTTP lỗi:", resGrades.status);
      return null;
    }

    const resDash = await fetchHtmlWithTimeout(
      "https://sv.iuh.edu.vn/dashboard.html",
      12000,
    ).catch(() => ({ ok: false, text: "" }));
    const htmlDash = resDash.ok ? resDash.text : "";
    const parser = new DOMParser();

    // 1. BÓC TÁCH TÍN CHỈ, DANH SÁCH ĐỢT THỐNG KÊ & LỚP HỌC PHẦN ĐANG HỌC TỪ TRANG DASHBOARD
    const docDash = parser.parseFromString(htmlDash, "text/html");
    let tcHienTai = 0;
    let tcTong = 130; // Mặc định nếu lỗi
    const dotList = extractDotListFromDashboardDoc(docDash);
    const enrolledCurrent = extractCurrentEnrolledFromDashboardDoc(docDash);

    // Tìm element chứa biểu đồ của trường, số tín chỉ (VD: 81/163) nằm ngay thẻ <p> bên dưới
    const chartDiv = docDash.querySelector("#chartThongTinTinChiDaHoc");
    if (chartDiv && chartDiv.nextElementSibling) {
      const textTC = chartDiv.nextElementSibling.innerText.trim(); // "81/163"
      const parts = textTC.split("/");
      if (parts.length === 2) {
        tcHienTai = parseInt(parts[0], 10) || 0;
        tcTong = parseInt(parts[1], 10) || 130;
      }
    }

    // 2. BÓC TÁCH ĐIỂM TỪ TRANG KẾT QUẢ HỌC TẬP
    const doc = parser.parseFromString(htmlGrades, "text/html");
    const rows = doc.querySelectorAll("#xemDiem_aaa tbody tr");
    if (!rows || rows.length === 0) return null;

    let semesters = [];
    let currentSemester = null;

    rows.forEach((row) => {
      const headerCell = row.querySelector("td.row-head");
      if (headerCell) {
        if (currentSemester) semesters.push(currentSemester);
        currentSemester = {
          semesterName: headerCell.innerText.trim(),
          subjects: [],
          summary: {},
        };
        return;
      }

      if (!currentSemester) return;
      const diemTkCell = row.querySelector('td[title="DiemTongKet"]');
      if (diemTkCell && row.querySelectorAll("td").length > 10) {
        const cells = row.querySelectorAll("td");
        const maHP = cells[1].innerText.trim();
        const tenHP = cells[2].innerText.trim();
        const soTC = parseInt(cells[3].innerText.trim(), 10);

        const isExcludedFromGPA =
          /quốc phòng|thể chất|(?:tiếng anh|anh văn)(?!\s*chuyên ngành)/i.test(
            tenHP,
          );
        const isTotNghiep = /thực tập doanh nghiệp|khóa luận tốt nghiệp/i.test(
          tenHP,
        );

        const getDiemRaw = (title) => {
          const cell = row.querySelector(`td[title="${title}"]`);
          if (!cell || !cell.innerText.trim()) return null;
          const parsed = parseFloat(cell.innerText.trim().replace(",", "."));
          return Number.isFinite(parsed) ? parsed : null;
        };

        // Điểm thường kỳ
        let tkArr = [];
        let tkValid = [];
        for (let i = 1; i <= 6; i++) {
          let sc = getDiemRaw(`DiemHeSo1${i}`);
          tkArr.push(sc);
          if (sc !== null) tkValid.push(sc);
        }
        const diemGK =
          getDiemRaw("DiemChuyenCan1") ??
          getDiemRaw("DiemGiuaKy") ??
          getDiemRaw("DiemGK");

        // Điểm thực hành
        let thArr = [];
        let thValid = [];
        for (let i = 1; i <= 4; i++) {
          let sc = getDiemRaw(`DiemThucHanh${i}`);
          thArr.push(sc);
          if (sc !== null) thValid.push(sc);
        }
        const diemThi = getDiemRaw("DiemThi");

        let diem10_Local = getDiemRaw("DiemTongKet");
        let diem4_Local = getDiemRaw("DiemTinChi");
        let diemChu_Local =
          row.querySelector('td[title="DiemChu"]')?.innerText.trim() || "";
        let xepLoai_Local =
          row.querySelector('td[title="XepLoai"]')?.innerText.trim() || "";
        let isDat =
          (diem4_Local !== null && diem4_Local > 0) ||
          (diemChu_Local !== "" &&
            diemChu_Local !== "F" &&
            diemChu_Local !== "Kém");

        let diemTK_TongKet =
          tkValid.length > 0
            ? lamTronDiemIUH(
                tkValid.reduce((a, b) => a + b, 0) / tkValid.length,
              )
            : null;
        let diemTH_TongKet =
          thValid.length > 0
            ? lamTronDiemIUH(
                thValid.reduce((a, b) => a + b, 0) / thValid.length,
              )
            : null;
        let isTichHop =
          (diemTK_TongKet !== null || diemGK !== null) &&
          diemTH_TongKet !== null;
        let isThucHanhThuan =
          diemTH_TongKet !== null && diemTK_TongKet === null && diemGK === null;

        // Ràng buộc: trung bình điểm thực hành < 3 → rớt môn (ghi đè kết quả server)
        if (diemTH_TongKet !== null && diemTH_TongKet < 3) {
          isDat = false;
        }

        currentSemester.subjects.push({
          maHP,
          tenHP,
          soTC: Number.isFinite(soTC) ? soTC : 0,
          isExcludedFromGPA,
          isTotNghiep,
          isTichHop,
          isThucHanhThuan,
          tk: tkArr,
          th: thArr,
          diemGK,
          diemThi,
          diem10: diem10_Local,
          diem4: diem4_Local,
          diemChu: diemChu_Local,
          xepLoai: xepLoai_Local,
          isDat: isDat,
        });
      }
    });
    if (currentSemester) semesters.push(currentSemester);

    // GÓI GỌN DỮ LIỆU TÍN CHỈ VÀO FINAL DATA
    const finalData = {
      semesters: semesters,
      creditInfo: { current: tcHienTai, total: tcTong },
      dotList: dotList,
      enrolledCurrent: enrolledCurrent,
      lastUpdated: new Date().getTime(),
    };
    chrome.storage.local.set({ iuh_grade_data: finalData });
    return finalData;
  } catch (error) {
    return null;
  }
}

// =============================================================================
// SO SÁNH ĐIỂM CỦA BẠN & ĐIỂM TB LỚP HỌC PHẦN (SV.IUH.EDU.VN)
// =============================================================================

function extractDotListFromDashboardDoc(docDash) {
  if (!docDash) return [];
  const selectEl = docDash.querySelector("#cboIDDotThongKeKQHT");
  if (!selectEl) return [];
  const list = [];
  selectEl.querySelectorAll("option").forEach((opt) => {
    const id = String(opt.value || "").trim();
    const label = String(opt.textContent || "").trim();
    if (!id) return;
    list.push({
      id,
      label: label || `Đợt ${id}`,
      selected: opt.hasAttribute("selected") || opt.selected,
    });
  });
  return list;
}

function decodeHtmlEntitiesBasic(str) {
  if (!str) return "";
  let out = String(str)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
  out = out
    .replace(/&#x([0-9a-fA-F]+);/gi, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return out.trim();
}

function extractBalancedBlock(str, startIdx, openCh, closeCh) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return { text: str.slice(startIdx, i + 1), endIdx: i };
      }
    }
  }
  return null;
}

function splitTopLevelItems(innerStr) {
  const items = [];
  let depthCurly = 0;
  let depthSquare = 0;
  let quote = null;
  let escaped = false;
  let curStart = 0;

  for (let i = 0; i < innerStr.length; i++) {
    const ch = innerStr[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") depthCurly++;
    else if (ch === "}") depthCurly--;
    else if (ch === "[") depthSquare++;
    else if (ch === "]") depthSquare--;
    else if (ch === "," && depthCurly === 0 && depthSquare === 0) {
      const part = innerStr.slice(curStart, i).trim();
      if (part) items.push(part);
      curStart = i + 1;
    }
  }
  const tail = innerStr.slice(curStart).trim();
  if (tail) items.push(tail);
  return items;
}

function parseJsStringArray(arrayBlockText) {
  if (!arrayBlockText || arrayBlockText.length < 2) return [];
  const inner = arrayBlockText.slice(1, -1);
  return splitTopLevelItems(inner)
    .map((token) => {
      const t = token.trim();
      if (
        (t.startsWith("'") && t.endsWith("'")) ||
        (t.startsWith('"') && t.endsWith('"'))
      ) {
        return decodeHtmlEntitiesBasic(t.slice(1, -1));
      }
      return decodeHtmlEntitiesBasic(t);
    })
    .filter((s) => s.length > 0);
}

function parseHighchartsDataArray(arrayBlockText) {
  if (!arrayBlockText || arrayBlockText.length < 2) return [];
  const inner = arrayBlockText.slice(1, -1);
  return splitTopLevelItems(inner).map((token) => {
    const t = token.trim();
    if (!t || t === "null" || t === "undefined") {
      return { y: null, isHide: false };
    }
    if (t.startsWith("{")) {
      const yMatch = t.match(/\by\s*:\s*(-?\d+(?:\.\d+)?|null)/i);
      const yVal =
        yMatch && yMatch[1] !== "null" ? parseFloat(yMatch[1]) : null;
      const hideMatch = t.match(/\bisHide\s*:\s*(true|false)/i);
      const isHide = hideMatch ? hideMatch[1].toLowerCase() === "true" : false;
      return {
        y: yVal !== null && Number.isFinite(yVal) ? yVal : null,
        isHide,
      };
    }
    const num = parseFloat(t);
    return { y: Number.isFinite(num) ? num : null, isHide: false };
  });
}

function parseClassAvgHighchartsHtml(html) {
  const src = String(html || "");
  if (!src || src.includes("tkkqht.png") || !src.includes("Highcharts.chart")) {
    return { status: "EMPTY", items: [] };
  }

  // 1. Trích xuất mảng categories (tên môn học)
  let categories = [];
  const catKeyMatch = src.match(/categories\s*:\s*\[/);
  if (catKeyMatch) {
    const openIdx = catKeyMatch.index + catKeyMatch[0].length - 1;
    const catBlock = extractBalancedBlock(src, openIdx, "[", "]");
    if (catBlock) {
      categories = parseJsStringArray(catBlock.text);
    }
  }

  // 2. Trích xuất mảng series: [...]
  const seriesMatch = src.match(/\bseries\s*:\s*\[/);
  if (!seriesMatch) {
    return { status: "EMPTY", items: [] };
  }
  const seriesOpenIdx = seriesMatch.index + seriesMatch[0].length - 1;
  const seriesBlock = extractBalancedBlock(src, seriesOpenIdx, "[", "]");
  if (!seriesBlock) {
    return { status: "EMPTY", items: [] };
  }

  const seriesObjs = splitTopLevelItems(seriesBlock.text.slice(1, -1)).map(
    (objText) => {
      const nameMatch = objText.match(/\bname\s*:\s*(['"])([\s\S]*?)\1/);
      const name = nameMatch ? decodeHtmlEntitiesBasic(nameMatch[2]) : "";
      const typeMatch = objText.match(/\btype\s*:\s*(['"])([\s\S]*?)\1/);
      const type = typeMatch ? typeMatch[2].toLowerCase() : "";

      let data = [];
      const dataKeyMatch = objText.match(/\bdata\s*:\s*\[/);
      if (dataKeyMatch) {
        const dOpen = dataKeyMatch.index + dataKeyMatch[0].length - 1;
        const dBlock = extractBalancedBlock(objText, dOpen, "[", "]");
        if (dBlock) {
          data = parseHighchartsDataArray(dBlock.text);
        }
      }
      return { name, type, data };
    },
  );

  // Tìm series Điểm của bạn (column / tên chứa "của bạn") và series Điểm TB lớp (spline / tên chứa "TB")
  const mySeries =
    seriesObjs.find(
      (s) => /của bạn/i.test(s.name) || s.type === "column",
    ) || seriesObjs[0];
  const avgSeries =
    seriesObjs.find(
      (s) =>
        s !== mySeries &&
        (/tb|trung bình|lớp/i.test(s.name) || s.type === "spline" || s.type === "line"),
    ) || seriesObjs[1];

  const count = Math.max(
    categories.length,
    mySeries?.data?.length || 0,
    avgSeries?.data?.length || 0,
  );
  if (count === 0) {
    return { status: "EMPTY", items: [] };
  }

  const items = [];
  for (let i = 0; i < count; i++) {
    const subject = categories[i] || `Môn ${i + 1}`;
    const myPt = mySeries?.data?.[i] || { y: null, isHide: false };
    const avgPt = avgSeries?.data?.[i] || { y: null, isHide: false };
    const myScore = myPt.y;
    const classAvg = avgPt.y;
    const isHide = Boolean(myPt.isHide);
    const diff =
      !isHide && myScore !== null && classAvg !== null
        ? Math.round((myScore - classAvg) * 100) / 100
        : null;
    items.push({ subject, myScore, classAvg, isHide, diff });
  }

  return { status: "OK", items };
}

async function fetchDashboardDotList() {
  try {
    const resDash = await fetchHtmlWithTimeout(
      "https://sv.iuh.edu.vn/dashboard.html",
      12000,
    );
    const htmlDash = resDash.text || "";
    if (
      resDash.status === 401 ||
      resDash.url.toLowerCase().includes("dang-nhap") ||
      resDash.url.toLowerCase().includes("login") ||
      htmlDash.includes('id="frmLogin"') ||
      htmlDash.includes('id="UserName"')
    ) {
      return { status: "REQUIRE_LOGIN", dotList: [] };
    }
    if (!resDash.ok) {
      return { status: "ERROR", dotList: [] };
    }
    const parser = new DOMParser();
    const docDash = parser.parseFromString(htmlDash, "text/html");
    const dotList = extractDotListFromDashboardDoc(docDash);
    return { status: "OK", dotList };
  } catch (err) {
    return { status: "ERROR", dotList: [] };
  }
}

async function fetchClassAvgChartByDot(pIDDot) {
  const id = String(pIDDot || "").trim();
  if (!id) return { status: "EMPTY", items: [] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(
      `https://sv.iuh.edu.vn/SinhVien/ThongKeKetQuaHocTapTheoDot?pIDDot=${encodeURIComponent(id)}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: {
          "X-Requested-With": "XMLHttpRequest",
          Accept: "text/html, */*; q=0.01",
        },
        signal: controller.signal,
      },
    );
    const text = await res.text();
    const urlLower = (res.url || "").toLowerCase();
    if (
      res.status === 401 ||
      urlLower.includes("dang-nhap") ||
      urlLower.includes("login") ||
      text.includes('id="frmLogin"') ||
      text.includes('id="UserName"')
    ) {
      return { status: "REQUIRE_LOGIN", items: [] };
    }
    if (!res.ok) {
      return { status: "ERROR", items: [] };
    }
    return parseClassAvgHighchartsHtml(text);
  } catch (err) {
    return { status: "ERROR", items: [] };
  } finally {
    clearTimeout(timer);
  }
}

// =============================================================================
// DANH SÁCH LỚP HỌC PHẦN THEO ĐỢT (SV.IUH.EDU.VN)
// Endpoint: GET /SinhVien/DanhSachLopHocPhanTheoDot?pIDDot=<id>
// =============================================================================

function parseEnrolledCoursesFromContainer(rootEl) {
  if (!rootEl) return [];
  let rows = rootEl.querySelectorAll("table tbody tr");
  if (!rows || rows.length === 0) {
    rows = rootEl.querySelectorAll("table tr");
  }
  if (!rows || rows.length === 0) return [];

  const courses = [];
  const seen = new Set();

  rows.forEach((tr) => {
    const tds = tr.querySelectorAll("td");
    if (!tds || tds.length === 0) return;

    const codeAnchor =
      tr.querySelector("a[data-bg]") ||
      tr.querySelector("a.color-active") ||
      tr.querySelector("a");
    const classId = String(codeAnchor?.getAttribute("data-bg") || "").trim();
    const maLHP = String(
      codeAnchor?.textContent || tds[0]?.textContent || "",
    )
      .replace(/\s+/g, " ")
      .trim();

    let tenHP = "";
    const nameEl = tr.querySelector(".name");
    if (nameEl) {
      tenHP = String(nameEl.textContent || "").replace(/\s+/g, " ").trim();
    } else if (tds.length >= 2) {
      const candidate = String(tds[0].textContent || "").replace(/\s+/g, " ").trim();
      if (maLHP && candidate.length > maLHP.length && candidate.startsWith(maLHP)) {
        tenHP = candidate.slice(maLHP.length).trim();
      } else {
        tenHP = String(tds[1].textContent || "").replace(/\s+/g, " ").trim();
      }
    }

    const tcEl =
      tds[tds.length - 1]?.querySelector(".text-center") || tds[tds.length - 1];
    const tcText = String(tcEl?.textContent || "").trim();
    const tcMatch = tcText.match(/\d+/);
    const soTC = tcMatch ? parseInt(tcMatch[0], 10) : 0;

    if (!tenHP) return;
    const dedupKey = (maLHP || tenHP).toLowerCase();
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);

    const isExcludedFromGPA =
      /quốc phòng|thể chất|(?:tiếng anh|anh văn)(?!\s*chuyên ngành)/i.test(
        tenHP,
      );
    const isTotNghiep = /thực tập doanh nghiệp|khóa luận tốt nghiệp/i.test(
      tenHP,
    );

    courses.push({
      maLHP,
      classId,
      tenHP,
      soTC: Number.isFinite(soTC) ? soTC : 0,
      isExcludedFromGPA,
      isTotNghiep,
    });
  });

  return courses;
}

function parseEnrolledCoursesHtml(html) {
  const raw = String(html || "").trim();
  if (!raw || !raw.includes("<tr")) {
    return { status: "EMPTY", courses: [] };
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, "text/html");
  const courses = parseEnrolledCoursesFromContainer(doc);
  return {
    status: courses.length > 0 ? "OK" : "EMPTY",
    courses,
  };
}

function extractCurrentEnrolledFromDashboardDoc(docDash) {
  if (!docDash) return { dotId: "", dotLabel: "", courses: [] };

  const selectEl =
    docDash.querySelector("#cboIDDotForLHP") ||
    docDash.querySelector("#cboIDDotThongKeKQHT");
  let dotId = "";
  let dotLabel = "";
  if (selectEl) {
    const selectedOpt =
      selectEl.querySelector("option[selected]") ||
      Array.from(selectEl.querySelectorAll("option")).find(
        (o) => o.selected && String(o.value || "").trim(),
      );
    if (selectedOpt) {
      dotId = String(selectedOpt.value || "").trim();
      dotLabel = String(selectedOpt.textContent || "").trim();
    }
  }

  const boxEl = docDash.querySelector("#box-dashboard-lophocphan-theodot");
  const courses = parseEnrolledCoursesFromContainer(boxEl);

  return { dotId, dotLabel, courses };
}

async function fetchEnrolledCoursesByDot(pIDDot) {
  const id = String(pIDDot || "").trim();
  if (!id) return { status: "EMPTY", courses: [] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(
      `https://sv.iuh.edu.vn/SinhVien/DanhSachLopHocPhanTheoDot?pIDDot=${encodeURIComponent(id)}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: {
          "X-Requested-With": "XMLHttpRequest",
          Accept: "text/html, */*; q=0.01",
        },
        signal: controller.signal,
      },
    );
    const text = await res.text();
    const urlLower = (res.url || "").toLowerCase();
    if (
      res.status === 401 ||
      urlLower.includes("dang-nhap") ||
      urlLower.includes("login") ||
      text.includes('id="frmLogin"') ||
      text.includes('id="UserName"')
    ) {
      return { status: "REQUIRE_LOGIN", courses: [] };
    }
    if (!res.ok) {
      return { status: "ERROR", courses: [] };
    }
    return parseEnrolledCoursesHtml(text);
  } catch (err) {
    return { status: "ERROR", courses: [] };
  } finally {
    clearTimeout(timer);
  }
}
