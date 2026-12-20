// timetable-png.js
// Pure HTML5 Canvas 2D PNG Timetable Exporter (zero external libraries, 100% MV3 CSP compliant).

(function (root, factory) {
  const shared =
    typeof module === "object" && module.exports && typeof require === "function"
      ? require("../shared/campus-timetable.js")
      : root;
  const exportsObj = factory(root, shared);
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    Object.keys(exportsObj).forEach((key) => {
      root[key] = exportsObj[key];
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root, shared) {
  "use strict";

  const FONT_FAMILY =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  const MONO_FAMILY =
    'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  function getLayoutBuilder() {
    if (shared && typeof shared.buildTimetableExportLayout === "function") {
      return shared.buildTimetableExportLayout;
    }
    if (root && typeof root.buildTimetableExportLayout === "function") {
      return root.buildTimetableExportLayout;
    }
    throw new Error("buildTimetableExportLayout is not loaded");
  }

  function formatSubtitleYearFirst(rawText) {
    const raw = String(rawText || "").trim();
    if (!raw) return "";
    if (root && typeof root.formatSemesterDisplayName === "function") {
      return root.formatSemesterDisplayName(raw);
    }
    if (shared && typeof shared.formatYearFirstSubtitle === "function") {
      return shared.formatYearFirstSubtitle(raw);
    }
    const hk = raw.match(/(?:HK|Học\s*kỳ|Kỳ)\s*(\d+)/i);
    const yr = raw.match(/(\d{4})\s*[-–_]\s*(\d{4})/);
    if (yr && hk) return `${yr[1]} - ${yr[2]} · Kỳ ${hk[1]}`;
    if (yr) return `${yr[1]} - ${yr[2]}`;
    return raw;
  }

  function drawRoundedRectPath(ctx, x, y, w, h, radius) {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    if (typeof ctx.beginPath === "function") ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    if (
      typeof ctx.moveTo === "function" &&
      typeof ctx.lineTo === "function" &&
      typeof ctx.quadraticCurveTo === "function"
    ) {
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      if (typeof ctx.closePath === "function") ctx.closePath();
    } else if (typeof ctx.rect === "function") {
      ctx.rect(x, y, w, h);
    }
  }

  function fillRoundedRect(ctx, x, y, w, h, radius, fillStyle, strokeStyle, lineWidth = 1) {
    drawRoundedRectPath(ctx, x, y, w, h, radius);
    if (fillStyle) {
      ctx.fillStyle = fillStyle;
      if (typeof ctx.fill === "function") ctx.fill();
      else if (typeof ctx.fillRect === "function") ctx.fillRect(x, y, w, h);
    }
    if (strokeStyle) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      if (typeof ctx.stroke === "function") ctx.stroke();
      else if (typeof ctx.strokeRect === "function") ctx.strokeRect(x, y, w, h);
    }
  }

  function measureTextWidth(ctx, text, approxCharWidth = 6.5) {
    if (ctx && typeof ctx.measureText === "function") {
      const m = ctx.measureText(String(text || ""));
      if (m && typeof m.width === "number") return m.width;
    }
    return String(text || "").length * approxCharWidth;
  }

  function truncateTextToWidth(ctx, text, maxWidth) {
    const str = String(text || "");
    if (!str || maxWidth <= 8) return "";
    if (measureTextWidth(ctx, str) <= maxWidth) return str;
    let lo = 0;
    let hi = str.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measureTextWidth(ctx, str.slice(0, mid) + "…") <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo > 0 ? str.slice(0, lo) + "…" : "…";
  }

  function wrapTextLines(ctx, text, maxWidth, maxLines = 2) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (words.length === 0 || maxLines <= 0) return [];
    const lines = [];
    let current = "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const candidate = current ? `${current} ${word}` : word;
      if (measureTextWidth(ctx, candidate) <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
        if (lines.length === maxLines - 1) {
          const rest = words.slice(i).join(" ");
          lines.push(truncateTextToWidth(ctx, rest, maxWidth));
          return lines;
        }
      }
    }
    if (current) {
      lines.push(truncateTextToWidth(ctx, current, maxWidth));
    }
    return lines.slice(0, maxLines);
  }

  function renderTimetableToCanvas(canvas, layout, dpr = 2) {
    if (!canvas || typeof canvas.getContext !== "function") {
      throw new Error("Invalid HTML5 Canvas element");
    }
    const scale = Number.isFinite(Number(dpr)) && Number(dpr) > 0 ? Number(dpr) : 2;
    canvas.width = Math.round(layout.width * scale);
    canvas.height = Math.round(layout.height * scale);

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }

    if (typeof ctx.save === "function") ctx.save();
    if (typeof ctx.scale === "function") ctx.scale(scale, scale);

    const { palette, headerRect, gridRect, footerRect } = layout;

    // 1. Canvas background
    ctx.fillStyle = palette.background;
    ctx.fillRect(0, 0, layout.width, layout.height);

    // 2. Header card
    fillRoundedRect(
      ctx,
      headerRect.x,
      headerRect.y,
      headerRect.width,
      headerRect.height,
      10,
      palette.headerBg,
      palette.gridLine,
      1
    );

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = palette.textPrimary;
    ctx.font = `700 20px ${FONT_FAMILY}`;
    ctx.fillText(layout.title, headerRect.x + 18, headerRect.y + 24);

    if (layout.subtitle) {
      ctx.fillStyle = palette.accent;
      ctx.font = `600 13.5px ${FONT_FAMILY}`;
      ctx.fillText(layout.subtitle, headerRect.x + 18, headerRect.y + 47);
    }

    // Legend pills on the right side of header
    let legendX = headerRect.x + headerRect.width - 18;
    ctx.font = `600 11.5px ${FONT_FAMILY}`;
    for (let i = layout.legend.length - 1; i >= 0; i--) {
      const item = layout.legend[i];
      const textW = measureTextWidth(ctx, item.label, 6.2);
      const pillW = textW + 26;
      const pillX = legendX - pillW;
      const pillY = headerRect.y + 19;
      fillRoundedRect(
        ctx,
        pillX,
        pillY,
        pillW,
        26,
        6,
        palette.cardBg,
        palette.gridLine,
        1
      );
      ctx.fillStyle = item.color;
      ctx.fillRect(pillX + 8, pillY + 7, 10, 12);
      ctx.fillStyle = palette.textMuted;
      ctx.textAlign = "left";
      ctx.fillText(item.label, pillX + 22, pillY + 13);
      legendX = pillX - 8;
    }

    // 3. Timetable grid base
    fillRoundedRect(
      ctx,
      gridRect.x,
      gridRect.y,
      gridRect.width,
      gridRect.height,
      10,
      palette.gridBg,
      palette.gridLine,
      1
    );

    // Day headers + time column corner
    ctx.fillStyle = palette.dayHeaderBg;
    ctx.fillRect(gridRect.x + 1, gridRect.y + 1, gridRect.width - 2, layout.dayHeaderHeight - 1);
    ctx.fillStyle = palette.timeColBg;
    ctx.fillRect(
      gridRect.x + 1,
      gridRect.y + layout.dayHeaderHeight,
      layout.timeColWidth - 1,
      gridRect.height - layout.dayHeaderHeight - 1
    );

    ctx.fillStyle = palette.textMuted;
    ctx.font = `700 12px ${FONT_FAMILY}`;
    ctx.textAlign = "center";
    ctx.fillText(
      "Tiết",
      gridRect.x + layout.timeColWidth / 2,
      gridRect.y + layout.dayHeaderHeight / 2
    );

    layout.days.forEach((day) => {
      ctx.fillStyle = palette.textPrimary;
      ctx.font = `700 13px ${FONT_FAMILY}`;
      ctx.textAlign = "center";
      ctx.fillText(day.label, day.x + day.width / 2, day.y + day.height / 2);

      // Vertical separator
      ctx.strokeStyle = palette.gridLineSubtle;
      ctx.lineWidth = 1;
      if (typeof ctx.beginPath === "function") {
        ctx.beginPath();
        ctx.moveTo(day.x, gridRect.y);
        ctx.lineTo(day.x, gridRect.y + gridRect.height);
        ctx.stroke();
      }
    });

    // Horizontal period separators & labels
    layout.periods.forEach((p) => {
      ctx.strokeStyle = palette.gridLineSubtle;
      ctx.lineWidth = 1;
      if (typeof ctx.beginPath === "function") {
        ctx.beginPath();
        ctx.moveTo(gridRect.x, p.y);
        ctx.lineTo(gridRect.x + gridRect.width, p.y);
        ctx.stroke();
      }
      ctx.fillStyle = palette.textMuted;
      ctx.font = `600 11.5px ${MONO_FAMILY}`;
      ctx.textAlign = "center";
      ctx.fillText(p.label, p.x + p.width / 2, p.y + p.height / 2);
    });

    // 4. Schedule blocks
    layout.blocks.forEach((b) => {
      const c = b.colors;
      const borderColor = b.isTransferInvolved
        ? palette.transferAccent
        : c.border;

      if (typeof ctx.save === "function") ctx.save();
      if (b.isDashed && typeof ctx.setLineDash === "function") {
        ctx.setLineDash([5, 3]);
      }
      fillRoundedRect(
        ctx,
        b.x,
        b.y,
        b.width,
        b.height,
        6,
        c.bg,
        borderColor,
        b.isTransferInvolved ? 2 : 1
      );
      if (typeof ctx.restore === "function") ctx.restore();

      // Left accent bar
      ctx.fillStyle = b.isTransferInvolved ? palette.transferAccent : c.accentBar;
      ctx.fillRect(b.x, b.y + 1, 4, Math.max(4, b.height - 2));

      // Clip interior content cleanly
      if (typeof ctx.save === "function") ctx.save();
      if (typeof ctx.beginPath === "function" && typeof ctx.clip === "function") {
        ctx.beginPath();
        ctx.rect(b.x + 5, b.y + 2, Math.max(8, b.width - 9), Math.max(8, b.height - 4));
        ctx.clip();
      }

      const innerX = b.x + 8;
      const innerW = Math.max(12, b.width - 14);
      let curY = b.y + 12;

      // Top tag + optional transfer badge
      ctx.font = `700 10px ${MONO_FAMILY}`;
      ctx.textAlign = "left";
      ctx.fillStyle = c.tagText;
      const tagDisplay = truncateTextToWidth(
        ctx,
        b.tagText,
        b.isTransferInvolved ? innerW * 0.56 : innerW
      );
      ctx.fillText(tagDisplay, innerX, curY);

      if (b.isTransferInvolved && b.height >= 44 && innerW >= 95) {
        const badgeTxt = b.transferBadgeText || "🏃 Chạy CS";
        ctx.font = `700 9.5px ${FONT_FAMILY}`;
        const badgeW = Math.min(innerW * 0.46, measureTextWidth(ctx, badgeTxt, 5.5) + 10);
        const badgeX = b.x + b.width - badgeW - 6;
        fillRoundedRect(
          ctx,
          badgeX,
          b.y + 4,
          badgeW,
          15,
          4,
          palette.transferBadgeBg,
          palette.transferBadgeBorder,
          1
        );
        ctx.fillStyle = palette.transferBadgeText;
        ctx.textAlign = "center";
        ctx.fillText(
          truncateTextToWidth(ctx, badgeTxt, badgeW - 6),
          badgeX + badgeW / 2,
          b.y + 11.5
        );
        ctx.textAlign = "left";
      }

      curY += 15;

      // Course title (1-2 lines depending on block height)
      ctx.font = `700 11.5px ${FONT_FAMILY}`;
      ctx.fillStyle = c.text;
      const maxTitleLines = b.height >= 78 ? 2 : 1;
      const titleLines = wrapTextLines(ctx, b.titleText, innerW, maxTitleLines);
      titleLines.forEach((line) => {
        if (curY <= b.y + b.height - 8) {
          ctx.fillText(line, innerX, curY);
          curY += 14;
        }
      });

      // Room + period + campus metadata
      if (curY <= b.y + b.height - 7) {
        ctx.font = `500 10.5px ${FONT_FAMILY}`;
        ctx.fillStyle = c.metaText;
        ctx.fillText(
          truncateTextToWidth(ctx, b.metaText, innerW),
          innerX,
          curY + 1
        );
      }

      if (typeof ctx.restore === "function") ctx.restore();
    });

    // 5. Footer summary card
    const hasWarn = layout.footer.hasWarning;
    fillRoundedRect(
      ctx,
      footerRect.x,
      footerRect.y,
      footerRect.width,
      footerRect.height,
      10,
      hasWarn ? palette.warningBg : palette.okBg,
      hasWarn ? palette.warningBorder : palette.okBorder,
      1
    );

    ctx.textAlign = "left";
    ctx.fillStyle = hasWarn ? palette.warningText : palette.okText;
    const footerLines = layout.footer.lines || [];
    const maxFooterTextW = footerRect.width - 260;

    if (footerLines.length <= 1) {
      ctx.font = `700 12.5px ${FONT_FAMILY}`;
      ctx.fillText(
        truncateTextToWidth(ctx, footerLines[0] || "", maxFooterTextW),
        footerRect.x + 16,
        footerRect.y + footerRect.height / 2
      );
    } else {
      ctx.font = `700 12px ${FONT_FAMILY}`;
      ctx.fillText(
        truncateTextToWidth(ctx, footerLines[0], maxFooterTextW),
        footerRect.x + 16,
        footerRect.y + 18
      );
      ctx.font = `500 11.5px ${FONT_FAMILY}`;
      const detailLine = footerLines.slice(1).join("  |  ");
      ctx.fillText(
        truncateTextToWidth(ctx, detailLine, maxFooterTextW),
        footerRect.x + 16,
        footerRect.y + 42
      );
    }

    ctx.textAlign = "right";
    ctx.fillStyle = palette.textMuted;
    ctx.font = `600 11.5px ${FONT_FAMILY}`;
    ctx.fillText(
      layout.footer.attribution,
      footerRect.x + footerRect.width - 16,
      footerRect.y + footerRect.height / 2
    );

    if (typeof ctx.restore === "function") ctx.restore();
    return canvas;
  }

  function dataUrlToPngBlob(dataUrl) {
    if (!dataUrl || typeof dataUrl !== "string") return null;
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return null;
    const b64 = dataUrl.slice(commaIdx + 1);
    if (typeof atob === "function" && typeof Blob === "function") {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new Blob([bytes], { type: "image/png" });
    }
    if (typeof Buffer === "function") {
      const buf = Buffer.from(b64, "base64");
      if (typeof Blob === "function") {
        return new Blob([buf], { type: "image/png" });
      }
      return buf;
    }
    return null;
  }

  function triggerBlobDownload(blobOrUrl, filename) {
    if (typeof document === "undefined") return false;
    const isStringUrl = typeof blobOrUrl === "string";
    let href = isStringUrl ? blobOrUrl : "";
    let revokeLater = false;
    if (!isStringUrl && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      href = URL.createObjectURL(blobOrUrl);
      revokeLater = true;
    }
    if (!href) return false;
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.style.display = "none";
    const parent = document.body || document.documentElement;
    if (parent && typeof parent.appendChild === "function") {
      parent.appendChild(a);
    }
    if (typeof a.click === "function") {
      a.click();
    }
    if (parent && typeof parent.removeChild === "function" && a.parentNode === parent) {
      parent.removeChild(a);
    }
    if (revokeLater && typeof URL.revokeObjectURL === "function") {
      setTimeout(() => {
        try {
          URL.revokeObjectURL(href);
        } catch (_) {}
      }, 1500);
    }
    return true;
  }

  /**
   * Export timetable schedules to a PNG image via pure Canvas 2D.
   */
  async function exportTimetablePng(schedules, options = {}) {
    const buildLayout = getLayoutBuilder();
    const resolvedTheme =
      options.theme ||
      (typeof window !== "undefined" &&
      window.iuhTheme &&
      typeof window.iuhTheme.getResolved === "function"
        ? window.iuhTheme.getResolved()
        : "dark");

    const subtitle = formatSubtitleYearFirst(
      options.subtitle || options.dotText || ""
    );

    const layout = buildLayout(schedules, {
      title: options.title,
      subtitle,
      transfers: options.transfers,
      theme: resolvedTheme,
    });

    const canvas =
      options.canvas ||
      (typeof options.createCanvas === "function"
        ? options.createCanvas(layout.width, layout.height)
        : typeof document !== "undefined"
        ? document.createElement("canvas")
        : null);

    if (!canvas) {
      throw new Error("No canvas element available for PNG export");
    }

    const dpr =
      options.dpr !== undefined
        ? Number(options.dpr)
        : typeof window !== "undefined"
        ? 2
        : 2;

    renderTimetableToCanvas(canvas, layout, dpr);

    const dotSlug =
      String(options.dotId || options.activeIdDot || "all")
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, "_") || "all";
    const dateStr =
      options.dateStr || new Date().toISOString().slice(0, 10);
    const filename =
      options.filename || `TKB_IUH_${dotSlug}_${dateStr}.png`;

    const blob = await new Promise((resolve, reject) => {
      if (typeof canvas.toBlob === "function") {
        try {
          canvas.toBlob((resultBlob) => {
            if (resultBlob) {
              resolve(resultBlob);
              return;
            }
            if (typeof canvas.toDataURL === "function") {
              const fallback = dataUrlToPngBlob(canvas.toDataURL("image/png"));
              if (fallback) {
                resolve(fallback);
                return;
              }
            }
            reject(new Error("Canvas toBlob returned null"));
          }, "image/png");
        } catch (err) {
          if (typeof canvas.toDataURL === "function") {
            const fallback = dataUrlToPngBlob(canvas.toDataURL("image/png"));
            if (fallback) {
              resolve(fallback);
              return;
            }
          }
          reject(err);
        }
        return;
      }

      if (typeof canvas.toDataURL === "function") {
        const fallback = dataUrlToPngBlob(canvas.toDataURL("image/png"));
        if (fallback) {
          resolve(fallback);
          return;
        }
      }
      reject(new Error("Canvas does not support toBlob or toDataURL"));
    });

    if (options.autoDownload !== false) {
      triggerBlobDownload(blob, filename);
    }

    return {
      blob,
      filename,
      layout,
      width: layout.width,
      height: layout.height,
    };
  }

  return {
    exportTimetablePng,
    renderTimetableToCanvas,
    formatSubtitleYearFirst,
  };
});
